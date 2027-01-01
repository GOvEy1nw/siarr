import type { VideoSupport, WebCapabilities } from '@siarr/playback'
import type { NativeHdr } from '@siarr/playback/src/videoRange'

export type TvRuntime = 'tizen' | 'webos' | 'browser'

declare global {
  interface Window {
    tizen?: {
      application?: {
        getCurrentApplication?: () => { exit?: () => void }
        launchAppControl?: (control: unknown, id: string | null, ok?: () => void, err?: (e: unknown) => void) => void
      }
      ApplicationControl?: new (operation: string, uri?: string) => unknown
      tvinputdevice?: { registerKey?: (name: string) => void }
    }
    webapis?: {
      avplay?: {
        open: (url: string) => void
        close: () => void
        prepareAsync: (ok: () => void, err: (e: unknown) => void) => void
        play: () => void
        pause: () => void
        stop: () => void
        seekTo: (ms: number, ok?: () => void, err?: (e: unknown) => void) => void
        jumpForward?: (ms: number, ok?: () => void, err?: (e: unknown) => void) => void
        jumpBackward?: (ms: number, ok?: () => void, err?: (e: unknown) => void) => void
        setSpeed: (speed: number) => void
        setDisplayRect: (x: number, y: number, w: number, h: number) => void
        setDisplayMethod: (method: string) => void
        setListener: (listener: Record<string, (...args: unknown[]) => void>) => void
        setSilentSubtitle?: (silent: boolean) => void
        setStreamingProperty?: (type: string, param: string) => void
        setBufferingParam?: (option: string, unit: string, amount: number) => void
        getState: () => string
        getCurrentTime: () => number
        getDuration: () => number
        getTotalTrackInfo?: () => { type: string; index: number; extra_info?: string }[]
        getCurrentStreamInfo?: () => { type: string; index: number; extra_info?: string }[]
        setSelectTrack?: (type: string, index: number) => void
        suspend?: () => void
        restore?: (url?: string, pos?: number, resume?: boolean) => void
      }
      avinfo?: { isHdrTvSupport?: () => boolean }
      productinfo?: { isUdPanelSupported?: () => boolean; is8KPanelSupported?: () => boolean }
    }
    webOS?: {
      deviceInfo?: (cb: (info: { uhd?: boolean; uhd8K?: boolean; hdr10?: boolean; dolbyVision?: boolean; hlg?: boolean }) => void) => void
      service?: {
        request?: (uri: string, opts: { method: string; parameters?: Record<string, unknown>; onSuccess?: () => void; onFailure?: () => void }) => void
      }
    }
    webOSSystem?: { platformBack?: () => void; deviceInfo?: string }
    PalmServiceBridge?: new () => {
      onservicecallback?: (msg: string) => void
      call: (uri: string, params: string) => void
      cancel?: () => void
    }
    PalmSystem?: unknown
  }
}

export function detectTvRuntime(): TvRuntime {
  if (typeof window === 'undefined') return 'browser'
  if (window.tizen || window.webapis || /Tizen/i.test(navigator.userAgent)) return 'tizen'
  if (window.webOS || window.webOSSystem || window.PalmSystem || /Web0S|WebOS/i.test(navigator.userAgent)) return 'webos'
  return 'browser'
}

export const tvRuntime: TvRuntime = detectTvRuntime()

export function hasAvPlay(): boolean {
  return tvRuntime === 'tizen' && typeof window !== 'undefined' && !!window.webapis?.avplay
}

export function tvDeviceName(): string {
  if (tvRuntime === 'tizen') return 'Siarr Samsung TV'
  if (tvRuntime === 'webos') return 'Siarr LG TV'
  return 'Siarr Web TV'
}

// Keep a consistent 1920x1080 logical UI canvas on 720p, 1080p, 4K, and 8K TVs
// so text & cards match Android TV's upscaled 1080p 10-foot proportions.
// Never shrink the scale when an on-screen virtual keyboard (IME) reduces window.innerHeight.
let activeViewportScale = 1
let lastFullWidth = 0
let lastFullHeight = 0

export function getTvViewportScale(): number {
  return activeViewportScale
}

export function getLogicalTvViewport(): { width: number; height: number } {
  if (typeof window === 'undefined') return { width: 1920, height: 1080 }
  const scale = activeViewportScale || 1
  const w = window.innerWidth || 1920
  const rawH = window.innerHeight || 1080
  const activeTag = typeof document !== 'undefined' ? document.activeElement?.tagName : undefined
  const imeLikely = (tvRuntime !== 'browser' && rawH / Math.max(1, w) < 0.52)
    || ((activeTag === 'INPUT' || activeTag === 'TEXTAREA') && lastFullHeight > 0 && rawH < lastFullHeight * 0.85)
  const h = imeLikely ? (lastFullHeight || Math.round(w * 9 / 16)) : rawH
  return {
    width: Math.round(w / scale),
    height: Math.round(h / scale)
  }
}

