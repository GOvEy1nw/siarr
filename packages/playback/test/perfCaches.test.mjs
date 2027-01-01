import assert from 'node:assert/strict'
import test from 'node:test'
import { navigationFor } from '../src/timeline.ts'
import { libraryFor } from '../src/library.ts'
import { seerrFor } from '../src/seerr.ts'
import { createWallPager, WALL_PAGER_MAX_PAGES } from '../src/wallPager.ts'
import { defaultWallOptions } from '../src/wall.ts'

function mockApi(handler) {
  const axiosInstance = Object.assign(
    async config => {
      const url = new URL(config.url, 'http://jf.local/')
      for (const [k, v] of Object.entries(config.params ?? {})) {
        if (v !== undefined) url.searchParams.set(k, String(v))
      }
      return handler(url.pathname, url.searchParams, config)
    },
    {
      defaults: {},
      async request(config) {
        const url = new URL(config.url, 'http://jf.local/')
        for (const [k, v] of Object.entries(config.params ?? {})) {
          if (v !== undefined) url.searchParams.set(k, String(v))
        }
        return handler(url.pathname, url.searchParams, config)
      }
    }
  )
  return {
    basePath: 'http://jf.local',
    authorizationHeader: 'MediaBrowser Token="tok"',
    getUri(path, params) {
      const url = new URL(path.replace(/^\/+/, ''), 'http://jf.local/')
      for (const [k, v] of Object.entries(params ?? {})) {
        if (v !== undefined) url.searchParams.set(k, String(v))
      }
      return url.href
    },
    axiosInstance
  }
}

test('navigationFor enumerates all Trickplay sheet URLs matching previewAt and caps at 256', () => {
  const api = mockApi(() => ({ status: 200, data: {} }))
  const timeline = {
    chapters: [],
    sheets: {
      src1: {
        320: { Width: 320, Height: 180, TileWidth: 5, TileHeight: 5, Interval: 10_000, ThumbnailCount: 62 }
      }
    }
  }
  const nav = navigationFor(api, 'movie-1', 'src1', timeline)
  // 62 thumbnails / (5*5 = 25 per sheet) = 3 sheets (indices 0, 1, 2)
  assert.equal(nav.trickplayUrls.length, 3)
  assert.equal(nav.trickplayUrls[0], nav.previewAt(0).uri)
  assert.equal(nav.trickplayUrls[1], nav.previewAt(250).uri)
  assert.equal(nav.trickplayUrls[2], nav.previewAt(610).uri)

  const huge = navigationFor(api, 'movie-1', 'src1', {
    chapters: [],
    sheets: {
      src1: {
        320: { Width: 320, Height: 180, TileWidth: 2, TileHeight: 2, Interval: 10_000, ThumbnailCount: 5000 }
      }
    }
  })
  assert.equal(huge.trickplayUrls.length, 256)
})

test('libraryFor caches wallChoices for 1h and computes wallLetterOffset in both sort directions', async () => {
  const calls = []
  const api = mockApi((path, query) => {
    calls.push({ path, query })
    if (path.endsWith('/UserViews')) return { data: { Items: [{ Id: 'films', Name: 'Movies', CollectionType: 'movies' }] } }
    if (path.endsWith('/Genres')) return { data: { Items: [{ Id: 'g1', Name: 'Sci-Fi' }] } }
    if (path.endsWith('/Studios')) return { data: { Items: [{ Id: 's1', Name: 'A24' }] } }
    if (path.endsWith('/Items/Filters')) return { data: { Years: [2024, 1999], OfficialRatings: ['PG-13'] } }
    if (query.has('nameLessThan')) return { data: { TotalRecordCount: 420 } }
    return { data: { Items: [] } }
  })
  const lib = libraryFor(api, 'u1', 'android', false)
  const signal = new AbortController().signal
  await lib.views(signal)
  calls.length = 0

  const firstGenres = await lib.wallChoices('films', 'genre', signal)
  const secondGenres = await lib.wallChoices('films', 'genre', signal)
  assert.deepEqual(secondGenres, firstGenres)
  assert.equal(calls.filter(c => c.path.endsWith('/Genres')).length, 1)

  const age = await lib.wallChoices('films', 'age', signal)
  const year = await lib.wallChoices('films', 'year', signal)
  assert.deepEqual(year.year, age.year)
  // Legacy filters (age/year/decade) share one cached fetch.
  assert.equal(calls.filter(c => c.path.endsWith('/Items/Filters')).length, 1)

  const ascOffset = await lib.wallLetterOffset('library:films', 'M', 1000, signal, undefined, { ...defaultWallOptions, sort: 'SortName', descending: false })
  const descOffset = await lib.wallLetterOffset('library:films', 'M', 1000, signal, undefined, { ...defaultWallOptions, sort: 'SortName', descending: true })
  assert.equal(ascOffset, 420)
  assert.equal(descOffset, 580)
})

