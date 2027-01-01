import { parseHdrOverrides, type HdrOverrides } from './videoRange.ts'
import { defaultSubtitleStyle, parseSubtitleStyle, type SubtitleStyle } from './subtitleStyle.ts'

export const hideAfterMs = 5000

export const subtitleDelaySteps = [-1000, -250, -50, 0, 50, 250, 1000] as const

export function subtitleDelayLabel(ms: number) {
  const sign = ms > 0 ? '+' : ms < 0 ? '−' : ''
  return sign + (Math.abs(ms) >= 1000 ? Math.abs(ms) / 1000 + ' s' : Math.abs(ms) + ' ms')
}

export const oneClickLabels = {
  disabled: 'Disabled', movies: 'Movies Only', continue: 'Continue Watching Only',
  moviesContinue: 'Movies & Continue Watching Only', all: 'All Movies & Shows'
} as const
export type OneClickMode = keyof typeof oneClickLabels
export const oneClickModes = Object.keys(oneClickLabels) as readonly OneClickMode[]

export const scaleLabels = {
  fit: 'Fit', none: 'None', crop: 'Crop', fill: 'Fill', width: 'Fill width', height: 'Fill height'
} as const
export type VideoScale = keyof typeof scaleLabels
export const videoScales = Object.keys(scaleLabels) as readonly VideoScale[]
export const playbackSpeeds = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const

type Size = { width: number; height: number }

// Filling one axis is either fit or crop, depending on which axis limits the picture.
// Keep the player bounds fixed so independent subtitle and control layers stay visible.
export function videoFit(scale: VideoScale, video: Size | undefined, viewport: Size) {
  if (scale === 'fill' || scale === 'none' || scale === 'crop') return scale
  if (scale === 'fit' || !video || !(video.width > 0 && video.height > 0 && viewport.width > 0 && viewport.height > 0)) return 'fit'
  const wider = video.width / video.height > viewport.width / viewport.height
  return (scale === 'width' ? wider : !wider) ? 'fit' : 'crop'
}

export const segmentLabels = {
  Intro: 'Intros', Outro: 'Credits', Commercial: 'Commercials', Preview: 'Previews', Recap: 'Recaps'
} as const
export type SegmentType = keyof typeof segmentLabels
export type SegmentMode = 'off' | 'ask' | 'auto'
export const segmentModeLabels: Record<SegmentMode, string> = {
  off: 'Off', ask: 'Ask', auto: 'Auto skip'
}
export const segmentModes: readonly SegmentMode[] = ['off', 'ask', 'auto']

export function segmentMode(type: SegmentType, autoSkip: readonly SegmentType[], skipOff: readonly SegmentType[] = []): SegmentMode {
  if (skipOff.includes(type)) return 'off'
  return autoSkip.includes(type) ? 'auto' : 'ask'
}

export function setSegmentMode(settings: Pick<PlayerSettings, 'autoSkip' | 'skipOff'>, type: SegmentType, mode: SegmentMode) {
  const autoSkip = settings.autoSkip.filter(entry => entry !== type)
  const skipOff = settings.skipOff.filter(entry => entry !== type)
  if (mode === 'auto') autoSkip.push(type)
  else if (mode === 'off') skipOff.push(type)
  return { autoSkip, skipOff }
}

const bitrates = [500_000, 750_000, ...[1, 2, 3, 5, 8, 10, 15, 20, 30, 40, 50, 60, 70, 80, 90, 100,
  120, 140, 160, 180, 200].map(mbps => mbps * 1_000_000)]

// Personal Siarr uses 1024² bits for each of its 200 bitrate units.
// Keep Public's decimal presets intact, including a saved 200 Mbps choice.
const androidTvBitrate = 200 * 1024 * 1024
const androidTvBitrates = [...bitrates, androidTvBitrate]

export function durationLabel(minutes: number) {
  return minutes < 60 ? minutes + 'm' : Math.floor(minutes / 60) + 'h ' + minutes % 60 + 'm'
}

export function bitrateLabel(value: number) {
  return value < 1_000_000 ? value / 1000 + ' kbps' : Number((value / 1_000_000).toFixed(2)) + ' Mbps'
}

export function changeBitrate(value: number, direction: number, defaults = defaultPlayerSettings) {
  const rates = defaults.maxBitrate === androidTvBitrate ? androidTvBitrates : bitrates
  const index = rates.indexOf(value) + Math.sign(direction)
  return rates[Math.max(0, Math.min(rates.length - 1, index))]
}

const nextUpDayOptions = [7, 14, 30, 60, 90, 180, 365, -1] as const

