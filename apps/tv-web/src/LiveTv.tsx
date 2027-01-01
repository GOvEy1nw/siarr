import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { IptvState } from '@siarr/playback/src/useIptv'
import type { PlayerSettings } from '@siarr/playback/src/controls'
import { getTvViewportScale, hasAvPlay, isBackKey, isChannelDown, isChannelUp, isInfoKey, isOkKey } from './tvPlatform'
import { tvLog } from './tvDiagnostics'
import { TvIcon } from './TvIcons'
import './livetv.css'

type NativeAudioTrack = { label: string; language: string; enabled: boolean }
type LiveElement = HTMLVideoElement & { audioTracks?: ArrayLike<NativeAudioTrack> & EventTarget }

function selectCaptions(video: HTMLVideoElement, selected: number) {
  Array.from(video.textTracks).forEach((track, index) => {
    if (track.kind === 'subtitles' || track.kind === 'captions') track.mode = index === selected ? 'showing' : 'disabled'
  })
}

function blendHex(base: string, brand: string | undefined, ratio: number, alpha: number) {
  if (!brand) return undefined
  const clean = brand.replace('#', '').trim()
  if (clean.length !== 6) return undefined
  const b = parseInt(base.replace('#', ''), 16)
  const t = parseInt(clean, 16)
  if (!Number.isFinite(b) || !Number.isFinite(t)) return undefined
  const r = Math.round(((b >> 16) & 255) * (1 - ratio) + ((t >> 16) & 255) * ratio)
  const g = Math.round(((b >> 8) & 255) * (1 - ratio) + ((t >> 8) & 255) * ratio)
  const bl = Math.round((b & 255) * (1 - ratio) + (t & 255) * ratio)
  return `rgba(${r}, ${g}, ${bl}, ${alpha})`
}

function measureAnchorIn1080(el: HTMLElement | null): { x: number; y: number; w: number; h: number } | null {
  if (!el || typeof document === 'undefined') return null
  const rootRect = document.documentElement.getBoundingClientRect()
  const rect = el.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0 || rootRect.width <= 0 || rootRect.height <= 0) return null
  // Normalize via rootRect so Blink <128 (unzoomed rect under CSS zoom) and Blink 128+ (zoomed rect)
  // both map cleanly to Samsung AVPlay's virtual 1920x1080 plane and % CSS cutout coordinates.
  const rx = 1920 / rootRect.width
  const ry = 1080 / rootRect.height
  const x = Math.max(0, Math.round((rect.left - rootRect.left) * rx))
  const y = Math.max(0, Math.round((rect.top - rootRect.top) * ry))
  const w = Math.max(1, Math.min(1920 - x, Math.round(rect.width * rx)))
  const h = Math.max(1, Math.min(1080 - y, Math.round(rect.height * ry)))
  return { x, y, w, h }
}

function roundedBackdropCutout(ix: number, iy: number, x2: number, y2: number, radius: number): string {
  const r = Math.max(0, Math.min(radius, (x2 - ix) / 2, (y2 - iy) / 2))
  const pt = (x: number, y: number) => `${(x / 1920 * 100).toFixed(4)}% ${(y / 1080 * 100).toFixed(4)}%`
  const pts: string[] = [
    '0% 0%',
    '0% 100%',
    pt(ix, 1080),
    pt(ix, y2 - r)
  ]
  const arc = (cx: number, cy: number, startDeg: number, endDeg: number, steps = 6) => {
    for (let i = 0; i <= steps; i++) {
      const rad = (startDeg + (endDeg - startDeg) * (i / steps)) * (Math.PI / 180)
      pts.push(pt(cx + r * Math.cos(rad), cy + r * Math.sin(rad)))
    }
  }
  // Trace inner rounded hole clockwise (opposite outer CCW) so both nonzero and evenodd exclude the hole
  arc(ix + r, iy + r, 180, 270) // top-left
  arc(x2 - r, iy + r, 270, 360) // top-right
  arc(x2 - r, y2 - r, 0, 90)    // bottom-right
  arc(ix + r, y2 - r, 90, 180)  // bottom-left
  pts.push(pt(ix, 1080), '100% 100%', '100% 0%')
  return `polygon(${pts.join(', ')})`
}

function setBackdropCutout(polygon: string | null) {
  if (typeof document === 'undefined') return
  const rootEl = document.documentElement
  if (polygon) rootEl.style.setProperty('--avplay-cutout', polygon)
  else rootEl.style.removeProperty('--avplay-cutout')
  const backdrop = document.querySelector<HTMLElement>('.scene-backdrop')
  if (backdrop) {
    const s = backdrop.style as CSSStyleDeclaration & { webkitClipPath?: string }
    s.webkitClipPath = polygon ?? ''
    s.clipPath = polygon ?? ''
  }
}

