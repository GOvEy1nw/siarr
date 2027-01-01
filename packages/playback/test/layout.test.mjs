import { test } from 'node:test'
import assert from 'node:assert/strict'
import { layoutKey, layoutReader, parseLayout, libraryHub, rowItems, rowLimit } from '../src/layout.ts'

const server = 'https://fixture.invalid/jf'
const user = 'viewer'
const signal = () => new AbortController().signal
const turn = () => new Promise(resolve => setImmediate(resolve))
const profile = name => ({ schemaVersion: 1, revision: name, profile: { id: name, name }, home: { rows: [] }, hubs: {} })

test('items-per-row defaults to 25, clamps invalid preferences, and preserves explicit Manager limits', () => {
  for (const value of [undefined, 0, 4, 51, 10.5, NaN]) assert.equal(rowItems(value), 25)
  for (const value of [5, 25, 50]) assert.equal(rowItems(value), value)
  const data = profile('Home')
  data.home.rows = [
    { id: 'default', config: { type: 'NativeContinuation' } },
    { id: 'explicit', maxItems: 8, config: { type: 'NativeContinuation' } },
    { id: 'composite', config: { type: 'Composite', rowId: 'composite' } }
  ]
  const layout = parseLayout(data)
  assert.deepEqual(layout.home.map(row => rowLimit(row, 40).limit), [40, 8, 40])
  assert.ok(libraryHub(undefined, 'library:abc', 'movies').media.every(row => rowLimit(row, 6).limit === 6))
})

function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

function fixture(get, overrides = {}, viewer = user) {
  const key = layoutKey(server, viewer, 'server-a')
  const snapshot = JSON.stringify({ key, data: profile('Cached'), refreshedAt: 123 })
  const records = new Map([[key, snapshot]])
  const store = {
    serverId: 'server-a',
    async read(key) { return records.get(key) ?? null },
    async write(key, value) { records.set(key, value) },
    async remove(key) { records.delete(key) },
    ...overrides
  }
  const api = { basePath: server, authorizationHeader: 'synthetic', getUri: path => server + '/' + path,
    axiosInstance: { get } }
  return { read: layoutReader(api, viewer, store), records, key, snapshot }
}

test('initial disk cache is delivered before a pending network response, then server wins', async () => {
  const network = deferred(), disk = deferred(), previews = []
  let networkStarted = false, diskStarted = false
  const f = fixture(() => { networkStarted = true; return network.promise }, {
    read() { diskStarted = true; return disk.promise }
  })
  const result = f.read(signal(), value => previews.push(value))
  assert.ok(networkStarted && diskStarted)
  disk.resolve(f.snapshot)
  await turn()
  assert.deepEqual(previews, [{ source: 'cache', layout: parseLayout(profile('Cached')), refreshedAt: 123 }])
  network.resolve({ status: 200, data: profile('Fresh') })
  const fresh = await result
  assert.equal(fresh.source, 'server')
  assert.equal(fresh.layout.name, 'Fresh')
  assert.equal(JSON.parse(f.records.get(f.key)).data.profile.name, 'Fresh')
  assert.equal(previews.length, 1)
})

test('a network response suppresses late disk previews even while its write is pending', async () => {
  const disk = deferred(), write = deferred(), previews = []
  const f = fixture(async () => ({ status: 200, data: profile('Fresh') }), {
    read: () => disk.promise, write: () => write.promise
  })
  const result = f.read(signal(), value => previews.push(value))
  await turn()
  disk.resolve(f.snapshot)
  await turn()
  assert.deepEqual(previews, [])
  write.resolve()
  assert.equal((await result).layout.name, 'Fresh')
})

test('transient failure awaits a late cache without publishing a late preview', async () => {
  const network = deferred(), disk = deferred(), previews = []
  const f = fixture(() => network.promise, { read: () => disk.promise })
  const result = f.read(signal(), value => previews.push(value))
  network.reject(new Error('offline'))
  await turn()
  disk.resolve(f.snapshot)
  assert.equal((await result).source, 'cache')
  assert.deepEqual(previews, [])
  assert.equal((await f.read(signal())).layout.name, 'Cached')
})

