import type { Marker, Title } from './index.ts'
import type { SegmentType } from './controls.ts'

const names: Record<SegmentType, string> = {
  Intro: 'intro', Recap: 'recap', Outro: 'credits', Commercial: 'commercial', Preview: 'preview'
}
const titles: Record<SegmentType, string> = {
  Intro: 'Intro', Recap: 'Recap', Outro: 'Credits', Commercial: 'Commercial', Preview: 'Preview'
}

export function canAutoPlay(hours: number, lastInput: number, now: number) {
  return hours === 0 || (now >= lastInput && now - lastInput < hours * 3_600_000)
}

export function segmentAction(marker: Marker | undefined, next: Title | undefined, autoSkip: readonly SegmentType[],
  elapsed: number, left: number, skipOff: readonly SegmentType[] = []) {
  if (marker && skipOff.includes(marker.type)) return undefined
  // With no credits marker, follow the actual end of the video, even after a seek.
  const advance = next && (!marker || marker.type === 'Outro') ? next : undefined
  const auto = !!marker && autoSkip.includes(marker.type)
  const automatic = marker ? auto : !!advance
  const total = marker ? (auto ? 5 : 15) : 15
  const remainingExact = Math.max(0, Math.min(total, marker ? total - elapsed : left))
  const remaining = Math.ceil(remainingExact)
  const name = marker && names[marker.type]
  const title = marker && titles[marker.type]
  return {
    key: marker ? marker.type + marker.start : 'end',
    label: marker
      ? (automatic ? 'Skipping ' + name + ' in' : 'Skip ' + name + '?')
      : 'Next episode in',
    compactLabel: marker
      ? (automatic ? 'Skipping ' + title : 'Skip ' + title + '?')
      : 'Next Episode',
    automatic,
    total,
    remainingExact,
    remaining,
    tracksMediaTime: !marker,
    next: advance,
    finish: marker?.type === 'Outro' && !advance,
    seek: marker?.type === 'Outro' ? undefined : marker?.end
  }
}
