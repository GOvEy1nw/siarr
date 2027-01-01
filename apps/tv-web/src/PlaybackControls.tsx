import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Stream, Title } from '@siarr/playback'
import type { Card } from '@siarr/playback/src/library'
import type { useProbe } from '@siarr/playback/src/useProbe'
import { clock, finishTime, hideAfterMs, videoScales, scaleLabels, playbackSpeeds, subtitleDelaySteps, subtitleDelayLabel } from '@siarr/playback/src/controls'
import { isBackKey, isFastForward, isOkKey, isRewind } from './tvPlatform'
import { SiarrWordmark, TvIcon } from './TvIcons'

export type TvMediaState = {
  paused: boolean
  ready: boolean
  buffering: boolean
  time: number
  duration: number
  buffered: number
}

export type TvMediaController = {
  engineLabel: string
  play(): Promise<void>
  pause(): void
  seek(seconds: number): void
  getCurrentTime(): number
  getDuration(): number
  isPaused(): boolean
  isReady(): boolean
  getBuffered(): number
  getVideoDimensions(): { width: number; height: number } | undefined
  getDroppedFrames(): number | undefined
}

type Props = Pick<ReturnType<typeof useProbe>, 'finish' | 'episode' | 'selectTrack' | 'busy' | 'message'> & {
  stream: Stream
  controller: TvMediaController
  mediaState: TvMediaState
  children: React.ReactNode
  subtitleError: boolean
  onVisibilityChange?: (visible: boolean) => void
}

function HudClock() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 15_000)
    return () => window.clearInterval(t)
  }, [])
  return <time className="vod-hud-clock">{now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time>
}

function AuthenticatedImage({ uri, headers, tile, cachedUrl }: {
  uri?: string; headers: Stream['nativeSource']['headers']
  tile?: NonNullable<ReturnType<Props['episode']['previewAt']>>
  cachedUrl?: string
}) {
  const [source, setSource] = useState<{ uri: string; url: string }>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!uri || cachedUrl || typeof AbortController === 'undefined') return
    let active = true
    let objectUrl: string | undefined
    const controller = new AbortController()
    setFailed(false)
    const timeout = window.setTimeout(() => controller.abort(), 8000)
    const delay = window.setTimeout(() => {
      void fetch(uri, { headers, signal: controller.signal, redirect: 'error', credentials: 'omit' })
        .then(response => {
          if (!response.ok) throw new Error('Image unavailable')
          return response.blob()
        }).then(blob => {
          if (!active) return
          objectUrl = URL.createObjectURL(blob)
          setSource({ uri, url: objectUrl })
        }).catch(() => { if (active) setFailed(true) })
    }, 120)
    return () => {
      active = false
      window.clearTimeout(delay)
      window.clearTimeout(timeout)
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [uri, headers, cachedUrl])
  const resolved = cachedUrl ?? (source && source.uri === uri ? source.url : undefined)
  if (!resolved || (!cachedUrl && failed)) return null
  const image = <img src={resolved} alt="" onError={() => { if (!cachedUrl) setFailed(true) }} style={tile ? {
    width: tile.columns * 100 + '%', height: tile.rows * 100 + '%',
    left: -tile.column * 100 + '%', top: -tile.row * 100 + '%'
  } : undefined} />
  return tile ? <span className="vod-preview-frame" style={{ paddingBottom: tile.height / tile.width * 100 + '%' }}>
    {image}</span> : image
}

// Smooth requestAnimationFrame countdown pill matching Android TV TimedPrompt.
function TimedPrompt({
  action, paused, buffering, speed, busy, visible, onActivate
}: {
  action: NonNullable<Props['episode']['action']>
  paused: boolean
  buffering: boolean
  speed: number
  busy: boolean
  visible: boolean
  onActivate: () => void
}) {
  const fillRef = useRef<HTMLDivElement>(null)
  const anchorRef = useRef({ remaining: action.remainingExact, at: performance.now(), key: action.key })

  useEffect(() => {
    anchorRef.current = { remaining: action.remainingExact, at: performance.now(), key: action.key }
  }, [action.key, action.remainingExact])

  useEffect(() => {
    let raf = 0
    const total = Math.max(0.5, action.total)
    const tick = () => {
      const node = fillRef.current
      if (node) {
        const now = performance.now()
        const rate = paused || buffering ? 0 : action.tracksMediaTime ? speed : 1
        const elapsedSec = (now - anchorRef.current.at) / 1000
        const currentRemaining = Math.max(0, anchorRef.current.remaining - elapsedSec * rate)
        const progress = Math.max(0, Math.min(1, (total - currentRemaining) / total))
        node.style.transform = `scaleX(${progress})`
      }
      if (!paused && !buffering) raf = window.requestAnimationFrame(tick)
    }
    tick()
    return () => window.cancelAnimationFrame(raf)
  }, [action.key, action.total, action.tracksMediaTime, paused, buffering, speed])

  return <div className={'vod-timed-prompt' + (visible ? ' is-raised' : '')}>
    <button type="button" className={'vod-skip-pill' + (action.automatic ? ' is-auto' : '')}
      disabled={busy} onClick={onActivate}>
      <div className="vod-skip-fill" ref={fillRef} />
      <span className="vod-skip-label">{action.compactLabel}</span>
    </button>
  </div>
}

