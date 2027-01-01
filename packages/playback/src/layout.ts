import type { Api } from '@jellyfin/sdk'
import { wallSorts } from './wall.ts'

const labels = {
  ContinueWatching: 'Continue watching', NextUp: 'Next up', ContinueWatchingCombined: 'Continue watching',
  NativeContinuation: 'Continue watching', RecentlyAdded: 'Recently added', RecentlyReleased: 'Brand new',
  TopUnwatched: 'Top unwatched', Suggestions: 'Suggestions', ByParent: 'Library', Collections: 'Collections',
  Genres: 'Genres', Composite: 'For you'
}

export type ManagedRow = {
  id: string; label: string; kind: keyof typeof labels; parentId?: string; limit: number
  recursive: boolean; wide: boolean; showViewMore: boolean; compositeId?: string
  defaultLimit?: true
}
export type Layout = { id: string; name: string; updatedAt?: number; revision: string; home: ManagedRow[]; hubs: Map<string, ManagedRow[]> }

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const text = (v: unknown) => typeof v === 'string' ? v.trim() : ''
const uuid = (v: unknown) => text(v).replace(/-/g, '').toLowerCase()

function rows(surface: unknown, scope: string): ManagedRow[] {
  if (!object(surface) || !Array.isArray(surface.rows)) throw new Error('Missing Manager rows')
  const ids = new Set<string>()
  const result: ManagedRow[] = []
  for (const row of surface.rows) {
    if (!object(row) || !object(row.config)) throw new Error('Invalid Manager row')
    const id = text(row.id)
    const config = row.config
    const kind = text(config.type) as ManagedRow['kind']
    const parentId = text(config.parentId) || (scope === 'home' ? undefined : scope)
    const limit = row.maxItems ?? 25
    // A new optional row type should not invalidate other rows or reveal hidden defaults.
    if (kind && !Object.prototype.hasOwnProperty.call(labels, kind)) continue
    if (!id || ids.has(id) || !kind ||
      typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 100 ||
      (parentId && !/^[0-9a-f]{32}$/.test(uuid(parentId))) ||
      (!parentId && !['ContinueWatching', 'NextUp', 'ContinueWatchingCombined', 'NativeContinuation', 'Composite'].includes(kind)) ||
      (kind === 'Composite' && (config.rowId !== id || scope !== 'home' || id === '.' || id === '..'))) {
      throw new Error('Invalid Manager row settings')
    }
    ids.add(id)
    result.push({
      id: 'managed:' + scope + ':' + id, label: text(row.titleOverride) || labels[kind],
      kind, parentId, limit, recursive: config.recursive === true,
      ...(row.maxItems == null ? { defaultLimit: true as const } : {}),
      compositeId: kind === 'Composite' ? id : undefined,
      showViewMore: row.showViewMore !== false && kind !== 'Composite',
      wide: object(config.viewOptions) && config.viewOptions.aspectRatio === 'WIDE'
    })
  }
  return result
}

export function parseLayout(data: unknown): Layout {
  if (!object(data) || data.schemaVersion !== 1 || !text(data.revision) || !object(data.profile) ||
    !text(data.profile.id) || !text(data.profile.name) || !object(data.hubs)) throw new Error('Invalid Manager profile')
  const hubs = new Map<string, ManagedRow[]>()
  for (const [key, value] of Object.entries(data.hubs)) {
    const id = uuid(key)
    if (!object(value) || !/^[0-9a-f]{32}$/.test(id) || id !== uuid(value.libraryId) || hubs.has(id)) {
      throw new Error('Invalid Manager hub')
    }
    hubs.set(id, rows(value, id))
  }
  return { id: text(data.profile.id), name: text(data.profile.name), revision: text(data.revision),
    updatedAt: Date.parse(text(data.profile.updatedAt)) || undefined, home: rows(data.home, 'home'), hubs }
}

export function surface(layout: Layout | undefined, tab: string) {
  if (tab === 'home') return layout?.home
  if (tab.startsWith('library:')) return layout?.hubs.get(uuid(tab.slice(8)))
}

const hubKinds = ['NativeContinuation', 'RecentlyReleased', 'RecentlyAdded', 'TopUnwatched', 'Suggestions'] as const

export function rowItems(value?: number) {
  return Number.isInteger(value) && value! >= 5 && value! <= 50 ? value! : 25
}

export function rowLimit(row: ManagedRow, value?: number): ManagedRow {
  return row.defaultLimit ? { ...row, limit: rowItems(value) } : row
}

