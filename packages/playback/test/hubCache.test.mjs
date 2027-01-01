import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyPlaybackToShelves, hubAccessDenied, hubCacheFor, hubCacheKey, hubCacheSize, hubScope, isPlaybackCompleted, loadHubRows, preloadHubs, retainHubFocus } from '../src/hubCache.ts'

const base = 'https://media.invalid/jf'
const preferences = { itemsPerRow: 25, rewatchNextUp: false, nextUpDays: -1 }
const plan = [{ id: 'recent', label: 'Recent', kind: 'RecentlyAdded', limit: 25, wide: false, recursive: true, showViewMore: true }]
const scope = (tab = 'home', revision = 'first', prefs = preferences) => hubScope(tab, plan, { id: 'layout', revision }, prefs)
const item = id => ({ id, type: 'Movie', name: id, title: id, overview: 'A film', metadata: '', genres: [], directors: [], cast: [], studios: [],
  favorite: false, played: false, playable: true, resume: 12, duration: 90 })
const rows = id => [{ ...plan[0], items: [item(id)] }]
const turn = () => new Promise(resolve => setImmediate(resolve))
function deferred() {
  let resolve
  const promise = new Promise(yes => { resolve = yes })
  return { promise, resolve }
}
function storage() {
  const data = new Map(), writes = []
  return { data, writes, active: true, read: async key => data.get(key) ?? null,
    write: async (key, value) => { writes.push([key, value]); if (value === null) data.delete(key); else data.set(key, value) } }
}

test('hiding watched titles isolates Home and library rows without invalidating favourites', async () => {
  const store = storage(), first = hubCacheFor(store, base)
  const key = (tab, hide) => hubScope(tab, plan, undefined, preferences, hide)
  for (const tab of ['home', 'library:films']) {
    first.put(key(tab, false), rows('watched'))
    assert.equal(first.peek(key(tab, true)), undefined)
    first.put(key(tab, true), rows('unseen'))
  }
  await first.flushed()
  const restarted = hubCacheFor(store, base)
  for (const tab of ['home', 'library:films']) {
    assert.equal((await restarted.get(key(tab, true), plan)).rows[0].items[0].id, 'unseen')
    assert.equal((await restarted.get(key(tab, false), plan)).rows[0].items[0].id, 'watched')
  }
  assert.equal(key('saved', true), key('saved', false))
})

test('hot restore and account-bound disk restore require matching layout, preferences and scope', async () => {
  const store = storage(), first = hubCacheFor(store, base)
  first.put(scope(), rows('movie'))
  assert.equal(first.peek(scope()).rows[0].items[0].id, 'movie')
  assert.equal(first.fresh(scope()), true)
  await first.flushed()
  assert.deepEqual([...store.data.keys()], [hubCacheKey])
  const restarted = hubCacheFor(store, base)
  assert.equal(restarted.peek(scope()), undefined)
  assert.equal((await restarted.get(scope(), plan)).rows[0].items[0].id, 'movie')
  assert.equal(restarted.fresh(scope()), false)
  for (const other of [scope('library:other'), scope('home', 'changed'), scope('home', 'first', { ...preferences, itemsPerRow: 30 })]) {
    assert.equal(await restarted.get(other, plan), undefined)
  }
  assert.equal(await hubCacheFor(storage(), base).get(scope(), plan), undefined)
})

test('My Stuff restores View more for the same library set and never persists filtered terms', async () => {
  const store = storage(), cache = hubCacheFor(store, base)
  const row = { ...plan[0], id: 'saved:films', kind: 'Saved', parentId: 'films' }
  const key = hubScope('saved', [row], undefined, preferences)
  const shelf = { ...row, items: [{ ...item('one'), favorite: true }, { type: 'Browse', explore: { row } }] }
  cache.put(key, [shelf])
  cache.put(hubScope('saved', [{ ...row, searchTerm: 'private word' }], undefined, preferences), [shelf])
  await cache.flushed()
  assert.ok(!store.data.get(hubCacheKey).includes('private word'))
  const next = hubCacheFor(store, base)
  const saved = await next.get(key, [row])
  assert.equal(saved.rows[0].items[1].explore.row.parentId, 'films')
  assert.equal(await next.get(hubScope('saved', [], undefined, preferences), []), undefined)
})