function LiveVideo({ playing, aspect, bufferSize = 'Medium', audioIndex, captionIndex, updateTracks, failed, ready, retry, onProblem, fullscreen, anchorRef }: {
  playing: NonNullable<IptvState['playing']>
  bufferSize?: PlayerSettings['bufferSize']
  onProblem: (key: number | undefined) => void
  fullscreen: boolean
  anchorRef: React.RefObject<HTMLDivElement | null>
} & Pick<IptvState, 'aspect' | 'audioIndex' | 'captionIndex' | 'updateTracks' | 'failed' | 'ready' | 'retry'>) {
  const { key: playbackKey, uri } = playing
  const avMode = hasAvPlay()
  const stageRef = useRef<HTMLDivElement>(null)
  const avObjRef = useRef<HTMLObjectElement>(null)
  const lastLoggedRect = useRef('')
  const element = useRef<LiveElement>(null)
  const hls = useRef<import('hls.js').default | null>(null)
  const callbacks = useRef({ failed, ready, retry, onProblem, updateTracks, captionIndex })
  callbacks.current = { failed, ready, retry, onProblem, updateTracks, captionIndex }
  const fullscreenRef = useRef(fullscreen)
  fullscreenRef.current = fullscreen
  const aspectRef = useRef(aspect)
  aspectRef.current = aspect
  const [problem, setProblem] = useState('')
  const [buffering, setBuffering] = useState(true)
  // If Samsung AVPlay's strict HLS parser rejects a provider's .m3u8 manifest (e.g. Dispatcharr),
  // fall back automatically to hls.js MSE in <video> before failing the channel.
  const [mseFallbackForKey, setMseFallbackForKey] = useState<number | null>(null)
  const useAvPlay = avMode && mseFallbackForKey !== playbackKey

  const applyAvRect = useCallback(() => {
    const av = window.webapis?.avplay
    if (!av) return
    try {
      // Samsung Tizen 6.5's PLAYER_DISPLAY_MODE_LETTER_BOX double-applies (x, y) on non-zero rects;
      // the 16:9 EPG preview box always uses FULL_SCREEN (set before setDisplayRect to avoid a 1-frame shift).
      const mode = !fullscreenRef.current
        ? 'PLAYER_DISPLAY_MODE_FULL_SCREEN'
        : aspectRef.current.label === 'Fill' ? 'PLAYER_DISPLAY_MODE_FULL_SCREEN'
        : aspectRef.current.label === 'Zoom' ? 'PLAYER_DISPLAY_MODE_CROPPED_FULL'
        : 'PLAYER_DISPLAY_MODE_LETTER_BOX'
      av.setDisplayMethod(mode)
      if (fullscreenRef.current) {
        setBackdropCutout(null)
        av.setDisplayRect(0, 0, 1920, 1080)
      } else {
        const anchor = anchorRef.current ?? stageRef.current
        const box = measureAnchorIn1080(anchor)
        if (box) {
          // Cut a smooth 13px-radius rounded hole (16px outer radius - 3px border) through .scene-backdrop
          // (z-index: 1, painted above .ltv-avplay-host z-index: 0) so the dynamic channel glow stays visible
          // across the screen and cleanly masks the hardware video's 4 square corners.
          const border = 3
          const ix = Math.min(1919, box.x + border)
          const iy = Math.min(1079, box.y + border)
          const iw = Math.max(1, Math.min(1920 - ix, box.w - border * 2))
          const ih = Math.max(1, Math.min(1080 - iy, box.h - border * 2))
          setBackdropCutout(roundedBackdropCutout(ix, iy, ix + iw, iy + ih, 13))
          // Size AVPlay's hardware rect to even-aligned coords overlapping 1px under the 3px border so
          // YUV 4:2:0 scaler rounding never leaves a 1px dark seam along any edge.
          const vx = Math.max(0, (box.x + 2) & ~1)
          const vy = Math.max(0, (box.y + 2) & ~1)
          const vx2 = Math.min(1920, ((box.x + box.w - 2) + 1) & ~1)
          const vy2 = Math.min(1080, ((box.y + box.h - 2) + 1) & ~1)
          const vw = Math.max(2, vx2 - vx)
          const vh = Math.max(2, vy2 - vy)
          av.setDisplayRect(vx, vy, vw, vh)
          const sig = `${vx},${vy},${vw},${vh}`
          if (lastLoggedRect.current !== sig) {
            lastLoggedRect.current = sig
            const rr = document.documentElement.getBoundingClientRect()
            const ar = anchor?.getBoundingClientRect()
            const or = avObjRef.current?.getBoundingClientRect()
            tvLog('warn', `AVPlay preview rect=(${sig}) cutout=(${ix},${iy},${iw},${ih}) mode=${mode} anchor=(${ar ? `${Math.round(ar.left)},${Math.round(ar.top)},${Math.round(ar.width)},${Math.round(ar.height)}` : 'n/a'}) root=(${Math.round(rr.width)}x${Math.round(rr.height)}) obj=(${or ? `${Math.round(or.left)},${Math.round(or.top)},${Math.round(or.width)},${Math.round(or.height)}` : 'n/a'}) win=${window.innerWidth}x${window.innerHeight} scr=${window.screen?.width ?? 0}x${window.screen?.height ?? 0} dpr=${window.devicePixelRatio || 1} zoom=${getTvViewportScale().toFixed(2)}`)
          }
        }
      }
    } catch { /* ignore */ }
  }, [anchorRef])

  // Punch transparent window through WebView & SceneBackdrop so Samsung AVPlay's hardware plane is visible
  useEffect(() => {
    if (!useAvPlay || typeof document === 'undefined') return
    const rootEl = document.documentElement
    const cls = fullscreen ? 'avplay-fullscreen' : 'avplay-preview'
    rootEl.classList.add(cls)
    return () => {
      rootEl.classList.remove(cls)
      if (!fullscreen) setBackdropCutout(null)
    }
  }, [useAvPlay, fullscreen])

  // Samsung Tizen AVPlay live engine (handles MPEG-TS, fMP4, and HLS with fast MSE fallback)
  useEffect(() => {
    if (!useAvPlay) return
    const av = window.webapis?.avplay
    if (!av) return
    let disposed = false
    let reported = false
    let prepareTimer: number | undefined
    let postPlayRectTimer: number | undefined
    setProblem('')
    setBuffering(true)

    const clearPrepareTimer = () => {
      if (prepareTimer !== undefined) {
        window.clearTimeout(prepareTimer)
        prepareTimer = undefined
      }
    }

    const closeSafe = () => {
      try {
        const st = av.getState()
        if (st && st !== 'NONE' && st !== 'IDLE') av.stop()
      } catch { /* ignore */ }
      try { av.close() } catch { /* ignore */ }
    }

    const fail = (errInfo?: unknown) => {
      if (disposed || reported) return
      clearPrepareTimer()
      if (errInfo !== undefined) {
        tvLog('error', `Live AVPlay error (${playing.format}): ${String(errInfo)}`)
      }
      if (playing.format === 'm3u8' && typeof window.MediaSource !== 'undefined') {
        reported = true
        closeSafe()
        setMseFallbackForKey(playbackKey)
        return
      }
      reported = true
      setBuffering(false)
      callbacks.current.failed(playbackKey)
    }

    closeSafe()
    const avLiveBuf = {
      Small: { play: 2, resume: 3 },
      Medium: { play: 3, resume: 5 },
      Large: { play: 6, resume: 10 }
    }[bufferSize]
    try {
      av.open(uri)
      try {
        av.setBufferingParam?.('PLAYER_BUFFER_FOR_PLAY', 'PLAYER_BUFFER_SIZE_IN_SECOND', avLiveBuf.play)
        av.setBufferingParam?.('PLAYER_BUFFER_FOR_RESUME', 'PLAYER_BUFFER_SIZE_IN_SECOND', avLiveBuf.resume)
      } catch { /* ignore unsupported firmware */ }
      try {
        if (typeof navigator !== 'undefined' && navigator.userAgent) {
          av.setStreamingProperty?.('USER_AGENT', navigator.userAgent)
        }
        if (playing.format === 'm3u8') {
          av.setStreamingProperty?.('ADAPTIVE_INFO', 'STARTBITRATE=LOWEST|FIXED_MAX_RESOLUTION=1920x1080')
        }
      } catch { /* ignore */ }
      applyAvRect()
      av.setListener({
        onbufferingstart() { if (!disposed) setBuffering(true) },
        onbufferingcomplete() {
          if (disposed || reported) return
          setBuffering(false)
          setProblem('')
          callbacks.current.onProblem(undefined)
          callbacks.current.ready(playbackKey)
        },
        oncurrentplaytime() {
          if (!disposed) setBuffering(false)
        },
        onstreamcompleted() { fail('streamcompleted') },
        onerror(err: unknown) { fail(err) }
      })
      if (playing.format === 'm3u8') {
        // AVPlay often stalls silently inside prepareAsync on live Xtream/Dispatcharr HLS playlists;
        // fall back to hls.js MSE after 9s instead of waiting for the 20s outer reconnect watchdog.
        prepareTimer = window.setTimeout(() => {
          if (!disposed && !reported) fail('prepareAsync HLS timeout (9s)')
        }, 9000)
      }
      av.prepareAsync(() => {
        if (disposed) return
        clearPrepareTimer()
        applyAvRect()
        try {
          const list = av.getTotalTrackInfo?.() ?? []
          const audio = list.filter(t => t.type === 'AUDIO').map((t, i) => {
            let lang = ''
            try { lang = (JSON.parse(t.extra_info || '{}') as { language?: string }).language || '' } catch { /* ignore */ }
            return { index: t.index, title: lang || 'Audio ' + (i + 1), language: lang, selected: i === 0 }
          })
          const captions = list.filter(t => t.type === 'TEXT').map((t, i) => {
            let lang = ''
            try { lang = (JSON.parse(t.extra_info || '{}') as { track_lang?: string }).track_lang || '' } catch { /* ignore */ }
            return { index: t.index, title: lang || 'Caption ' + (i + 1), language: lang }
          })
          callbacks.current.updateTracks(playbackKey, { audio, captions })
        } catch { /* ignore */ }
        try {
          av.play()
          setBuffering(false)
          callbacks.current.ready(playbackKey)
          postPlayRectTimer = window.setTimeout(() => { if (!disposed) applyAvRect() }, 120)
        } catch (playErr) { fail(playErr) }
      }, prepErr => fail(prepErr))
    } catch (openErr) { fail(openErr) }

    window.addEventListener('resize', applyAvRect)
    return () => {
      disposed = true
      clearPrepareTimer()
      if (postPlayRectTimer !== undefined) window.clearTimeout(postPlayRectTimer)
      window.removeEventListener('resize', applyAvRect)
      closeSafe()
    }
  }, [useAvPlay, playbackKey, uri, playing.format, bufferSize, applyAvRect])

  // Seamless preview <-> fullscreen resize and ResizeObserver alignment (never closes AVPlay!)
  useLayoutEffect(() => {
    if (!useAvPlay) return
    applyAvRect()
    const raf = window.requestAnimationFrame(applyAvRect)
    let ro: ResizeObserver | undefined
    const target = anchorRef.current
    if (!fullscreen && target && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => applyAvRect())
      ro.observe(target)
    }
    return () => {
      window.cancelAnimationFrame(raf)
      ro?.disconnect()
    }
  }, [useAvPlay, fullscreen, aspect.label, applyAvRect, anchorRef])

  useEffect(() => {
    if (!useAvPlay || audioIndex === undefined) return
    try { window.webapis?.avplay?.setSelectTrack?.('AUDIO', audioIndex) } catch { /* ignore */ }
  }, [useAvPlay, audioIndex])

  useEffect(() => {
    if (!useAvPlay) return
    try {
      if (captionIndex < 0) window.webapis?.avplay?.setSilentSubtitle?.(true)
      else {
        window.webapis?.avplay?.setSilentSubtitle?.(false)
        window.webapis?.avplay?.setSelectTrack?.('TEXT', captionIndex)
      }
    } catch { /* ignore */ }
  }, [useAvPlay, captionIndex])

  // WebOS, Browser & Tizen HLS fallback HTML5 <video> + hls.js live engine
  useEffect(() => {
    if (useAvPlay) return
    const video = element.current
    if (!video) return
    let disposed = false
    let reported = false
    let destroy: (() => void) | undefined
    setProblem('')
    setBuffering(true)

    const fail = () => {
      if (!disposed && !reported) {
        reported = true
        setBuffering(false)
        callbacks.current.failed(playbackKey)
      }
    }
    video.onerror = fail
    video.onended = fail
    video.onwaiting = () => { if (!disposed) setBuffering(true) }
    video.onplaying = () => {
      if (!disposed && !reported) {
        setBuffering(false)
        setProblem('')
        callbacks.current.onProblem(undefined)
        callbacks.current.ready(playbackKey)
      }
    }
    video.ontimeupdate = () => {
      if (!disposed && video.readyState >= 3) setBuffering(false)
    }
    video.oncanplay = () => {
      const attempt = video.play()
      if (attempt) void attempt.catch(() => {
        if (!disposed) {
          setBuffering(false)
          setProblem('Playback could not start. Select Retry to try again.')
          callbacks.current.onProblem(playbackKey)
        }
      })
    }
    const nativeTracks = () => {
      if (disposed) return
      selectCaptions(video, callbacks.current.captionIndex)
      const audio = Array.from(video.audioTracks ?? [], (t, index) => ({
        index, title: t.label, language: t.language, selected: t.enabled
      }))
      const captions = Array.from(video.textTracks, (t, index) => ({
        index, title: t.label, language: t.language, kind: t.kind
      })).filter(t => t.kind === 'captions' || t.kind === 'subtitles')
      callbacks.current.updateTracks(playbackKey, { audio, captions })
    }
    const nativeHls = video.canPlayType('application/vnd.apple.mpegurl')
    const startNative = () => {
      video.addEventListener('loadedmetadata', nativeTracks)
      for (const list of [video.audioTracks, video.textTracks]) {
        list?.addEventListener('addtrack', nativeTracks)
        list?.addEventListener('removetrack', nativeTracks)
      }
      destroy = () => {
        video.removeEventListener('loadedmetadata', nativeTracks)
        for (const list of [video.audioTracks, video.textTracks]) {
          list?.removeEventListener('addtrack', nativeTracks)
          list?.removeEventListener('removetrack', nativeTracks)
        }
      }
      video.src = uri
    }

    if (playing.format === 'fmp4' || (nativeHls && (video.audioTracks || !window.MediaSource))) {
      startNative()
    } else {
      import('hls.js').then(({ default: Hls }) => {
        if (disposed) return
        if (!Hls.isSupported()) {
          if (nativeHls) return startNative()
          setBuffering(false)
          setProblem('HLS playback is not supported on this device.')
          callbacks.current.onProblem(playbackKey)
          return
        }
        const hlsLiveBuf = {
          Small: { maxBufferLength: 6, maxMaxBufferLength: 15, backBufferLength: 6 },
          Medium: { maxBufferLength: 12, maxMaxBufferLength: 30, backBufferLength: 10 },
          Large: { maxBufferLength: 24, maxMaxBufferLength: 60, backBufferLength: 15 }
        }[bufferSize]
        const player = new Hls({
          debug: false,
          lowLatencyMode: false,
          maxBufferLength: hlsLiveBuf.maxBufferLength,
          maxMaxBufferLength: hlsLiveBuf.maxMaxBufferLength,
          backBufferLength: hlsLiveBuf.backBufferLength
        })
        hls.current = player
        destroy = () => { hls.current = null; player.destroy() }
        const publish = () => {
          if (disposed) return
          callbacks.current.updateTracks(playbackKey, {
            audio: player.audioTracks.map((t, index) => ({ index, title: t.name, language: t.lang, selected: index === player.audioTrack })),
            captions: player.subtitleTracks.map((t, index) => ({ index, title: t.name, language: t.lang }))
          })
        }
        player.on(Hls.Events.AUDIO_TRACKS_UPDATED, publish)
        player.on(Hls.Events.AUDIO_TRACK_SWITCHED, publish)
        player.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, publish)
        player.on(Hls.Events.MANIFEST_PARSED, () => { player.subtitleTrack = -1; publish() })
        player.on(Hls.Events.ERROR, (_, data) => {
          if (disposed || !data.fatal || hls.current !== player) return
          tvLog('error', `Live hls.js fatal: ${data.type}/${data.details}${data.response?.code ? ' HTTP ' + data.response.code : ''}`)
          const { MANIFEST_INCOMPATIBLE_CODECS_ERROR, BUFFER_INCOMPATIBLE_CODECS_ERROR, BUFFER_ADD_CODEC_ERROR } = Hls.ErrorDetails
          if (nativeHls && [MANIFEST_INCOMPATIBLE_CODECS_ERROR, BUFFER_INCOMPATIBLE_CODECS_ERROR, BUFFER_ADD_CODEC_ERROR].includes(data.details)) {
            destroy?.()
            callbacks.current.updateTracks(playbackKey, { audio: [], captions: [] })
            startNative()
          } else fail()
        })
        player.attachMedia(video)
        player.loadSource(uri)
      }).catch(() => {
        if (disposed) return
        if (nativeHls && !hls.current) startNative()
        else fail()
      })
    }
    return () => {
      disposed = true
      video.onerror = null
      video.onended = null
      video.onwaiting = null
      video.onplaying = null
      video.ontimeupdate = null
      video.oncanplay = null
      destroy?.()
      video.pause()
      video.removeAttribute('src')
      video.load()
    }
  }, [useAvPlay, playbackKey, uri, playing.format, bufferSize])

  useEffect(() => {
    if (useAvPlay || audioIndex === undefined) return
    if (hls.current) hls.current.audioTrack = audioIndex
    else {
      const tracks = element.current?.audioTracks
      if (tracks?.[audioIndex]) Array.from(tracks).forEach((track, index) => { track.enabled = index === audioIndex })
    }
  }, [useAvPlay, audioIndex])

  useEffect(() => {
    if (useAvPlay) return
    if (hls.current) hls.current.subtitleTrack = captionIndex
    else if (element.current) selectCaptions(element.current, captionIndex)
  }, [useAvPlay, captionIndex])

  // Portal Samsung AVPlay <object> directly onto document.body at z-index: 0 in preview (behind
  // .scene-backdrop z:1 with rounded cutout, .tv-surface-host z:2, and .tv-header z:10) and z-index: 1
  // in fullscreen so dynamic channel colours stay visible and rounded preview corners mask cleanly.
  const avPortal = useAvPlay && typeof document !== 'undefined'
    ? createPortal(
        <div className={'ltv-avplay-host' + (fullscreen ? ' is-fullscreen' : ' is-preview')}>
          <object id="av-player" ref={avObjRef} type="application/avplayer" className="ltv-video" aria-label="Live channel video" />
        </div>,
        document.body
      )
    : null

  return <div className={'ltv-video-stage' + (useAvPlay ? ' is-avplay' : '')} ref={stageRef} data-testid="iptv-picture">
    {avPortal}
    {!useAvPlay && (
      <video ref={element} className="ltv-video" style={{ objectFit: aspect.objectFit }} data-testid="iptv-video"
        autoPlay playsInline controls={false} disablePictureInPicture tabIndex={-1} aria-label="Live channel video" />
    )}
    {buffering && !problem && <div className="ltv-spinner-wrap" aria-hidden="true"><span className="ltv-spinner" /></div>}
    {!!problem && <div className="ltv-media-problem" role="alert">
      <p>{problem}</p>
      <button type="button" onClick={() => callbacks.current.retry()}>Retry</button>
    </div>}
  </div>
}