export function applyTvViewportScale(): number {
  if (typeof window === 'undefined' || typeof document === 'undefined') return 1
  const w = window.innerWidth || 1920
  const rawH = window.innerHeight || 1080
  const activeTag = document.activeElement?.tagName
  const imeShrink = lastFullWidth > 0 && Math.abs(w - lastFullWidth) <= 4 && rawH < lastFullHeight * 0.88
    && (tvRuntime !== 'browser' || activeTag === 'INPUT' || activeTag === 'TEXTAREA' || rawH / Math.max(1, w) < 0.50)
  if (!imeShrink && rawH / Math.max(1, w) >= 0.50) {
    lastFullWidth = w
    lastFullHeight = rawH
  }
  const effectiveH = imeShrink ? (lastFullHeight || Math.round(w * 9 / 16)) : rawH
  const scale = tvRuntime !== 'browser'
    ? w / 1920
    : Math.min(w / 1920, effectiveH / 1080)
  if (Number.isFinite(scale) && scale > 0.2 && Math.abs(scale - 1) > 0.03) {
    activeViewportScale = scale
    ;(document.documentElement.style as CSSStyleDeclaration & { zoom?: string }).zoom = String(scale)
  } else {
    activeViewportScale = 1
    ;(document.documentElement.style as CSSStyleDeclaration & { zoom?: string }).zoom = ''
  }
  return activeViewportScale
}

type WebOsDeviceInfo = { uhd?: boolean; uhd8K?: boolean; hdr10?: boolean; dolbyVision?: boolean; hlg?: boolean }
let cachedWebOsInfo: WebOsDeviceInfo | null = null
let webOsInfoPromise: Promise<WebOsDeviceInfo | null> | undefined

function loadWebOsDeviceInfo(): Promise<WebOsDeviceInfo | null> {
  if (cachedWebOsInfo) return Promise.resolve(cachedWebOsInfo)
  if (webOsInfoPromise) return webOsInfoPromise
  if (tvRuntime !== 'webos') return Promise.resolve(null)
  // Built-in native LG WebOS JSON string (no external webOSTV.js script required)
  if (typeof window.webOSSystem?.deviceInfo === 'string' && window.webOSSystem.deviceInfo) {
    try {
      const parsed = JSON.parse(window.webOSSystem.deviceInfo) as WebOsDeviceInfo
      cachedWebOsInfo = parsed ?? null
      return Promise.resolve(cachedWebOsInfo)
    } catch { /* fall through to webOS.deviceInfo */ }
  }
  if (!window.webOS?.deviceInfo) return Promise.resolve(null)
  webOsInfoPromise = new Promise<WebOsDeviceInfo | null>(resolve => {
    const timer = window.setTimeout(() => resolve(null), 1200)
    try {
      window.webOS!.deviceInfo!(info => {
        window.clearTimeout(timer)
        cachedWebOsInfo = info ?? null
        resolve(cachedWebOsInfo)
      })
    } catch {
      window.clearTimeout(timer)
      resolve(null)
    }
  })
  return webOsInfoPromise
}

// Kick off device info query eagerly on WebOS so it's ready before playback starts.
if (typeof window !== 'undefined' && tvRuntime === 'webos') void loadWebOsDeviceInfo()

function canPlayMime(mime: string): boolean {
  if (typeof document === 'undefined') return false
  try {
    if (typeof MediaSource !== 'undefined' && typeof MediaSource.isTypeSupported === 'function' && MediaSource.isTypeSupported(mime)) {
      return true
    }
  } catch { /* ignore */ }
  try {
    const v = document.createElement('video')
    return v.canPlayType(mime) !== ''
  } catch {
    return false
  }
}

export function tvWebCapabilities(): WebCapabilities | undefined {
  if (tvRuntime === 'tizen' && hasAvPlay()) {
    let hdr = false
    try { hdr = window.webapis?.avinfo?.isHdrTvSupport?.() === true } catch { /* ignore */ }
    return {
      containers: ['mp4', 'mkv', 'm4v', 'mov', 'ts', 'mpegts', 'mpeg', 'mpg', 'avi', 'webm', 'asf', 'wmv'],
      audio: true,
      extraAudio: ['mp3', 'flac', 'opus', 'vorbis'],
      hdr
    }
  }
  if (tvRuntime === 'webos') {
    const dolby = canPlayMime('audio/mp4; codecs="ec-3"') || canPlayMime('audio/mp4; codecs="ac-3"')
    return {
      containers: ['mp4', 'mkv', 'm4v', 'mov', 'ts', 'mpegts', 'webm'],
      audio: dolby ? true : 'ac3',
      extraAudio: ['mp3', 'flac', 'opus', 'vorbis'],
      hdr: true
    }
  }
  return undefined
}

