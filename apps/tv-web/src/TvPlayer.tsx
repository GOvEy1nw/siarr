import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Stream } from '@siarr/playback'
import type { PlaybackFailure, useProbe } from '@siarr/playback/src/useProbe'
import { videoFit } from '@siarr/playback/src/controls'
import { activeCues, parseWebVtt, type VttCue } from '@siarr/playback/src/webvtt'
import { hasAvPlay, tvRuntime } from './tvPlatform'
import { tvLog } from './tvDiagnostics'
import { subtitleCss } from './SubtitleEditor'
import PlaybackControls, { type TvMediaController, type TvMediaState } from './PlaybackControls'

type Props = Pick<ReturnType<typeof useProbe>, 'finish' | 'frameReady' | 'episode' | 'busy' | 'message' | 'selectTrack'> & {
  stream: Stream
}

function useWebVttOverlay(stream: Stream, time: number, delayMs: number) {
  const [cues, setCues] = useState<VttCue[]>([])
  const [error, setError] = useState(false)
  const uri = stream.subtitleUri && stream.selectedSubtitleOption && !stream.selectedSubtitleOption.burn
    ? stream.subtitleUri : undefined

  useEffect(() => {
    setCues([])
    setError(false)
    if (!uri) return
    const controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), 12000)
    // Try authenticated fetch first (header), falling back to tokenized browserSubtitleUrl if CORS strips Authorization.
    const tryFetch = async () => {
      try {
        const res = await fetch(uri, {
          headers: stream.nativeSource.headers,
          signal: controller.signal,
          credentials: 'omit',
          redirect: 'error',
          referrerPolicy: 'no-referrer'
        })
        if (res.ok) return await res.text()
      } catch { /* fallback below */ }
      if (controller.signal.aborted || !stream.browserSubtitleUrl) throw new Error('Subtitles unavailable')
      const res2 = await fetch(stream.browserSubtitleUrl, {
        signal: controller.signal,
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer'
      })
      if (!res2.ok) throw new Error('Subtitles unavailable')
      return await res2.text()
    }
    void tryFetch().then(text => {
      if (!controller.signal.aborted) setCues(parseWebVtt(text))
    }).catch(() => {
      if (!controller.signal.aborted) setError(true)
    }).finally(() => window.clearTimeout(timeout))
    return () => {
      window.clearTimeout(timeout)
      controller.abort()
    }
  }, [uri, stream.browserSubtitleUrl, stream.nativeSource.headers])

  const text = uri && !error ? activeCues(cues, time, delayMs) : ''
  return { text, error, active: !!uri && !error }
}

function CaptionLayer({ text, style, controlsVisible }: {
  text: string
  style: ReturnType<typeof subtitleCss>
  controlsVisible: boolean
}) {
  if (!text) return null
  const boxed = style.backgroundStyle === 'Boxed' && style.backgroundColor !== 'transparent'
  const bottomPct = Math.max(controlsVisible ? 26 : 0, Math.min(84, style.margin))
  return <div className="vod-caption-layer" style={{ bottom: bottomPct + '%' }} aria-live="off">
    <span className={'vod-caption-text' + (boxed ? ' is-boxed' : '')} style={{
      fontSize: Math.round((style.size / 540) * 1080) + 'px',
      color: style.color,
      backgroundColor: style.backgroundColor,
      fontWeight: style.fontWeight,
      fontStyle: style.fontStyle,
      textShadow: style.textShadow
    }}>{text}</span>
  </div>
}