test('large hubs keep bounded row previews without treating partial rows as fresh', async () => {
  const store = storage(), cache = hubCacheFor(store, base)
  const layout = Array.from({ length: 10 }, (_, i) => ({ ...plan[0], id: 'row' + i }))
  const key = hubScope('home', layout, undefined, preferences)
  const hub = layout.map(row => ({ ...row, items: Array.from({ length: 25 }, (_, i) => ({
    ...item(row.id + '-' + i), overview: 'x'.repeat(1800)
  })) }))
  cache.remember(key, hub.slice(0, 1))
  assert.equal(cache.peek(key).rows.length, 1)
  assert.equal(cache.fresh(key), false)
  cache.put(key, hub.slice(0, 1))
  assert.equal(cache.fresh(key), true)
  cache.put(key, hub)
  await cache.flushed()
  assert.equal(cache.fresh(key), true)
  assert.deepEqual(cache.peek(key).rows, hub)
  cache.invalidate()
  assert.equal(cache.fresh(key), false)
  assert.deepEqual(cache.peek(key).rows, hub)
  assert.ok(JSON.parse(store.data.get(hubCacheKey)).entries.every(entry => JSON.stringify(entry).length <= 250000))
  assert.equal(hub[0].items.length, 25)
  const owner = hubCacheFor(store, base)
  const saved = await owner.get(key, layout)
  assert.deepEqual(saved.rows.map(row => row.id), layout.map(row => row.id))
  for (const row of saved.rows) {
    assert.ok(row.items.length >= 8 && row.items.length < 25)
    assert.deepEqual(row.items.map(i => i.id), row.items.map((_, i) => row.id + '-' + i))
  }
  assert.equal(owner.peek(key), saved)
  assert.equal(owner.fresh(key), false)
})

test('disk snapshots whitelist cards, rebuild actions, and cannot replay credentials or foreign image paths', async () => {
  const store = storage(), cache = hubCacheFor(store, base)
  const cards = [{ ...item('movie'), poster: base + '/Items/movie/Images/Primary?tag=poster&api_key=secret&maxWidth=400',
    backdrop: 'https://foreign.invalid/Items/movie/Images/Backdrop', wide: 'file:///private/media.jpg',
    token: 'secret-token', headers: { Authorization: 'private-key' }, path: '/private/media.mp4', action() {} },
  { ...item('more'), type: 'Browse', explore: { row: plan[0], label: 'Recent', function: () => {} } }]
  cache.put(scope(), [{ ...plan[0], items: cards }])
  await cache.flushed()
  const raw = store.data.get(hubCacheKey)
  assert.doesNotMatch(raw, /secret|private|Authorization|api_key|foreign|file:|function|https:/)
  const restored = (await hubCacheFor(store, base).get(scope(), plan)).rows[0].items
  assert.equal(restored[0].poster, base + '/Items/movie/Images/Primary?tag=poster&maxWidth=400')
  assert.equal(restored[0].backdrop, undefined)
  assert.equal(restored[0].wide, undefined)
  assert.equal(restored[1].explore.row, plan[0])
  assert.equal(restored[1].type, 'Browse')
  const saved = JSON.parse(raw)
  const first = saved.entries[0].rows[0].items[0]
  first.poster = 'Items/movie/Images/Primary?tag=t&quality=75&format=Webp&api_key=secret'
  first.wide = base + '/Items/movie/Images/Thumb'
  first.backdrop = 'Items/../Images/Backdrop/0'
  first.logo = '//foreign.invalid/Items/movie/Images/Logo'
  store.data.set(hubCacheKey, JSON.stringify(saved))
  const [safe] = (await hubCacheFor(store, base + '/').get(scope(), plan)).rows[0].items
  assert.equal(safe.poster, base + '/Items/movie/Images/Primary?tag=t&quality=75&format=Webp')
  assert.equal(safe.wide, undefined)
  assert.equal(safe.backdrop, undefined)
  assert.equal(safe.logo, undefined)
})

test('one bounded storage key and eight hot scopes; clearing cannot be undone by an older disk read', async () => {
  const store = storage(), cache = hubCacheFor(store, base)
  for (let i = 0; i < hubCacheSize + 1; i++) cache.put(scope('library:lib' + i), rows('movie' + i))
  await cache.flushed()
  assert.equal(cache.peek(scope('library:lib0')), undefined)
  assert.equal(JSON.parse(store.data.get(hubCacheKey)).entries.length, hubCacheSize)
  const saved = store.data.get(hubCacheKey), disk = deferred()
  const delayed = hubCacheFor({ ...store, read: () => disk.promise }, base)
  const old = delayed.get(scope('library:lib8'), plan)
  delayed.clear()
  disk.resolve(saved)
  assert.equal(await old, undefined)
  await delayed.flushed()
  assert.equal(store.data.has(hubCacheKey), false)
})

test('pausing prevents disk/cache work and aborted row loads cannot publish or continue preloading', async () => {
  const store = storage(), cache = hubCacheFor(store, base)
  cache.setActive(false)
  cache.put(scope(), rows('paused'))
  assert.equal(await cache.get(scope(), plan), undefined)
  assert.deepEqual(store.writes, [])
  cache.setActive(true)
  cache.put(scope(), rows('active'))
  await cache.flushed()
  assert.equal(cache.peek(scope()).rows[0].items[0].id, 'active')
  const response = deferred(), controller = new AbortController(), published = []
  const pending = loadHubRows(plan, controller.signal, () => true, () => response.promise, (...args) => published.push(args))
  controller.abort()
  response.resolve([item('late')])
  assert.equal(await pending, false)
  assert.deepEqual(published, [])
})

