import type { Programme } from './xmltv.ts'

export const halfHour = 30 * 60_000
export const pageLength = 6 * halfHour
export const dayLength = 48 * halfHour
export const lastPage = 7

export type GuideCell = Programme & {
  description: string
  time: string
  fraction: number
  future: boolean
  missing: boolean
}

function clock(time: number) {
  const date = new Date(time)
  return String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0')
}

export function guideWindow(now: number, page: number) {
  const start = Math.floor(now / halfHour) * halfHour + page * pageLength
  const date = new Date(start)
  const ticks = Array.from({ length: 6 }, (_, i) => start + i * halfHour)
  const labels = ticks.map(clock)
  return { start, end: start + pageLength, duration: pageLength, ticks, labels,
    date: date.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }) }
}

export function guideTimeline(now: number, hours = 24) {
  const start = Math.floor(now / halfHour) * halfHour
  const slots = Math.max(6, hours * 2)
  const duration = slots * halfHour
  const ticks = Array.from({ length: slots }, (_, i) => start + i * halfHour)
  const date = new Date(start)
  return { start, end: start + duration, duration, ticks, labels: ticks.map(clock),
    date: date.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }) }
}

// Keep the same instant when moving between rows with different programme lengths.
export function guideCellAtTime(cells: readonly GuideCell[], time: number) {
  return cells.find(cell => cell.start <= time && time < cell.stop) ??
    (time < (cells[0]?.start ?? time) ? cells[0] : cells[cells.length - 1])
}

// Clip display widths only. Details retain the original times, including programmes across midnight.
export function guideCellsInWindow(entries: Programme[] | undefined, start: number, duration: number,
  now: number, offsetMinutes: number, splitGapsMs?: number) {
  const end = start + duration
  const offset = offsetMinutes * 60_000
  const cells: GuideCell[] = []
  let cursor = start
  function add(until: number, programme?: Programme) {
    const from = programme ? programme.start + offset : cursor
    const to = programme ? programme.stop + offset : until
    cells.push({
      title: programme?.title ?? 'No listing', subtitle: programme?.subtitle,
      description: programme?.description ?? '',
      start: from, stop: to, time: clock(from) + ' – ' + clock(to),
      fraction: (until - cursor) / duration, future: from > now, missing: !programme
    })
    cursor = until
  }
  function addGap(until: number) {
    if (!splitGapsMs || splitGapsMs <= 0) { add(until); return }
    while (cursor < until) add(Math.min(until, cursor + splitGapsMs))
  }
  for (const entry of entries ?? []) {
    if (entry.start + offset >= end || cursor === end) break
    if (entry.stop + offset <= cursor) continue
    if (entry.start + offset > cursor) addGap(entry.start + offset)
    add(Math.min(end, entry.stop + offset), entry)
  }
  if (cursor < end) addGap(end)
  return cells
}

export function guideCells(entries: Programme[] | undefined, start: number, now: number, offsetMinutes: number) {
  return guideCellsInWindow(entries, start, pageLength, now, offsetMinutes)
}