test('superseded requests cannot publish disk previews or replace a newer layout', async () => {
  const first = deferred(), second = deferred(), disk = deferred()
  const oldPreviews = [], newPreviews = []
  let calls = 0
  const f = fixture(() => ++calls === 1 ? first.promise : second.promise, { read: () => disk.promise })
  const old = f.read(signal(), value => oldPreviews.push(value))
  const fresh = f.read(signal(), value => newPreviews.push(value))
  disk.resolve(f.snapshot)
  await turn()
  assert.deepEqual(oldPreviews, [])
  assert.equal(newPreviews[0].layout.name, 'Cached')
  second.resolve({ status: 200, data: profile('Newer') })
  assert.equal((await fresh).layout.name, 'Newer')
  first.resolve({ status: 200, data: profile('Older') })
  assert.equal(await old, undefined)
  assert.equal(JSON.parse(f.records.get(f.key)).data.profile.name, 'Newer')
})

test('aborted requests do not publish a cache preview or persist a response', async () => {
  const network = deferred(), disk = deferred(), previews = [], controller = new AbortController()
  const f = fixture(() => network.promise, { read: () => disk.promise })
  const result = f.read(controller.signal, value => previews.push(value))
  controller.abort()
  disk.resolve(f.snapshot)
  await turn()
  network.resolve({ status: 200, data: profile('Ignored') })
  assert.equal(await result, undefined)
  assert.deepEqual(previews, [])
  assert.equal(f.records.get(f.key), f.snapshot)
})

for (const status of [204, 404]) {
  test(`${status} erases an already previewed cache and prevents transient resurrection`, async () => {
    const network = deferred(), previews = []
    let online = true
    const f = fixture(() => online ? network.promise : Promise.reject(new Error('offline')))
    const result = f.read(signal(), value => previews.push(value))
    await turn()
    assert.equal(previews[0].source, 'cache')
    network.resolve({ status })
    assert.deepEqual(await result, { source: 'local' })
    assert.equal(f.records.has(f.key), false)
    online = false
    assert.deepEqual(await f.read(signal()), { source: 'unavailable' })
  })

  test(`${status} suppresses a cache read that completes after removal`, async () => {
    const disk = deferred(), previews = []
    let online = true
    const f = fixture(async () => {
      if (!online) throw new Error('offline')
      return { status }
    }, { read: () => disk.promise })
    assert.deepEqual(await f.read(signal(), value => previews.push(value)), { source: 'local' })
    disk.resolve(f.snapshot)
    await turn()
    assert.deepEqual(previews, [])
    online = false
    assert.deepEqual(await f.read(signal()), { source: 'unavailable' })
  })
}

test('only a matching, valid disk snapshot is exposed; invalid storage remains a transient fallback', async () => {
  const otherKey = layoutKey(server, 'other-user', 'server-a')
  for (const raw of [null, 'broken', JSON.stringify({ key: otherKey, data: profile('Other') }),
    JSON.stringify({ key: layoutKey(server, user, 'server-a'), data: {} })]) {
    const network = deferred(), previews = []
    const f = fixture(() => network.promise, { read: async () => raw })
    const result = f.read(signal(), value => previews.push(value))
    await turn()
    assert.deepEqual(previews, [])
    network.reject(new Error('offline'))
    assert.deepEqual(await result, { source: 'unavailable' })
  }
})

test('legacy callers and missing timestamps retain fallback, and preview errors cannot fail refresh', async () => {
  const network = deferred()
  const f = fixture(() => network.promise)
  let previews = 0
  const result = f.read(signal(), () => { previews++; throw new Error('preview renderer failed') })
  await turn()
  assert.equal(previews, 1)
  network.resolve({ status: 200, data: profile('Fresh') })
  assert.equal((await result).source, 'server')
  const old = fixture(async () => { throw new Error('offline') }, {
    read: async key => JSON.stringify({ key, data: profile('Legacy') })
  })
  assert.equal((await old.read(signal())).layout.name, 'Legacy')
})