function multiplier(repeats: number, seconds: number) {
  const n = Math.floor(repeats / 3)
  if (seconds < 1800) return n < 30 ? 1 : 2
  if (seconds < 5400) return n < 13 ? 1 : n < 50 ? 2 : n < 75 ? 3 : 4
  if (seconds < 9000) return n < 20 ? 1 : n < 40 ? 2 : n < 60 ? 4 : 6
  return n < 20 ? 1 : n < 40 ? 3 : n < 60 ? 6 : 10
}

type MenuKind =
  | 'Audio' | 'Subtitles' | 'Subtitle delay' | 'Chapters' | 'Queue'
  | 'Playback settings' | 'Video scale' | 'Playback speed' | 'Playback information' | null

export default function PlaybackControls({
  controller, mediaState, stream, episode, busy, finish, selectTrack, message, subtitleError, onVisibilityChange, children
}: Props) {
  const root = useRef<HTMLElement>(null)
  const playBtn = useRef<HTMLButtonElement>(null)
  const seek = useRef<HTMLInputElement>(null)
  const opener = useRef<HTMLButtonElement | null>(null)
  const [menu, setMenu] = useState<MenuKind>(null)
  const delayReturn = useRef<'Subtitles' | 'Playback settings' | null>(null)
  const delayAvailable = episode.subtitleDelay !== undefined && !subtitleError
  const settingsReturn = useRef<'Video scale' | 'Playback speed' | 'Playback information' | 'Subtitle delay'>('Video scale')
  const playbackMenu = menu === 'Playback settings' || menu === 'Video scale' || menu === 'Playback speed' || menu === 'Playback information'
  const [information, setInformation] = useState<{ label: string; value: string }[]>([])
  const [chapterRange, setChapterRange] = useState([0, 0])
  const [queueItems, setQueueItems] = useState<{ item: Title; image: string }[]>([])
  const [queueLoading, setQueueLoading] = useState(false)
  const [previewTime, setPreviewTime] = useState<number>()
  const previewTimer = useRef<number>(0)
  const [awake, setAwake] = useState(true)
  const [skip, setSkip] = useState(0)
  const [showBufferLogo, setShowBufferLogo] = useState(false)
  const [logoFailed, setLogoFailed] = useState('')
  const trickplayBlobs = useRef(new Map<string, string>())
  const [, bumpTrickplay] = useState(0)
  const hideTimer = useRef<number>(0)
  const skipTimer = useRef<number>(0)
  const repeats = useRef(0)
  const resuming = useRef(false)

  const { action } = episode
  const item: Partial<Card> = stream.item
  const settings = episode.playerSettings
  const timeoutMs = settings.controllerTimeoutMs || hideAfterMs
  const { paused, ready, buffering, time, duration, buffered } = mediaState
  const preview = previewTime == null ? undefined : episode.previewAt(previewTime)
  const currentChapter = episode.chapterAt(time)
  const visible = awake || paused || busy || !!menu
  const remaining = Math.max(0, duration - time)
  const navigationDisabled = busy || !!menu || !ready
  const previousLabel = episode.canGoPrevious(controller.getCurrentTime()) ? 'Previous episode' : 'Restart'
  const percent = (value: number) => duration > 0 ? Math.min(value / duration, 1) * 100 + '%' : '0%'

  useEffect(() => { onVisibilityChange?.(visible && menu !== 'Subtitle delay') }, [visible, menu, onVisibilityChange])

  // Debounce buffering logo by 250ms so brief frame starts don't flash.
  useEffect(() => {
    if (!buffering && !busy) { setShowBufferLogo(false); return }
    const t = window.setTimeout(() => setShowBufferLogo(true), 250)
    return () => window.clearTimeout(t)
  }, [buffering, busy])

  useEffect(() => {
    if (menu === 'Subtitle delay' && !delayAvailable) setMenu(delayReturn.current ?? 'Subtitles')
  }, [menu, delayAvailable])

  // Prefetch trickplay tile sheets into session blob URLs shortly after playback starts so scrubbing is instant.
  // ponytail: cap TV-Web trickplay blob cache at 128 sheets (~8-15 MB) -> evict oldest if stream exceeds ~10h.
  useEffect(() => {
    const urls = episode.trickplayUrls
    const headers = stream.nativeSource.headers
    const cache = trickplayBlobs.current
    const revokeAll = () => {
      for (const blobUrl of cache.values()) URL.revokeObjectURL(blobUrl)
      cache.clear()
    }
    revokeAll()
    if (!urls.length || typeof AbortController === 'undefined') return revokeAll
    const controller = new AbortController()
    const startTimer = window.setTimeout(() => {
      let nextIndex = 0
      const cap = Math.min(urls.length, 128)
      const worker = async () => {
        while (!controller.signal.aborted && nextIndex < cap) {
          const uri = urls[nextIndex++]
          if (!uri || cache.has(uri)) continue
          try {
            const response = await fetch(uri, { headers, signal: controller.signal, redirect: 'error', credentials: 'omit' })
            if (!response.ok || controller.signal.aborted) continue
            const blob = await response.blob()
            if (controller.signal.aborted) continue
            const objUrl = URL.createObjectURL(blob)
            cache.set(uri, objUrl)
            bumpTrickplay(n => n + 1)
          } catch {
            if (controller.signal.aborted) return
          }
        }
      }
      void Promise.all([worker(), worker()])
    }, 1500)
    return () => {
      window.clearTimeout(startTimer)
      controller.abort()
      revokeAll()
    }
  }, [episode.trickplayUrls, stream.nativeSource.headers])

  useEffect(() => {
    if (menu !== 'Queue') return
    const abort = new AbortController()
    setQueueLoading(true)
    void episode.loadQueue(abort.signal).then(list => {
      if (!abort.signal.aborted) { setQueueItems(list); setQueueLoading(false) }
    }).catch(() => {
      if (!abort.signal.aborted) { setQueueItems([]); setQueueLoading(false) }
    })
    return () => abort.abort()
  }, [menu, episode.loadQueue])

  function wake() {
    setAwake(true)
    setSkip(0)
    window.clearTimeout(hideTimer.current)
    hideTimer.current = window.setTimeout(() => setAwake(false), timeoutMs)
  }

  function wakeFromPointer(event: React.PointerEvent) {
    if (visible || !(event.target as Element).closest('.vod-timed-prompt')) wake()
  }

  useEffect(() => {
    wake()
    return () => window.clearTimeout(hideTimer.current)
  }, [paused, menu, busy, timeoutMs])

  useEffect(() => () => {
    window.clearTimeout(skipTimer.current)
    window.clearTimeout(previewTimer.current)
  }, [])

  function visibleChapters(row: HTMLElement) {
    const first = row.children[0] as HTMLElement | undefined
    const second = row.children[1] as HTMLElement | undefined
    if (!first) return
    const step = second ? second.offsetLeft - first.offsetLeft : first.offsetWidth
    if (step <= 0) return
    const start = Math.floor(row.scrollLeft / step)
    const end = Math.ceil((row.scrollLeft + row.clientWidth) / step)
    setChapterRange(old => old[0] === start && old[1] === end ? old : [start, end])
  }

  useLayoutEffect(() => {
    if (menu !== 'Chapters') return
    const row = root.current?.querySelector<HTMLElement>('.vod-chapter-row')
    if (!row) return
    const measure = () => visibleChapters(row)
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [menu])

  useLayoutEffect(() => {
    const panel = root.current
    if (!panel) return
    if (menu) {
      const selected = menu === 'Subtitle delay' ? panel.querySelector<HTMLButtonElement>('[data-delay-step="0"]')
        : menu === 'Playback settings' ? panel.querySelector<HTMLButtonElement>('[data-setting-menu="' + settingsReturn.current + '"]')
        : menu === 'Playback information' ? panel.querySelector<HTMLElement>('[data-info-row]')
        : panel.querySelector<HTMLButtonElement>('[aria-checked="true"]')
      const first = selected ?? panel.querySelector<HTMLButtonElement>('.vod-menu button:enabled')
      first?.focus()
      first?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    } else if (opener.current && !opener.current.disabled) {
      opener.current.focus()
    } else if (action && !busy) {
      panel.querySelector<HTMLButtonElement>('.vod-skip-pill')?.focus()
    } else if (visible) {
      playBtn.current?.focus()
    } else {
      panel.focus()
    }
    if (!menu) opener.current = null
  }, [menu, action?.key, visible, busy])

  function toggle() {
    if (controller.isPaused()) {
      if (resuming.current) return
      resuming.current = true
      void controller.play().then(() => {
        if (!controller.isPaused() && controller.isReady() && settings.resumeBack > 0) {
          controller.seek(Math.max(0, controller.getCurrentTime() - settings.resumeBack))
        }
        resuming.current = false
      }, () => { resuming.current = false; wake() })
    } else {
      controller.pause()
    }
  }

  function closeMenu() {
    if (menu === 'Subtitle delay') { setMenu(delayReturn.current ?? 'Subtitles'); return }
    setMenu(menu === 'Video scale' || menu === 'Playback speed' || menu === 'Playback information' ? 'Playback settings' : null)
  }

  function openPlaybackMenu(name: 'Video scale' | 'Playback speed' | 'Playback information' | 'Subtitle delay') {
    if (name === 'Playback information') {
      const rows = stream.playbackInfo.map(({ label, value }) => ({ label, value }))
      rows.push({ label: 'Engine', value: controller.engineLabel })
      rows.push({ label: 'Video scale', value: scaleLabels[episode.scale] })
      const dims = controller.getVideoDimensions()
      if (dims) rows.push({ label: 'Video dimensions', value: dims.width + ' × ' + dims.height })
      const dropped = controller.getDroppedFrames()
      if (dropped !== undefined) rows.push({ label: 'Dropped frames', value: String(dropped) })
      setInformation(rows)
    }
    if (name === 'Subtitle delay') delayReturn.current = 'Playback settings'
    settingsReturn.current = name
    setMenu(name)
  }

  function moveInformation(step: number) {
    const items = Array.from(root.current!.querySelectorAll<HTMLElement>('.vod-information [data-info-row], .vod-information button:enabled'))
    const index = items.findIndex(item => item === document.activeElement)
    const next = items[(index + step + items.length) % items.length]
    next?.focus()
    next?.scrollIntoView({ block: 'nearest' })
  }

  function seekTo(target: number) {
    if (!controller.isReady()) return
    const pos = Math.max(0, duration > 0 ? Math.min(target, duration) : target)
    if (!visible) {
      const delta = pos - controller.getCurrentTime()
      setSkip(previous => Math.round(previous + delta))
      window.clearTimeout(skipTimer.current)
      skipTimer.current = window.setTimeout(() => setSkip(0), 1500)
    }
    controller.seek(pos)
    showPreview(pos)
  }

  function showPreview(position: number) {
    setPreviewTime(position)
    window.clearTimeout(previewTimer.current)
    previewTimer.current = window.setTimeout(() => setPreviewTime(undefined), visible ? 1800 : 1500)
  }

  function jump(forward: boolean, repeat = 0) {
    if (!duration) return
    seekTo(controller.getCurrentTime() + (forward ? settings.forward : -settings.back) * multiplier(repeat, duration))
  }

  function move(selector: string, step: number, wrap = false) {
    const buttons = Array.from(root.current!.querySelectorAll<HTMLButtonElement>(selector + ' button:enabled'))
    const i = buttons.findIndex(button => button === document.activeElement)
    const next = i + step
    buttons[wrap ? (next + buttons.length) % buttons.length : next]?.focus()
  }

  function navigateEpisode(next: boolean) {
    if (busy || menu || resuming.current || !controller.isReady()) return
    if (next) {
      if (episode.hasNext) episode.playNext()
    } else episode.previousOrRestart(controller.getCurrentTime(), seekTo)
  }

  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (event.altKey || event.metaKey || event.ctrlKey || event.defaultPrevented) return
      if (!['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'NumLock', 'ScrollLock'].includes(event.key)) episode.interact()
      const { key, keyCode } = event
      const focused = document.activeElement
      const back = isBackKey(event)
      const left = key === 'ArrowLeft' || keyCode === 37
      const right = key === 'ArrowRight' || keyCode === 39
      const up = key === 'ArrowUp' || keyCode === 38
      const down = key === 'ArrowDown' || keyCode === 40
      const ok = isOkKey(event)
      const nextEpisode = key === 'MediaTrackNext' || keyCode === 10233
      const previousEpisode = key === 'MediaTrackPrevious' || keyCode === 10232

      if (nextEpisode || previousEpisode) {
        event.preventDefault()
        if (!event.repeat) navigateEpisode(nextEpisode)
        return
      }
      if (back) {
        event.preventDefault()
        if (event.repeat) return
        if (menu) closeMenu()
        else if (action) episode.dismiss()
        else if (visible && !paused) setAwake(false)
        else if (!busy) void finish()
        return
      }
      if (key === 'MediaStop' || keyCode === 413) {
        event.preventDefault()
        if (!busy) void finish()
        return
      }
      const playOnly = key === 'MediaPlay' || keyCode === 415
      const pauseOnly = key === 'MediaPause' || keyCode === 19
      if (key === ' ' || key === 'MediaPlayPause' || keyCode === 10252 || playOnly || pauseOnly) {
        event.preventDefault()
        if (!event.repeat && !(controller.isPaused() ? pauseOnly : playOnly)) toggle()
        return
      }
      if (menu && key === 'Tab') {
        event.preventDefault()
        if (menu === 'Playback information') moveInformation(event.shiftKey ? -1 : 1)
        else move('.vod-menu', event.shiftKey ? -1 : 1, true)
        return
      }
      if (key === 'ClosedCaptionToggle' || key === 'Caption' || keyCode === 10221 || key === 'AudioTrack') {
        event.preventDefault()
        const name = key === 'AudioTrack' ? 'Audio' : 'Subtitles'
        if (!menu && !busy && (name === 'Audio' ? stream.audioTracks.length : stream.subtitleOptions.length)) setMenu(name)
        return
      }
      const forward = isFastForward(event)
      const rewind = isRewind(event)
      if (!left && !right && !up && !down && !ok && !forward && !rewind) return
      event.preventDefault()
      if (visible) wake()

      if (ok) {
        if (event.repeat) return
        if (focused instanceof HTMLButtonElement && root.current!.contains(focused)) focused.click()
        else if (!menu) {
          if (!visible && !settings.oneClickPause) wake()
          else toggle()
        }
      } else if (menu) {
        if (menu === 'Subtitle delay') {
          if (left || right) move('.vod-delay-buttons', left ? -1 : 1)
          else if (up || down) {
            const target = root.current!.querySelector<HTMLButtonElement>(down ? '[data-delay-back]' : '[data-delay-step="0"]')
            target?.focus()
            target?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
          }
        } else if (menu === 'Chapters' || menu === 'Queue') {
          const rowSel = menu === 'Chapters' ? '.vod-chapter-row' : '.vod-queue-row'
          if (left || right) move(rowSel, left ? -1 : 1)
          else if (up || down) move('.vod-menu', up ? -1 : 1, true)
        } else if (menu === 'Playback information' && (up || down)) moveInformation(up ? -1 : 1)
        else if (up || down) move('.vod-menu', up ? -1 : 1, true)
        else if (left || right) closeMenu()
      } else if (forward || rewind) {
        jump(forward)
      } else if (focused?.closest('.vod-timed-prompt')) {
        if (up || down || left || right) {
          if (visible) playBtn.current?.focus()
          else wake()
        }
      } else if ((left || right) && (!visible || focused === seek.current)) {
        repeats.current = event.repeat ? repeats.current + 1 : 0
        const count = repeats.current
        if (visible || count === 0 || count >= 8) jump(right, visible ? count : Math.max(0, count - 8))
      } else if (!visible) wake()
      else if (up && focused === seek.current) root.current!.querySelector<HTMLButtonElement>('.vod-skip-pill')?.focus()
      else if (up && duration > 0) seek.current?.focus()
      else if (down) playBtn.current?.focus()
      else if (left || right) move('.vod-buttons', left ? -1 : 1)
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  })

  return <main ref={root} tabIndex={-1} className={'vod-player' + (visible && menu !== 'Subtitle delay' ? ' visible' : '')}
    onPointerMove={wakeFromPointer} onPointerDown={event => { episode.interact(); wakeFromPointer(event) }} onClick={event => {
      if ((event.target as HTMLElement).tagName === 'VIDEO') {
        if (!visible && !settings.oneClickPause) wake()
        else toggle()
      }
    }}>
    {children}

    {showBufferLogo && <div className="vod-buffering" aria-live="polite">
      <SiarrWordmark animate width={180} className="vod-buffer-logo" />
    </div>}

    {settings.showDebugInfo && <aside className="vod-debug-hud" aria-label="Playback diagnostics">
      <div><strong>{controller.engineLabel}</strong> · {stream.route}</div>
      {stream.transcodeInfo && <div>{stream.transcodeInfo.reasons || 'Direct'}</div>}
      <div>Pos {clock(time)} / {clock(duration)} · Speed {episode.speed}× · Scale {scaleLabels[episode.scale]}</div>
    </aside>}

    <div className="vod-top-bar" aria-hidden={!visible || !!menu}>
      <div className="vod-top-logo-wrap">
        {item.logo && logoFailed !== item.logo && (
          <img className="vod-top-logo" src={item.logo} alt="" decoding="async"
            onError={() => setLogoFailed(item.logo!)} />
        )}
      </div>
      {settings.showClock && <HudClock />}
    </div>

    <div className="vod-controls" aria-hidden={!visible || !!menu}>
      <div className="vod-heading">
        <h1 className="vod-title">{item.title || stream.item.name}</h1>
        {(() => {
          const epHeading = item.episodeHeading && item.episodeHeading !== (item.title || stream.item.name)
            ? item.episodeHeading : ''
          const subLine = [epHeading, stream.versionLabel].filter(Boolean).join(' · ')
          const endsLabel = duration > 0 ? 'Ends at ' + finishTime(remaining / (episode.speed > 0 ? episode.speed : 1)) : ''
          if (!subLine && !endsLabel) return null
          return <div className="vod-meta-row">
            <span className="vod-subtitle">{subLine}</span>
            {endsLabel && <span className="vod-ends-at">{endsLabel}</span>}
          </div>
        })()}
      </div>
      <div className="vod-timeline">
        <div className="vod-rail">
          <div style={{ width: percent(buffered) }} />
          <div style={{ width: percent(time) }} />
        </div>
        <input ref={seek} aria-label="Seek" type="range" min={0} max={duration} step="any" disabled={!duration || !visible || !!menu}
          value={Math.min(time, duration)} aria-valuetext={clock(time)} onChange={e => seekTo(e.currentTarget.valueAsNumber)}
          onPointerMove={event => {
            if (!duration) return
            const rect = event.currentTarget.getBoundingClientRect()
            showPreview(Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) * duration)
          }} onPointerLeave={() => setPreviewTime(undefined)} />
      </div>
      <div className="vod-time">
        <span>{clock(time)}</span>
        {duration > 0 && <span>{clock(remaining)}</span>}
      </div>
      <div className="vod-buttons">
        <div className="vod-left-options">
          {!!episode.chapters.length && <button type="button" disabled={busy || !visible || !!menu} aria-label="Chapters"
            aria-haspopup="menu" aria-expanded={menu === 'Chapters'} onClick={e => {
              opener.current = e.currentTarget; setMenu('Chapters')
            }}><TvIcon name="chapters" /></button>}
        </div>
        <div className="vod-transport">
          <button type="button" className="vod-episode" disabled={navigationDisabled || !visible} aria-label={previousLabel}
            onClick={() => navigateEpisode(false)}><TvIcon name="prev" /></button>
          <button type="button" disabled={!duration || !visible || !!menu} aria-label={'Rewind ' + settings.back + ' seconds'}
            onClick={() => jump(false)}><TvIcon name="rewind" /></button>
          <button ref={playBtn} type="button" className="vod-play" disabled={!visible || !!menu}
            aria-label={paused ? 'Play' : 'Pause'} onClick={toggle}>
            <TvIcon name={paused ? 'play' : 'pause'} />
          </button>
          <button type="button" disabled={!duration || !visible || !!menu} aria-label={'Forward ' + settings.forward + ' seconds'}
            onClick={() => jump(true)}><TvIcon name="forward" /></button>
          <button type="button" className="vod-episode" disabled={navigationDisabled || !episode.hasNext || !visible} aria-label="Next episode"
            onClick={() => navigateEpisode(true)}><TvIcon name="next" /></button>
        </div>
        <div className="vod-options">
          <button type="button" aria-label="Subtitles" aria-haspopup="menu" aria-expanded={menu === 'Subtitles'}
            disabled={busy || !stream.subtitleOptions.length || !visible || !!menu}
            onClick={e => { opener.current = e.currentTarget; setMenu('Subtitles') }}>
            <TvIcon name="captions" /></button>
          <button type="button" aria-label="Audio" aria-haspopup="menu" aria-expanded={menu === 'Audio'}
            disabled={busy || !stream.audioTracks.length || !visible || !!menu}
            onClick={e => { opener.current = e.currentTarget; setMenu('Audio') }}>
            <TvIcon name="volume" /></button>
          <button type="button" disabled={busy || !visible || !!menu} aria-label="Playback settings"
            aria-haspopup="menu" aria-expanded={playbackMenu}
            onClick={e => { opener.current = e.currentTarget; setMenu('Playback settings') }}>
            <TvIcon name="settings" /></button>
          {episode.canOpenQueue && <button type="button" disabled={busy || !visible || !!menu} aria-label="Episode queue"
            aria-haspopup="menu" aria-expanded={menu === 'Queue'} onClick={e => { opener.current = e.currentTarget; setMenu('Queue') }}>
            <TvIcon name="queue" /></button>}
        </div>
      </div>
    </div>

    {previewTime != null && !menu && (visible || settings.seekMode === 'trickplay') &&
      <div className={'vod-preview' + (!visible ? ' vod-preview-compact' : '')}
        style={{ left: !visible ? '50%' : Math.max(12, Math.min(88, duration ? previewTime / duration * 100 : 50)) + '%' }}>
        {preview && preview.width > 0 && preview.height > 0 &&
          <AuthenticatedImage uri={preview.uri} headers={stream.nativeSource.headers} tile={preview}
            cachedUrl={trickplayBlobs.current.get(preview.uri)} />}
        <span className="vod-preview-time">{clock(previewTime)}{!visible && skip !== 0 && ' · ' + (skip > 0 ? '+' : '−') + clock(Math.abs(skip))}</span>
        {!visible && <div className="vod-preview-progress"><div style={{ width: percent(previewTime) }} /></div>}
      </div>}

    {!visible && skip !== 0 && settings.seekMode !== 'trickplay' && <div className="vod-skip">
      <span className="vod-skip-badge">
        <TvIcon name="skip_circle" className={'vod-skip-spin' + (skip < 0 ? ' is-rev' : '')} />
        <span>{skip > 0 ? '+' : '−'}{clock(Math.abs(skip))}{previewTime != null ? ' · ' + clock(previewTime) : ''}</span>
      </span>
      {settings.seekMode === 'minimal' && <div className="vod-skip-bar"><div style={{ width: percent(previewTime ?? time) }} /></div>}
    </div>}

    {action && !menu && <TimedPrompt
      key={action.key}
      action={action}
      paused={paused}
      buffering={buffering}
      speed={episode.speed}
      busy={busy}
      visible={visible}
      onActivate={() => episode.activate(seconds => controller.seek(seconds))}
    />}

    {menu && <div className="vod-backdrop" onClick={() => menu === 'Playback information' || menu === 'Subtitle delay' ? closeMenu() : setMenu(null)}>
      <div className={'vod-menu'
        + (menu === 'Chapters' || menu === 'Queue' ? ' vod-chapters' : '')
        + (playbackMenu ? ' vod-playback-settings' : '')
        + (menu === 'Playback information' ? ' vod-information' : '')
        + (menu === 'Subtitle delay' ? ' vod-subtitle-delay' : '')}
        role={menu === 'Playback information' || menu === 'Subtitle delay' ? 'dialog' : 'menu'}
        aria-modal={menu === 'Playback information' || menu === 'Subtitle delay' ? true : undefined}
        aria-label={menu} onClick={event => event.stopPropagation()}>
        <h2>{menu}</h2>
        {menu === 'Subtitle delay' ? <>
          <p className="vod-delay-value" role="status" aria-live="polite">{subtitleDelayLabel(episode.subtitleDelay ?? 0)}</p>
          <div className="vod-delay-buttons" role="group" aria-label="Adjust subtitle delay">
            {subtitleDelaySteps.map(step => <button key={step} type="button" data-delay-step={step} disabled={busy || !delayAvailable}
              aria-label={step === 0 ? 'Reset subtitle delay' : subtitleDelayLabel(step)}
              onClick={() => { if (delayAvailable && !busy) episode.adjustSubtitleDelay(step) }}>
              {step === 0 ? 'Reset' : subtitleDelayLabel(step)}</button>)}
          </div>
          <p className="vod-delay-hint">Positive delay shows subtitles later.</p>
          <button type="button" data-delay-back onClick={closeMenu}>Back</button>
        </> : menu === 'Playback settings' ? <>
          {(['Video scale', 'Playback speed', ...(delayAvailable ? ['Subtitle delay' as const] : []), 'Playback information'] as const).map(name =>
            <button key={name} type="button" role="menuitem" data-setting-menu={name} aria-label={name}
              onClick={() => openPlaybackMenu(name)}>
              <span>{name}</span>
              {name !== 'Playback information' && <span className="vod-setting-value">
                {name === 'Video scale' ? scaleLabels[episode.scale]
                  : name === 'Playback speed' ? episode.speed + '×'
                  : subtitleDelayLabel(episode.subtitleDelay ?? 0)}
              </span>}
            </button>)}
          <button type="button" role="menuitem" onClick={() => void finish()}>Stop and return</button>
          <button type="button" role="menuitem" onClick={() => setMenu(null)}>Back to controls</button>
        </> : menu === 'Playback information' ? <>
          <dl className="vod-information-rows">{information.map((row, index) =>
            <div key={row.label + ':' + index} data-info-row tabIndex={0} role="group" aria-label={row.label + ': ' + row.value}>
              <dt>{row.label}</dt><dd>{row.value}</dd>
            </div>)}</dl>
          <button type="button" onClick={closeMenu}>Back</button>
        </> : menu === 'Video scale' ? <>
          {videoScales.map(scale => <button key={scale} type="button" role="menuitemradio" aria-label={scaleLabels[scale]}
            aria-checked={episode.scale === scale} onClick={() => { episode.setScale(scale); setMenu('Playback settings') }}>
            {scaleLabels[scale]}</button>)}
          <button type="button" role="menuitem" onClick={closeMenu}>Back</button>
        </> : menu === 'Playback speed' ? <>
          {playbackSpeeds.map(speed => <button key={speed} type="button" role="menuitemradio" aria-label={speed + 'x'}
            aria-checked={episode.speed === speed} onClick={() => { episode.setSpeed(speed); setMenu('Playback settings') }}>
            {speed}×</button>)}
          <button type="button" role="menuitem" onClick={closeMenu}>Back</button>
        </> : menu === 'Queue' ? <>
          {queueLoading ? <p className="vod-delay-hint">Loading queue…</p>
            : !queueItems.length ? <p className="vod-delay-hint">No upcoming episodes in queue.</p>
            : <div className="vod-chapter-row vod-queue-row">
              {queueItems.map(entry => <button key={entry.item.id} type="button" role="menuitem" disabled={busy}
                onFocus={e => e.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' })}
                onClick={() => { setMenu(null); episode.playQueued(entry.item, paused) }}>
                <span className="vod-chapter-image" aria-hidden="true">
                  {entry.image && <AuthenticatedImage uri={entry.image} headers={stream.nativeSource.headers} />}
                </span>
                <strong>{entry.item.episodeHeading || entry.item.name}</strong>
              </button>)}
            </div>}
          <button type="button" onClick={() => setMenu(null)}>Back to controls</button>
        </> : menu === 'Chapters' ? <>
          <div className="vod-chapter-row" onScroll={event => visibleChapters(event.currentTarget)}>
            {episode.chapters.map((chapter, index) => <button key={chapter.start} type="button" role="menuitemradio"
              aria-checked={chapter.start === currentChapter?.start} disabled={busy}
              onFocus={event => event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' })}
              onClick={() => { seekTo(chapter.start); setMenu(null) }}>
              <span className="vod-chapter-image" aria-hidden="true"><span>Chapter {index + 1}</span>
                {chapter.image && index >= chapterRange[0] && index < chapterRange[1] &&
                  <AuthenticatedImage uri={chapter.image} headers={stream.nativeSource.headers} />}</span>
              <strong>{chapter.name}</strong><span>{clock(chapter.start)}</span>
            </button>)}
          </div>
          <button type="button" onClick={() => setMenu(null)}>Back to controls</button>
        </> : menu === 'Audio' ? stream.audioTracks.map(track =>
          <button key={track.index} type="button" role="menuitemradio" aria-checked={stream.selection.audio === track.index}
            onClick={() => {
              setMenu(null)
              if (stream.selection.audio !== track.index) void selectTrack({ audio: track.index })
            }}>{track.label}</button>) : <>
          {delayAvailable && <button type="button" role="menuitem" data-subtitle-delay aria-haspopup="dialog" disabled={busy}
            onClick={() => { delayReturn.current = 'Subtitles'; setMenu('Subtitle delay') }}>
            <span>Subtitle delay</span><span className="vod-setting-value">{subtitleDelayLabel(episode.subtitleDelay!)}</span>
          </button>}
          <button type="button" role="menuitemradio" aria-checked={!stream.selection.onlyForced && !stream.selectedSubtitleOption} onClick={() => {
            setMenu(null)
            if (stream.selection.onlyForced || stream.selectedSubtitleOption) void selectTrack({ subtitle: -1 })
          }}>Off</button>
          <button type="button" role="menuitemradio" aria-checked={!!stream.selection.onlyForced} onClick={() => {
            setMenu(null)
            if (!stream.selection.onlyForced) void selectTrack({ onlyForced: true })
          }}>Only forced</button>
          {stream.subtitleOptions.map(track =>
            <button key={track.value} type="button" role="menuitemradio" aria-checked={!stream.selection.onlyForced && stream.selectedSubtitleOption?.value === track.value}
              onClick={() => {
                setMenu(null)
                if (stream.selection.onlyForced || stream.selectedSubtitleOption?.value !== track.value) void selectTrack({ subtitle: track.index, burn: track.burn })
              }}>{track.label}</button>)}
        </>}
      </div>
    </div>}

    <div className="vod-feedback">
      {(busy || message) && <div role="status">{busy ? 'Connecting…' : message}</div>}
      {subtitleError && <div role="alert">Subtitles could not be loaded. Choose another track or Off.</div>}
    </div>
  </main>
}
