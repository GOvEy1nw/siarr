import { guideUrl, loadChannels, type Provider } from './iptv.ts'
import type { Programme } from './xmltv.ts'

type Catalogue = Awaited<ReturnType<typeof loadChannels>>
export type GuideBatch = { batch: string; time: number; count: number }
export type GuideStats = Partial<Record<'restore' | 'playlist' | 'connect' | 'read' | 'parse' | 'insert' | 'publish' | 'total' | 'window', number>>
export type GuideStore = {
  restore(owner: string, source: string): Promise<(GuideBatch & GuideStats & { catalogue: string }) | null>
  sync(id: string, owner: string, source: string, catalogue: string, url: string): Promise<GuideBatch & GuideStats>
  cancel(id: string): void
  forget(owner: string): Promise<void>
  window(owner: string, batch: string, channels: string[], start: number, stop: number): Promise<string>
}

export function guideOwner(profile: string, managed: boolean) {
  return JSON.stringify(['guide-v1', profile, managed])
}

export type PublishedGuide = GuideBatch & { owner: string; source: string; catalogue: Catalogue }
let sequence = 0

// A stale guide remains readable until both playlist and listings have been committed.
export async function syncGuide(store: GuideStore, owner: string, source: string, provider: Provider,
  signal: AbortSignal, hours: number, force: boolean, current: PublishedGuide | undefined,
  channels: () => Promise<Catalogue>, preview: (catalogue: Catalogue) => void,
  publish: (guide: PublishedGuide) => void, report: (stats: GuideStats) => void) {
  let previous = current?.source === source && current.owner === owner ? current : undefined
  if (!previous && !force) {
    // Treat an unreadable or incompatible snapshot as a miss. Manual refresh never depends on a read.
    try {
      const saved = await store.restore(owner, source)
      if (saved && !signal.aborted) {
        const catalogue: Catalogue = JSON.parse(saved.catalogue)
        if (Array.isArray(catalogue?.channels) && catalogue.channels.length && Array.isArray(catalogue.groups)) {
          previous = { owner, source, batch: saved.batch, time: saved.time, count: saved.count, catalogue }
          report({ restore: saved.restore })
        }
      }
    } catch { /* The authenticated network path can repair the cache. */ }
    if (signal.aborted) return
    if (previous) publish(previous)
  }
  const age = previous ? Date.now() - previous.time : Infinity
  if (previous && !force && age >= 0 && (!hours || age < hours * 3_600_000)) return
  const catalogue = await channels()
  if (signal.aborted) return
  if (!catalogue.channels.length) throw new Error('Empty channel list')
  if (!previous) preview(catalogue)
  const id = String(++sequence)
  const cancel = () => store.cancel(id)
  signal.addEventListener('abort', cancel)
  try {
    const result = await store.sync(id, owner, source, JSON.stringify(catalogue), guideUrl(provider))
    if (signal.aborted) return
    report(result)
    publish({ owner, source, batch: result.batch, time: result.time, count: result.count, catalogue })
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

export function decodeGuideWindow(raw: string) {
  const schedule = new Map<string, Programme[]>()
  for (const [channel, start, stop, title, description, subtitle] of JSON.parse(raw)) {
    const entries = schedule.get(channel) ?? []
    entries.push({ start, stop, title, description: description || undefined, subtitle: subtitle || undefined })
    schedule.set(channel, entries)
  }
  return schedule
}