function ChannelBadge({ channel, showLogos, showNames, playing }: {
  channel: IptvState['channels'][number]; showLogos: boolean; showNames: boolean; playing: boolean
}) {
  const [failed, setFailed] = useState<string>()
  const logo = showLogos && channel.logo && channel.logo !== failed ? channel.logo : undefined
  return <span className="ltv-ch-inner">
    {logo && <img src={logo} alt="" loading="lazy" referrerPolicy="no-referrer" className="ltv-ch-logo"
      onError={() => setFailed(logo)} />}
    {(showNames || !logo) && <span className="ltv-ch-text">{channel.name}</span>}
    {channel.favorite && <span className="ltv-ch-heart" aria-label="Favourite"><TvIcon name="heart" /></span>}
    {playing && <span className="ltv-ch-playing-dot" aria-label="Playing" />}
  </span>
}

export default function LiveTv({ tv, bufferSize = 'Medium', openSettings }: { tv: IptvState; bufferSize?: PlayerSettings['bufferSize']; openSettings: () => void }) {
  const root = useRef<HTMLDivElement>(null)
  const previewBoxRef = useRef<HTMLDivElement>(null)
  const current = useRef(tv)
  current.current = tv

  const stream = tv.playing
  const playing = tv.fullscreen ? stream : undefined
  const { grid } = tv
  const details = grid.details
  const showingGrid = tv.connected && !playing
  const playbackKey = playing?.key
  const [previewFrame, setPreviewFrame] = useState<{ left: string; top: string; width: string; height: string } | undefined>()

  const syncPreviewFrame = useCallback(() => {
    const box = measureAnchorIn1080(previewBoxRef.current)
    if (!box) return
    setPreviewFrame(prev => {
      const next = {
        left: (box.x / 1920 * 100).toFixed(4) + '%',
        top: (box.y / 1080 * 100).toFixed(4) + '%',
        width: (box.w / 1920 * 100).toFixed(4) + '%',
        height: (box.h / 1080 * 100).toFixed(4) + '%'
      }
      if (prev && prev.left === next.left && prev.top === next.top && prev.width === next.width && prev.height === next.height) {
        return prev
      }
      return next
    })
  }, [])

  useLayoutEffect(() => {
    if (!showingGrid || !stream) return
    syncPreviewFrame()
    const raf = window.requestAnimationFrame(syncPreviewFrame)
    let ro: ResizeObserver | undefined
    const target = previewBoxRef.current
    if (target && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(syncPreviewFrame)
      ro.observe(target)
    }
    window.addEventListener('resize', syncPreviewFrame)
    return () => {
      window.cancelAnimationFrame(raf)
      ro?.disconnect()
      window.removeEventListener('resize', syncPreviewFrame)
    }
  }, [showingGrid, !!stream, syncPreviewFrame])

  const [overlayHidden, setOverlayHidden] = useState(false)
  const [activity, setActivity] = useState(0)
  const [mediaProblemKey, setMediaProblemKey] = useState<number>()
  const [toolsOpen, setToolsOpen] = useState(false)
  const [trackMenu, setTrackMenu] = useState<'audio' | 'captions' | null>(null)
  const [rowOffset, setRowOffset] = useState(0)
  const consumedKey = useRef('')
  const longPress = useRef<number | undefined>(undefined)
  const held = useRef(false)
  const okKeyTarget = useRef<string | null>(null)
  const lastKeyOkAt = useRef(0)
  const wasPlayingRef = useRef(false)
  const [epgFocusReq, setEpgFocusReq] = useState<{ channelId: string; seq: number } | undefined>(() => ({ channelId: '', seq: 1 }))

  const keepControls = !!playing && (!!tv.message || tv.retrying || !tv.mediaActive
    || (!hasAvPlay() && playing.format === 'ts') || mediaProblemKey === playbackKey || !!trackMenu)
  const controlsVisible = !tv.miniGuide && (!overlayHidden || keepControls)

  const WINDOW_SIZE = 18
  useEffect(() => { setRowOffset(0) }, [tv.group, tv.activeItem?.id, tv.search])
  const visibleChannels = useMemo(() => tv.channels.slice(rowOffset, rowOffset + WINDOW_SIZE), [tv.channels, rowOffset])

  function ensureIndexVisible(globalIdx: number) {
    tv.grid.viewport(globalIdx)
    if (globalIdx < rowOffset + 2) setRowOffset(Math.max(0, globalIdx - 2))
    else if (globalIdx >= rowOffset + WINDOW_SIZE - 3) {
      setRowOffset(Math.min(Math.max(0, tv.channels.length - WINDOW_SIZE), globalIdx - WINDOW_SIZE + 4))
    }
  }

  function revealControls() {
    if (tv.miniGuide) return
    setOverlayHidden(false)
    setActivity(v => v + 1)
  }

  useEffect(() => {
    setOverlayHidden(false)
    if (playbackKey === undefined || keepControls || tv.miniGuide) return
    const timer = window.setTimeout(() => {
      if (root.current?.contains(document.activeElement)) root.current.focus()
      setOverlayHidden(true)
    }, 5000)
    return () => window.clearTimeout(timer)
  }, [playbackKey, activity, keepControls, tv.miniGuide])

  useEffect(() => {
    const stop = () => { if (current.current.playing) current.current.guide() }
    const hidden = () => { if (document.hidden) stop() }
    window.addEventListener('pagehide', stop)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      window.removeEventListener('pagehide', stop)
      document.removeEventListener('visibilitychange', hidden)
    }
  }, [])

  useEffect(() => {
    if (trackMenu) {
      root.current?.querySelector<HTMLButtonElement>('.ltv-track-modal button[aria-checked="true"], .ltv-track-modal button')?.focus()
      return
    }
    if (toolsOpen) {
      root.current?.querySelector<HTMLElement>('.ltv-tools-modal input, .ltv-tools-modal button')?.focus()
      return
    }
    if (grid.actions) {
      root.current?.querySelector<HTMLButtonElement>('.ltv-dialog button')?.focus()
      return
    }
    if (tv.miniGuide) {
      const sel = root.current?.querySelector<HTMLElement>('.ltv-mini [aria-current="true"], .ltv-mini button')
      sel?.focus()
      return
    }
    if (playing) {
      wasPlayingRef.current = true
      root.current?.focus()
      return
    }
  }, [playbackKey, tv.miniGuide, grid.actions, toolsOpen, trackMenu, playing, showingGrid])

  // Detect fullscreen -> EPG return synchronously in useLayoutEffect so focus lands back on the selected/playing
  // channel reliably even when rowOffset does not change.
  useLayoutEffect(() => {
    if (playing) {
      wasPlayingRef.current = true
      return
    }
    if (wasPlayingRef.current && showingGrid) {
      wasPlayingRef.current = false
      const targetChId = stream?.id ?? details?.channel.id ?? ''
      if (targetChId) {
        const idx = tv.channels.findIndex(c => c.id === targetChId)
        if (idx >= 0) ensureIndexVisible(idx)
      }
      setEpgFocusReq(prev => ({ channelId: targetChId, seq: (prev?.seq ?? 0) + 1 }))
    }
  }, [playing, showingGrid, stream?.id, details?.channel.id, tv.channels])

  // Focus first programme on first channel on initial Live TV open, or the selected channel on return from fullscreen
  useLayoutEffect(() => {
    if (!epgFocusReq || !showingGrid || !visibleChannels.length || trackMenu || toolsOpen || grid.actions) return
    const container = root.current
    if (!container) return
    const wantChId = epgFocusReq.channelId || visibleChannels[0]?.id || ''
    const findCell = () => {
      if (wantChId) {
        const escaped = wantChId.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
        const rowCell = container.querySelector<HTMLButtonElement>(`[data-channel-id="${escaped}"] .ltv-prog-cell.is-now:enabled`)
          ?? container.querySelector<HTMLButtonElement>(`[data-channel-id="${escaped}"] .ltv-prog-cell:enabled`)
        if (rowCell) return rowCell
        // If channel exists in tv.channels outside the current window, keep waiting for rowOffset to shift
        if (epgFocusReq.channelId && tv.channels.some(c => c.id === epgFocusReq.channelId)) return null
      }
      return container.querySelector<HTMLButtonElement>('.ltv-prog-cell.is-now:enabled')
        ?? container.querySelector<HTMLButtonElement>('.ltv-prog-cell:enabled')
    }
    const focusTarget = () => {
      const cell = findCell()
      if (!cell) return false
      cell.focus({ preventScroll: true })
      cell.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      setEpgFocusReq(cur => (cur?.seq === epgFocusReq.seq ? undefined : cur))
      return true
    }
    if (focusTarget()) return
    const raf = window.requestAnimationFrame(() => { focusTarget() })
    return () => window.cancelAnimationFrame(raf)
  }, [epgFocusReq, showingGrid, rowOffset, visibleChannels, tv.channels, trackMenu, toolsOpen, grid.actions])

  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (playing && consumedKey.current === event.key) {
      event.preventDefault(); event.stopPropagation(); return
    }
    const target = event.target as HTMLElement
    const inInput = target.tagName === 'INPUT' || target.tagName === 'SELECT'

    // Track modal inside fullscreen
    if (trackMenu) {
      if (isBackKey(event)) { event.preventDefault(); event.stopPropagation(); setTrackMenu(null); return }
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault(); event.stopPropagation()
        const btns = Array.from(root.current!.querySelectorAll<HTMLButtonElement>('.ltv-track-modal button'))
        const i = btns.indexOf(target as HTMLButtonElement)
        btns[(i + (event.key === 'ArrowUp' ? -1 : 1) + btns.length) % btns.length]?.focus()
      }
      return
    }

    // Guide tools modal
    if (toolsOpen) {
      if (isBackKey(event, !inInput)) { event.preventDefault(); event.stopPropagation(); setToolsOpen(false); return }
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault(); event.stopPropagation()
        const els = Array.from(root.current!.querySelectorAll<HTMLElement>('.ltv-tools-modal input, .ltv-tools-modal button:enabled'))
        const i = els.indexOf(target)
        els[(i + (event.key === 'ArrowUp' ? -1 : 1) + els.length) % els.length]?.focus()
      }
      return
    }

    // Mini guide drawer
    if (playing && tv.miniGuide) {
      if (isBackKey(event) || event.key === 'ArrowRight') {
        event.preventDefault(); event.stopPropagation()
        consumedKey.current = event.key
        tv.showMiniGuide(false)
      } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault(); event.stopPropagation()
        const btns = Array.from(root.current!.querySelectorAll<HTMLButtonElement>('.ltv-mini button'))
        const i = btns.indexOf(target as HTMLButtonElement)
        const next = btns[(i + (event.key === 'ArrowUp' ? -1 : 1) + btns.length) % btns.length]
        next?.focus()
        next?.scrollIntoView({ block: 'nearest' })
      }
      return
    }

    // Programme context dialog
    if (grid.actions) {
      if (isBackKey(event)) { event.preventDefault(); event.stopPropagation(); grid.dismiss(); return }
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown' || event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault(); event.stopPropagation()
        const btns = Array.from(root.current!.querySelectorAll<HTMLButtonElement>('.ltv-dialog button'))
        const i = btns.indexOf(target as HTMLButtonElement)
        const step = event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 1
        btns[(i + step + btns.length) % btns.length]?.focus()
      }
      return
    }

    // Fullscreen channel zapping + overlays
    if (playing) {
      if (isChannelUp(event)) { event.preventDefault(); event.stopPropagation(); if (!tv.busy) tv.step(-1); return }
      if (isChannelDown(event)) { event.preventDefault(); event.stopPropagation(); if (!tv.busy) tv.step(1); return }
      if (!controlsVisible && event.key === 'ArrowLeft' && tv.channels.length) {
        event.preventDefault(); event.stopPropagation(); tv.showMiniGuide(true); return
      }
      if (isBackKey(event)) {
        event.preventDefault(); event.stopPropagation()
        if (controlsVisible && !keepControls) { root.current?.focus(); setOverlayHidden(true) }
        else tv.backToPreview()
        return
      }
      if (isInfoKey(event)) { event.preventDefault(); event.stopPropagation(); revealControls(); return }
      if (!controlsVisible && (isOkKey(event) || event.key === 'ArrowRight' || event.key === ' ')) {
        event.preventDefault(); event.stopPropagation()
        consumedKey.current = event.key
        revealControls()
        return
      }
      revealControls()
      if (target === root.current && (isOkKey(event) || event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
        event.preventDefault(); event.stopPropagation()
        root.current?.querySelector<HTMLButtonElement>('.ltv-osd-actions button:enabled')?.focus()
        return
      }
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault(); event.stopPropagation()
        if (!tv.busy) tv.step(event.key === 'ArrowUp' ? -1 : 1)
        return
      }
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault(); event.stopPropagation()
        const btns = Array.from(root.current!.querySelectorAll<HTMLButtonElement>('.ltv-osd-actions button:enabled'))
        const i = btns.indexOf(target as HTMLButtonElement)
        if (i >= 0) btns[(i + (event.key === 'ArrowLeft' ? -1 : 1) + btns.length) % btns.length]?.focus()
      }
      return
    }

    // EPG Back handling: stop preview first; otherwise focus the Live TV button in the header
    if (isBackKey(event, !inInput)) {
      if (stream) { event.preventDefault(); event.stopPropagation(); tv.guide(); return }
      const hdr = document.querySelector<HTMLElement>('.tv-header [aria-current="page"], .tv-header .is-active')
      if (hdr) {
        event.preventDefault(); event.stopPropagation()
        if (!event.repeat) hdr.focus({ preventScroll: true })
        return
      }
      return
    }

    if (showingGrid && details && target.closest('[data-channel-id]') && isInfoKey(event)) {
      event.preventDefault(); event.stopPropagation()
      grid.menu(details.channel.id, details.cell)
      return
    }

    // EPG grid directional navigation (horizontal inside row/group bar, vertical across rows)
    if (showingGrid && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      const strip = target.closest<HTMLElement>('[data-ltv-row]')
      if (!strip) return
      const btns = Array.from(strip.querySelectorAll<HTMLButtonElement>('button:enabled'))
      const i = btns.indexOf(target as HTMLButtonElement)
      const next = btns[i + (event.key === 'ArrowRight' ? 1 : -1)]
      if (next) {
        event.preventDefault(); event.stopPropagation()
        next.focus()
        next.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      }
      return
    }

    // Unconfigured Live TV setup card: Up returns cleanly to the top navbar
    if (!tv.connected && event.key === 'ArrowUp') {
      const hdr = document.querySelector<HTMLElement>('.tv-header [aria-current="page"], .tv-header .is-active, .tv-header button:enabled')
      if (hdr) {
        event.preventDefault(); event.stopPropagation()
        hdr.focus({ preventScroll: true })
      }
      return
    }

    // Preview box D-pad navigation: Up -> top navbar, Down -> active group pill / first EPG row
    if (showingGrid && target.classList.contains('ltv-preview-box') && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault(); event.stopPropagation()
      if (event.key === 'ArrowUp') {
        const hdr = document.querySelector<HTMLElement>('.tv-header [aria-current="page"], .tv-header .is-active, .tv-header button:enabled')
        hdr?.focus({ preventScroll: true })
      } else {
        const grp = root.current?.querySelector<HTMLButtonElement>('.ltv-groups-bar [aria-pressed="true"]:enabled, .ltv-groups-bar button:enabled, [data-ltv-row] button:enabled')
        grp?.focus({ preventScroll: true })
      }
      return
    }

    if (showingGrid && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      const rows = Array.from(root.current!.querySelectorAll<HTMLElement>('[data-ltv-row]'))
      const idx = rows.findIndex(r => r.contains(target))
      if (idx < 0) return
      const delta = event.key === 'ArrowUp' ? -1 : 1
      const nextRow = rows[idx + delta]
      if (!nextRow) {
        if (delta < 0) {
          event.preventDefault(); event.stopPropagation()
          const previewBox = stream ? root.current?.querySelector<HTMLElement>('.ltv-preview-box') : null
          if (previewBox) {
            previewBox.focus({ preventScroll: true })
          } else {
            const hdr = document.querySelector<HTMLElement>('.tv-header [aria-current="page"], .tv-header .is-active, .tv-header button:enabled')
            hdr?.focus({ preventScroll: true })
          }
        }
        return
      }
      event.preventDefault(); event.stopPropagation()
      if (target.dataset.start && nextRow.dataset.channelId) {
        const anchor = Math.max(grid.start, Number(target.dataset.start))
        const slot = Array.from(nextRow.querySelectorAll<HTMLButtonElement>('[data-start]')).find(b =>
          Number(b.dataset.start) <= anchor && anchor < Number(b.dataset.stop)
        ) ?? nextRow.querySelector<HTMLButtonElement>('[data-start]')
        if (slot) { slot.focus(); slot.scrollIntoView({ block: 'nearest', inline: 'nearest' }); return }
      }
      if (target.dataset.ltvCol === 'channel' && nextRow.dataset.channelId) {
        const ch = nextRow.querySelector<HTMLButtonElement>('[data-ltv-col="channel"]')
        if (ch) { ch.focus(); ch.scrollIntoView({ block: 'nearest' }); return }
      }
      const fallback = nextRow.querySelector<HTMLButtonElement>('[aria-pressed="true"], button:enabled')
      fallback?.focus()
      fallback?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  }

  // Unconfigured / setup prompt
  if (!tv.connected) {
    return <div ref={root} className="ltv-empty-shell" onKeyDownCapture={onKeyDown}>
      <div className="ltv-setup-card">
        <TvIcon name="tv" className="ltv-setup-ic" />
        <h2>{tv.busy ? 'Loading Live TV…' : tv.managed ? 'Managed Live TV unavailable' : 'Live TV not set up'}</h2>
        <p>{tv.message || (tv.busy ? 'Syncing channels and guide listings.' : tv.managed ? 'Check your connection or retry.' : 'Configure your XC IPTV account in Live TV settings.')}</p>
        <div className="ltv-setup-actions" data-ltv-row>
          {tv.managed
            ? <button type="button" className="ltv-btn-primary" disabled={tv.busy} onClick={() => tv.open(false)}>Retry</button>
            : <button type="button" className="ltv-btn-primary" onClick={openSettings}>Live TV settings</button>}
        </div>
      </div>
    </div>
  }

  // Unified Live TV shell: keeps ONE persistent <LiveVideo> instance across preview <-> fullscreen
  // so maximizing a live preview resizes the already-playing stream in 0ms without reconnecting.
  const focusedChannel = details?.channel
  const focusedCell = details?.cell
  const curatedGroups = tv.groups.some(g => g.id.startsWith('pill:'))
  const visibleGroups = curatedGroups && !tv.search ? tv.groups.filter(g => g.id !== 'all') : tv.groups
  const previewAvPlay = !!(stream && tv.mediaActive && hasAvPlay())
  const canRenderStream = !!(stream && tv.mediaActive && (hasAvPlay() || stream.format !== 'ts'))
  const playingChannel = playing ? tv.channels.find(c => c.id === playing.id) : undefined
  const playingLiveCell = playingChannel ? grid.cells(playingChannel).find(c => !c.future && c.start <= grid.currentTime && c.stop > grid.currentTime) : undefined
  const progStart = playingLiveCell?.start
  const progStop = playingLiveCell?.stop
  const progPct = progStart && progStop && progStop > progStart
    ? Math.max(0, Math.min(100, (grid.currentTime - progStart) / (progStop - progStart) * 100)) : 0

  return <div ref={root}
    className={playing ? 'ltv-fullscreen' : 'ltv-epg'}
    tabIndex={playing ? -1 : undefined}
    data-testid={playing ? 'iptv-player' : 'iptv-guide-page'}
    onKeyDownCapture={onKeyDown}
    onKeyUpCapture={e => { if (playing && consumedKey.current === e.key) { consumedKey.current = ''; e.preventDefault(); e.stopPropagation() } }}
    onPointerMove={playing ? revealControls : undefined}
    onClick={playing ? revealControls : undefined}>
    {canRenderStream && stream && (
      <div className={'ltv-live-layer' + (playing ? ' is-fullscreen' : ' is-preview') + (previewAvPlay ? ' is-avplay' : '')}
        style={playing ? undefined : previewFrame}>
        <LiveVideo key={stream.key} playing={stream} fullscreen={!!playing} anchorRef={previewBoxRef} aspect={tv.aspect} bufferSize={bufferSize}
          failed={tv.failed} ready={tv.ready} audioIndex={tv.audioIndex} captionIndex={tv.captionIndex}
          updateTracks={tv.updateTracks} retry={tv.retry} onProblem={setMediaProblemKey} />
      </div>
    )}

    {playing && <>
      {(!hasAvPlay() && playing.format === 'ts') && <div className="ltv-unsupported">
        <h2>MPEG-TS requires HLS or fMP4 on this TV</h2>
        <p>Switch Stream Format to HLS or fMP4 in Live TV settings.</p>
      </div>}

      {tv.miniGuide && <aside className="ltv-mini" aria-label="Mini guide">
        <h2>{tv.activeGroup.label}</h2>
        <div className="ltv-mini-list">
          {tv.channels.slice(0, 120).map(ch => <button key={ch.id} type="button" aria-current={ch.id === playing.id}
            onClick={() => tv.tune(ch.id)}>
            <strong>{ch.name}</strong>
            <span>{ch.now || 'No programme info'}</span>
          </button>)}
        </div>
      </aside>}

      <section className={'ltv-osd' + (controlsVisible ? ' is-visible' : '')} aria-label="Live channel controls">
        <div className="ltv-osd-head">
          {tv.showLogos && playing.logo && <img src={playing.logo} alt="" className="ltv-osd-logo" />}
          <div className="ltv-osd-meta">
            <div className="ltv-osd-title-row">
              <h2>{playing.name}</h2>
            </div>
            <p className="ltv-osd-now">{playing.now || 'Programme information unavailable'}</p>
            {progPct > 0 && <div className="ltv-osd-bar"><div style={{ width: progPct + '%' }} /></div>}
            {playing.next && <p className="ltv-osd-next">Up next: {playing.next}</p>}
          </div>
        </div>
        {(tv.message || tv.retrying) && <p className="ltv-osd-status" role="status">{tv.message || 'Reconnecting…'}</p>}
        <div className="ltv-osd-actions">
          <button type="button" onClick={() => tv.showMiniGuide(true)}>Mini guide</button>
          <button type="button" aria-pressed={playing.favorite} onClick={() => tv.toggleFavorite(playing.id)}>
            <TvIcon name={playing.favorite ? 'heart' : 'heart_outline'} /><span>{playing.favorite ? 'Favourited' : 'Favourite'}</span>
          </button>
          {tv.audioOptions.length > 1 && <button type="button" onClick={() => setTrackMenu('audio')}>Audio · {tv.audioLabel}</button>}
          {tv.captionOptions.length > 0 && <button type="button" onClick={() => setTrackMenu('captions')}>Captions · {tv.captionLabel}</button>}
          <button type="button" onClick={tv.cycleAspect}>Aspect · {tv.aspect.label}</button>
          {tv.message && <button type="button" onClick={tv.retry}>Retry</button>}
          <button type="button" onClick={tv.backToPreview}>Guide</button>
        </div>
      </section>

      {trackMenu && <div className="ltv-modal-shade" onClick={() => setTrackMenu(null)}>
        <section className="ltv-track-modal" role="dialog" aria-modal="true" onClick={e => e.stopPropagation()}>
          <h3>{trackMenu === 'audio' ? 'Audio tracks' : 'Captions'}</h3>
          {(trackMenu === 'audio' ? tv.audioOptions : tv.captionOptions).map(opt => (
            <button key={opt.index} type="button" role="menuitemradio" aria-checked={opt.selected}
              onClick={() => {
                if (trackMenu === 'audio') tv.selectAudio(opt.index)
                else tv.selectCaptions(opt.index)
                setTrackMenu(null)
              }}>{opt.selected ? '✓ ' : ''}{opt.label}</button>
          ))}
          <button type="button" onClick={() => setTrackMenu(null)}>Close</button>
        </section>
      </div>}
    </>}

    <div className={'ltv-epg-shell' + (playing ? ' is-hidden' : '')} aria-hidden={!!playing}>
    <div className="ltv-hero">
      <div ref={previewBoxRef} role="button" tabIndex={playing ? -1 : 0}
        className={'ltv-preview-box' + (previewAvPlay ? ' is-avplay' : '') + (canRenderStream ? ' is-streaming' : '')}
        aria-label={stream ? 'Expand live preview to full screen' : 'Preview ' + (focusedChannel?.name ?? 'channel')}
        onKeyDown={e => {
          if (isOkKey(e)) {
            e.preventDefault()
            e.stopPropagation()
            if (!e.repeat) {
              if (stream) tv.expand()
              else grid.watch()
            }
          }
        }}
        onClick={() => { if (stream) tv.expand(); else grid.watch() }}>
        {!canRenderStream && (
          <div className="ltv-preview-idle">
            {focusedChannel?.logo && tv.showLogos
              ? <img src={focusedChannel.logo} alt="" className="ltv-preview-logo" />
              : <TvIcon name="tv" className="ltv-preview-ic" />}
            <span>{stream ? 'Loading preview…' : 'Press OK to preview'}</span>
          </div>
        )}
      </div>
      <div className="ltv-hero-info">
        <h2 className="ltv-hero-title">{focusedCell?.title || 'Programme guide'}</h2>
        <div className="ltv-hero-meta">
          <span className="ltv-hero-ch">{focusedChannel?.name ?? 'Live TV'}</span>
          {focusedCell?.time && <span className="ltv-hero-time">{focusedCell.time}</span>}
          {focusedCell && !focusedCell.future && !focusedCell.missing && <span className="ltv-live-chip">LIVE</span>}
          {tv.loadingGuide && <span className="ltv-sync-badge">Updating guide…</span>}
        </div>
        <div className="ltv-hero-desc-box">
          <p className="ltv-hero-desc">{focusedCell?.description || 'Select a channel to preview, or select again for full screen. Hold OK for options.'}</p>
        </div>
        {tv.message && <p className="ltv-hero-err" role="status">{tv.message}</p>}
      </div>
    </div>

    <div className="ltv-groups-bar" data-ltv-row role="group" aria-label="Channel groups">
      <div className="ltv-group-pills">
        {visibleGroups.map(group => {
          const items = group.items.length ? group.items : [group]
          const single = items.length === 1
          const isCuratedPill = curatedGroups
          if (isCuratedPill) {
            return <div key={group.id} className={'ltv-capsule' + (single ? ' is-single' : '')}>
              {!single && group.icon && <span aria-hidden="true" className="ltv-capsule-flag">{group.icon}</span>}
              {items.map(item => {
                const active = tv.group === group.id && (!group.items.length || item.id === tv.activeItem?.id)
                return <button key={item.id} type="button" tabIndex={playing ? -1 : undefined}
                  className={'ltv-capsule-btn' + (single ? ' is-single' : '')}
                  aria-pressed={active} disabled={tv.busy || !!playing}
                  onClick={() => {
                    if (active) return
                    tv.selectGroup(group.id)
                    if (group.items.length) tv.setChoice(item.id)
                  }}>
                  {single && group.icon && <span aria-hidden="true" className="ltv-pill-icon">{group.icon}</span>}
                  <span>{item.label}</span>
                </button>
              })}
            </div>
          }
          return <button key={group.id} type="button" className="ltv-pill" tabIndex={playing ? -1 : undefined}
            aria-pressed={tv.group === group.id} disabled={tv.busy || !!playing}
            onClick={() => tv.selectGroup(group.id)}>
            {group.icon && <span aria-hidden="true" className="ltv-pill-icon">{group.icon}</span>}
            <span>{group.label}</span>
          </button>
        })}
      </div>
      <button type="button" className="ltv-tools-btn" tabIndex={playing ? -1 : undefined} disabled={!!playing} aria-label="Guide tools" onClick={() => setToolsOpen(true)}>
        <TvIcon name="settings" />
      </button>
    </div>

    <div className={'ltv-grid-head' + (tv.showNames ? '' : ' is-compact')}>
      <span className="ltv-grid-date">{grid.date}</span>
      <div className="ltv-ruler">
        {grid.labels.slice(0, 6).map((label, idx) => <span key={idx}>{label}</span>)}
        {grid.currentTime >= grid.start && grid.currentTime < grid.start + 3 * 3_600_000 && (
          <i className="ltv-playhead-tri" style={{ left: ((grid.currentTime - grid.start) / (3 * 3_600_000) * 100) + '%' }} />
        )}
      </div>
    </div>

    <div className="ltv-grid-body" role="grid" aria-label="Programme guide">
      {visibleChannels.map((channel, localIdx) => {
        const globalIdx = rowOffset + localIdx
        const cells = grid.cells(channel)
        // Show 3-hour window slices cleanly scaled inside the grid track
        const windowStart = grid.start
        const windowSpan = 3 * 3_600_000
        const windowEnd = windowStart + windowSpan
        const visibleCells = cells.filter(c => c.stop > windowStart && c.start < windowEnd)
        const liveCell = cells.find(c => c.start <= grid.currentTime && c.stop > grid.currentTime) ?? cells[0]

        const bindCell = (cell: typeof liveCell) => {
          const cellKey = `${channel.id}:${cell.start}`
          const openMenu = () => {
            window.clearTimeout(longPress.current)
            held.current = true
            grid.menu(channel.id, cell)
          }
          const begin = () => {
            held.current = false
            window.clearTimeout(longPress.current)
            longPress.current = window.setTimeout(openMenu, 600)
          }
          const cancel = () => {
            window.clearTimeout(longPress.current)
          }
          return {
            onFocus: () => {
              ensureIndexVisible(globalIdx)
              grid.focus(channel.id, cell)
            },
            onPointerDown: begin,
            onPointerUp: cancel,
            onPointerCancel: () => { cancel(); okKeyTarget.current = null },
            onBlur: () => { cancel(); if (okKeyTarget.current === cellKey) okKeyTarget.current = null },
            onContextMenu: (e: React.MouseEvent) => { e.preventDefault(); openMenu() },
            onKeyDown: (e: React.KeyboardEvent) => {
              if (isOkKey(e)) {
                e.preventDefault()
                if (!e.repeat) {
                  okKeyTarget.current = cellKey
                  begin()
                }
              }
            },
            onKeyUp: (e: React.KeyboardEvent) => {
              if (isOkKey(e)) {
                e.preventDefault()
                cancel()
                const armed = okKeyTarget.current === cellKey
                okKeyTarget.current = null
                // Ignore stray Enter keyup from the navbar "Live TV" button or modals when focus lands here
                if (armed) {
                  lastKeyOkAt.current = Date.now()
                  if (!held.current) grid.select(channel.id, cell)
                }
              }
            },
            onClick: (e: React.MouseEvent) => {
              if (Date.now() - lastKeyOkAt.current < 300 || e.detail === 0) return
              if (!held.current) grid.select(channel.id, cell)
            }
          }
        }

        return <div key={channel.id} className={'ltv-epg-row' + (tv.showNames ? '' : ' is-compact')}
          data-ltv-row data-channel-id={channel.id}>
          <div className="ltv-ch-cell">
            <ChannelBadge channel={channel} showLogos={tv.showLogos} showNames={tv.showNames} playing={stream?.id === channel.id} />
          </div>
          <div className="ltv-prog-track">
            {visibleCells.map(cell => {
              const s = Math.max(windowStart, cell.start)
              const e = Math.min(windowEnd, cell.stop)
              if (e <= s) return null
              const leftPct = (s - windowStart) / windowSpan * 100
              const widthPct = (e - s) / windowSpan * 100
              const isCurrent = cell === liveCell && !cell.future
              const isPast = !cell.missing && cell.stop <= grid.currentTime
              const isLive = !cell.missing && cell.start <= grid.currentTime && grid.currentTime < cell.stop
              const elapsedFrac = isPast ? 1
                : isLive ? Math.max(0, Math.min(1, (grid.currentTime - s) / (e - s)))
                : 0
              const baseBg = cell.missing
                ? '#131418'
                : tv.showColours
                  ? (blendHex('#101116', channel.brand, 0.28, 0.96) ?? '#1a1b20')
                  : '#1a1b20'
              const elapsedBg = elapsedFrac > 0
                ? (tv.showColours
                    ? (blendHex('#1c1e26', channel.brand, 0.46, 0.98) ?? 'rgba(255, 255, 255, 0.12)')
                    : 'rgba(255, 255, 255, 0.12)')
                : undefined
              // Button padding-box is 10px narrower than the slot (4px gap + 6px borders) and starts 3px right of slot left:
              // elapsedWidth = elapsedFrac * (paddingBoxWidth + 10px) - 3px aligns the elapsed edge to the exact `now` pixel.
              const elapsedWidth = isPast
                ? '100%'
                : `calc(${(elapsedFrac * 100).toFixed(4)}% + ${(elapsedFrac * 10 - 3).toFixed(2)}px)`
              return <div key={cell.start} className="ltv-prog-slot"
                style={{ left: leftPct.toFixed(4) + '%', width: widthPct.toFixed(4) + '%' }}>
                <button type="button" tabIndex={playing ? -1 : undefined} disabled={!!playing}
                  className={'ltv-prog-cell' + (isCurrent ? ' is-now' : '') + (cell.missing ? ' is-missing' : '')}
                  data-start={cell.start} data-stop={cell.stop}
                  style={{ backgroundColor: baseBg }}
                  {...bindCell(cell)}>
                  {elapsedFrac > 0 && <i className="ltv-prog-elapsed" aria-hidden="true"
                    style={{ width: elapsedWidth, backgroundColor: elapsedBg }} />}
                  {widthPct >= 3 && <span>{cell.title}</span>}
                </button>
              </div>
            })}
          </div>
        </div>
      })}
      {!tv.channels.length && <p className="ltv-empty">No channels match this filter.</p>}
    </div>

    {!playing && toolsOpen && <div className="ltv-modal-shade" onClick={() => setToolsOpen(false)}>
      <section className="ltv-tools-modal" role="dialog" aria-modal="true" aria-label="Guide tools" onClick={e => e.stopPropagation()}>
        <h3>Guide tools</h3>
        <input className="ltv-tools-search" type="search" placeholder="Search channels…" value={tv.search}
          onChange={e => tv.setSearch(e.currentTarget.value)} />
        <div className="ltv-tools-grid">
          <button type="button" disabled={!grid.canPrevious} onClick={() => { grid.shift(-1); setToolsOpen(false) }}>‹ −3 hours</button>
          <button type="button" onClick={() => { grid.now(); setToolsOpen(false) }}>Jump to Now</button>
          <button type="button" disabled={!grid.canNext} onClick={() => { grid.shift(1); setToolsOpen(false) }}>+3 hours ›</button>
          {stream && <button type="button" onClick={() => { setToolsOpen(false); tv.expand() }}>Full screen</button>}
          {stream && <button type="button" onClick={() => { setToolsOpen(false); tv.guide() }}>Stop preview</button>}
          <button type="button" disabled={tv.busy} onClick={() => { setToolsOpen(false); tv.refresh() }}>Sync Playlist &amp; EPG</button>
          <button type="button" onClick={() => { setToolsOpen(false); openSettings() }}>Live TV settings</button>
          <button type="button" onClick={() => setToolsOpen(false)}>Close</button>
        </div>
      </section>
    </div>}

    {!playing && grid.actions && details && <div className="ltv-modal-shade" onClick={grid.dismiss}>
      <section className="ltv-dialog" role="dialog" aria-modal="true" aria-label="Programme options" onClick={e => e.stopPropagation()}>
        <span className="ltv-dialog-meta">{details.channel.name} · {details.cell.time}</span>
        <h3>{details.cell.title}</h3>
        {details.cell.description && <p>{details.cell.description}</p>}
        <div className="ltv-dialog-actions">
          <button type="button" onClick={grid.watch}>Watch live preview</button>
          <button type="button" onClick={grid.watchFull}>Full screen</button>
          <button type="button" onClick={() => { tv.toggleFavorite(details.channel.id); grid.dismiss() }}>
            {details.channel.favorite ? 'Remove favourite' : 'Add favourite'}
          </button>
          <button type="button" onClick={() => { tv.refresh(); grid.dismiss() }}>Refresh guide</button>
          <button type="button" onClick={grid.dismiss}>Cancel</button>
        </div>
      </section>
    </div>}
    </div>
  </div>
}
