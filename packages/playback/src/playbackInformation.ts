import type { ImageSubtitleKind } from './movieOptions.ts'
import { rangeLabel } from './videoRange.ts'
import { bitrateLabel } from './controls.ts'
import type { MediaSourceInfo } from '@jellyfin/sdk/lib/generated-client/models/media-source-info'
import { TranscodeReason } from '@jellyfin/sdk/lib/generated-client/models/transcode-reason.js'

type Delivery = {
  source: MediaSourceInfo
  method: 'DirectPlay' | 'DirectStream' | 'Transcode'
  reasons: string[]
  audio?: number
  subtitle: number
  styled?: boolean
  pgs?: boolean
  imageSubtitle?: ImageSubtitleKind
  burn: boolean
  forceHls: boolean
  bitrate: number
  speed: number
}

const methods = { DirectPlay: 'Direct play', DirectStream: 'Direct stream · HLS', Transcode: 'Transcode · HLS' }
const formats = new Set(['mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi', 'ts', 'mpegts', 'm2ts', 'mpeg', 'mpg', 'vob', 'asf', 'wmv', 'ogm', 'ogv', 'xvid',
  'h264', 'hevc', 'av1', 'vp8', 'vp9', 'mpeg2video', 'mpeg4', 'vc1', 'wmv3', 'aac', 'aac_latm', 'ac3', 'eac3', 'dts',
  'dca', 'truehd', 'mlp', 'flac', 'alac', 'mp3', 'mp2', 'opus', 'vorbis', 'pcm_s16le', 'pcm_s20le', 'pcm_s24le', 'pcm_alaw', 'pcm_mulaw'])

function format(value?: string | null) {
  const key = value?.toLowerCase()
  return key && formats.has(key) ? key.toUpperCase() : undefined
}

function positive(n?: number | null): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0
}

function sourceVideo(source: MediaSourceInfo) {
  const video = source.MediaStreams?.find(track => track.Type === 'Video')
  const fps = video?.ReferenceFrameRate || video?.AverageFrameRate || video?.RealFrameRate
  return [format(source.Container?.split(',')[0]), format(video?.Codec),
    positive(video?.Width) && positive(video?.Height) ? video.Width + ' × ' + video.Height : undefined,
    positive(fps) ? Number(fps.toFixed(3)) + ' fps' : undefined, rangeLabel(video)].filter(Boolean).join(' · ')
}

function formatSize(bytes?: number | null) {
  if (!positive(bytes)) return undefined
  if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(2) + ' GB'
  if (bytes >= 1024 ** 2) return (bytes / 1024 ** 2).toFixed(1) + ' MB'
  return Math.ceil(bytes / 1024) + ' KB'
}

function formatRate(bps?: number | null) {
  if (!positive(bps)) return undefined
  return bps >= 1_000_000 ? Number((bps / 1_000_000).toFixed(2)) + ' Mbps' : Math.round(bps / 1000) + ' kbps'
}

function cleanCodec(value?: string | null) {
  const raw = value?.trim()
  if (!raw) return undefined
  const lower = raw.toLowerCase()
  if (lower === 'subrip') return 'SRT'
  if (lower === 'hdmv_pgs_subtitle' || lower === 'pgssub') return 'PGS'
  if (lower === 'dvdsub' || lower === 'dvd_subtitle') return 'VobSub'
  if (lower === 'dvbsub' || lower === 'dvb_subtitle') return 'DVBSub'
  return format(raw) ?? raw.toUpperCase()
}

export type MediaInfoField = { label: string; value: string }
export type MediaInfoSection = { title: string; selected?: boolean; fields: MediaInfoField[] }

