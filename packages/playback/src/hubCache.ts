import type { Card, LibraryRow, Shelf, Tab } from './library.ts'

export type HubCache = {
  read: (key: string) => Promise<string | null>
  write: (key: string, value: string | null) => Promise<void>
  active: boolean
}
export type HubRow = Tab | LibraryRow
export type HubSnapshot = { rows: Shelf[]; time: number }
export const hubCacheKey = 'hub-cache-v2'
export const hubCacheSize = 8
const maxChars = 2_000_000
const maxSnapshotChars = 250_000
const maxRows = 64
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const identifier = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,200}$/.test(value)
const strings = ['id', 'type', 'name', 'title', 'itemName', 'overview', 'metadata', 'runtime', 'episode', 'premiere',
  'episodeHeading', 'remaining', 'certificate', 'tagline', 'lastPlayed', 'seriesId', 'seasonId', 'posterHash', 'backdropHash'] as const
const numbers = ['artworkDate', 'resume', 'duration', 'year', 'rating', 'criticRating', 'seasonCount', 'seasonNumber', 'unplayed', 'versionCount'] as const
const booleans = ['favorite', 'played', 'playable', 'continuation', 'hasExtras', 'hasTrailer'] as const
const lists = ['genres', 'directors', 'cast', 'studios'] as const
const artwork = ['poster', 'backdrop', 'wide', 'seriesThumb', 'logo'] as const

function imageRoot(base: string) {
  try {
    const root = new URL(base.replace(/\/+$/, '') + '/')
    if (/^https?:$/.test(root.protocol) && !root.username && !root.password && !root.search && !root.hash) return root.href
  } catch { /* Invalid server addresses cannot supply cached artwork. */ }
}