test('seerrFor caches discoverChoices for 1h and maintains SWR detail LRU invalidated on request write', async () => {
  let choiceCalls = 0
  let detailCalls = 0
  const api = mockApi((path, _query, config) => {
    if (path.includes('/discover/movies/genres')) {
      choiceCalls++
      return { status: 200, data: { results: [{ id: 28, name: 'Action' }] } }
    }
    if (path.endsWith('/movie/42')) {
      detailCalls++
      return { status: 200, data: { id: 42, title: 'Dune', voteAverage: 8.1, mediaInfo: { status: 1 } } }
    }
    if (path.endsWith('/request') && config.method === 'POST') {
      return { status: 200, data: { id: 99 } }
    }
    return { status: 200, data: {} }
  })
  const seerr = seerrFor(api, 'u1')
  const signal = new AbortController().signal

  const g1 = await seerr.discoverChoices('movies', 'genres', signal)
  const g2 = await seerr.discoverChoices('movies', 'genres', signal)
  assert.deepEqual(g2, g1)
  assert.equal(choiceCalls, 1)

  assert.equal(seerr.cachedDetail({ kind: 'movie', id: 42 }), undefined)
  const d1 = await seerr.detail({ kind: 'movie', id: 42, key: 'movie:42', title: 'Dune', overview: '', status: '', genres: [], seasons: [] }, signal)
  assert.equal(d1.rating, 8.1)
  assert.equal(detailCalls, 1)
  assert.equal(seerr.cachedDetail({ kind: 'movie', id: 42 })?.rating, 8.1)

  // Write invalidates cached detail immediately so availability/request state refreshes cleanly.
  await seerr.submit({ id: 1, permissions: 2 }, d1, [], signal)
  assert.equal(seerr.cachedDetail({ kind: 'movie', id: 42 }), undefined)
})

test('createWallPager maintains sparse random-access pages with 8-page LRU protecting active neighborhood', () => {
  const pager = createWallPager(100, WALL_PAGER_MAX_PAGES)
  const makePage = page => Array.from({ length: 100 }, (_, i) => ({
    id: `c-${page * 100 + i}`, title: `Item ${page * 100 + i}`, played: false
  }))

  pager.putPage(0, makePage(0), 1200, 0)
  assert.equal(pager.total, 1200)
  assert.equal(pager.itemAt(0)?.id, 'c-0')
  assert.equal(pager.itemAt(650), undefined)
  assert.deepEqual(pager.missingPagesAround(0), [1])
  assert.deepEqual(pager.missingPagesAround(660), [6, 7])
  assert.deepEqual(pager.missingPagesAround(640), [6, 5])

  // Load 10 pages; LRU must cap at 8 pages while keeping pinPage +- 1 intact.
  for (let p = 1; p < 10; p++) {
    pager.putPage(p, makePage(p), undefined, p)
  }
  assert.equal(pager.loadedItems().length, WALL_PAGER_MAX_PAGES * 100)
  assert.equal(pager.hasPage(9), true)
  assert.equal(pager.hasPage(8), true)
  assert.equal(pager.hasPage(0), false)
  assert.equal(pager.indexOf('c-950'), 950)

  assert.equal(pager.patch(c => c.id === 'c-950' ? { ...c, played: true } : c), true)
  assert.equal(pager.itemAt(950)?.played, true)
  pager.reset()
  assert.equal(pager.total, 0)
})