export function sourceMediaInfo(source: MediaSourceInfo, index = 0): MediaInfoSection {
  const tracks = source.MediaStreams ?? []
  const fields: MediaInfoField[] = []
  const add = (label: string, ...parts: (string | false | null | undefined)[]) => {
    const value = parts.filter(Boolean).join(' · ')
    if (value) fields.push({ label, value })
  }

  const container = source.Container?.split(',')[0]?.trim().toUpperCase()
  add('Container', container, formatSize(source.Size), formatRate(source.Bitrate))

  const video = tracks.find(t => t.Type === 'Video')
  if (video) {
    const codec = cleanCodec(video.Codec)
    const profile = video.Profile?.trim()
    const level = positive(video.Level) ? 'L' + (video.Level >= 10 ? Number((video.Level / 10).toFixed(1)) : video.Level) : undefined
    const codecText = codec ? (profile ? `${codec} (${[profile, level].filter(Boolean).join(' ')})` : codec) : undefined
    const res = positive(video.Width) && positive(video.Height) ? `${video.Width} × ${video.Height}` : undefined
    const fps = video.ReferenceFrameRate || video.AverageFrameRate || video.RealFrameRate
    const range = rangeLabel(video) || 'SDR'
    add('Video', codecText, res, video.AspectRatio?.trim(),
      positive(fps) ? Number(fps.toFixed(3)) + ' fps' : undefined,
      video.IsInterlaced ? 'Interlaced' : undefined)
    add('Color', range, positive(video.BitDepth) ? video.BitDepth + '-bit' : undefined,
      video.PixelFormat?.trim(), video.ColorSpace?.trim(), formatRate(video.BitRate))
  }

  const audioTracks = tracks.filter(t => t.Type === 'Audio')
  audioTracks.forEach((t, i) => {
    const lang = t.Language?.trim().toUpperCase()
    const title = t.Title?.trim()
    const channels = t.ChannelLayout?.trim() || (positive(t.Channels) ? t.Channels + ' ch' : undefined)
    const sample = positive(t.SampleRate) ? Number((t.SampleRate / 1000).toFixed(1)) + ' kHz' : undefined
    const flags = [t.IsDefault && 'Default', t.IsForced && 'Forced'].filter(Boolean).join(', ')
    const name = title && (!lang || title.toLowerCase() !== lang.toLowerCase()) ? title : undefined
    add(audioTracks.length > 1 ? `Audio ${i + 1}` : 'Audio',
      lang, cleanCodec(t.Codec), channels, sample, formatRate(t.BitRate), name, flags)
  })

  const subTracks = tracks.filter(t => t.Type === 'Subtitle')
  if (subTracks.length) {
    const maxListed = 10
    const listed = subTracks.slice(0, maxListed).map(t => {
      const lang = t.Language?.trim().toUpperCase() || t.DisplayTitle?.trim() || 'Unknown'
      const flags = [t.IsDefault && 'Default', t.IsForced && 'Forced', t.IsHearingImpaired && 'SDH', t.IsExternal && 'External'].filter(Boolean).join(', ')
      return [lang, cleanCodec(t.Codec), flags].filter(Boolean).join(' · ')
    })
    if (subTracks.length > maxListed) listed.push(`+${subTracks.length - maxListed} more`)
    fields.push({ label: `Subtitles (${subTracks.length})`, value: listed.join('\n') })
  }

  return { title: source.Name?.trim() || 'Version ' + (index + 1), fields }
}

export function sourceSummary(source: MediaSourceInfo) {
  const tracks = source.MediaStreams ?? []
  return [sourceVideo(source),
    positive(source.Bitrate) && Number((source.Bitrate / 1_000_000).toFixed(2)) + ' Mbps',
    ...tracks.filter(t => t.Type === 'Audio').map(t => [
      'Audio', format(t.Codec), positive(t.Channels) && t.Channels + ' ch',
      positive(t.SampleRate) && t.SampleRate / 1000 + ' kHz'
    ].filter(Boolean).join(' · ')),
    'Subtitle tracks · ' + tracks.filter(t => t.Type === 'Subtitle').length
  ].filter(Boolean).join('\n')
}

