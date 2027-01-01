import type { MediaSourceInfo } from '@jellyfin/sdk/lib/generated-client/models/media-source-info'
import { sourceMediaInfo, sourceSummary } from './playbackInformation.ts'
import { rangeLabel } from './videoRange.ts'
import type { Platform, TrackSelection } from './index.ts'

// A passthrough-only receiver cannot decode AAC 5.1 or E-AC-3 unless the route reports it.
export type LocalAudio = boolean | 'ac3' | 'dolby' | 'apple'
export type DeviceAudio = boolean | string[] | { canPassAc3: () => Promise<boolean>; canPassEac3?: () => Promise<boolean> }

export const androidContainers = [
  'asf', 'avi', 'dash', 'hls', 'm4v', 'mkv', 'mov', 'mp4',
  'mpeg', 'mpegts', 'mpg', 'ogm', 'ogv', 'ts', 'vob', 'webm', 'wmv', 'xvid'
] as const
export const mpvContainers = [
  'asf', 'avi', 'm4v', 'mkv', 'mov', 'mp4',
  'mpeg', 'mpegts', 'mpg', 'ogm', 'ogv', 'ts', 'vob', 'webm', 'wmv', 'xvid'
] as const
const imageSubtitleContainers: Record<ImageSubtitleKind, ReadonlySet<string>> = {
  pgs: new Set(['mkv', 'ts', 'mpegts', 'm2ts']),
  vobsub: new Set(['mkv', 'mp4', 'm4v', 'vob', 'mpeg', 'mpg']),
  dvbsub: new Set(['mkv', 'ts', 'mpegts', 'm2ts'])
}
export type ImageSubtitleKind = 'pgs' | 'vobsub' | 'dvbsub'

// All codecs decoded on-device via FFmpeg / Media3 PCM when Android FFmpeg is active.
export const surroundFileCodecs = [
  'flac', 'dts', 'dca', 'truehd', 'mlp', 'alac', 'opus', 'vorbis',
  'pcm_s16le', 'pcm_s20le', 'pcm_s24le', 'pcm_alaw', 'pcm_mulaw', 'aac_latm'
]
export const stereoFileCodecs = ['mp3', 'mp2']
export const extraAudioCodecs = [...surroundFileCodecs, ...stereoFileCodecs]
export const mpvAudioCodecs = new Set([
  'aac', 'aac_latm', 'ac3', 'eac3', ...extraAudioCodecs, 'wav', 'ogg'
])

export function canCopyAudio(
  stream: { Codec?: string | null; Channels?: number | null; ChannelLayout?: string | null },
  localAudio: LocalAudio = false,
  extraCodecs: readonly string[] = []
) {
  const codec = stream.Codec?.toLowerCase()
  if (!codec) return false
  const channels = stream.Channels ?? 0
  const layout = stream.ChannelLayout
  if (!Number.isInteger(channels) || channels < 1 || channels > 8) return false
  if (localAudio === true) {
    if (codec === 'aac' || codec === 'aac_latm' || codec === 'ac3' || codec === 'eac3') return true
    if (extraCodecs.includes(codec)) return true
    return false
  }
  if (localAudio === 'apple') {
    if (codec === 'ac3') return channels <= 6 && !/^[67]\.1/.test(layout ?? '')
    if (codec === 'aac' || codec === 'eac3') return channels <= 6
    return false
  }
  if (localAudio === 'dolby') {
    if (codec === 'ac3') return channels <= 6 && !/^[67]\.1/.test(layout ?? '')
    if (codec === 'eac3') return channels <= 8
    return codec === 'aac' && (channels === 1 || channels === 2) && (!layout || /^(mono|stereo|1\.0|2\.0)$/i.test(layout))
  }
  if (localAudio === 'ac3') {
    if (codec === 'ac3') return channels <= 6 && !/^[67]\.1/.test(layout ?? '')
    return codec === 'aac' && (channels === 1 || channels === 2) && (!layout || /^(mono|stereo|1\.0|2\.0)$/i.test(layout))
  }
  return codec === 'aac' && (channels === 1 || channels === 2) && (!layout || /^(mono|stereo|1\.0|2\.0)$/i.test(layout))
}