export const posterSizes = ['Large', 'Medium', 'Small'] as const
export const bufferSizes = ['Small', 'Medium', 'Large'] as const
export const cacheSizes = [100, 250, 500, 750, 1000, 1500, 2000] as const
export const subtitleModes = ['profile', 'default', 'smart', 'forced', 'always', 'none'] as const
export const av1Modes = ['system', 'fallback'] as const
export const audioDecoders = ['dynamic', 'fallback', 'preferred', 'disabled'] as const
export const audioModes = ['auto', 'stereo', 'ac3'] as const
export const backdropStyles = ['dynamic', 'image', 'none'] as const
export const animationModes = ['on', 'off'] as const
export type AnimationMode = typeof animationModes[number]
export const animationLabels: Record<AnimationMode, string> = {
  on: 'On', off: 'Off'
}
function language(code?: string) {
  return typeof code === 'string' && /^[a-z]{3}$/.test(code) ? code : 'profile'
}
export type PlayerSettings = {
  posterSize: typeof posterSizes[number]
  itemsPerRow: number
  showLogos: boolean
  showPeopleImages: boolean
  showVoiceSearch: boolean
  oneClickPause: boolean
  controllerTimeoutMs: number
  showDebugInfo: boolean
  showCertificate: boolean
  showCommunityRating: boolean
  showCriticRating: boolean
  backdropStyle: typeof backdropStyles[number]
  animations: AnimationMode
  imageCacheMB: number
  audioOutput: typeof audioModes[number]
  audioDecoder: typeof audioDecoders[number]
  centreBoostDb: number
  audioLanguage: string
  subtitleLanguage: string
  subtitleMode: typeof subtitleModes[number]
  assMode: 'libass' | 'plain' | 'server'
  // null uses ExoPlayer, an empty component uses Android's default video app.
  externalPlayer: string | null
  preferMpv: boolean
  bufferSize: typeof bufferSizes[number]
  av1Mode: typeof av1Modes[number]
  convertHdr: boolean
  hdrOverrides: HdrOverrides
  convertDv7: boolean
  preferDv: boolean
  allowInvalidDv: boolean
  matchRate: boolean
  matchResolution: boolean
  showClock: boolean
  libraryVisibility: Record<string, boolean>
  libraryOrder: string[]
  subtitles: SubtitleStyle
  separateHdrSubtitles: boolean
  hdrSubtitles: SubtitleStyle
  maxBitrate: number
  includeDiscover: boolean
  rewatchNextUp: boolean
  nextUpDays: number
  oneClick: OneClickMode
  scale: VideoScale
  autoSkip: SegmentType[]
  skipOff: SegmentType[]
  inactivityHours: number
  forward: number
  back: number
  resumeBack: number
  seekMode: 'minimal' | 'trickplay' | 'none'
}

export const defaultPlayerSettings: PlayerSettings = {
  showPeopleImages: false, showVoiceSearch: true, oneClickPause: true, controllerTimeoutMs: hideAfterMs, showDebugInfo: false,
  posterSize: 'Medium', itemsPerRow: 25, showLogos: false, showCertificate: true, showCommunityRating: true,
  showCriticRating: true, backdropStyle: 'dynamic', animations: 'on', imageCacheMB: 500,
  audioOutput: 'auto', audioDecoder: 'dynamic', centreBoostDb: 0, audioLanguage: 'profile', subtitleLanguage: 'profile', subtitleMode: 'profile', assMode: 'libass',
  externalPlayer: null, preferMpv: false, bufferSize: 'Medium', av1Mode: 'system', convertHdr: false, hdrOverrides: {},
  convertDv7: false, preferDv: false, allowInvalidDv: false, matchRate: false, matchResolution: false, showClock: true, libraryVisibility: {}, libraryOrder: [],
  subtitles: defaultSubtitleStyle, separateHdrSubtitles: false, hdrSubtitles: { ...defaultSubtitleStyle },
  maxBitrate: 120_000_000,
  includeDiscover: true, rewatchNextUp: true, nextUpDays: -1,
  oneClick: 'disabled', scale: 'fit', forward: 30, back: 10, resumeBack: 0, seekMode: 'minimal', autoSkip: [], skipOff: [], inactivityHours: 2
}

export const androidTvPlayerSettings: PlayerSettings = { ...defaultPlayerSettings, maxBitrate: androidTvBitrate }
export const tizenPlayerSettings: PlayerSettings = { ...defaultPlayerSettings, animations: 'on' }

export const settingsTitles = {
  appearance: 'Interface', audio: 'Audio output', languages: 'Audio & Subtitles', cache: 'Image cache',
  player: 'Player settings', subtitles: 'Subtitle appearance', binge: 'Binge controls', oneClick: 'One Click Play', nextUp: 'Next Up'
}
export type SettingsSection = keyof typeof settingsTitles
export const nextUpHelp = 'Choose how far back Next Up looks for shows. Servers with a separate mixed feed keep its full history.'