export function createTvVideoSupport(): VideoSupport {
  return async ({ codec, width, height, fps, bitDepth, bitrate, hdr }) => {
    // 1) Samsung Tizen hardware AVPlay path
    if (tvRuntime === 'tizen' && hasAvPlay()) {
      let maxWidth = 3840
      let maxHeight = 2160
      try {
        if (window.webapis?.productinfo?.is8KPanelSupported?.()) { maxWidth = 7680; maxHeight = 4320 }
        else if (window.webapis?.productinfo?.isUdPanelSupported?.() === false) { maxWidth = 1920; maxHeight = 1080 }
      } catch { /* default to 4K panel capability */ }
      if (width > maxWidth || height > maxHeight || fps > 61) return false
      if (hdr) {
        let hdrOk = false
        try { hdrOk = window.webapis?.avinfo?.isHdrTvSupport?.() === true } catch { /* ignore */ }
        if (!hdrOk) return false
        // Samsung TVs natively decode HDR10, HDR10+ and HLG (not Dolby Vision).
        if (hdr !== 'HDR10' && hdr !== 'HDR10Plus' && hdr !== 'HLG') return false
      }
      if (codec === 'hevc' || codec === 'h264' || codec === 'vp9' || codec === 'mpeg2video' || codec === 'mpeg4' || codec === 'vp8') {
        if (codec === 'h264' && bitDepth > 8) return false
        return hdr ? (hdr as NativeHdr) : true
      }
      if (codec === 'av1') {
        const ok = canPlayMime('video/mp4; codecs="av01.0.08M.' + (bitDepth === 10 ? '10' : '08') + '"')
        return ok ? (hdr ? (hdr as NativeHdr) : true) : false
      }
      return false
    }

    // 2) LG WebOS hardware HTML5 video path
    if (tvRuntime === 'webos') {
      const info = await loadWebOsDeviceInfo()
      const maxWidth = info?.uhd8K ? 7680 : info?.uhd === false ? 1920 : 3840
      const maxHeight = info?.uhd8K ? 4320 : info?.uhd === false ? 1080 : 2160
      if (width > maxWidth || height > maxHeight || fps > 61) return false
      if (hdr) {
        const supported =
          (hdr === 'HDR10' && info?.hdr10 !== false) ||
          (hdr === 'HLG' && info?.hlg !== false) ||
          ((hdr === 'DV5' || hdr === 'DV8' || hdr === 'DV10') && info?.dolbyVision === true)
        if (!supported) return false
      }
      const mime = codec === 'av1' ? 'video/mp4; codecs="av01.0.08M.' + (bitDepth === 10 ? '10' : '08') + '"'
        : codec === 'hevc' ? (bitDepth === 10 ? 'video/mp4; codecs="hvc1.2.4.L153.B0"' : 'video/mp4; codecs="hvc1.1.6.L153.B0"')
        : codec === 'vp9' ? (bitDepth === 10 ? 'video/webm; codecs="vp09.02.10.10"' : 'video/webm; codecs="vp09.00.41.08"')
        : codec === 'h264' ? (bitDepth === 10 ? 'video/mp4; codecs="avc1.6E0033"' : 'video/mp4; codecs="avc1.640033"')
        : undefined
      if (!mime) return false
      if (canPlayMime(mime)) return hdr ? (hdr as NativeHdr) : true
      return false
    }

    // 3) Standard browser fallback (supports MediaCapabilities + M63 canPlayType fallback)
    if (hdr) return false
    const mime = codec === 'av1' ? 'video/mp4; codecs="av01.0.08M.' + (bitDepth === 10 ? '10' : '08') + '"'
      : codec === 'hevc' ? (bitDepth === 10 ? 'video/mp4; codecs="hvc1.2.4.L153.B0"' : 'video/mp4; codecs="hvc1.1.6.L153.B0"')
      : codec === 'vp9' ? (bitDepth === 10 ? 'video/webm; codecs="vp09.02.10.10"' : 'video/webm; codecs="vp09.00.41.08"')
      : codec === 'vp8' ? 'video/webm; codecs="vp8"'
      : codec === 'h264' ? (bitDepth === 10 ? 'video/mp4; codecs="avc1.6E0033"' : 'video/mp4; codecs="avc1.640033"')
      : undefined
    if (!mime) return false
    if (typeof navigator !== 'undefined' && navigator.mediaCapabilities && bitrate > 0) {
      try {
        const type = typeof MediaSource !== 'undefined' ? 'media-source' : 'file'
        const info = await navigator.mediaCapabilities.decodingInfo({
          type, video: { contentType: mime, width, height, bitrate, framerate: fps || 30 }
        })
        return info.supported && info.smooth
      } catch { /* fall back to canPlayMime */ }
    }
    return canPlayMime(mime)
  }
}

