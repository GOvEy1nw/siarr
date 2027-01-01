import type { Card, CollectionOptions, SeasonGuide } from './library.ts'

export type CachedGuide = SeasonGuide & {
  id: string
  target?: Card
  consumed?: number
  revision: number
  version: number
}

export type ScopeSnapshot = {
  items: Card[]
  next?: number
  consumed?: number
  target?: Card
}

export type DetailSnapshot = {
  item?: Card
  guide?: CachedGuide
  defaultScopeId?: string
  scopes: Record<string, ScopeSnapshot>
  similar?: Card[]
  collections?: Card[]
  supplements: Record<string, { extras: Card[]; localTrailers: Card[] }>
}

export type DetailPatch = {
  item?: Card
  guide?: CachedGuide
  defaultScopeId?: string
  scope?: { key: string; snapshot: ScopeSnapshot }
  similar?: Card[]
  collections?: Card[]
  supplement?: { id: string; extras: Card[]; localTrailers: Card[] }
}

const maxEntries = 20
const maxSubEntries = 16

export function collectionScopeKey(options: CollectionOptions) {
  return `boxset:${options.sort}:${options.descending ? 'd' : 'a'}:${options.played}`
}

function trimRecord<T>(record: Record<string, T>, max: number) {
  const keys = Object.keys(record)
  for (let i = 0; i < keys.length - max; i++) delete record[keys[i]]
}

/** Hook-owned, bounded in-memory detail cache; cleared on sign-out or manual refresh, never global. */
export function createDetailCache(limit = maxEntries) {
  const entries = new Map<string, DetailSnapshot>()

  function touch(id: string, value: DetailSnapshot) {
    entries.delete(id)
    entries.set(id, value)
    while (entries.size > limit) entries.delete(entries.keys().next().value!)
  }

  return {
    get(id: string): DetailSnapshot | undefined {
      const hit = entries.get(id)
      if (!hit) return
      touch(id, hit)
      return hit
    },
    put(id: string, patch: DetailPatch) {
      const current = entries.get(id) ?? { scopes: {}, supplements: {} }
      const next: DetailSnapshot = {
        ...current,
        scopes: { ...current.scopes },
        supplements: { ...current.supplements }
      }
      if (patch.item !== undefined) next.item = patch.item
      if (patch.guide !== undefined) next.guide = patch.guide
      if (patch.defaultScopeId !== undefined) next.defaultScopeId = patch.defaultScopeId
      if (patch.similar !== undefined) next.similar = patch.similar
      if (patch.collections !== undefined) next.collections = patch.collections
      if (patch.scope) {
        delete next.scopes[patch.scope.key]
        next.scopes[patch.scope.key] = patch.scope.snapshot
        trimRecord(next.scopes, maxSubEntries)
      }
      if (patch.supplement) {
        delete next.supplements[patch.supplement.id]
        next.supplements[patch.supplement.id] = {
          extras: patch.supplement.extras,
          localTrailers: patch.supplement.localTrailers
        }
        trimRecord(next.supplements, maxSubEntries)
      }
      touch(id, next)
      return next
    },
    patchCard(update: (card: Card) => Card) {
      for (const [id, entry] of entries) {
        const scopes: Record<string, ScopeSnapshot> = {}
        for (const [key, scope] of Object.entries(entry.scopes)) {
          scopes[key] = {
            ...scope,
            items: scope.items.map(update),
            target: scope.target ? update(scope.target) : undefined
          }
        }
        const guide = entry.guide ? {
          ...entry.guide,
          seasons: entry.guide.seasons.map(update),
          season: entry.guide.season ? update(entry.guide.season) : undefined,
          nextUp: entry.guide.nextUp ? update(entry.guide.nextUp) : undefined,
          target: entry.guide.target ? update(entry.guide.target) : undefined
        } : undefined
        entries.set(id, {
          ...entry,
          item: entry.item ? update(entry.item) : undefined,
          guide,
          scopes,
          similar: entry.similar?.map(update),
          collections: entry.collections?.map(update)
        })
      }
    },
    clear() {
      entries.clear()
    }
  }
}