export function cycleHistory(days: number, direction = 1) {
  const index = nextUpDayOptions.findIndex(option => option === days)
  return nextUpDayOptions[(index + direction + nextUpDayOptions.length) % nextUpDayOptions.length]
}

export function mergeSettings(section: SettingsSection, base: PlayerSettings, source: PlayerSettings): PlayerSettings {
  switch (section) {
    case 'appearance': return { ...base, posterSize: source.posterSize, showClock: source.showClock,
      showPeopleImages: source.showPeopleImages ?? base.showPeopleImages,
      showVoiceSearch: source.showVoiceSearch ?? base.showVoiceSearch,
      itemsPerRow: source.itemsPerRow ?? base.itemsPerRow, showLogos: source.showLogos ?? base.showLogos,
      showCertificate: source.showCertificate ?? base.showCertificate, showCommunityRating: source.showCommunityRating ?? base.showCommunityRating,
      showCriticRating: source.showCriticRating ?? base.showCriticRating, backdropStyle: source.backdropStyle ?? base.backdropStyle,
      animations: source.animations ?? base.animations,
      imageCacheMB: source.imageCacheMB ?? base.imageCacheMB,
      libraryVisibility: source.libraryVisibility, libraryOrder: source.libraryOrder ?? base.libraryOrder }
    case 'cache': return { ...base, imageCacheMB: source.imageCacheMB }
    case 'audio': return { ...base, audioOutput: source.audioOutput, audioDecoder: source.audioDecoder, centreBoostDb: source.centreBoostDb }
    case 'languages': return { ...base, audioLanguage: source.audioLanguage, subtitleLanguage: source.subtitleLanguage, subtitleMode: source.subtitleMode, assMode: source.assMode }
    case 'subtitles': return { ...base, subtitles: { ...source.subtitles },
      separateHdrSubtitles: source.separateHdrSubtitles, hdrSubtitles: { ...source.hdrSubtitles } }
    case 'player': return { ...base, externalPlayer: source.externalPlayer, preferMpv: source.preferMpv, maxBitrate: source.maxBitrate, forward: source.forward, back: source.back, resumeBack: source.resumeBack,
      oneClickPause: source.oneClickPause ?? base.oneClickPause, controllerTimeoutMs: source.controllerTimeoutMs ?? base.controllerTimeoutMs,
      showDebugInfo: source.showDebugInfo ?? base.showDebugInfo,
      seekMode: source.seekMode, scale: source.scale, bufferSize: source.bufferSize ?? base.bufferSize, av1Mode: source.av1Mode ?? base.av1Mode,
      convertHdr: source.convertHdr ?? base.convertHdr, hdrOverrides: parseHdrOverrides(source.hdrOverrides),
      convertDv7: source.convertDv7 === true, preferDv: source.preferDv === true, allowInvalidDv: source.allowInvalidDv === true,
      matchRate: source.matchResolution || source.matchRate || false, matchResolution: source.matchResolution === true }
    case 'binge': return { ...base, autoSkip: [...source.autoSkip], skipOff: [...source.skipOff], inactivityHours: source.inactivityHours,
      oneClick: source.oneClick ?? base.oneClick, rewatchNextUp: source.rewatchNextUp ?? base.rewatchNextUp, nextUpDays: source.nextUpDays ?? base.nextUpDays }
    case 'oneClick': return { ...base, oneClick: source.oneClick }
    case 'nextUp': return { ...base, rewatchNextUp: source.rewatchNextUp, nextUpDays: source.nextUpDays }
  }
}

export function captionStyle(settings: PlayerSettings, hdr: boolean) {
  return hdr && settings.separateHdrSubtitles ? settings.hdrSubtitles : settings.subtitles
}

