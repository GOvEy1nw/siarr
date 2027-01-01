import type { Api } from '@jellyfin/sdk'
import { getDisplayPreferenceApi, getLibraryApi, getUserDataApi } from '@jellyfin/sdk/lib/utils/api/index.js'
import type { Card } from './library.ts'

function uuid(value?: string) {
  if (!value || !/^(?:[0-9a-f]{32}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i.test(value)) return
  return value.replace(/-/g, '').toLowerCase().replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')
}

export function dismissalKey(item: Card) {
  if (!item.continuation || !uuid(item.id)) return
  if (item.type === 'Movie') return uuid(item.id)
  if (item.type === 'Episode') return uuid(item.seriesId)
}

// Personal Siarr serializes java.time.LocalDateTime, without a zone.
function localTime(date: Date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, -1)
}

function decode(raw?: string | null) {
  const result = new Map<string, { key: string; time: string; at: number }>()
  if (raw == null) return result
  const stored = JSON.parse(raw)
  if (Object.keys(stored).length !== 1) throw new Error('Unsupported dismissal format')
  const { value } = stored
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid dismissal list')
  for (const [key, time] of Object.entries(value)) {
    const id = uuid(key)
    if (!id || typeof time !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?$/.test(time)) {
      throw new Error('Invalid dismissal entry')
    }
    const at = Date.parse(time.slice(0, 23))
    if (!Number.isFinite(at) || result.has(id)) throw new Error('Invalid dismissal date or duplicate')
    result.set(id, { key, time, at })
  }
  return result
}

export function dismissalsFor(api: Api, userId: string) {
  const preferences = getDisplayPreferenceApi(api)
  const scope = { userId, client: 'Siarr', displayPreferencesId: 'default' }
  async function read(signal: AbortSignal) {
    const { data } = await preferences.getDisplayPreferences(scope, { signal, timeout: 3500 })
    if (!data?.CustomPrefs || typeof data.CustomPrefs !== 'object' || Array.isArray(data.CustomPrefs)) {
      throw new Error('Display preferences unavailable')
    }
    return { data, entries: decode(data.CustomPrefs.removeNextUp) }
  }

  // All shelves in one refresh share a signal. Never reuse reads across accounts or refreshes.
  async function snapshot(signal: AbortSignal) {
    const entries = await read(signal).then(r => r.entries).catch(() => undefined)
    const latest = new Map<string, Promise<number>>()
    return async (item: Card) => {
      const id = dismissalKey(item)
      const removed = id && entries?.get(id)
      if (!id || !removed || Date.parse(item.lastPlayed ?? '') > removed.at) return true
      if (item.type !== 'Episode' || signal.aborted) return false
      // Next Up can be a new, unplayed episode after another episode was watched.
      let when = latest.get(id)
      if (!when) {
        when = getLibraryApi(api).getItems({
          userId, parentId: item.seriesId, recursive: true, includeItemTypes: ['Episode'], limit: 1,
          sortBy: ['DatePlayed'], sortOrder: ['Descending'], enableUserData: true, enableImages: false
        }, { signal, timeout: 3500 }).then(r => Date.parse(r.data.Items?.[0]?.UserData?.LastPlayedDate ?? '')).catch(() => NaN)
        latest.set(id, when)
      }
      return await when > removed.at
    }
  }

  const snapshots = new WeakMap<AbortSignal, ReturnType<typeof snapshot>>()
  let writing = false
  return {
    async visible(items: Card[], signal: AbortSignal) {
      if (!items.some(dismissalKey)) return items
      const view = snapshots.get(signal) ?? snapshot(signal)
      snapshots.set(signal, view)
      const keep = await view
      const result: Card[] = []
      // Bound requests for previously hidden shows while keeping the server's order.
      for (let i = 0; i < items.length; i += 3) {
        if (signal.aborted) throw new Error('Cancelled')
        const batch = items.slice(i, i + 3)
        const allowed = await Promise.all(batch.map(keep))
        result.push(...batch.filter((_, index) => allowed[index]))
      }
      return result
    },
    async dismiss(item: Card, signal: AbortSignal) {
      const id = dismissalKey(item)
      if (!id || signal.aborted || writing) throw new Error('Cannot dismiss this item')
      writing = true
      try {
        const { data, entries } = await read(signal)
        const value: Record<string, string> = {}
        for (const entry of entries.values()) value[entry.key] = entry.time
        value[entries.get(id)?.key ?? id] = localTime(new Date())
        const custom = { ...data.CustomPrefs, removeNextUp: JSON.stringify({ value }) }
        if (signal.aborted) throw new Error('Session changed')
        await preferences.updateDisplayPreferences({
          ...scope, displayPreferencesDto: { ...data, CustomPrefs: custom }
        }, { signal, timeout: 8000 })
        snapshots.delete(signal)
        if (item.type !== 'Episode' || signal.aborted) return true
        // Persist the dismissal first. Never clear progress if the preference could not be saved.
        return await getUserDataApi(api).markUnplayedItem({ itemId: item.id, userId }, { signal, timeout: 8000 })
          .then(() => true, () => false)
      } finally {
        writing = false
      }
    }
  }
}