export function isBackKey(event: { key: string; keyCode: number }, allowBackspace = true): boolean {
  if (event.key === 'Escape' || event.key === 'GoBack' || event.key === 'BrowserBack' || event.key === 'Back') return true
  if (event.keyCode === 27 || event.keyCode === 461 || event.keyCode === 10009 || event.keyCode === 65385) return true
  if (allowBackspace && (event.key === 'Backspace' || event.keyCode === 8)) return true
  return false
}

export function isOkKey(event: { key: string; keyCode: number }): boolean {
  return event.key === 'Enter' || event.key === 'Select' || event.keyCode === 13 || event.keyCode === 65376
}

export function isInfoKey(event: { key: string; keyCode: number }): boolean {
  return event.key === 'Info' || event.key === 'Information' || event.key === 'ContextMenu' || event.keyCode === 457 || event.keyCode === 10135
}

export function isPlayShortcut(event: { key: string; keyCode: number }): boolean {
  return event.key === 'MediaPlay' || event.key === 'MediaPlayPause' || event.keyCode === 415 || event.keyCode === 10252
}

export function isChannelUp(event: { key: string; keyCode: number }): boolean {
  return event.key === 'ChannelUp' || event.key === 'PageUp' || event.keyCode === 427 || event.keyCode === 33
}

export function isChannelDown(event: { key: string; keyCode: number }): boolean {
  return event.key === 'ChannelDown' || event.key === 'PageDown' || event.keyCode === 428 || event.keyCode === 34
}

export function isFastForward(event: { key: string; keyCode: number }): boolean {
  return event.key === 'MediaFastForward' || event.keyCode === 417
}

export function isRewind(event: { key: string; keyCode: number }): boolean {
  return event.key === 'MediaRewind' || event.keyCode === 412
}

export function exitTvApp(): void {
  try {
    if (tvRuntime === 'webos' && window.webOSSystem?.platformBack) {
      window.webOSSystem.platformBack()
      return
    }
    if (tvRuntime === 'tizen' && window.tizen?.application?.getCurrentApplication) {
      window.tizen.application.getCurrentApplication().exit?.()
    }
  } catch { /* ignore */ }
}

// LG WebOS Magic Remote hybrid pointer + D-pad mode management.
// Keeps hover styles inert while using D-pad so Magic Remote and keys never fight.
export function initTvInputMode(): () => void {
  if (typeof document === 'undefined') return () => {}
  const html = document.documentElement
  html.classList.add('tv-dpad')
  html.classList.add('tv-platform-' + tvRuntime)

  const setPointer = (on: boolean) => {
    html.classList.toggle('tv-pointer', on)
    html.classList.toggle('tv-dpad', !on)
  }
  const onCursor = (event: Event) => {
    const detail = (event as CustomEvent<{ visibility?: boolean }>).detail
    if (detail && typeof detail.visibility === 'boolean') setPointer(detail.visibility)
  }
  const onKey = (event: KeyboardEvent) => {
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', 'Escape'].includes(event.key) ||
        [37, 38, 39, 40, 13, 461, 10009].includes(event.keyCode)) {
      setPointer(false)
    }
  }
  const onMouse = () => setPointer(true)

  applyTvViewportScale()
  const onResize = () => { applyTvViewportScale() }
  document.addEventListener('cursorStateChange', onCursor)
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('mousemove', onMouse, { passive: true })
  window.addEventListener('resize', onResize)
  return () => {
    document.removeEventListener('cursorStateChange', onCursor)
    window.removeEventListener('keydown', onKey, true)
    window.removeEventListener('mousemove', onMouse)
    window.removeEventListener('resize', onResize)
  }
}

export function openExternalUrl(url: string): boolean {
  if (!/^https?:\/\//i.test(url)) return false
  try {
    if (tvRuntime === 'tizen' && window.tizen?.application?.launchAppControl && window.tizen?.ApplicationControl) {
      const control = new window.tizen.ApplicationControl('http://tizen.org/appcontrol/operation/view', url)
      window.tizen.application.launchAppControl(control, null)
      return true
    }
    if (tvRuntime === 'webos' && window.webOS?.service?.request) {
      window.webOS.service.request('luna://com.webos.applicationManager', {
        method: 'launch',
        parameters: { id: 'com.webos.app.browser', params: { target: url } }
      })
      return true
    }
    if (tvRuntime === 'webos' && window.PalmServiceBridge) {
      const bridge = new window.PalmServiceBridge()
      bridge.call('luna://com.webos.applicationManager/launch', JSON.stringify({
        id: 'com.webos.app.browser',
        params: { target: url }
      }))
      return true
    }
    window.open(url, '_blank', 'noopener,noreferrer')
    return true
  } catch {
    return false
  }
}