// Snapshots contain only relative Jellyfin paths. Avoid running the URL polyfill for
// every image in every saved hub on the navigation thread during a cold launch.
type ImageMode = 'save' | 'validate' | 'restore'
function image(value: unknown, root: string | undefined, mode: ImageMode): string | undefined {
  if (!root || typeof value !== 'string' || value.length > 2000 || /[\\\s#]/.test(value)) return
  const relative = mode === 'save' && value.startsWith(root) ? value.slice(root.length) : value
  const split = relative.indexOf('?')
  const path = split < 0 ? relative : relative.slice(0, split)
  if (!/^Items\/[\w-]{1,200}\/Images\/(Primary|Thumb|Backdrop|Logo)(?:\/\d{1,2})?$/.test(path)) return
  const safe = new Map<string, string>()
  if (split >= 0) for (const pair of relative.slice(split + 1).split('&')) {
    if (/^(?:tag=[\w.-]{1,200}|(?:maxWidth|maxHeight|quality)=\d{1,4})$/.test(pair) ||
        /^format=(?:Webp|Png|Jpg)$/i.test(pair)) safe.set(pair.slice(0, pair.indexOf('=')), pair)
  }
  const params = safe.size ? '?' + [...safe.values()].join('&') : ''
  return (mode === 'restore' ? root : '') + path + params
}

function card(value: unknown, root: string | undefined, mode: ImageMode): Card | undefined {
  if (!object(value) || !identifier(value.id) || !['Movie', 'Series', 'Season', 'Episode', 'Video', 'BoxSet', 'Genre'].includes(String(value.type))) return
  const result: Record<string, unknown> = {}
  for (const key of strings) if (typeof value[key] === 'string') result[key] = value[key].slice(0, key === 'overview' ? 2048 : 512)
  for (const key of ['seriesId', 'seasonId']) if (result[key] !== undefined && !identifier(result[key])) delete result[key]
  for (const key of numbers) if (typeof value[key] === 'number' && Number.isFinite(value[key]) && value[key] >= 0) result[key] = value[key]
  for (const key of booleans) result[key] = value[key] === true
  for (const key of lists) result[key] = Array.isArray(value[key]) ? value[key].filter(v => typeof v === 'string').slice(0, 12).map(v => v.slice(0, 256)) : []
  for (const key of artwork) {
    const uri = image(value[key], root, mode)
    if (uri) result[key] = uri
  }
  result.name ??= 'Untitled'
  result.title ??= result.name
  result.overview ??= ''
  result.metadata ??= ''
  result.resume ??= 0
  result.duration ??= 0
  return result as Card
}

type StoredRow = { id: string; items: Card[]; more: boolean }
type Stored = { scope: string; time: number; rows: StoredRow[] }

function validScope(scope: string) {
  try {
    const value = JSON.parse(scope)
    if (!Array.isArray(value) || value.length !== 6 || value[0] !== 1 ||
      !/^(home|saved|library:[\w-]{1,200})$/.test(value[1]) || ![value[2], value[3]].every(v => v === null || (typeof v === 'string' && /^[\w.-]{1,256}$/.test(v))) ||
      !object(value[4]) || Object.keys(value[4]).sort().join() !== (value[1] === 'saved'
        ? 'itemsPerRow,nextUpDays,rewatchNextUp' : 'hidePlayedInLatest,itemsPerRow,nextUpDays,rewatchNextUp') ||
      (value[1] !== 'saved' && typeof value[4].hidePlayedInLatest !== 'boolean') ||
      typeof value[4].itemsPerRow !== 'number' || !Number.isInteger(value[4].itemsPerRow) || value[4].itemsPerRow < 5 || value[4].itemsPerRow > 50 ||
      typeof value[4].rewatchNextUp !== 'boolean' || typeof value[4].nextUpDays !== 'number' || !Number.isFinite(value[4].nextUpDays) ||
      !Array.isArray(value[5]) || value[5].length > maxRows) return false
    const keys = ['id', 'label', 'kind', 'parentId', 'limit', 'recursive', 'wide', 'showViewMore', 'compositeId', 'defaultLimit']
    return value[5].every(row => object(row) && typeof row.id === 'string' && /^[\w:.-]{1,400}$/.test(row.id) &&
      typeof row.label === 'string' && row.label.length <= 512 && Object.keys(row).every(key => keys.includes(key)) &&
      (row.parentId === undefined || identifier(row.parentId)) && (row.compositeId === undefined || identifier(row.compositeId)))
  } catch { return false }
}

function storedRows(value: unknown, root: string | undefined): StoredRow[] | undefined {
  if (!Array.isArray(value) || value.length > maxRows) return
  const result: StoredRow[] = []
  for (const row of value) {
    if (!object(row) || typeof row.id !== 'string' || !/^[\w:.-]{1,400}$/.test(row.id) ||
      !Array.isArray(row.items) || row.items.length > 100) return
    const items = row.items.flatMap(value => {
      const safe = card(value, root, 'validate')
      return safe ? [safe] : []
    })
    result.push({ id: row.id, items, more: row.more === true })
  }
  return result
}

function encode(scope: string, rows: Shelf[], root: string | undefined) {
  if (rows.length > maxRows || rows.some(row => row.items.length > 101)) return
  const entry: Stored = { scope, time: Date.now(), rows: rows.map(row => ({
    id: row.id, items: [], more: false
  })) }
  // Fill across rows first so one long rail cannot crowd out the rest of Home.
  let remaining = maxSnapshotChars - JSON.stringify(entry).length
  if (remaining < 0) return
  const width = Math.max(0, ...rows.map(row => row.items.length))
  for (let column = 0; column < width; column++) {
    for (const [index, row] of rows.entries()) {
      if (column >= row.items.length) continue
      const item = card(row.items[column], root, 'save')
      if (!item) continue
      const saved = entry.rows[index].items
      remaining -= JSON.stringify(item).length + (saved.length ? 1 : 0)
      if (remaining < 0) return entry
      saved.push(item)
    }
  }
  // Suggestions use the complete set of picks to build View more.
  rows.forEach((row, index) => {
    entry.rows[index].more = row.items.some(item => item.type === 'Browse' && !!item.explore)
  })
  return entry
}

function restore(value: unknown, plan: HubRow[], root: string | undefined): Shelf[] | undefined {
  if (!Array.isArray(value) || value.length > maxRows || plan.length > maxRows) return
  const rows: Shelf[] = []
  for (const source of plan) {
    const row = value.find(row => object(row) && row.id === source.id)
    if (!object(row) || !Array.isArray(row.items) || row.items.length > 100) continue
    const items = row.items.flatMap(value => { const safe = card(value, root, 'restore'); return safe ? [safe] : [] })
    if ('kind' in source) {
      if (source.kind === 'Genres') for (const item of items) item.explore = { row: source, genre: item.id, label: item.name }
      if (row.more === true && source.showViewMore) items.push({
        id: 'more:' + source.id, type: 'Browse', title: 'View more', name: 'View more', overview: '', metadata: source.label,
        explore: { row: source, label: source.label, picks: source.kind === 'Suggestions' ? items.slice() : undefined },
        genres: [], directors: [], cast: [], studios: [], favorite: false, played: false, playable: false, resume: 0, duration: 0, versionCount: 0
      })
    }
    if (items.length) rows.push({ ...source, items })
  }
  return rows
}

export function hubScope(tab: string, plan: HubRow[], layout: { id: string; revision: string } | undefined,
  preferences: { itemsPerRow: number; rewatchNextUp: boolean; nextUpDays: number }, hidePlayedInLatest = false) {
  // Older Home and library snapshots cannot tell us which server filter was applied.
  const filters = tab === 'saved' ? preferences : { ...preferences, hidePlayedInLatest }
  return JSON.stringify([1, tab, layout?.id, layout?.revision, filters, plan])
}

function validGenreKey(key: unknown): key is string {
  return typeof key === 'string' && /^[\w-]{1,200}:(?:\d{1,4})?$/.test(key)
}

function storedGenres(value: unknown): Tab[] | undefined {
  if (!Array.isArray(value) || value.length > 200) return
  const out: Tab[] = []
  for (const item of value) {
    if (!object(item) || typeof item.id !== 'string' || !/^genre:[\w-]{1,200}$/.test(item.id) ||
      typeof item.label !== 'string' || !item.label.trim() || item.label.length > 200) return
    out.push({ id: item.id, label: item.label })
  }
  return out
}

/** One instance belongs to one Client/library and its account-bound storage. */
export function hubCacheFor(store: HubCache | undefined, base: string) {
  const root = imageRoot(base)
  let active = store?.active ?? true
  let generation = 0
  let disk: Promise<void> | undefined
  let pending = Promise.resolve()
  let dirty = false
  const memory = new Map<string, HubSnapshot>()
  const records = new Map<string, Stored>()
  const genreMemory = new Map<string, Tab[]>()
  const genreRecords = new Map<string, Tab[]>()
  // Keep the complete live shelves even when only a preview fits on disk.
  function remember(scope: string, rows: Shelf[], time = 0) {
    if (!active || rows.length > maxRows || rows.some(row => row.items.length > 101)) return
    const value = { rows: rows.filter(row => row.items.length), time }
    memory.delete(scope)
    memory.set(scope, value)
    while (memory.size > hubCacheSize) memory.delete(memory.keys().next().value!)
    return value
  }
  function peek(scope: string, plan?: HubRow[]) {
    const hit = memory.get(scope)
    if (hit) {
      memory.delete(scope)
      memory.set(scope, hit)
      return hit
    }
    if (!active || !plan) return
    const entry = records.get(scope)
    const rows = entry && restore(entry.rows, plan, root)
    // Restored and interrupted loads always refresh.
    if (rows) return remember(scope, rows)
  }
  function persist() {
    if (!store || !active || !dirty) return
    dirty = false
    const epoch = generation
    const serialize = () => (records.size || genreRecords.size)
      ? JSON.stringify({
          version: 2,
          entries: [...records.values()],
          ...(genreRecords.size ? { genres: Object.fromEntries(genreRecords) } : {})
        })
      : null
    let value = serialize()
    while (value && value.length > maxChars && records.size) {
      const oldest = records.keys().next().value!
      records.delete(oldest)
      value = serialize()
    }
    while (value && value.length > maxChars && genreRecords.size) {
      const oldest = genreRecords.keys().next().value!
      genreRecords.delete(oldest)
      value = serialize()
    }
    pending = pending.then(async () => {
      if (generation !== epoch || !active) { dirty = true; return }
      await store.write(hubCacheKey, value)
    }).catch(() => { dirty = true })
  }
  async function load() {
    if (disk || !store || !active) return disk
    const epoch = generation
    disk = (async () => {
      try {
        const raw = await store.read(hubCacheKey)
        if (epoch !== generation || !active || !raw || raw.length > maxChars) return
        const value = JSON.parse(raw)
        if (!object(value) || value.version !== 2 || !Array.isArray(value.entries) || value.entries.length > hubCacheSize) return
        for (const entry of value.entries) if (object(entry) && typeof entry.scope === 'string' && entry.scope.length < 50_000 && validScope(entry.scope) &&
          typeof entry.time === 'number' && Number.isFinite(entry.time) && entry.time > 0 && entry.time <= Date.now() && Array.isArray(entry.rows)) {
          const rows = storedRows(entry.rows, root)
          const safe = rows && { scope: entry.scope, time: entry.time, rows }
          if (safe && !records.has(entry.scope) && JSON.stringify(safe).length <= maxSnapshotChars) records.set(entry.scope, safe)
        }
        if (object(value.genres)) {
          for (const [gKey, gVal] of Object.entries(value.genres).slice(0, 32)) {
            if (!validGenreKey(gKey) || genreRecords.has(gKey)) continue
            const safeGenres = storedGenres(gVal)
            if (safeGenres) {
              genreRecords.set(gKey, safeGenres)
              if (!genreMemory.has(gKey)) genreMemory.set(gKey, safeGenres)
            }
          }
        }
      } catch { /* A bad or unavailable disk cache must not block browsing. */ }
      finally { if (!active && epoch === generation) disk = undefined }
    })()
    return disk
  }
  return {
    setActive(value: boolean) { active = value; if (active) persist() },
    clear() {
      generation++
      memory.clear()
      records.clear()
      genreMemory.clear()
      genreRecords.clear()
      disk = Promise.resolve()
      dirty = true
      persist()
    },
    peekGenres(key: string): Tab[] | undefined {
      const hit = genreMemory.get(key)
      if (hit) return hit
      if (!active) return
      const stored = genreRecords.get(key)
      if (stored) {
        genreMemory.set(key, stored)
        return stored
      }
    },
    async getGenres(key: string): Promise<Tab[] | undefined> {
      const hit = genreMemory.get(key)
      if (hit) return hit
      const epoch = generation
      await load()
      if (!active || epoch !== generation) return
      return genreMemory.get(key) ?? genreRecords.get(key)
    },
    putGenres(key: string, options: Tab[]): boolean {
      if (!active || !validGenreKey(key)) return false
      const safe = storedGenres(options)
      if (!safe) return false
      const prev = genreMemory.get(key)
      const unchanged = !!prev && prev.length === safe.length &&
        prev.every((entry, idx) => entry.id === safe[idx].id && entry.label === safe[idx].label)
      genreMemory.delete(key)
      genreMemory.set(key, safe)
      while (genreMemory.size > 32) genreMemory.delete(genreMemory.keys().next().value!)
      if (!unchanged || !genreRecords.has(key)) {
        genreRecords.delete(key)
        genreRecords.set(key, safe)
        while (genreRecords.size > 32) genreRecords.delete(genreRecords.keys().next().value!)
        dirty = true
        persist()
      }
      return !unchanged
    },
    // A playback update or a manual refresh expires freshness without blanking other hubs.
    invalidate() { for (const value of memory.values()) value.time = 0 },
    patchRows(update: (rows: Shelf[]) => Shelf[]) {
      for (const [scope, snapshot] of memory) {
        memory.set(scope, { ...snapshot, rows: update(snapshot.rows).filter(row => row.items.length) })
      }
    },
    peek, remember,
    fresh(scope: string) { const value = memory.get(scope); return !!value && Date.now() - value.time < 60_000 },
    async get(scope: string, plan: HubRow[]): Promise<HubSnapshot | undefined> {
      const hit = memory.get(scope)
      if (hit) return hit
      const epoch = generation
      await load()
      if (!active || epoch !== generation) return
      return peek(scope, plan)
    },
    put(scope: string, rows: Shelf[]) {
      if (!active) return
      remember(scope, rows, Date.now())
      if (!validScope(scope)) return
      const encoded = encode(scope, rows, root)
      if (!encoded) return
      records.delete(scope)
      records.set(scope, encoded)
      while (records.size > hubCacheSize) records.delete(records.keys().next().value!)
      dirty = true
      persist()
    },
    flushed: () => pending
  }
}

export function isPlaybackCompleted(position: number, duration: number, ended: boolean) {
  return ended || (duration > 0 && position >= duration * 0.9)
}

export function applyPlaybackToShelves(
  rows: Shelf[],
  itemId: string,
  updateCard: (card: Card) => Card,
  completed: boolean,
  replacement?: Card
): Shelf[] {
  return rows.map(row => {
    const continuationRow = row.id === 'resume' || row.id === 'next' || row.items.some(card => card.continuation)
    if (!continuationRow || !completed) {
      return { ...row, items: row.items.map(updateCard) }
    }
    const items: Card[] = []
    const seen = new Set<string>()
    for (const card of row.items) {
      if (card.id === itemId) {
        if (replacement && !seen.has(replacement.id)) {
          seen.add(replacement.id)
          items.push({ ...replacement, continuation: true })
        }
        continue
      }
      if (replacement && card.id === replacement.id && seen.has(replacement.id)) continue
      seen.add(card.id)
      items.push(updateCard(card))
    }
    return { ...row, items }
  }).filter(row => row.items.length > 0)
}

export function retainHubFocus(previous: Shelf[], next: Shelf[], selected?: { row: string; id: string; automatic?: boolean }) {
  // TV focus can land on the first cached poster before the server responds.
  // Only a deliberate selection should pin a removed card through a refresh,
  // and never resurrect a finished/dismissed continuation item back into Continue/Next Up.
  if (!selected || selected.automatic) return next
  const old = previous.find(row => row.id === selected.row)
  const index = old?.items.findIndex(item => item.id === selected.id) ?? -1
  if (!old || index < 0) return next
  if (old.items[index]?.continuation) return next
  if (!next.some(row => row.id === selected.row)) {
    const rows = next.slice()
    rows.splice(Math.min(previous.indexOf(old), rows.length), 0, old)
    return rows
  }
  return next.map(row => {
    if (row.id !== selected.row || row.items.some(item => item.id === selected.id)) return row
    const items = row.items.slice()
    items.splice(Math.min(index, items.length), 0, old.items[index])
    return { ...row, items }
  })
}

export async function preloadHubs<T>(values: T[], signal: AbortSignal, active: () => boolean, load: (value: T) => Promise<void>) {
  for (const value of values.slice(0, hubCacheSize - 1)) {
    if (signal.aborted || !active()) return
    await load(value)
  }
}

export function hubAccessDenied(error: unknown) {
  return object(error) && object(error.response) && (error.response.status === 401 || error.response.status === 403)
}

function waitRetry(ms: number, signal: AbortSignal) {
  return new Promise<void>(resolve => {
    if (signal.aborted || ms <= 0) return resolve()
    const onAbort = () => { clearTimeout(timer); resolve() }
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve() }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export async function loadHubRows(plan: HubRow[], signal: AbortSignal, active: () => boolean,
  load: (row: HubRow) => Promise<Card[]>, update: (row: HubRow, items: Card[]) => void,
  publish: () => void = () => {}, failed: (error: unknown, row: HubRow) => void = () => {},
  beforeBatch?: () => Promise<void>, retryDelayMs = 450) {
  let complete = true
  const current = () => !signal.aborted && active()
  for (let index = 0; index < plan.length && current(); index += 3) {
    if (beforeBatch) {
      await beforeBatch()
      if (!current()) return false
    }
    await Promise.all(plan.slice(index, index + 3).map(async row => {
      try {
        const items = await load(row)
        if (current()) update(row, items)
      } catch (firstError) {
        if (!current() || hubAccessDenied(firstError)) {
          complete = false
          if (current()) failed(firstError, row)
          return
        }
        // Retry once after a short backoff to absorb dropped mobile/wake sockets silently.
        await waitRetry(retryDelayMs, signal)
        if (!current()) { complete = false; return }
        try {
          const items = await load(row)
          if (current()) update(row, items)
        } catch (error) {
          complete = false
          if (current()) failed(error, row)
        }
      }
    }))
    if (current()) publish()
  }
  return complete && current()
}
