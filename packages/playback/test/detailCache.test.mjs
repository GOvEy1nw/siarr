import { test } from 'node:test'
import assert from 'node:assert/strict'
import { collectionScopeKey, createDetailCache } from '../src/detailCache.ts'

const card = (id, overrides = {}) => ({
  id, type: 'Episode', title: id, name: id, overview: '', metadata: '',
  genres: [], directors: [], cast: [], studios: [],
  favorite: false, played: false, playable: true, resume: 0, duration: 100, versionCount: 1,
  ...overrides
})

test('detail cache merges scopes, similar, collections and supplements with LRU eviction', () => {
  const cache = createDetailCache(2)
  const s1 = card('show-1', { type: 'Series', playable: false })
  const ep1 = card('ep-1', { seriesId: 'show-1', seasonId: 'season-1' })
  const ep2 = card('ep-2', { seriesId: 'show-1', seasonId: 'season-2' })
  const sim = card('show-2', { type: 'Series', playable: false })
  const extra = card('extra-1', { type: 'Video' })

  cache.put('show-1', {
    item: s1,
    defaultScopeId: 'season-1',
    guide: { id: 'show-1', seasons: [card('season-1', { type: 'Season' })], scopeId: 'season-1', revision: 1, version: 0 },
    scope: { key: 'season-1', snapshot: { items: [ep1], next: undefined, consumed: 1, target: ep1 } }
  })
  cache.put('show-1', {
    similar: [sim],
    collections: [],
    scope: { key: 'season-2', snapshot: { items: [ep2], next: 24, consumed: 1, target: ep2 } },
    supplement: { id: 'season-1', extras: [extra], localTrailers: [] }
  })

  const hit = cache.get('show-1')
  assert.equal(hit?.item?.id, 'show-1')
  assert.equal(hit?.defaultScopeId, 'season-1')
  assert.deepEqual(hit?.scopes['season-1']?.items.map(c => c.id), ['ep-1'])
  assert.deepEqual(hit?.scopes['season-2']?.items.map(c => c.id), ['ep-2'])
  assert.deepEqual(hit?.similar?.map(c => c.id), ['show-2'])
  assert.deepEqual(hit?.collections, [])
  assert.deepEqual(hit?.supplements['season-1']?.extras.map(c => c.id), ['extra-1'])

  // Touching show-1 keeps it hot when show-3 evicts the oldest entry (show-2).
  cache.put('show-2', { item: sim })
  assert.ok(cache.get('show-1'))
  cache.put('show-3', { item: card('show-3', { type: 'Movie' }) })
  assert.ok(cache.get('show-1'))
  assert.equal(cache.get('show-2'), undefined)
  assert.ok(cache.get('show-3'))
})

test('detail cache patches watched/favorite mutations across all stored lists and clears cleanly', () => {
  const cache = createDetailCache(5)
  const ep = card('ep-1', { played: false, favorite: false, resume: 30 })
  const series = card('show-1', { type: 'Series', playable: false, favorite: false })
  cache.put('show-1', {
    item: series,
    guide: { id: 'show-1', seasons: [], nextUp: ep, target: ep, scopeId: 's1', revision: 1, version: 0 },
    scope: { key: 's1', snapshot: { items: [ep], target: ep } },
    similar: [card('other', { type: 'Series', playable: false, favorite: false })]
  })

  cache.patchCard(item => item.id === 'ep-1' ? { ...item, played: true, resume: 0 } : item.id === 'other' ? { ...item, favorite: true } : item)

  const hit = cache.get('show-1')
  assert.equal(hit?.scopes.s1.items[0].played, true)
  assert.equal(hit?.scopes.s1.items[0].resume, 0)
  assert.equal(hit?.scopes.s1.target?.played, true)
  assert.equal(hit?.guide?.nextUp?.played, true)
  assert.equal(hit?.similar?.[0].favorite, true)

  cache.clear()
  assert.equal(cache.get('show-1'), undefined)
})

test('collectionScopeKey distinguishes sort, order and watched filter', () => {
  const a = collectionScopeKey({ sort: 'Default', descending: false, played: 'any' })
  const b = collectionScopeKey({ sort: 'PremiereDate', descending: true, played: 'unplayed' })
  assert.notEqual(a, b)
})
