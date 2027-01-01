export type VttCue = {
  start: number
  end: number
  text: string
}

function parseTimestamp(raw: string): number | undefined {
  const clean = raw.trim().replace(',', '.')
  const parts = clean.split(':')
  if (parts.length < 2 || parts.length > 3) return undefined
  const nums = parts.map(Number)
  if (nums.some(n => !Number.isFinite(n) || n < 0)) return undefined
  return parts.length === 3
    ? nums[0] * 3600 + nums[1] * 60 + nums[2]
    : nums[0] * 60 + nums[1]
}

function cleanCueText(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, '')
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .join('\n')
    .trim()
}

export function parseWebVtt(raw: string): VttCue[] {
  const cues: VttCue[] = []
  const blocks = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split(/\n{2,}/)
  for (const block of blocks) {
    const lines = block.split('\n').map(l => l.trimEnd())
    const timingIndex = lines.findIndex(line => line.includes('-->'))
    if (timingIndex < 0) continue
    const header = lines.slice(0, timingIndex).join('\n').trim()
    if (/^(NOTE|STYLE|REGION)\b/i.test(header)) continue
    const [startRaw, rest] = lines[timingIndex].split('-->')
    if (!startRaw || !rest) continue
    const endRaw = rest.trim().split(/\s+/)[0]
    const start = parseTimestamp(startRaw)
    const end = parseTimestamp(endRaw)
    if (start === undefined || end === undefined || end <= start) continue
    const text = cleanCueText(lines.slice(timingIndex + 1).join('\n'))
    if (!text) continue
    cues.push({ start, end, text })
  }
  cues.sort((a, b) => a.start - b.start || a.end - b.end)
  return cues
}

export function activeCues(cues: readonly VttCue[], timeSeconds: number, delayMs = 0): string {
  if (!cues.length || !Number.isFinite(timeSeconds)) return ''
  // Positive delay shifts cues later in playback time, so query cues from (time - delay).
  const t = timeSeconds - delayMs / 1000
  const lines: string[] = []
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i]
    if (cue.start > t) break
    if (t < cue.end) lines.push(cue.text)
  }
  return lines.join('\n')
}