test('opening a hub during an idle wait cancels its remaining speculative row batches', async () => {
  const controller = new AbortController()
  const pending = deferred(), started = []
  const rows = Array.from({ length: 6 }, (_, i) => ({ id: String(i) }))
  const load = loadHubRows(rows, controller.signal, () => true, async row => {
    started.push(row.id)
    return []
  }, () => {}, undefined, undefined, async () => {
    if (started.length) await pending.promise
  })
  await turn()
  assert.deepEqual(started, ['0', '1', '2'])
  controller.abort()
  pending.resolve()
  assert.equal(await load, false)
  assert.equal(started.length, 3)
})

test('preloads are sequential and bounded, while row requests are at most three and failures settle before continuing', async () => {
  let active = true, concurrent = 0, peak = 0
  const started = [], first = deferred(), controller = new AbortController()
  const preload = preloadHubs(['first', 'second', 'third'], controller.signal, () => active, async id => {
    started.push(id)
    if (id === 'first') await first.promise
  })
  await turn()
  assert.deepEqual(started, ['first'])
  active = false
  first.resolve()
  await preload
  assert.deepEqual(started, ['first'])
  const many = Array.from({ length: 12 }, (_, i) => String(i)), bounded = []
  await preloadHubs(many, controller.signal, () => true, async id => { bounded.push(id) })
  assert.equal(bounded.length, hubCacheSize - 1)
  const requests = Array.from({ length: 7 }, (_, i) => ({ id: String(i), label: String(i) })), updates = [], errors = []
  const complete = await loadHubRows(requests, controller.signal, () => true, async row => {
    concurrent++
    peak = Math.max(peak, concurrent)
    await turn()
    concurrent--
    if (row.id === '1') throw new Error('row failed')
    return [item(row.id)]
  }, row => updates.push(row.id), () => {}, () => errors.push(true))
  assert.equal(peak, 3)
  assert.equal(complete, false)
  assert.equal(updates.length, 6)
  assert.equal(errors.length, 1)
})

test('explicit access denial is distinct from a transient row failure', async () => {
  const signal = new AbortController().signal
  const blocked = []
  const attempts = new Map()
  await loadHubRows([{ id: 'one' }, { id: 'two' }, { id: 'three' }], signal, () => true,
    async row => {
      attempts.set(row.id, (attempts.get(row.id) ?? 0) + 1)
      throw { response: { status: row.id === 'one' ? 503 : row.id === 'two' ? 403 : 401 } }
    },
    () => assert.fail('Failed rows cannot publish results'), undefined,
    (error, row) => { if (hubAccessDenied(error)) blocked.push(row.id) }, undefined, 1)
  assert.deepEqual(blocked, ['two', 'three'])
  assert.equal(attempts.get('one'), 2)
  assert.equal(attempts.get('two'), 1)
  assert.equal(attempts.get('three'), 1)
})

test('transient single-row failure recovers silently on retry without error banner', async () => {
  const signal = new AbortController().signal
  const updates = []
  const errors = []
  const seen = new Set()
  const complete = await loadHubRows([{ id: 'a' }, { id: 'b' }], signal, () => true, async row => {
    if (row.id === 'a' && !seen.has('a')) {
      seen.add('a')
      throw new Error('Socket is not connected')
    }
    return [item(row.id)]
  }, row => updates.push(row.id), () => {}, () => errors.push(true), undefined, 1)
  assert.equal(complete, true)
  assert.deepEqual(updates.sort(), ['a', 'b'])
  assert.equal(errors.length, 0)
})

test('background row changes preserve a selected poster and empty rows until explicit navigation', () => {
  const previous = rows('selected'), next = rows('new')
  const automatic = { row: 'recent', id: 'selected', automatic: true }
  assert.equal(retainHubFocus(previous, next, automatic), next)
  assert.deepEqual(retainHubFocus(previous, [], automatic), [])
  const retained = retainHubFocus(previous, next, { row: 'recent', id: 'selected' })
  assert.deepEqual(retained[0].items.map(item => item.id), ['selected', 'new'])
  assert.equal(retainHubFocus(previous, [], { row: 'recent', id: 'selected' })[0], previous[0])
  assert.equal(retainHubFocus(previous, next), next)
  assert.equal(retainHubFocus(previous, next, { row: 'other', id: 'selected' }), next)
})