export default function TvPlayer({ stream, finish, frameReady, ...controls }: Props) {
  const avplayMode = hasAvPlay()
  const videoRef = useRef<HTMLVideoElement>(null)
  const { episode } = controls
  const { speed, scale, setSpeed } = episode
  const bufferSize = episode.playerSettings.bufferSize

  const [mediaState, setMediaState] = useState<TvMediaState>({
    paused: stream.startPaused,
    ready: false,
    buffering: true,
    time: stream.item.resume,
    duration: stream.item.duration ?? 0,
    buffered: 0
  })
  const [controlsVisible, setControlsVisible] = useState(true)

  const stateRef = useRef(mediaState)
  stateRef.current = mediaState
  const endRef = useRef(finish)
  endRef.current = finish
  const episodeRef = useRef(episode)
  episodeRef.current = episode
  const frameReadyRef = useRef(frameReady)
  frameReadyRef.current = frameReady

  // Track AVPlay internal live state for sync methods
  const avStateRef = useRef({
    time: stream.item.resume,
    duration: stream.item.duration ?? 0,
    buffered: stream.item.resume,
    paused: stream.startPaused,
    ready: false,
    started: false,
    width: 0,
    height: 0
  })

  // Coalesce rapid AVPlay seek requests and hold optimistic position until AVPlay settles,
  // preventing stale pre-seek oncurrentplaytime ticks from snapping the progress bar back.
  const avSeekRef = useRef<{
    target: number | null
    debounce?: number
    settle?: number
    inFlight: boolean
    queued: number | null
  }>({ target: null, inFlight: false, queued: null })

  const clearAvSeekTimers = () => {
    if (avSeekRef.current.debounce !== undefined) {
      window.clearTimeout(avSeekRef.current.debounce)
      avSeekRef.current.debounce = undefined
    }
    if (avSeekRef.current.settle !== undefined) {
      window.clearTimeout(avSeekRef.current.settle)
      avSeekRef.current.settle = undefined
    }
  }

  const commitAvSeek = (posSec: number) => {
    const av = window.webapis?.avplay
    if (!av) {
      avSeekRef.current.target = null
      avSeekRef.current.inFlight = false
      avSeekRef.current.queued = null
      return
    }
    if (avSeekRef.current.inFlight) {
      avSeekRef.current.queued = posSec
      return
    }
    avSeekRef.current.inFlight = true
    avSeekRef.current.queued = null
    if (avSeekRef.current.settle !== undefined) window.clearTimeout(avSeekRef.current.settle)
    avSeekRef.current.settle = window.setTimeout(() => {
      avSeekRef.current.target = null
      avSeekRef.current.inFlight = false
      avSeekRef.current.settle = undefined
    }, 4000)

    const onDone = () => {
      avSeekRef.current.inFlight = false
      const next = avSeekRef.current.queued
      if (next !== null) {
        avSeekRef.current.queued = null
        commitAvSeek(next)
      }
    }
    try {
      av.seekTo(Math.round(posSec * 1000), onDone, onDone)
    } catch {
      onDone()
    }
  }

  // --- Samsung Tizen AVPlay Engine ---
  useEffect(() => {
    if (!avplayMode) return
    document.documentElement.classList.add('avplay-fullscreen')
    return () => document.documentElement.classList.remove('avplay-fullscreen')
  }, [avplayMode])

  useEffect(() => {
    if (!avplayMode) return
    const av = window.webapis?.avplay
    if (!av) return
    let disposed = false
    let reportedError = false
    const fail = (reason: PlaybackFailure = 'decode') => {
      if (!disposed && !reportedError) {
        reportedError = true
        void endRef.current(reason)
      }
    }

    const applyRect = () => {
      try {
        // Samsung AVPlay always uses a virtual 1920x1080 display plane regardless of 4K/8K panel resolution.
        av.setDisplayRect(0, 0, 1920, 1080)
      } catch { /* ignore */ }
    }

    const safeClose = () => {
      try {
        const st = av.getState()
        if (st && st !== 'NONE' && st !== 'IDLE') av.stop()
      } catch { /* ignore */ }
      try { av.close() } catch { /* ignore */ }
    }

    safeClose()
    const avBuf = {
      Small: { play: 2, resume: 4, est: 15 },
      Medium: { play: 4, resume: 8, est: 30 },
      Large: { play: 8, resume: 15, est: 60 }
    }[bufferSize]
    try {
      av.open(stream.browserUrl)
      applyRect()
      try {
        av.setBufferingParam?.('PLAYER_BUFFER_FOR_PLAY', 'PLAYER_BUFFER_SIZE_IN_SECOND', avBuf.play)
        av.setBufferingParam?.('PLAYER_BUFFER_FOR_RESUME', 'PLAYER_BUFFER_SIZE_IN_SECOND', avBuf.resume)
      } catch { /* ignore unsupported firmware */ }
      try { av.setSilentSubtitle?.(true) } catch { /* ignore */ }
      av.setListener({
        onbufferingstart() {
          if (!disposed && avSeekRef.current.debounce === undefined) {
            setMediaState(s => s.buffering ? s : { ...s, buffering: true })
          }
        },
        onbufferingprogress(percent: unknown) {
          if (disposed || typeof percent !== 'number') return
          const pct = Math.max(0, Math.min(100, percent))
          const cur = avSeekRef.current.target ?? avStateRef.current.time
          const dur = avStateRef.current.duration
          const est = cur + (pct / 100) * avBuf.est
          const nextBuf = dur > 0 ? Math.min(dur, est) : est
          avStateRef.current.buffered = nextBuf
          setMediaState(s => ({ ...s, buffered: nextBuf }))
        },
        onbufferingcomplete() {
          if (disposed) return
          avStateRef.current.ready = true
          if (!avStateRef.current.started) {
            avStateRef.current.started = true
            frameReadyRef.current()
            stream.playing(avStateRef.current.paused)
          }
          const cur = avSeekRef.current.target ?? avStateRef.current.time
          const dur = avStateRef.current.duration
          const nextBuf = dur > 0 ? Math.min(dur, cur + avBuf.est) : cur + avBuf.est
          avStateRef.current.buffered = nextBuf
          setMediaState(s => ({ ...s, ready: true, buffering: false, buffered: nextBuf }))
        },
        oncurrentplaytime(ms: unknown) {
          if (disposed || typeof ms !== 'number') return
          const sec = Math.max(0, ms / 1000)
          const pendingTarget = avSeekRef.current.target
          if (pendingTarget !== null) {
            // Hold optimistic seek bar position while user is still stepping or AVPlay hasn't reached target yet.
            if (avSeekRef.current.debounce !== undefined || Math.abs(sec - pendingTarget) > 3.5) {
              return
            }
            avSeekRef.current.target = null
            if (avSeekRef.current.settle !== undefined) {
              window.clearTimeout(avSeekRef.current.settle)
              avSeekRef.current.settle = undefined
            }
          }
          avStateRef.current.time = sec
          const dur = avStateRef.current.duration
          const estBuf = dur > 0 ? Math.min(dur, sec + avBuf.est) : sec + avBuf.est
          const nextBuf = Math.max(avStateRef.current.buffered, estBuf)
          avStateRef.current.buffered = dur > 0 ? Math.min(dur, nextBuf) : nextBuf
          const jump = episodeRef.current.progress(sec, avStateRef.current.paused)
          if (jump !== undefined) {
            avSeekRef.current.target = jump
            avStateRef.current.time = jump
            commitAvSeek(jump)
            setMediaState(s => ({ ...s, time: jump, ready: true, buffering: false }))
            return
          }
          setMediaState(s => ({ ...s, time: sec, buffered: avStateRef.current.buffered, ready: true, buffering: false }))
        },
        onstreamcompleted() {
          if (disposed) return
          try { av.stop() } catch { /* ignore */ }
          void episodeRef.current.ended()
        },
        onerror(eventType: unknown) {
          const msg = String(eventType ?? '')
          tvLog('error', `AVPlay onerror (${stream.route}): ${msg || 'unknown'}`)
          fail(/NETWORK|CONNECTION|TIMEOUT/i.test(msg) ? 'network' : 'decode')
        }
      })
      av.prepareAsync(() => {
        if (disposed) return
        const dur = Math.max(0, (av.getDuration() || 0) / 1000)
        if (dur > 0) {
          avStateRef.current.duration = dur
          episodeRef.current.loaded(dur)
        }
        try {
          const streams = av.getCurrentStreamInfo?.() ?? []
          const v = streams.find(s => s.type === 'VIDEO')
          if (v?.extra_info) {
            const parsed = JSON.parse(v.extra_info) as { Width?: number; Height?: number }
            avStateRef.current.width = Number(parsed.Width) || 0
            avStateRef.current.height = Number(parsed.Height) || 0
          }
        } catch { /* ignore */ }
        avStateRef.current.ready = true
        if (stream.item.resume > 0) {
          try { av.seekTo(Math.round(stream.item.resume * 1000)) } catch { /* ignore */ }
        }
        if (stream.startPaused) {
          avStateRef.current.paused = true
          stream.playing(true)
        } else {
          avStateRef.current.paused = false
          try { av.play() } catch (err) { tvLog('error', `AVPlay play failed (${stream.route}): ${String(err)}`); fail('decode'); return }
          avStateRef.current.started = true
          frameReadyRef.current()
          stream.playing(false)
        }
        setMediaState(s => ({ ...s, duration: dur || s.duration, ready: true, paused: avStateRef.current.paused, buffering: false }))
      }, err => {
        tvLog('error', `AVPlay prepareAsync failed (${stream.route}): ${String(err)}`)
        fail('decode')
      })
    } catch (err) {
      tvLog('error', `AVPlay open failed (${stream.route}): ${String(err)}`)
      fail('decode')
    }

    const onVisibility = () => {
      try {
        if (document.hidden) av.suspend?.()
        else av.restore?.(stream.browserUrl, Math.round(avStateRef.current.time * 1000), !avStateRef.current.paused)
      } catch { /* ignore */ }
    }
    window.addEventListener('resize', applyRect)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      disposed = true
      clearAvSeekTimers()
      avSeekRef.current.target = null
      avSeekRef.current.inFlight = false
      avSeekRef.current.queued = null
      window.removeEventListener('resize', applyRect)
      document.removeEventListener('visibilitychange', onVisibility)
      safeClose()
    }
  }, [avplayMode, stream])

  // Apply display mode & speed on Tizen AVPlay
  useEffect(() => {
    if (!avplayMode) return
    const av = window.webapis?.avplay
    if (!av) return
    try {
      const mode = scale === 'fill' ? 'PLAYER_DISPLAY_MODE_FULL_SCREEN'
        : scale === 'crop' ? 'PLAYER_DISPLAY_MODE_CROPPED_FULL'
        : 'PLAYER_DISPLAY_MODE_LETTER_BOX'
      av.setDisplayMethod(mode)
    } catch { /* ignore */ }
  }, [avplayMode, scale])

  useEffect(() => {
    if (!avplayMode) return
    const av = window.webapis?.avplay
    if (!av || !avStateRef.current.ready) return
    try {
      // AVPlay supports discrete speeds cleanly; reject unsupported fractions back to 1x.
      av.setSpeed(speed)
    } catch {
      setSpeed(1)
    }
  }, [avplayMode, speed, setSpeed])

  // --- LG WebOS & Browser HTML5 <video> + hls.js Engine ---
  useEffect(() => {
    if (avplayMode) return
    const video = videoRef.current
    if (!video) return
    let disposed = false
    let destroy: (() => void) | undefined
    const check = new AbortController()
    const fail = (reason: PlaybackFailure = 'decode') => { if (!disposed) void endRef.current(reason) }

    if (!stream.hls || video.canPlayType('application/vnd.apple.mpegurl')) {
      video.onerror = async () => {
        const fallback = video.error?.code === 2 ? 'network' : 'decode'
        const timeout = window.setTimeout(() => check.abort(), 3000)
        try {
          const { status } = await fetch(stream.browserUrl, {
            method: 'HEAD', redirect: 'error', signal: check.signal, cache: 'no-store'
          })
          if (status === 401 || status === 403) return fail('access')
          if (status === 404 || status >= 500) return fail('network')
        } catch { /* keep player diagnosis */ } finally {
          window.clearTimeout(timeout)
        }
        fail(fallback)
      }
      video.src = stream.browserUrl
    } else {
      video.onerror = () => fail(video.error?.code === 2 ? 'network' : 'decode')
      import('hls.js').then(({ default: Hls }) => {
        if (disposed) return
        if (!Hls.isSupported()) return fail()
        const authHeader = stream.nativeSource.headers?.Authorization
        const useHeaderAuth = !!authHeader && (tvRuntime === 'tizen' || tvRuntime === 'webos')
        let expectedOrigin = ''
        if (useHeaderAuth) {
          try { expectedOrigin = new URL(stream.nativeSource.uri).origin } catch { expectedOrigin = '' }
        }
        const hlsBuf = {
          Small: { maxBufferLength: 15, maxMaxBufferLength: 30 },
          Medium: { maxBufferLength: 30, maxMaxBufferLength: 60 },
          Large: { maxBufferLength: 60, maxMaxBufferLength: 120 }
        }[bufferSize]
        const player = new Hls({
          maxBufferLength: hlsBuf.maxBufferLength,
          maxMaxBufferLength: hlsBuf.maxMaxBufferLength,
          ...(useHeaderAuth && expectedOrigin ? {
            xhrSetup(xhr, url) {
              try {
                if (new URL(url, stream.nativeSource.uri).origin === expectedOrigin) {
                  xhr.setRequestHeader('Authorization', authHeader)
                }
              } catch { /* ignore malformed segment URI */ }
            }
          } : {})
        })
        destroy = () => player.destroy()
        player.on(Hls.Events.ERROR, (_, data) => {
          if (!data.fatal) return
          const status = data.response?.code
          if (status === 401 || status === 403) fail('access')
          else fail(data.type === Hls.ErrorTypes.NETWORK_ERROR ? 'network' : 'decode')
        })
        player.attachMedia(video)
        player.loadSource(useHeaderAuth && expectedOrigin ? stream.nativeSource.uri : stream.browserUrl)
      }).catch(() => fail('network'))
    }
    return () => {
      disposed = true
      video.onerror = null
      check.abort()
      destroy?.()
      video.pause()
      video.removeAttribute('src')
      video.load()
    }
  }, [avplayMode, stream])

  useLayoutEffect(() => {
    if (avplayMode) return
    const video = videoRef.current
    if (!video) return
    function size() {
      if (!video) return
      const fit = videoFit(scale, { width: video.videoWidth, height: video.videoHeight },
        { width: video.clientWidth, height: video.clientHeight })
      video.style.objectFit = fit === 'crop' ? 'cover' : fit === 'fit' ? 'contain' : fit
    }
    size()
    video.addEventListener('loadedmetadata', size)
    video.addEventListener('resize', size)
    window.addEventListener('resize', size)
    return () => {
      video.removeEventListener('loadedmetadata', size)
      video.removeEventListener('resize', size)
      window.removeEventListener('resize', size)
    }
  }, [avplayMode, scale])

  useLayoutEffect(() => {
    if (avplayMode) return
    const video = videoRef.current
    if (!video) return
    try {
      video.defaultPlaybackRate = speed
      video.playbackRate = speed
    } catch {
      setSpeed(1)
    }
  }, [avplayMode, speed, setSpeed])

  // Unified media controller facade for PlaybackControls
  const controllerRef = useRef<TvMediaController>({
    engineLabel: avplayMode ? 'Samsung AVPlay' : 'HTML5 Video',
    async play() {
      if (avplayMode) {
        const av = window.webapis?.avplay
        if (!av) return
        av.play()
        avStateRef.current.paused = false
        setMediaState(s => ({ ...s, paused: false }))
        return
      }
      await videoRef.current?.play()
    },
    pause() {
      if (avplayMode) {
        const av = window.webapis?.avplay
        if (!av) return
        try { av.pause() } catch { /* ignore */ }
        avStateRef.current.paused = true
        stream.progress(avStateRef.current.time, true, true)
        setMediaState(s => ({ ...s, paused: true }))
        return
      }
      videoRef.current?.pause()
    },
    seek(seconds: number) {
      const dur = stateRef.current.duration
      const pos = Math.max(0, dur > 0 ? Math.min(seconds, dur) : seconds)
      if (avplayMode) {
        const av = window.webapis?.avplay
        if (!av) return
        avSeekRef.current.target = pos
        avStateRef.current.time = pos
        avStateRef.current.buffered = pos
        episodeRef.current.progress(pos, avStateRef.current.paused, true)
        setMediaState(s => ({ ...s, time: pos, buffered: pos, buffering: false }))
        if (avSeekRef.current.debounce !== undefined) window.clearTimeout(avSeekRef.current.debounce)
        avSeekRef.current.debounce = window.setTimeout(() => {
          avSeekRef.current.debounce = undefined
          const target = avSeekRef.current.target
          if (target !== null) commitAvSeek(target)
        }, 220)
        return
      }
      const v = videoRef.current
      if (!v || !v.readyState) return
      v.currentTime = pos
      setMediaState(s => ({ ...s, time: pos }))
    },
    getCurrentTime() {
      return avplayMode ? (avSeekRef.current.target ?? avStateRef.current.time) : (videoRef.current?.currentTime ?? stateRef.current.time)
    },
    getDuration() {
      return avplayMode ? avStateRef.current.duration : (videoRef.current?.duration || stateRef.current.duration)
    },
    isPaused() {
      return avplayMode ? avStateRef.current.paused : (videoRef.current?.paused ?? stateRef.current.paused)
    },
    isReady() {
      if (avplayMode) return avStateRef.current.ready
      const v = videoRef.current
      return !!v && v.readyState >= 1 && !v.error && Number.isFinite(v.currentTime)
    },
    getBuffered() {
      if (avplayMode) return avStateRef.current.buffered
      const r = videoRef.current?.buffered
      return r && r.length ? r.end(r.length - 1) : 0
    },
    getVideoDimensions() {
      if (avplayMode) {
        return avStateRef.current.width > 0 ? { width: avStateRef.current.width, height: avStateRef.current.height } : undefined
      }
      const v = videoRef.current
      return v && v.videoWidth > 0 ? { width: v.videoWidth, height: v.videoHeight } : undefined
    },
    getDroppedFrames() {
      if (avplayMode) return undefined
      const v = videoRef.current
      if (v && typeof v.getVideoPlaybackQuality === 'function') {
        try {
          const d = v.getVideoPlaybackQuality().droppedVideoFrames
          return Number.isFinite(d) && d >= 0 ? d : undefined
        } catch { return undefined }
      }
      return undefined
    }
  })

  const vtt = useWebVttOverlay(stream, mediaState.time, episode.subtitleDelay ?? 0)
  const capStyle = subtitleCss(episode.playerSettings.subtitles)

  return <PlaybackControls
    {...controls}
    controller={controllerRef.current}
    mediaState={mediaState}
    stream={stream}
    finish={finish}
    subtitleError={vtt.error}
    onVisibilityChange={setControlsVisible}>
    {avplayMode
      ? <object id="av-player" type="application/avplayer" className="vod-avplay" aria-label={stream.item.name} />
      : <video ref={videoRef} autoPlay={!stream.startPaused && !document.hidden} playsInline
          onLoadedData={() => {
            frameReady()
            setMediaState(s => ({ ...s, ready: true, buffering: false }))
          }}
          onLoadedMetadata={e => {
            const media = e.currentTarget
            const dur = Number.isFinite(media.duration) && media.duration > 0 ? media.duration : stream.item.duration ?? 0
            episode.loaded(dur)
            if (stream.item.resume > 0) media.currentTime = stream.item.resume
            if (stream.startPaused) stream.playing(true)
            setMediaState(s => ({ ...s, duration: dur, ready: true, paused: media.paused }))
          }}
          onPlaying={() => {
            stream.playing()
            setMediaState(s => ({ ...s, paused: false, buffering: false, ready: true }))
          }}
          onWaiting={() => setMediaState(s => ({ ...s, buffering: true }))}
          onProgress={e => {
            const ranges = e.currentTarget.buffered
            const buf = ranges.length ? ranges.end(ranges.length - 1) : 0
            setMediaState(s => s.buffered === buf ? s : { ...s, buffered: buf })
          }}
          onTimeUpdate={e => {
            const media = e.currentTarget
            const jump = episode.progress(media.currentTime, media.paused || media.seeking)
            if (jump !== undefined) media.currentTime = jump
            const ranges = media.buffered
            const buf = ranges.length ? ranges.end(ranges.length - 1) : 0
            setMediaState(s => ({ ...s, time: media.currentTime, buffered: buf, paused: media.paused, buffering: false }))
          }}
          onPause={e => {
            stream.progress(e.currentTarget.currentTime, true, true)
            setMediaState(s => ({ ...s, paused: true }))
          }}
          onSeeked={e => {
            const t = e.currentTarget.currentTime
            episode.progress(t, e.currentTarget.paused, true)
            setMediaState(s => ({ ...s, time: t, buffering: false }))
          }}
          onEnded={() => void episode.ended()} />}
    {vtt.active && <CaptionLayer text={vtt.text} style={capStyle} controlsVisible={controlsVisible} />}
  </PlaybackControls>
}