export function hasAndroidContainer(container?: string | null) {
  return !!container?.toLowerCase().split(',').some(c => (androidContainers as readonly string[]).includes(c.trim()))
}

// Media3 + FFmpeg can play any probed audio codec in the original file's default track.
export function fileAudioIndex(source: MediaSourceInfo, codecs: readonly string[]) {
  if (!codecs.length || !hasAndroidContainer(source.Container)) return
  const tracks = source.MediaStreams?.filter(s => s.Type === 'Audio') ?? []
  const main = tracks.find(s => s.IsDefault) ?? tracks[0]
  if (main?.Index == null || main.Index < 0 || main.IsExternal || !main.Codec) return
  const codec = main.Codec.toLowerCase()
  if (!codecs.includes(codec)) return
  const channels = main.Channels ?? 0
  if (!Number.isInteger(channels) || channels < 1 || channels > 8) return
  return main.Index
}

export function versionLabel(source: MediaSourceInfo, i: number) {
  const video = source.MediaStreams?.find(s => s.Type === 'Video')
  return [source.Name?.trim() || 'Version ' + (i + 1), source.Container?.toUpperCase(),
    video?.Height && video.Height + 'p', video?.Codec?.toUpperCase()].filter(Boolean).join(' · ')
}

export function videoSpec(source: MediaSourceInfo) {
  const video = source.MediaStreams?.find(s => s.Type === 'Video')
  if (!video) return ''
  const resolution = video.Width && video.Height
    ? video.Width >= 3800 || video.Height >= 2100 ? '4K'
      : video.Width >= 2500 || video.Height >= 1400 ? '1440p'
      : video.Width >= 1900 || video.Height >= 1000 ? '1080p'
      : video.Width >= 1200 || video.Height >= 700 ? '720p'
      : video.Height + 'p'
    : video.Height ? video.Height + 'p' : undefined
  const codec = video.Codec?.toUpperCase()
  const range = rangeLabel(video)
  const shortRange = range && range.startsWith('Dolby Vision') ? 'DV' : range || 'SDR'
  return [resolution, codec, shortRange].filter(Boolean).join(' ')
}

