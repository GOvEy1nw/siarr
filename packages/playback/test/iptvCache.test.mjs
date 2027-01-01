import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createIptvCache, initialIptvGroup, iptvCacheKey } from '../src/iptvCache.ts'

import { syncGuide, guideOwner, decodeGuideWindow } from '../src/guideStore.ts'
import { parsePreferences } from '../src/iptvPreferences.ts'

const account = { serverUrl: 'https://provider.invalid', username: 'fixture', password: 'fixture', streamFormat: 'TS' }
const fixture = (time = 1000) => ({ time, guideAttempt: 0, catalogue: { format: 'ts', groups: [], channels: [
  { id: '1', name: 'Test channel', category: '2', epg: 'test', brand: '#ffffff' }
] }, schedule: new Map([['test', [{ start: 0, stop: 10000, title: 'Programme' }]]]) })

test('Android restores a complete guide before refreshing, keeping manual and managed providers separate', async () => {
  const owner = guideOwner('profile', true)
  assert.notEqual(owner, guideOwner('profile', false))
  assert.notEqual(owner, guideOwner('other', true))
  assert.equal(parsePreferences(null, false, 12).refreshHours, 12)
  assert.equal(parsePreferences('{"refreshHours":0}', false, 12).refreshHours, 0)
  const catalogue = fixture().catalogue
  const saved = { time: Date.now(), count: 32, batch: 'old', catalogue: JSON.stringify(catalogue) }
  const events = []
  const store = {
    restore: async () => saved,
    sync: async () => { events.push('sync'); return { time: Date.now(), batch: 'new', count: 33 } }
  }
  const run = (hours, force = false) => syncGuide(store, owner, 'provider', account, new AbortController().signal,
    hours, force, undefined, async () => { events.push('playlist'); return catalogue },
    () => events.push('preview'), guide => events.push(guide.batch), () => {})
  await run(12)
  assert.deepEqual(events.splice(0), ['old'])
  saved.time -= 13 * 3_600_000
  await run(0)
  assert.deepEqual(events.splice(0), ['old'])
  await run(12)
  assert.deepEqual(events.splice(0), ['old', 'playlist', 'sync', 'new'])
  store.restore = async () => { throw new Error('lost cache') }
  await run(12)
  assert.deepEqual(events.splice(0), ['playlist', 'preview', 'sync', 'new'])
  await run(0, true)
  assert.deepEqual(events.splice(0), ['playlist', 'preview', 'sync', 'new'])
  const guide = decodeGuideWindow('[["id",1,2,"One",null],["id",2,3,"Two","summary"]]')
  assert.deepEqual(guide.get('id').map(p => p.title), ['One', 'Two'])
})

test('a failed or cancelled guide refresh keeps the previous batch and never publishes its replacement', async () => {
  const catalogue = fixture().catalogue
  const current = { owner: 'user', source: 'source', batch: 'one', time: 1, count: 1, catalogue }
  const controller = new AbortController()
  const run = store => syncGuide(store, 'user', 'source', account, controller.signal, 12, true, current,
    async () => catalogue, assert.fail, assert.fail, () => {})
  await assert.rejects(run({ sync: async () => { throw new Error('bad XML') } }), /bad XML/)
  let cancelled
  await run({ sync: async id => { controller.abort(); assert.equal(cancelled, id); return { batch: 'two' } },
    cancel: id => { cancelled = id } })
  assert.ok(cancelled)
})

test('parsed reuse is profile, credential, guide and policy scoped and expires', () => {
  const cache = createIptvCache()
  const key = iptvCacheKey('profile-a', account, true)
  const value = fixture()
  cache.put(key, value)
  assert.equal(cache.peek(key, 0, 2000), value)
  for (const other of [
    iptvCacheKey('profile-b', account, true),
    iptvCacheKey('profile-a', { ...account, password: 'rotated' }, true),
    iptvCacheKey('profile-a', { ...account, customEpgUrl: 'https://guide.invalid' }, true),
    iptvCacheKey('profile-a', { ...account, pillGroups: [] }, true),
    iptvCacheKey('profile-a', account, false)
  ]) assert.equal(cache.peek(other, 0, 2000), undefined)
  assert.equal(cache.peek(key, 0, 1000 + 6 * 3600000), undefined)
  assert.equal(cache.peek(key, 12, 1000 + 7 * 3600000), value)
  cache.clear()
  assert.equal(cache.peek(key, 0, 2000), undefined)
})

test('prewarm and open join one load; refresh replaces it; cancelled completion stays cancelled', async () => {
  const cache = createIptvCache()
  let finish, calls = 0
  const warm = cache.run(true, async () => { calls++; return new Promise(resolve => { finish = resolve }) })
  const open = cache.run(true, async () => { calls++; return true })
  assert.equal(open, warm)
  await Promise.resolve()
  assert.equal(calls, 1)
  const refresh = cache.run(false, async () => true)
  assert.equal(warm.controller.signal.aborted, true)
  finish(true)
  assert.equal(await warm.promise, false)
  assert.equal(await refresh.promise, true)
  const closed = cache.run(true, async () => { throw Error('Cancelled work must not start') })
  closed.controller.abort()
  assert.equal(await closed.promise, false)
})

test('profile cleanup aborts pending work and snapshot admission is bounded', async () => {
  const cache = createIptvCache()
  for (const key of ['a', 'b', 'c']) cache.put(key, fixture())
  assert.equal(cache.peek('a', 0, 2000), undefined)
  assert.ok(cache.peek('c', 0, 2000))
  const oversized = fixture()
  oversized.catalogue.channels = Array(25001).fill(oversized.catalogue.channels[0])
  cache.put('large', oversized)
  assert.equal(cache.peek('large', 0, 2000), undefined)
  const pending = cache.run(true, async () => true)
  cache.clear()
  assert.equal(pending.controller.signal.aborted, true)
  assert.equal(await pending.promise, false)
  assert.equal(cache.peek('c', 0, 2000), undefined)
})

test('opening TV owns a warm job before availability cleanup; unclaimed warm is cancelled', async () => {
  const cache = createIptvCache()
  let finish
  const warm = cache.run(true, () => new Promise(resolve => { finish = resolve }), false)
  await Promise.resolve()
  const open = cache.run(true, async () => { throw Error('Opening must join, not reload') }, true)
  assert.equal(open, warm)
  cache.cancelWarm(warm)
  assert.equal(open.controller.signal.aborted, false)
  finish(true)
  assert.equal(await open.promise, true)
  const background = cache.run(true, async () => true, false)
  cache.cancelWarm(background)
  assert.equal(background.controller.signal.aborted, true)
  assert.equal(await background.promise, false)
})

test('available favourites win, otherwise use the first curated pill and preserve All fallback', () => {
  assert.equal(initialIptvGroup([{ id: 'all' }, { id: 'category:1' }, { id: 'pill:curated' }]), 'pill:curated')
  assert.equal(initialIptvGroup([{ id: 'favorites' }, { id: 'all' }, { id: 'pill:curated' }]), 'favorites')
  assert.equal(initialIptvGroup([{ id: 'all' }, { id: 'category:1' }]), 'all')
})