export function libraryHub(layout: Layout | undefined, tab: string, type?: string) {
  if (!tab.startsWith('library:')) return
  const parentId = tab.slice(8)
  const configured = surface(layout, tab)
  const video = type === 'movies' || type === 'tvshows' || type === 'mixed' || type === 'unknown'
  if (!parentId || (!configured && !video)) return

  // Genre navigation sits beside All even when Manager only supplies media rows.
  // An explicitly empty hub keeps just the library and All, without fallback rows.
  const genres = configured?.find(row => row.kind === 'Genres')
  const media: ManagedRow[] = configured ? configured.filter(row => row.kind !== 'Genres')
    : hubKinds.map(kind => ({
      id: tab + ':' + kind, parentId, kind, label: labels[kind],
      recursive: true, wide: kind === 'NativeContinuation', showViewMore: true, limit: 25, defaultLimit: true
    }))
  return { parentId, media, sorts: wallSorts(type === 'tvshows'),
    genres: !!genres || (media.length > 0 && (video || type === 'homevideos')),
    genreLimit: genres?.showViewMore === false ? genres.limit : undefined }
}

export type LayoutStore = {
  serverId?: string
  read(key: string): Promise<string | null>
  write(key: string, value: string): Promise<void>
  remove(key: string): Promise<void>
}

const capabilities = 'composable-rows-v1,native-continuation-v1'

export function layoutKey(server: string, userId: string, serverId?: string) {
  return JSON.stringify(['layout-v1', serverId, server.replace(/\/+$/, ''), userId, capabilities])
}

export type LayoutResult = {
  source: 'server' | 'cache' | 'local' | 'unavailable'
  layout?: Layout
  refreshedAt?: number
}

function displayTime(time?: number) {
  return time && Number.isFinite(time) && time > 0 && time <= 8.64e15 ? new Date(time).toLocaleString() : 'Unknown'
}

export function layoutStatus(result: LayoutResult | undefined, refreshing: boolean) {
  const layout = result?.layout
  const cached = result?.source === 'cache'
  const fields = layout ? [
    { label: 'Profile', value: layout.name },
    { label: 'Source', value: cached ? 'Last known layout' : 'Siarr Manager' },
    { label: 'Updated', value: displayTime(layout.updatedAt) },
    { label: 'Last refreshed', value: displayTime(result?.refreshedAt) },
    { label: 'Revision', value: layout.revision }
  ] : []
  const message = !result ? 'Checking for a managed layout…'
    : cached ? 'Could not refresh Siarr Manager. Your saved layout may be out of date.'
    : layout ? 'Your server manages the rows on Home and assigned library pages.'
    : result.source === 'unavailable' ? 'Could not check Siarr Manager. Using the local layout for now.'
    : 'No managed layout is assigned. Siarr is using the local layout.'
  return { refreshing, fields, message }
}

export function layoutReader(api: Api, userId: string, store?: LayoutStore) {
  const key = layoutKey(api.basePath, userId, store?.serverId)
  let last: LayoutResult | undefined
  let generation = 0
  let readDisk = !!store
  let pending = Promise.resolve()
  return async (signal: AbortSignal, onCache?: (cached: LayoutResult) => void): Promise<LayoutResult | undefined> => {
    const request = ++generation
    const current = () => !signal.aborted && request === generation
    let settled = false
    const cached = store && readDisk ? (async (): Promise<LayoutResult | undefined> => {
      const raw = await store.read(key)
      const snapshot = raw && JSON.parse(raw)
      if (snapshot?.key === key) {
        return { source: 'cache', layout: parseLayout(snapshot.data), refreshedAt: snapshot.refreshedAt }
      }
    })() : Promise.resolve(undefined)
    // A disk preview must never overtake an authoritative response or a newer request.
    void cached.then(value => {
      if (value && onCache && !settled && current() && readDisk) onCache(value)
    }).catch(() => { /* Invalid storage or a preview callback cannot fail the network request. */ })
    try {
      const response = await api.axiosInstance.get(api.getUri('SiarrLayout/v1/layout'), {
        params: { capabilities },
        headers: { Authorization: api.authorizationHeader }, signal, timeout: 4000,
        validateStatus: status => status === 200 || status === 204 || status === 404
      })
      settled = true
      if (!current()) return
      const profile = response.status === 200 ? parseLayout(response.data) : undefined
      const result: LayoutResult = profile
        ? { layout: profile, refreshedAt: Date.now(), source: 'server' } : { source: 'local' }
      last = profile ? result : undefined
      readDisk = false
      // Finish accepted writes in order so an older save cannot undo a later removal.
      if (store) {
        pending = pending.then(() => profile
          ? store.write(key, JSON.stringify({ key, data: response.data, refreshedAt: result.refreshedAt }))
          : store.remove(key)).catch(() => {})
        await pending
      }
      return current() ? result : undefined
    } catch {
      settled = true
      if (!current()) return
      if (store && readDisk) {
        try {
          const value = await cached
          if (!current()) return
          if (readDisk) {
            if (value) last = value
            readDisk = false
          }
        } catch { /* Unavailable or invalid storage cannot replace a working layout. */ }
      }
      if (current()) return last ? { ...last, source: 'cache' } : { source: 'unavailable' }
    }
  }
}
