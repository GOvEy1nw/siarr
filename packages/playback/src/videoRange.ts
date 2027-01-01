import type { MediaStream } from '@jellyfin/sdk/lib/generated-client/models/media-stream'

export const hdrFormats = ['HDR10', 'HDR10Plus', 'HLG', 'DV5', 'DV7', 'DV8', 'DV10'] as const
export type NativeHdr = typeof hdrFormats[number]
export type HdrOverrides = Partial<Record<NativeHdr, 'enable' | 'disable'>>
export const hdrLabels: Record<NativeHdr, string> = {
  HDR10: 'HDR10', HDR10Plus: 'HDR10+', HLG: 'HLG',
  DV5: 'Dolby Vision 5', DV7: 'Dolby Vision 7', DV8: 'Dolby Vision 8', DV10: 'Dolby Vision 10'
}

export function parseHdrOverrides(input?: HdrOverrides): HdrOverrides {
  const result: HdrOverrides = {}
  for (const format of hdrFormats) {
    const mode = input?.[format]
    if (mode === 'enable' || mode === 'disable') result[format] = mode
  }
  return result
}

// The HEVC/AV1 base layer alone does not establish Dolby Vision support.
function dolbyVision(video: MediaStream, type: string, allowInvalid: boolean): 'DV5' | 'DV7' | 'DV8' | 'DV10' | 'Dolby Vision' {
  const codec = video.Codec?.toLowerCase()
  const level = video.DvLevel
  const experimental = allowInvalid && type === 'DOVIINVALID'
  const sdrBase = type === 'DOVIWITHSDR'
  if ((codec !== 'hevc' && codec !== 'av1') || video.BitDepth !== 10 ||
      (!experimental && video.VideoRange !== (sdrBase ? 'SDR' : 'HDR')) ||
      video.RpuPresentFlag !== 1 || video.BlPresentFlag !== 1 ||
      !level || !Number.isInteger(level) || level < 1 || level > 12) return 'Dolby Vision'
  // Only relax Jellyfin's range classification. Still require a usable base layer,
  // RPU, level, matching decoder and consistent enhancement-layer flags.
  if (experimental) {
    if (codec === 'av1' && video.DvProfile === 10 && !video.ElPresentFlag) return 'DV10'
    if (codec === 'hevc' && video.DvProfile === 7 && video.ElPresentFlag === 1) return 'DV7'
    if (codec === 'hevc' && video.DvProfile === 8 && video.ElPresentFlag === 0) return 'DV8'
  }
  const compatibility = video.DvBlSignalCompatibilityId
  if (codec === 'av1') {
    if (video.DvProfile !== 10 || video.ElPresentFlag) return 'Dolby Vision'
    if (type === 'DOVI' && compatibility === 0) return 'DV10'
    const transfer = type === 'DOVIWITHHLG' ? 'arib-std-b67' : 'smpte2084'
    if (!sdrBase && (video.ColorTransfer?.toLowerCase() !== transfer ||
        video.ColorSpace?.toLowerCase() !== 'bt2020nc' || video.ColorPrimaries?.toLowerCase() !== 'bt2020')) return 'Dolby Vision'
    if ((compatibility === 1 && (type === 'DOVIWITHHDR10' || type === 'DOVIWITHHDR10PLUS')) ||
        (compatibility === 4 && type === 'DOVIWITHHLG') || (compatibility === 2 && type === 'DOVIWITHSDR')) return 'DV10'
    return 'Dolby Vision'
  }
  if (video.DvProfile === 5 && type === 'DOVI' && compatibility === 0 && video.ElPresentFlag === 0) return 'DV5'
  const transfer = type === 'DOVIWITHHLG' ? 'arib-std-b67' : 'smpte2084'
  if (!sdrBase && (video.ColorTransfer?.toLowerCase() !== transfer ||
      video.ColorSpace?.toLowerCase() !== 'bt2020nc' || video.ColorPrimaries?.toLowerCase() !== 'bt2020')) return 'Dolby Vision'
  if (video.DvProfile === 7 && compatibility === 6 && video.ElPresentFlag === 1 &&
      (type === 'DOVIWITHEL' || type === 'DOVIWITHELHDR10PLUS')) return 'DV7'
  if (video.DvProfile === 8 && video.ElPresentFlag === 0 &&
      ((compatibility === 1 && (type === 'DOVIWITHHDR10' || type === 'DOVIWITHHDR10PLUS')) ||
       (compatibility === 4 && type === 'DOVIWITHHLG') || (compatibility === 2 && type === 'DOVIWITHSDR'))) return 'DV8'
  return 'Dolby Vision'
}

// Single-layer backward-compatible Dolby Vision (Profile 8 / Profile 10) can play on
// HDR10/HDR10+/HLG decoders when the device does not support Dolby Vision itself.
export function dvFallbackRanges(video?: MediaStream): NativeHdr[] {
  if (!video || (video.DvProfile !== 8 && video.DvProfile !== 10) || video.ElPresentFlag) return []
  const type = video.VideoRangeType?.toUpperCase() ?? ''
  if (type === 'DOVIWITHHDR10PLUS') return ['HDR10Plus', 'HDR10']
  if (type === 'DOVIWITHHDR10') return ['HDR10']
  if (type === 'DOVIWITHHLG') return ['HLG']
  return []
}

export function videoRange(video?: MediaStream, allowInvalid = false): NativeHdr | 'HDR' | 'Dolby Vision' | undefined {
  if (!video) return
  const type = video.VideoRangeType?.toUpperCase() ?? ''
  const transfer = video.ColorTransfer?.toLowerCase()
  if (video.DvProfile != null || video.DvVersionMajor != null || video.DvLevel != null ||
      video.DvBlSignalCompatibilityId != null || type.startsWith('DOVI') || /^(?:dvhe|dvh1|dvav|dva1|dovi|dav1)$/i.test(video.CodecTag ?? '')) {
    return dolbyVision(video, type, allowInvalid)
  }
  const pq = transfer === 'smpte2084'
  const hlg = transfer === 'arib-std-b67'
  const plus = video.Hdr10PlusPresentFlag === true || type === 'HDR10PLUS'
  if (!pq && !hlg && !plus && video.VideoRange !== 'HDR' && !/^(HDR|HLG)/.test(type)) return
  if (video.VideoRange === 'SDR' || type === 'SDR' || video.BitDepth !== 10 ||
    (video.ColorPrimaries && !/^bt2020$/i.test(video.ColorPrimaries))) return 'HDR'
  if (type === 'HLG') return !plus && (!transfer || hlg) ? 'HLG' : 'HDR'
  if (transfer && !pq) return 'HDR'
  if (plus) return 'HDR10Plus'
  return type === 'HDR10' ? 'HDR10' : 'HDR'
}

export function rangeLabel(video?: MediaStream) {
  const range = videoRange(video)
  return range && range !== 'HDR' && range !== 'Dolby Vision' ? hdrLabels[range] : range
}