export function parsePlayerSettings(raw: string | null, defaults = defaultPlayerSettings): PlayerSettings {
  if (!raw) return defaults
  let value: Partial<PlayerSettings> & { preferLibass?: boolean }
  try { value = JSON.parse(raw) } catch { return defaults }
  if (!value || typeof value !== 'object') return defaults
  const setting = (key: 'forward' | 'back' | 'resumeBack' | 'inactivityHours' | 'itemsPerRow' | 'imageCacheMB' | 'centreBoostDb' | 'controllerTimeoutMs', min: number, max: number, step: number) => {
    const n = value[key]
    return typeof n === 'number' && n >= min && n <= max && n % step === 0 ? n : defaultPlayerSettings[key]
  }
  return {
    posterSize: posterSizes.find(size => size === value.posterSize) ?? defaultPlayerSettings.posterSize,
    itemsPerRow: setting('itemsPerRow', 5, 50, 1),
    showLogos: value.showLogos === true,
    showPeopleImages: value.showPeopleImages === true,
    showVoiceSearch: value.showVoiceSearch !== false,
    oneClickPause: value.oneClickPause !== false,
    controllerTimeoutMs: setting('controllerTimeoutMs', 500, 15000, 100),
    showDebugInfo: value.showDebugInfo === true,
    showCertificate: value.showCertificate !== false,
    showCommunityRating: value.showCommunityRating !== false,
    showCriticRating: value.showCriticRating !== false,
    backdropStyle: backdropStyles.find(style => style === value.backdropStyle) ?? 'dynamic',
    animations: value.animations === 'off' ? 'off'
      : (value.animations === 'on' || (value.animations as unknown) === 'full' || (value.animations as unknown) === 'reduced') ? 'on'
      : defaults.animations,
    imageCacheMB: setting('imageCacheMB', 25, 2000, 25),
    audioDecoder: audioDecoders.find(mode => mode === value.audioDecoder) ?? 'dynamic',
    audioOutput: audioModes.find(mode => mode === value.audioOutput) ?? 'auto',
    centreBoostDb: setting('centreBoostDb', 0, 12, 1),
    audioLanguage: language(value.audioLanguage),
    subtitleLanguage: language(value.subtitleLanguage),
    assMode: value.assMode === 'plain' || value.assMode === 'server' || value.assMode === 'libass'
      ? value.assMode : value.preferLibass === false ? 'server' : 'libass',
    subtitleMode: subtitleModes.find(mode => mode === value.subtitleMode) ?? 'profile',
    preferMpv: value.preferMpv === true && typeof value.externalPlayer !== 'string',
    externalPlayer: typeof value.externalPlayer === 'string' && /^(?:[\w.]+\/[\w.$]+)?$/.test(value.externalPlayer)
      ? value.externalPlayer : null,
    bufferSize: bufferSizes.find(size => size === value.bufferSize) ?? 'Medium',
    av1Mode: av1Modes.find(mode => mode === value.av1Mode) ?? 'system',
    convertHdr: value.convertHdr === true, hdrOverrides: parseHdrOverrides(value.hdrOverrides),
    convertDv7: value.convertDv7 === true, preferDv: value.preferDv === true, allowInvalidDv: value.allowInvalidDv === true,
    matchRate: value.matchRate === true || value.matchResolution === true,
    matchResolution: value.matchResolution === true,
    showClock: value.showClock !== false,
    libraryOrder: Array.isArray(value.libraryOrder) ? [...new Set(value.libraryOrder.filter(id =>
      typeof id === 'string' && /^library:[\w-]{1,200}$/.test(id)))] : [],
    libraryVisibility: Object.fromEntries(Object.entries(value.libraryVisibility ?? {})
      .filter(([id, visible]) => id.startsWith('library:') && typeof visible === 'boolean')),
    subtitles: parseSubtitleStyle(value.subtitles),
    separateHdrSubtitles: value.separateHdrSubtitles === true,
    hdrSubtitles: parseSubtitleStyle(value.hdrSubtitles),
    maxBitrate: bitrates.find(rate => rate === value.maxBitrate) ?? defaults.maxBitrate,
    includeDiscover: value.includeDiscover !== false,
    rewatchNextUp: value.rewatchNextUp !== false,
    nextUpDays: nextUpDayOptions.find(days => days === value.nextUpDays) ?? defaultPlayerSettings.nextUpDays,
    oneClick: value.oneClick && oneClickModes.includes(value.oneClick) ? value.oneClick : defaultPlayerSettings.oneClick,
    scale: value.scale && videoScales.includes(value.scale) ? value.scale : defaultPlayerSettings.scale,
    skipOff: (Object.keys(segmentLabels) as SegmentType[]).filter(type =>
      Array.isArray(value.skipOff) && value.skipOff.includes(type)),
    autoSkip: (Object.keys(segmentLabels) as SegmentType[]).filter(type =>
      !(Array.isArray(value.skipOff) && value.skipOff.includes(type)) &&
      Array.isArray(value.autoSkip) && value.autoSkip.includes(type)),
    inactivityHours: setting('inactivityHours', 0, 3, 1),
    forward: setting('forward', 5, 300, 5),
    back: setting('back', 5, 300, 5),
    resumeBack: setting('resumeBack', 0, 10, 1),
    seekMode: value.seekMode === 'trickplay' || value.seekMode === 'none' ? value.seekMode : defaultPlayerSettings.seekMode
  }
}

export function clock(seconds: number) {
  const value = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0
  const hours = Math.floor(value / 3600)
  const minutes = Math.floor(value / 60) % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return (hours ? hours + ':' + pad(minutes) : minutes) + ':' + pad(value % 60)
}

export function finishTime(secondsRemaining: number) {
  if (!Number.isFinite(secondsRemaining)) return ''
  return new Date(Date.now() + Math.max(0, secondsRemaining) * 1000)
    .toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}