test('corrupt or oversized disk data and mismatched schemas never block network browsing', async () => {
  for (const raw of ['broken', JSON.stringify({ version: 0, entries: [] }), 'x'.repeat(2_000_001)]) {
    const cache = hubCacheFor({ active: true, read: async () => raw, write: async () => {} }, base)
    assert.equal(await cache.get(scope(), plan), undefined)
    cache.put(scope(), rows('fresh'))
    assert.equal(cache.peek(scope()).rows[0].items[0].id, 'fresh')
  }
})

test('retainHubFocus never resurrects finished continuation items and applyPlaybackToShelves updates hubs instantly', () => {
  const ep1 = { ...item('ep-1'), type: 'Episode', continuation: true, seriesId: 'ser-1', resume: 1200, duration: 1500 }
  const ep2 = { ...item('ep-2'), type: 'Episode', continuation: true, seriesId: 'ser-1', resume: 0, duration: 1500 }
  const mov = { ...item('mov-1'), type: 'Movie', continuation: true, resume: 3000, duration: 6000 }
  const contPrev = [{ id: 'resume', label: 'Continue...', items: [ep1, mov] }]
  const contNext = [{ id: 'resume', label: 'Continue...', items: [ep2, mov] }]

  // Watching ep-1 from Continue... must NOT keep ep-1 pinned beside ep-2 on hub refresh.
  const refreshed = retainHubFocus(contPrev, contNext, { row: 'resume', id: 'ep-1' })
  assert.deepEqual(refreshed[0].items.map(card => card.id), ['ep-2', 'mov-1'])

  // Watching the last movie in Continue... removes the empty continuation row instead of pinning it.
  const emptyRefreshed = retainHubFocus([{ id: 'resume', label: 'Continue...', items: [mov] }], [], { row: 'resume', id: 'mov-1' })
  assert.deepEqual(emptyRefreshed, [])

  // Optimistic episode completion replaces ep-1 in-place with ep-2 without duplicating ep-2.
  const shelves = [
    { id: 'resume', label: 'Continue...', items: [ep1, mov] },
    { id: 'recent', label: 'Recently Added', items: [{ ...mov, continuation: false }] }
  ]
  const afterEp = applyPlaybackToShelves(shelves, 'ep-1', card => card.id === 'ep-1' ? { ...card, played: true, resume: 0 } : card, true, ep2)
  assert.deepEqual(afterEp[0].items.map(card => card.id), ['ep-2', 'mov-1'])

  // Optimistic movie completion removes mov-1 from Continue... and marks it played in Recently Added.
  const afterMov = applyPlaybackToShelves(afterEp, 'mov-1', card => card.id === 'mov-1' ? { ...card, played: true, resume: 0, remaining: undefined } : card, true)
  assert.deepEqual(afterMov[0].items.map(card => card.id), ['ep-2'])
  assert.equal(afterMov[1].items[0].played, true)
  assert.equal(afterMov[1].items[0].resume, 0)

  // Completion threshold matches Jellyfin's 90% rule or explicit ended flag.
  assert.equal(isPlaybackCompleted(0, 1000, true), true)
  assert.equal(isPlaybackCompleted(900, 1000, false), true)
  assert.equal(isPlaybackCompleted(899, 1000, false), false)
})

test('library hub genre rows cache per library in memory and persist across restarts', async () => {
  const store = storage(), first = hubCacheFor(store, base)
  const moviesKey = 'lib-movies:12'
  const showsKey = 'lib-shows:'
  const movieGenres = [{ id: 'genre:action', label: 'Action' }, { id: 'genre:comedy', label: 'Comedy' }]
  const showGenres = [{ id: 'genre:drama', label: 'Drama' }]

  assert.equal(first.putGenres(moviesKey, movieGenres), true)
  // Storing identical genre tabs returns false (no redundant UI bump)
  assert.equal(first.putGenres(moviesKey, movieGenres), false)
  assert.equal(first.putGenres(showsKey, showGenres), true)
  // Switching libraries keeps both libraries' genre rows warm in memory
  assert.deepEqual(first.peekGenres(moviesKey), movieGenres)
  assert.deepEqual(first.peekGenres(showsKey), showGenres)

  // Rejects invalid keys or malformed genre items
  assert.equal(first.putGenres('bad key!', movieGenres), false)
  assert.equal(first.putGenres(moviesKey, [{ id: 'not-a-genre', label: 'Bad' }]), false)

  await first.flushed()
  const restarted = hubCacheFor(store, base)
  assert.deepEqual(await restarted.getGenres(moviesKey), movieGenres)
  assert.deepEqual(restarted.peekGenres(showsKey), showGenres)

  restarted.clear()
  await restarted.flushed()
  assert.equal(restarted.peekGenres(moviesKey), undefined)
  assert.equal(store.data.get(hubCacheKey), undefined)
})