// Share the player's exact stream indices and rendering policies with movie details.
export function trackOptions(source: MediaSourceInfo, apple: boolean, libass = false, localPgs = false) {
  const relative = new Map<string, number>()
  const tracks = [...(source.MediaStreams ?? [])].sort((a, b) => (a.Index ?? -1) - (b.Index ?? -1)).flatMap(s => {
    if (s.Index == null || s.Index < 0 || (s.Type !== 'Audio' && s.Type !== 'Subtitle')) return []
    // Relative position is scoped to stream type and embedded vs external tracks.
    const group = s.Type + ':' + !!s.IsExternal
    const order = relative.get(group) ?? 0
    relative.set(group, order + 1)
    const title = s.Title || s.DisplayTitle || ''
    const traits = {
      order, channels: s.Channels ?? 0, external: !!s.IsExternal, preferred: !!s.IsDefault,
      sdh: !!s.IsHearingImpaired || /\b(sdh|hoh|hearing impaired)\b/i.test(title),
      forced: !!s.IsForced || /\b(forced|signs|songs)\b/i.test(title),
      commentary: /\bcommentary\b/i.test(title),
      descriptive: /\b(audio description|descriptive audio|described video)\b/i.test(title)
    }
    const styled = s.Type === 'Subtitle' && /^(ass|ssa)$/i.test(s.Codec ?? '')
    const imageKind: ImageSubtitleKind | undefined = s.Type !== 'Subtitle' ? undefined
      : /^(pgs|hdmv_pgs_subtitle|pgssub)$/i.test(s.Codec ?? '') ? 'pgs'
      : /^(dvdsub|dvd_subtitle|vobsub|idx)$/i.test(s.Codec ?? '') ? 'vobsub'
      : /^(dvbsub|dvb_subtitle)$/i.test(s.Codec ?? '') ? 'dvbsub'
      : undefined
    const embeddedImage = !!imageKind && !s.IsExternal &&
      !!source.Container?.toLowerCase().split(',').some(c => imageSubtitleContainers[imageKind].has(c.trim()))
    const embeddedPgs = imageKind === 'pgs' && embeddedImage
    const serverOnly = styled || !!imageKind
    if (s.Type === 'Subtitle' && !serverOnly && !(s.IsTextSubtitleStream ?? /^(subrip|srt|webvtt|vtt|ttml|tx3g|mov_text|smi|sami)$/i.test(s.Codec ?? ''))) return []
    const name = s.DisplayTitle?.trim() || s.Title?.trim() || s.Language || s.Type
    const original = s.Title?.trim()
    const detail = original && !name.toLowerCase().includes(original.toLowerCase()) ? original : undefined
    const flags = [s.IsForced && 'Forced', s.IsDefault && 'Default', s.IsExternal && 'External']
    const description = [name, ...flags.filter(flag => flag && !name.toLowerCase().includes(flag.toLowerCase()))].join(' · ')
    const render = serverOnly
    const label = render ? description + ' · Server render' : description
    const plainLabel = styled ? description + ' · Plain text' : undefined
    return [{ index: s.Index, label, name, ...(detail && { detail }), traits, imageKind, embeddedImage, embeddedPgs, serverOnly: render, plainLabel, language: s.Language || 'und', type: s.Type, isDefault: s.IsDefault }]
  })
  const audioTracks = tracks.filter(t => t.type === 'Audio')
  const subtitleTracks = tracks.filter(t => t.type === 'Subtitle')
  const imageLabels: Record<ImageSubtitleKind, string> = { pgs: 'PGS', vobsub: 'VobSub', dvbsub: 'DVBSub' }
  const subtitleOptions = subtitleTracks.flatMap(({ index, label, name, detail, language, traits, serverOnly, plainLabel, imageKind, embeddedImage }) => {
    const option = { value: String(index), index, label, name, ...(detail && { detail }), language, traits, burn: serverOnly, libass: false }
    if (localPgs && embeddedImage && imageKind) return [
      { ...option, value: index + ':' + imageKind, label: label.replace(/Server render$/, imageLabels[imageKind] + ' · On device'), burn: false }, option
    ]
    if (!plainLabel) return [option]
    const plain = { ...option, value: index + ':plain', label: plainLabel, burn: false }
    if (!libass) return [option, plain]
    const native = { ...option, value: index + ':ass', label: label.replace(/Server render$/, 'libass'), burn: false, libass: true }
    return [native, option, plain]
  })
  return { audioTracks, subtitleTracks, subtitleOptions }
}

export type TrackTraits = ReturnType<typeof trackOptions>['audioTracks'][number]['traits']
export type Option = { value: string; label: string; language?: string; traits?: TrackTraits }
// A playback rule, never a Jellyfin stream index.
export const onlyForced = { value: 'only-forced', label: 'Only forced', language: 'und' } as const
export type MenuKind = 'Version' | 'Audio' | 'Subtitles'
export type MoviePick = { sourceId: string; audio?: Option | null; subtitle?: Option | null }
export type MovieStart = { sourceId: string; tracks: TrackSelection }