// Only expose known formats and reasons. Raw metadata and stream URLs can contain credentials or paths.
export function playbackInformation({ source, method, reasons, audio, subtitle, burn, styled, pgs, imageSubtitle, forceHls, bitrate, speed }: Delivery) {
  const rows = [{ label: 'Play method', value: methods[method] }]
  const add = (label: string, ...parts: (string | undefined)[]) => {
    const value = parts.filter(Boolean).join(' · ')
    if (value) rows.push({ label, value })
  }
  if (method !== 'DirectPlay') {
    const known = Object.values(TranscodeReason).filter(key => reasons.includes(key))
    const why = known.map(key => key.replace(/([a-z])([A-Z])/g, (_, a, b) => a + ' ' + b.toLowerCase()))
    if (forceHls) why.unshift('Forced HLS')
    add('Reason', why.join(', ') || 'Not supplied by server')
  }

  const sound = source.MediaStreams?.find(track => track.Type === 'Audio' && track.Index === audio)
  add('Source video', sourceVideo(source))
  add('Requested limit', bitrateLabel(bitrate))
  if (positive(source.Bitrate)) add('Source bitrate', Number((source.Bitrate / 1_000_000).toFixed(2)) + ' Mbps')
  add('Audio track', audio != null ? '#' + audio : undefined, format(sound?.Codec),
    positive(sound?.Channels) ? sound.Channels + ' ch' : undefined)
  const imageKind = imageSubtitle ?? (pgs ? 'pgs' : undefined)
  const embeddedLabel = imageKind === 'vobsub' ? ' · Embedded VobSub' : imageKind === 'dvbsub' ? ' · Embedded DVBSub' : imageKind ? ' · Embedded PGS' : undefined
  add('Subtitles', subtitle === -1 ? 'Off' : '#' + subtitle + (burn ? ' · Server rendered' : styled ? ' · libass' : embeddedLabel ?? ' · WebVTT'))
  add('Speed', speed + '×')
  return rows
}

export type DebugTrack = {
  id: string
  type: 'VIDEO' | 'AUDIO' | 'TEXT'
  codec: string
  supported: string
  selected: boolean
  labels: string[]
}

export function debugTrackList(source: MediaSourceInfo, selectedAudio?: number, selectedSubtitle = -1): DebugTrack[] {
  const streams = source.MediaStreams ?? []
  const videoIndex = streams.find(s => s.Type === 'Video')?.Index
  const rows: DebugTrack[] = []
  for (const s of streams) {
    const type = s.Type === 'Video' ? 'VIDEO' : s.Type === 'Audio' ? 'AUDIO' : s.Type === 'Subtitle' ? 'TEXT' : undefined
    if (!type) continue
    const selected = type === 'VIDEO' ? s.Index === videoIndex
      : type === 'AUDIO' ? s.Index === selectedAudio
      : selectedSubtitle >= 0 && s.Index === selectedSubtitle
    const labels = [s.DisplayTitle?.trim() || s.Title?.trim(), s.Language?.toUpperCase()].filter((v): v is string => !!v)
    rows.push({
      id: s.Index != null ? String(s.Index) : '-',
      type,
      codec: (format(s.Codec) ?? s.Codec?.toUpperCase() ?? '-').slice(0, 16),
      supported: 'HANDLED',
      selected,
      labels: [...new Set(labels)]
    })
  }
  return rows
}

export type TranscodeDetails = {
  reasons: string
  container?: string
  videoCodec?: string
  videoDirect: boolean
  audioCodec?: string
  audioChannels?: number
  audioDirect: boolean
  bitrate?: number
  width?: number
  height?: number
}

export function transcodeDetails(source: MediaSourceInfo, method: Delivery['method'], reasons: string[],
  params: URLSearchParams, copying: boolean, forceHls: boolean, bitrate: number, audioDirect: boolean): TranscodeDetails | undefined {
  if (method === 'DirectPlay') return undefined
  const known = Object.values(TranscodeReason).filter(key => reasons.includes(key))
  const why = known.map(key => key.replace(/([a-z])([A-Z])/g, (_, a, b) => a + ' ' + b.toLowerCase()))
  if (forceHls) why.unshift('Forced HLS')
  const video = source.MediaStreams?.find(s => s.Type === 'Video')
  const maxCh = Number(params.get('TranscodingMaxAudioChannels'))
  return {
    reasons: why.join(', ') || 'Not supplied by server',
    container: 'HLS',
    videoCodec: format(params.get('VideoCodec')) ?? format(video?.Codec),
    videoDirect: copying,
    audioCodec: format(params.get('AudioCodec')),
    audioChannels: Number.isFinite(maxCh) && maxCh > 0 ? maxCh : undefined,
    audioDirect,
    bitrate: positive(bitrate) ? bitrate : undefined,
    width: positive(video?.Width) ? video.Width : undefined,
    height: positive(video?.Height) ? video.Height : undefined
  }
}