export function movieSources(raw: MediaSourceInfo[], platform: Platform, restricted: boolean, localAudio: LocalAudio = false, libass = false, directAudio: readonly string[] = []) {
  return raw.flatMap((source, i) => {
    if (!source.Id) return []
    const { audioTracks, subtitleOptions } = trackOptions(source, platform === 'apple', platform === 'android' && libass, platform === 'android')
    const fileIndex = platform === 'android' && localAudio ? fileAudioIndex(source, directAudio) : undefined
    const effectiveAudio: LocalAudio = platform === 'apple' ? 'apple' : localAudio
    const audio = audioTracks.filter(track => !restricted || track.index === fileIndex ||
      source.MediaStreams?.some(s => s.Type === 'Audio' && s.Index === track.index &&
        canCopyAudio(s, effectiveAudio, platform === 'android' ? directAudio : [])))
      .map(track => ({ value: String(track.index), label: track.label, name: track.name, language: track.language, traits: track.traits }))
    return [{ value: source.Id, label: versionLabel(source, i), videoSpec: videoSpec(source), info: sourceSummary(source), mediaInfo: sourceMediaInfo(source, i), audio, subtitles: subtitleOptions }]
  })
}

export type MovieSource = ReturnType<typeof movieSources>[number]

export function moviePlayback(sources: MovieSource[], multiple: boolean, pick?: MoviePick,
  preview?: (source: MovieSource, audio?: Option) => { audio?: string; subtitle: string }) {
  const source = multiple ? sources.find(s => s.value === pick?.sourceId) : sources[0]
  // A refreshed library can reuse an index for a different language on the same file.
  const current = source && pick?.sourceId === source.value ? pick : undefined
  const matches = (option: Option, saved?: Option | null) => option.value === saved?.value && option.label === saved.label && option.language === saved.language
  const audio = source?.audio.find(o => matches(o, current?.audio))
  const followForced = current?.subtitle?.value === onlyForced.value
  const subtitle = source?.subtitles.find(o => matches(o, current?.subtitle))
  const automatic = source && preview?.(source, audio)
  const autoLabel = (label?: string) => label ? 'Auto · ' + label : 'Auto'
  function menu(kind: MenuKind, items: Option[], fallback: string, selected?: Option, defaultValue = '') {
    const options = [{ value: defaultValue, label: fallback }, ...items].map(({ value, label }) =>
      ({ value, label, selected: value === (selected?.value ?? defaultValue) }))
    return { kind, label: selected?.label ?? fallback, options }
  }
  const menus = []
  if (multiple && sources.length) menus.push(menu('Version', sources, 'Ask on play', source))
  if (source?.audio.length) menus.push(menu('Audio', source.audio, autoLabel(automatic?.audio), audio))
  if (source?.subtitles.length) {
    const choices = followForced || source.subtitles.some(o => o.traits.forced) ? [onlyForced, ...source.subtitles] : source.subtitles
    const off = { value: '', label: 'Off' }
    const selected = current?.subtitle === null ? off : followForced ? onlyForced : subtitle
    menus.push(menu('Subtitles', [off, ...choices], autoLabel(automatic?.subtitle), selected, 'auto'))
  }

  const start: MovieStart | undefined = source && (multiple || audio || subtitle || followForced) ? {
    sourceId: source.value,
    // An audio-only pick leaves subtitles automatic. Off is an explicit override.
    tracks: { audio: audio ? Number(audio.value) : undefined,
      ...(followForced ? { onlyForced: true } : {
        subtitle: subtitle?.index ?? (current?.subtitle === null || !source.subtitles.length ? -1 : undefined), burn: subtitle?.burn, ...(subtitle?.libass && { libass: true })
      }) }
  } : undefined
  function choose(kind: MenuKind, value: string): MoviePick | undefined {
    if (kind === 'Version') {
      if (value === source?.value) return current
      return sources.some(s => s.value === value) ? { sourceId: value } : undefined
    }
    if (!source) return
    return {
      sourceId: source.value,
      audio: kind === 'Audio' ? source.audio.find(o => o.value === value) : audio,
      subtitle: kind === 'Subtitles'
        ? value === 'auto' ? undefined : value === onlyForced.value ? onlyForced : source.subtitles.find(o => o.value === value) ?? null
        : followForced ? onlyForced : current?.subtitle === null ? null : subtitle
    }
  }
  return { menus, start, choose, videoSpec: source?.videoSpec || undefined, sourceLabel: source?.label }
}
