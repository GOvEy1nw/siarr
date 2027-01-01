import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import axios from 'axios'
import { Api } from '@jellyfin/sdk'
import { sceneGradient, scenePreview, scenePalette, paletteFromPixels } from '../src/sceneColours.ts'
import { defaultWallOptions, effectiveWallOptions, facetCount, parseWallSettings, toggleFacet, wallQuickSorts, wallSorts } from '../src/wall.ts'
import { layoutKey, layoutStatus, parseLayout, surface } from '../src/layout.ts'
import { cardAction, castGroups, homeShelves, libraryFor, mergeSearch, orderedLibraries, savedLibraries, visibleTab, unmanagedHome, videoArt } from '../src/library.ts'

test('library respects user scope, resume metadata, paged results and explicit account changes', async t => {
  const requests = []
  const episode = { Id: 'ep', Type: 'Episode', SeriesId: 'show', SeriesName: 'Show', Name: 'Pilot',
    ParentIndexNumber: 1, IndexNumber: 2, RunTimeTicks: 900000000, MediaSourceCount: 2,
    Genres: ['Adventure'], ParentLogoItemId: 'show', ParentLogoImageTag: 'mark',
    SeriesPrimaryImageTag: 'poster', ParentBackdropItemId: 'show', ParentBackdropImageTags: ['background'],
    UserData: { PlaybackPositionTicks: 120000000, IsFavorite: true, Played: false } }
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost')
    requests.push({ path: url.pathname, query: url.searchParams, method: req.method })
    res.setHeader('Content-Type', 'application/json')
    const data = url.pathname === '/jf/UserViews' ? { Items: [
      { Id: 'films', Name: 'Cinema', CollectionType: 'movies' },
      { Id: 'music', Name: 'Audio', CollectionType: 'music' }
    ] } : url.pathname === '/jf/Items/ep' ?
      { ...episode, Chapters: [{ StartPositionTicks: 10_000_000, Name: 'Title sequence' }] } :
      { Items: [episode, { ...episode, LocationType: 'Virtual' }], TotalRecordCount: 50 }
    res.end(JSON.stringify(data))
  })
  server.listen(0, '127.0.0.1')
  t.after(() => server.close())
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port + '/jf'
  const client = libraryFor(new Api(base, { name: 'Siarr', version: '1' }, { name: 'Test', id: 'a' }, 'private-token'), 'viewer')
  const signal = new AbortController().signal
  assert.deepEqual(await client.views(signal), [{ id: 'library:films', label: 'Cinema' }])
  assert.equal(requests.at(-1).query.get('includeHidden'), 'false')
  const [item] = await client.shelf('resume', signal)
  assert.equal(requests.at(-1).path, '/jf/UserItems/Resume')
  assert.equal(item.resume, 12)
  assert.equal(item.duration, 90)
  assert.equal(item.versionCount, 2)
  assert.equal(item.name, 'Show · Pilot')
  assert.equal(item.playable, true)
  assert.match(item.metadata, /S1 E2/)
  assert.equal(item.wide, item.poster)
  assert.deepEqual(item.genres, ['Adventure'])
  assert.equal(item.episode, 'S1 E2')
  for (const image of [item.poster, item.backdrop, item.logo]) {
    assert.ok(image.startsWith(base + '/Items/show/Images/'))
    assert.doesNotMatch(image, /private-token|api_key/i)
  }
  const result = await client.browse('search', 'One & Two', 36, signal)
  assert.equal(requests.at(-1).query.get('searchTerm'), 'One & Two')
  assert.equal(requests.at(-1).query.get('startIndex'), '36')
  assert.equal(result.next, 38)
  assert.equal(item.continuation, true)
  assert.deepEqual(result.items, [{ ...item, continuation: false }])
  await client.browse('search', 'One & Two', 0, signal, 0, undefined, undefined, undefined, 'Episode')
  assert.equal(requests.at(-1).query.get('includeItemTypes'), 'Episode')
  await client.browse('library:films', '', 0, signal)
  assert.equal(requests.at(-1).query.get('parentId'), 'films')
  await client.browse('saved', '', 0, signal)
  assert.equal(requests.at(-1).query.get('isFavorite'), 'true')
  const { timeline, ...detail } = await client.detail('ep', signal)
  assert.deepEqual(detail, result.items[0])
  assert.equal(item.timeline, undefined)
  assert.equal(timeline.chapters[0].name, 'Title sequence')
  assert.equal(timeline.chapters[0].start, 1)
  await client.children({ ...item, type: 'Season', id: 'season' }, 0, signal)
  assert.equal(requests.at(-1).path, '/jf/Shows/show/Episodes')
  assert.equal(requests.at(-1).query.get('seasonId'), 'season')
  assert.ok(requests.every(r => r.method === 'GET'))
  const beforeReset = requests.length
  for (const invalid of [{ played: true }, { resume: 0 }, { continuation: false }, { type: 'Series' }]) {
    await assert.rejects(client.change({ ...item, ...invalid }, 'clearResume', signal))
  }
  await client.change(item, 'clearResume', signal)
  assert.deepEqual(requests.slice(beforeReset).map(r => r.method + ' ' + r.path), ['DELETE /jf/UserPlayedItems/ep'])
  await client.change(item, 'favorite', signal)
  await client.change(item, 'played', signal)
  assert.deepEqual(requests.slice(-2).map(r => r.method + ' ' + r.path), [
    'DELETE /jf/UserFavoriteItems/ep', 'POST /jf/UserPlayedItems/ep'
  ])
  assert.ok(requests.every(r => r.query.get('userId') === 'viewer'))
})

test('video artwork matches Manager presets and hub colours use the selected poster tag', async () => {
  const api = new Api('https://media.invalid/jf', { name: 'Siarr', version: '1' }, { name: 'Test', id: 'a' }, 'private-token', axios.create())
  const episode = { Id: 'ep', Type: 'Episode', ImageTags: { Primary: 'still' },
    ImageBlurHashes: { Primary: { still: '00D:23', series: '00Qo[N' } } }
  const movie = { Id: 'film', Type: 'Movie', ImageTags: { Primary: 'poster', Thumb: 'thumb', Logo: 'logo' },
    BackdropImageTags: ['scene'], ImageBlurHashes: { Primary: { poster: '00Qo[N' }, Thumb: { thumb: '00Tm[H' }, Backdrop: { scene: '001DN1' } } }
  api.axiosInstance.defaults.adapter = async () => ({ status: 200, data: { Items: [movie, episode,
    { ...episode, Id: 'other', SeriesId: 'show', SeriesPrimaryImageTag: 'series', SeriesThumbImageTag: 'shared' },
    { ...episode, Id: 'latest', SeriesId: 'show', SeasonId: 's2', ParentThumbItemId: 's2', ParentThumbImageTag: 'season',
      SeriesThumbImageTag: 'shared', ImageTags: { Primary: 'still', Thumb: 'generic' } }] } })
  const [film, ep, series, season] = await libraryFor(api, 'viewer').shelf('resume', new AbortController().signal)
  for (const [src, tag, maxWidth, maxHeight] of [
    [film.poster, 'poster', '280', '420'], [series.poster, 'series', '280', '420'],
    [film.wide, 'thumb', '747', '420'], [ep.poster, 'still', '747', '420'],
    [ep.wide, 'still', '747', '420'], [series.wide, 'shared', '747', '420'],
    [season.wide, 'season', '747', '420'], [season.seriesThumb, 'shared', '747', '420'], [film.backdrop, 'scene', '1344', '756']
  ]) {
    assert.deepEqual(Object.fromEntries(new URL(src).searchParams), { tag, maxWidth, maxHeight, quality: '75', format: 'Webp' })
  }
  assert.equal('ambient' in film, false)
  assert.equal(scenePreview(ep, 'wall'), '00D:23')
  assert.equal(scenePreview(series, 'wall'), '00Qo[N')
  assert.equal(scenePreview(film, 'wall'), '00Qo[N')
  assert.equal(scenePreview(film, 'hub'), '00Tm[H')
  assert.equal(scenePreview({ ...film, thumbHash: undefined }, 'hub'), '001DN1')
  assert.equal(scenePreview(film, 'detail'), '001DN1')
  assert.equal(scenePreview({ ...film, type: 'Series' }, 'detail'), '001DN1')
  assert.equal(scenePreview({ ...film, posterHash: undefined }, 'wall'), undefined)
  assert.equal(scenePreview({ ...film, backdropHash: undefined }, 'detail'), '00Qo[N')
  assert.match(sceneGradient(film.posterHash), /rgba\(232,50,8,/)
  assert.deepEqual(scenePalette('00S~eV'), paletteFromPixels(new Uint8ClampedArray([252, 246, 237, 255])))
  for (const [corner, colour] of scenePalette('00S~eV').entries()) {
    const light = .21 * (colour >> 16) + .72 * (colour >> 8 & 255) + .07 * (colour & 255)
    assert.ok(light <= [110, 90, 185][corner] + .5)
  }
  assert.equal(sceneGradient('broken-hash'), '')
  assert.equal(sceneGradient(undefined), '')
  assert.deepEqual(Object.fromEntries(new URL(film.logo).searchParams), { tag: 'logo', maxWidth: '440', quality: '75', format: 'Webp' })
})

test('Continue watching keeps resume ahead of Next up, with a single suggestion per show', () => {
  const resume = { id: 'e1', seriesId: 'a' }
  const resumeRow = { id: 'resume', items: [resume] }
  const other = { id: 'b1', seriesId: 'b' }
  const next = { id: 'next', items: [{ id: 'e2', seriesId: 'a' }, other] }
  const recent = { id: 'recent', items: [other] }
  assert.deepEqual(homeShelves([recent, next, resumeRow]), [
    { id: 'resume', label: 'Continue watching', items: [resume, other] }, recent
  ])
  assert.deepEqual(homeShelves([next])[0].items, next.items)
  assert.deepEqual(homeShelves([recent]), [recent])
})

test('Manager layout is per client, preserves empty surfaces and order, and drops revoked profiles', async t => {
  const library = '11111111-2222-3333-4444-555555555555'
  const row = { id: 'spotlight', titleOverride: 'Hand picked', maxItems: 1, showViewMore: false,
    config: { type: 'Composite', rowId: 'spotlight', viewOptions: { aspectRatio: 'WIDE' } } }
  const hub = { libraryId: library, rows: [{ id: 'resume', config: { type: 'NativeContinuation' }, maxItems: 2 }] }
  const profile = { schemaVersion: 1, revision: 'r1', profile: { id: 'abc', name: 'Living room' },
    home: { rows: [row, { id: 'optional', config: { type: 'FutureRow' } }, { id: 'next', config: { type: 'NextUp' } }] }, hubs: { [library]: hub } }
  const requests = []
  let status = 200
  const server = createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost')
    requests.push({ pathname, searchParams, auth: req.headers.authorization })
    const movie = { Id: 'one', Name: 'One', Type: 'Movie' }
    const episode = { Id: 'two', Name: 'Two', Type: 'Episode', SeriesId: 'series' }
    const data = pathname.endsWith('/layout') ? profile :
      pathname.endsWith('/Resume') ? { Items: [episode] } :
      pathname.endsWith('/NextUp') ? { Items: [{ ...episode, Id: 'three' }] } : { Items: [movie, episode] }
    res.writeHead(pathname.endsWith('/Continuation') ? 404 : status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(data))
  })
  server.listen(0, '127.0.0.1')
  t.after(() => server.close())
  await once(server, 'listening')
  const client = user => libraryFor(new Api('http://127.0.0.1:' + server.address().port + '/jf',
    { name: 'Siarr', version: '1' }, { name: 'Test', id: 'a' }, 'test-' + user), user)
  const a = client('a')
  const signal = new AbortController().signal
  const live = await a.layout(signal)
  const { layout } = live
  assert.equal(requests[0].pathname, '/jf/SiarrLayout/v1/layout')
  assert.equal(requests[0].searchParams.get('capabilities'), 'composable-rows-v1,native-continuation-v1')
  assert.match(requests[0].auth, /test-a/)
  assert.deepEqual(layout.home.map(r => r.label), ['Hand picked', 'Next up'])
  assert.equal(layout.home[0].wide, true)
  assert.deepEqual((await a.managed(layout.home[0], signal)).map(x => x.id), ['one'])
  assert.equal(requests.at(-1).pathname, '/jf/SiarrLayout/v1/rows/spotlight/items')
  const [continuation] = surface(layout, 'library:' + library.replaceAll('-', ''))
  assert.deepEqual((await a.managed(continuation, signal)).map(x => x.id), ['two'])
  assert.ok(requests.slice(-2).every(r => r.searchParams.get('parentId') === library.replaceAll('-', '')))
  status = 503
  assert.deepEqual(await a.layout(signal), { ...live, source: 'cache' })
  assert.deepEqual(await client('b').layout(signal), { source: 'unavailable' })
  status = 200
  profile.home.rows.push(row)
  assert.deepEqual(await a.layout(signal), { ...live, source: 'cache' })
  profile.home.rows = []
  assert.deepEqual((await a.layout(signal)).layout.home, [])
  status = 204
  assert.deepEqual(await a.layout(signal), { source: 'local' })
  status = 200
  assert.equal((await a.layout(signal)).source, 'server')
  status = 404
  assert.deepEqual(await a.layout(signal), { source: 'local' })
})

const signal = new AbortController().signal
const server = 'https://media.invalid/jf'
const parentId = '11111111222233334444555555555555'

test('restricted Details menus use current on-device audio capability without exposing unsupported tracks', async () => {
  let local = false
  const api = new Api('https://fixture.invalid/jf', { name: 'Siarr', version: '1' }, { name: 'Test', id: 'a' }, 'synthetic', axios.create())
  api.axiosInstance.defaults.adapter = async config => ({ status: 200, config, headers: {}, data: {
    Id: 'movie', Name: 'Movie', Type: 'Movie', MediaSources: [{ Id: 'movie', MediaStreams: [
      { Type: 'Audio', Index: 1, Codec: 'aac', Channels: 6, ChannelLayout: '5.1' },
      { Type: 'Audio', Index: 2, Codec: 'dts', Channels: 8 }
    ] }]
  } })
  const client = libraryFor(api, 'viewer', undefined, 'android', { audioConversionDenied: true, localAudio: () => local })
  const view = new AbortController().signal
  assert.deepEqual((await client.detail('movie', view)).sources[0].audio, [])
  local = true
  assert.deepEqual((await client.detail('movie', view)).sources[0].audio.map(track => track.value), ['1'])
})

test('personal row limits apply to local shelves and omitted Manager limits, never explicit overrides', async () => {
  const limits = []
  const client = fixture((path, query) => {
    limits.push(Number(query.get('limit')))
    return { data: { Items: [] } }
  })
  const view = new AbortController().signal
  const prefs = { rewatchNextUp: false, nextUpDays: -1, itemsPerRow: 7 }
  await client.shelf('saved', view, prefs)
  assert.equal(limits.at(-1), 7)
  const configured = parseLayout({ schemaVersion: 1, revision: 'limits', profile: { id: 'p', name: 'Home' },
    home: { rows: [{ id: 'implicit', config: { type: 'NativeContinuation' } },
      { id: 'explicit', maxItems: 11, config: { type: 'NativeContinuation' } }] }, hubs: {} })
  await client.managed(configured.home[0], view, prefs)
  assert.equal(limits.at(-1), 7)
  await client.managed(configured.home[1], view, prefs)
  assert.equal(limits.at(-1), 11)
  await client.shelf('saved', view)
  assert.equal(limits.at(-1), 25)
  assert.deepEqual([videoArt.poster.maxWidth, videoArt.poster.maxHeight, videoArt.still.maxWidth, videoArt.still.maxHeight, videoArt.backdrop.maxWidth, videoArt.backdrop.maxHeight], [280, 420, 747, 420, 1344, 756])
})

function fixture(reply, store, user = 'viewer', base = server) {
  const api = new Api(base, { name: 'Siarr', version: '1' }, { name: 'Test', id: 'a' }, 'secret-token')
  api.axiosInstance.defaults.adapter = async config => {
    const url = new URL(api.axiosInstance.getUri(config))
    const { data, status = 200 } = await reply(url.pathname, url.searchParams, config.headers.Authorization, config)
    if (!config.validateStatus(status)) throw new Error('HTTP ' + status)
    return { status, data, config, headers: {} }
  }
  return libraryFor(api, user, store)
}

test('unmanaged Home prefers ranked continuation and only falls back for unsupported endpoints', async () => {
  assert.deepEqual(unmanagedHome.map(row => row.id), ['resume', 'recent', 'saved'])
  const [row] = unmanagedHome
  const calls = []
  let status = 200
  const client = fixture((path, query) => {
    calls.push(path)
    assert.equal(query.get('userId'), 'viewer')
    assert.equal(query.has('parentId'), false)
    const next = { Id: 'pilot', Type: 'Episode', SeriesId: 'a' }
    const film = { Id: 'film', Type: 'Movie', UserData: { PlaybackPositionTicks: 50000000 } }
    if (path.endsWith('/Continuation')) {
      assert.equal(query.get('enableRewatching'), 'true')
      return { status, data: { Items: [next, film] } }
    }
    if (path.endsWith('/Resume')) return { data: { Items: [film, { Id: 'resumed', SeriesId: 'b' }] } }
    assert.ok(path.endsWith('/NextUp'))
    return { data: { Items: [{ Id: 'duplicate', SeriesId: 'b' }, next] } }
  })
  const load = () => client.managed(row, signal, { rewatchNextUp: true, nextUpDays: 30 })
  const native = await load()
  assert.deepEqual(native.map(item => item.id), ['pilot', 'film'])
  assert.ok(native.every(item => item.continuation))
  assert.equal(calls.length, 1)
  for (status of [404, 405, 501]) {
    assert.deepEqual((await load()).map(item => item.id), ['film', 'resumed', 'pilot'])
  }
  status = 403
  await assert.rejects(load(), /403/)
})

test('unmanaged Recently added consolidates titles and pages by raw offset while hubs keep their scope', async () => {
  const [, recent] = unmanagedHome
  const calls = []
  const client = fixture((path, query) => {
    assert.equal(path, '/jf/Items')
    assert.equal(query.get('userId'), 'viewer')
    assert.equal(query.get('sortBy'), 'DateLastContentAdded')
    assert.equal(query.get('sortOrder'), 'Descending')
    assert.equal(query.getAll('includeItemTypes').join(','), 'Movie,Series,Video')
    const start = Number(query.get('startIndex'))
    const limit = Number(query.get('limit'))
    calls.push([query.get('parentId'), start, limit])
    const items = [{ Id: 'show', Type: 'Series' }, { Id: 'film', Type: 'Movie' }, { Id: 'show', Type: 'Series' },
      { Id: 'missing', LocationType: 'Virtual' }, ...Array.from({ length: 97 }, (_, i) => ({ Id: String(i) }))]
    return { data: { Items: items.slice(start, start + limit), TotalRecordCount: items.length } }
  })
  const shelf = await client.managed(recent, signal)
  assert.deepEqual(shelf.slice(0, 3).map(item => item.id), ['show', 'film', '0'])
  const target = shelf.at(-1).explore
  const first = await client.explorePage(target, 0, signal)
  assert.equal(first.items.length, 98)
  assert.equal(first.next, 100)
  const last = await client.explorePage(target, first.next, signal)
  assert.deepEqual(last.items.map(item => item.id), ['96'])
  assert.equal(last.next, undefined)
  const scoped = { ...recent, parentId, limit: 2, defaultLimit: undefined }
  const hub = await client.managed(scoped, signal)
  await client.explorePage(hub.at(-1).explore, 0, signal)
  assert.deepEqual(calls, [[null, 0, 25], [null, 0, 100], [null, 100, 100], [parentId, 0, 2], [parentId, 0, 100]])
})

test('library hubs keep selectors, genre grids and local shelves scoped to the selected Jellyfin view', async () => {
  const signal = new AbortController().signal
  const requests = []
  const client = fixture((path, query) => {
    requests.push({ path, query })
    if (path.endsWith('/UserViews')) return { data: { Items: [
      { Id: 'cinema', Name: 'Cinema', CollectionType: 'movies' },
      { Id: 'series', Name: 'TV', CollectionType: 'tvshows' },
      { Id: 'both', Name: 'Both', CollectionType: 'mixed' },
      { Id: 'clips', Name: 'Clips', CollectionType: 'homevideos' }
    ] } }
    if (path.endsWith('/Genres')) return { data: { Items: [
      { Id: 'abc', Name: 'Drama' }, { Id: 'abc', Name: 'Duplicate' }, { Name: 'Unknown' }, { Id: 'bad', Name: ' ' },
      { Id: ' ', Name: 'Invalid' }, { Id: 'def', Name: ' Action ' }
    ] } }
    return { data: { Items: [] } }
  })
  await client.views(signal)
  assert.equal(client.hub('home'), undefined)
  assert.equal(client.hub('library:clips'), undefined)
  for (const [parentId, types] of [['cinema', 'Movie'], ['series', 'Series'], ['both', 'Movie,Series']]) {
    const tab = 'library:' + parentId
    const local = client.hub(tab)
    assert.equal(local.genres, true)
    assert.deepEqual(local.media.map(row => row.kind),
      ['NativeContinuation', 'RecentlyReleased', 'RecentlyAdded', 'TopUnwatched', 'Suggestions'])
    assert.ok(local.media.every(row => row.parentId === parentId))
    const start = requests.length
    assert.deepEqual(await client.hubGenres(parentId, undefined, signal),
      [{ id: 'genre:abc', label: 'Drama' }, { id: 'genre:def', label: 'Action' }])
    await client.browse(tab, '', 0, signal)
    await client.browse(tab, '', 36, signal, 0, 'abc')
    const scoped = requests.slice(start)
    assert.ok(scoped.every(({ query }) => query.get('parentId') === parentId && query.getAll('includeItemTypes').join(',') === types))
    assert.equal(scoped[0].query.get('enableImages'), 'false')
    assert.equal(scoped[1].query.has('genreIds'), false)
    assert.equal(scoped[2].query.get('genreIds'), 'abc')
    assert.equal(scoped[2].query.get('startIndex'), '36')
    await client.managed(local.media[2], signal)
    assert.equal(requests.at(-1).query.get('sortBy'), parentId === 'cinema' ? 'DateCreated' : 'DateLastContentAdded')
    const assigned = { hubs: new Map([[parentId, []]]) }
    assert.deepEqual(client.hub(tab, assigned).media, [])
    assert.equal(client.hub(tab, assigned).genres, false)
    assigned.hubs.set(parentId, [local.media[2]])
    const implicit = client.hub(tab, assigned)
    assert.equal(implicit.genres, true)
    assert.equal(implicit.genreLimit, undefined)
    assert.deepEqual(implicit.media, [local.media[2]])
    const genre = { kind: 'Genres', limit: 4, showViewMore: false }
    assigned.hubs.set(parentId, [local.media[2], genre, local.media[0]])
    const hub = client.hub(tab, assigned)
    assert.deepEqual(hub.media, [local.media[2], local.media[0]])
    assert.equal(hub.genres, true)
    assert.equal(hub.genreLimit, 4)
    assigned.hubs.set(parentId, [genre])
    assert.equal(client.hub(tab, assigned).genres, true)
    assert.deepEqual(client.hub(tab, assigned).media, [])
  }
  const clips = client.hub('library:clips', { hubs: new Map([['clips', [{ kind: 'RecentlyAdded' }]]]) })
  assert.equal(clips.genres, true)
  await client.browse('library:clips', '', 0, signal)
  assert.equal(requests.at(-1).query.getAll('includeItemTypes').join(','), 'Movie,Series,Video,BoxSet')
  await client.hubGenres(clips.parentId, clips.genreLimit, signal)
  await client.browse('library:clips', '', 0, signal, 0, 'abc')
  for (const { query } of requests.slice(-2)) {
    assert.equal(query.get('parentId'), 'clips')
    assert.equal(query.get('includeItemTypes'), 'Video')
  }
})

test('TV header and My Stuff share the account library order while only the header hides tabs', () => {
  const views = ['cinema', 'shows', 'other', 'new'].map(label => ({ id: 'library:' + label, label }))
  const tabs = orderedLibraries(views, ['library:removed', 'library:shows', 'library:other', 'library:shows'])
  const shown = tabs.filter(tab => visibleTab(tab, { libraryVisibility: { 'library:other': false } }))
  assert.deepEqual(shown.map(tab => tab.label), ['shows', 'cinema', 'new'])
  assert.deepEqual(savedLibraries(tabs, 25).map(row => row.label), ['shows', 'other', 'cinema', 'new'])
  assert.deepEqual(orderedLibraries(views, []).map(tab => tab.label), ['cinema', 'shows', 'other', 'new'])
})

test('My Stuff groups only accessible video libraries and keeps favourites and search scoped through View more', async () => {
  const signal = new AbortController().signal
  const requests = []
  const client = fixture((path, q) => {
    if (path.endsWith('/UserViews')) return { data: { Items: [
      { Id: 'tv', CollectionType: 'tvshows', Name: 'Shows' }, { Id: 'music', CollectionType: 'music', Name: 'Audio' },
      { Id: 'films', CollectionType: 'movies', Name: 'Cinema' }, { Id: 'tv', CollectionType: 'tvshows', Name: 'Duplicate' }
    ] } }
    requests.push(q)
    const Items = Array.from({ length: 5 }, (_, i) => ({ Id: String(i), Name: 'Title ' + i, Type: 'Episode', UserData: { IsFavorite: true } }))
    return { data: { Items, TotalRecordCount: q.get('parentId') === 'tv' ? 110 : 5 } }
  })
  const plan = savedLibraries([{ id: 'home', label: 'Home' }, ...await client.views(signal)], 5, '  Snow & Ice ')
  assert.deepEqual(plan.map(r => r.label), ['Shows', 'Cinema'])
  const shows = await client.managed(plan[0], signal)
  assert.equal(shows.length, 6)
  assert.equal(shows[5].type, 'Browse')
  await client.explorePage(shows[5].explore, 100, signal)
  assert.equal(requests[0].get('limit'), '5')
  assert.equal(requests[1].get('startIndex'), '100')
  for (const q of requests) {
    assert.equal(q.get('parentId'), 'tv')
    assert.equal(q.get('isFavorite'), 'true')
    assert.equal(q.get('recursive'), 'true')
    assert.equal(q.get('searchTerm'), 'Snow & Ice')
    assert.equal(q.get('sortBy'), 'SortName')
    assert.deepEqual(q.getAll('includeItemTypes'), ['Series', 'Episode'])
  }
  assert.equal((await client.managed(plan[1], signal)).length, 5)
  assert.equal(requests.at(-1).get('parentId'), 'films')
})

test('wall options are isolated, validated and sent on every scoped page without affecting global search', async () => {
  const signal = new AbortController().signal
  const requests = []
  const client = fixture((path, query) => {
    requests.push(query)
    return { data: { Items: [] } }
  })
  const wall = { ...defaultWallOptions, sort: 'CommunityRating', descending: false, played: 'unwatched', favorites: true, rating: 7 }
  assert.deepEqual(wallQuickSorts(wallSorts(false)).map(choice => [choice.sort, choice.descending]),
    [['PremiereDate', true], ['DateCreated', true], ['SortName', false], ['Random', false]])
  assert.equal(wallQuickSorts(wallSorts(true))[1].sort, 'DateLastContentAdded')
  const raw = JSON.stringify({ 'library:films:genre:drama': wall, 'library:films:all': defaultWallOptions,
    'library:bad': { ...wall, sort: 'Unknown' }, 'library:invalid': { ...wall, rating: 11 } })
  assert.deepEqual(parseWallSettings(raw), { 'library:films:genre:drama': wall, 'library:films:all': defaultWallOptions })
  assert.deepEqual(parseWallSettings('bad json'), {})
  const watched = { ...wall, played: 'watched' }
  const saved = parseWallSettings(JSON.stringify({ hideWatched: true, 'library:films:all': watched }))
  assert.deepEqual(effectiveWallOptions(saved['library:films:all'], saved.hideWatched), wall)
  assert.deepEqual(effectiveWallOptions(saved['library:films:all'], false), watched)
  assert.deepEqual(parseWallSettings('{"hideWatched":"false"}'), {})
  assert.ok(wallSorts(true).includes('SeriesDatePlayed') && !wallSorts(true).includes('Runtime'))
  assert.ok(wallSorts(false).includes('Runtime') && !wallSorts(false).includes('SeriesDatePlayed'))
  for (const start of [0, 36]) {
    await client.browse('library:films', '', start, signal, 0, 'drama', wall)
    const q = requests.at(-1)
    assert.equal(q.get('parentId'), 'films')
    assert.equal(q.get('genreIds'), 'drama')
    assert.equal(q.get('sortBy'), 'CommunityRating')
    assert.equal(q.get('sortOrder'), 'Ascending')
    assert.equal(q.get('isPlayed'), 'false')
    assert.equal(q.get('isFavorite'), 'true')
    assert.equal(q.get('minCommunityRating'), '7')
    assert.equal(q.get('startIndex'), String(start))
  }
  await client.browse('library:films', '', 0, signal, 0, undefined, defaultWallOptions)
  assert.equal(requests.at(-1).get('sortBy'), 'PremiereDate')
  assert.equal(requests.at(-1).get('sortOrder'), 'Descending')
  await client.browse('search', 'query', 0, signal, 0, 'drama', wall)
  for (const key of ['sortBy', 'genreIds', 'minCommunityRating', 'isFavorite', 'isPlayed']) {
    assert.equal(requests.at(-1).has(key), false)
  }
})

test('jump to an unloaded wall letter counts only matching titles in either sort direction', async () => {
  const requests = []
  const client = fixture((path, query) => {
    requests.push(query)
    return { data: query.has('nameLessThan') ? { TotalRecordCount: 120 } : {
      Items: [{ Id: 'film', Name: 'The Moon', SortName: 'Moon', Type: 'Movie' }], TotalRecordCount: 200
    } }
  })
  for (const [descending, bound, offset] of [[false, 'M', 120], [true, 'N', 80]]) {
    const result = await client.browse('library:films', '', { letter: 'M', total: 200 }, new AbortController().signal,
      0, 'drama', { ...defaultWallOptions, sort: 'SortName', descending, favorites: true })
    const [count, page] = requests.splice(0)
    for (const q of [count, page]) {
      assert.equal(q.get('genreIds'), 'drama')
      assert.equal(q.get('parentId'), 'films')
      assert.equal(q.get('isFavorite'), 'true')
      assert.equal(q.get('sortOrder'), descending ? 'Descending' : 'Ascending')
    }
    assert.equal(count.get('nameLessThan'), bound)
    assert.equal(count.get('limit'), '0')
    assert.equal(count.get('enableImages'), 'false')
    assert.equal(page.has('nameLessThan'), false)
    assert.equal(page.get('startIndex'), String(offset))
    assert.equal(result.next, offset + 1)
    assert.equal(result.items[0].sortName, 'Moon')
  }
})

test('advanced wall filters use library metadata, merge decade ranges and preserve genre scope across pages', async () => {
  const signal = new AbortController().signal
  const requests = []
  const client = fixture((path, query) => {
    requests.push({ path, query })
    if (path.endsWith('/UserViews')) return { data: { Items: [{ Id: 'cinema', Name: 'Films', CollectionType: 'movies' }] } }
    if (path.endsWith('/Items/Filters')) return { data: { Years: [2025, 2026, 1995, 2025, 0], OfficialRatings: ['PG', '15', 'PG', ''] } }
    if (path.endsWith('/Studios')) return { data: { Items: [{ Id: 'alpha', Name: 'Studio' }, { Id: 'blank' }] } }
    if (path.endsWith('/Genres')) return { data: { Items: [{ Id: 'action', Name: 'Action' }] } }
    return { data: { Items: [] } }
  })
  await client.views(signal)
  const ranges = await client.wallChoices('cinema', 'age', signal)
  assert.deepEqual(ranges.year.map(x => x.id), ['2026', '2025', '1995'])
  assert.deepEqual(ranges.decade.map(x => x.label), ['2020s', '1990s'])
  assert.deepEqual(ranges.age.map(x => x.label), ['PG', '15'])
  assert.deepEqual((await client.wallChoices('cinema', 'studio', signal)).studio, [{ id: 'alpha', label: 'Studio' }])
  assert.deepEqual((await client.wallChoices('cinema', 'genre', signal)).genre, [{ id: 'action', label: 'Action' }])
  assert.ok(requests.slice(1).every(({ query }) => query.get('parentId') === 'cinema' && query.get('includeItemTypes') === 'Movie'))
  const advanced = { ...defaultWallOptions, facets: {
    studio: ['alpha', 'beta'], age: ['PG', '15'], video: ['SD', 'Dvd', 'BluRay', '3D'], year: ['2025', '1995'], decade: ['2020']
  } }
  const key = 'library:cinema:genre:action'
  const saved = parseWallSettings(JSON.stringify({ [key]: { ...advanced, facets: { ...advanced.facets, genre: ['other'] } } }))[key]
  assert.deepEqual(saved, advanced)
  assert.equal(facetCount(saved), 5)
  for (const start of [0, 36]) {
    await client.browse('library:cinema', '', start, signal, 0, 'action', saved)
    const q = requests.at(-1).query
    assert.deepEqual(q.getAll('genreIds'), ['action'])
    assert.deepEqual(q.getAll('studioIds'), ['alpha', 'beta'])
    assert.deepEqual(q.getAll('officialRatings'), ['PG', '15'])
    assert.equal(q.get('isHd'), 'false')
    assert.equal(q.get('is3D'), 'true')
    assert.deepEqual(q.getAll('videoTypes'), ['Dvd', 'BluRay'])
    assert.deepEqual(q.getAll('years').sort(), ['1995', ...Array.from({ length: 10 }, (_, i) => String(2020 + i))])
  }
  const movie = toggleFacet(toggleFacet(saved, 'video', '4K'), 'video', 'HD')
  assert.equal(movie.facets.video.includes('SD'), false)
  await client.browse('library:cinema', '', 0, signal, 0, undefined, { ...movie, facets: { ...movie.facets, genre: ['action', 'drama'] } })
  const q = requests.at(-1).query
  assert.equal(q.get('is4K'), 'true')
  assert.equal(q.get('isHd'), 'true')
  assert.equal(q.has('studioIds'), false)
  assert.deepEqual(q.getAll('genreIds'), ['action', 'drama'])
  assert.deepEqual(toggleFacet(movie, 'video', 'SD').facets.video, ['Dvd', 'BluRay', '3D', 'SD'])
  assert.deepEqual(parseWallSettings(JSON.stringify({ [key]: { ...defaultWallOptions,
    facets: { year: ['abc'], video: ['4K,DVD'], studio: 'other', decade: ['2021'] } } }))[key], defaultWallOptions)
})

test('a random wall stays paged, covers the final partial page and retains order after visiting details', async () => {
  const signal = new AbortController().signal
  const rows = Array.from({ length: 83 }, (_, i) => ({ Id: String(i), Type: 'Movie' }))
  const client = fixture((path, query) => {
    const offset = Number(query.get('startIndex'))
    assert.equal(query.get('sortBy'), 'SortName')
    assert.equal(query.get('limit'), '36')
    return { data: { Items: rows.slice(offset, offset + 36), TotalRecordCount: rows.length } }
  })
  const shuffle = { positions: new Map() }
  const get = (start, retained = 0) => client.browse('library:films', '', start, signal, retained, 'drama',
    { ...defaultWallOptions, sort: 'Random' }, shuffle)
  const a = await get(0)
  const b = await get(a.next)
  const c = await get(b.next)
  assert.equal(c.next, undefined)
  const ids = [...a.items, ...b.items, ...c.items].map(x => x.id)
  assert.equal(ids.length, rows.length)
  assert.equal(new Set(ids).size, rows.length)
  assert.deepEqual((await get(0, ids.length)).items.map(x => x.id), ids)
})

test('One Click Play uses each original Manager source even after filtering unavailable cards', async () => {
  const movie = { Id: 'film', Type: 'Movie' }
  const episode = { Id: 'episode', Type: 'Episode' }
  const items = [movie, { LocationType: 'Virtual' }, movie, episode, episode, { Id: 'series', Type: 'Series' },
    { ...movie, PlayAccess: 'None' }]
  const sourceTypes = ['Latest', 'Latest', 'ContinueWatching', 'NextUp', 'Latest', 'Latest', 'ContinueWatching']
  const signal = new AbortController().signal
  const row = { kind: 'Composite', compositeId: 'mixed', limit: 12 }
  const client = fixture(path => ({ data: path.includes('SiarrLayout') ? { items, sourceTypes } : { Items: [episode] } }))
  const cards = await client.managed(row, signal)
  const actions = mode => cards.map(item => cardAction(item, mode))
  assert.deepEqual(actions('disabled'), Array(6).fill('info'))
  assert.deepEqual(actions('movies'), ['resume', 'resume', 'info', 'info', 'info', 'info'])
  assert.deepEqual(actions('continue'), ['info', 'resume', 'resume', 'info', 'info', 'info'])
  assert.deepEqual(actions('moviesContinue'), ['resume', 'resume', 'resume', 'info', 'info', 'info'])
  assert.deepEqual(actions('all'), ['resume', 'resume', 'resume', 'start', 'unwatched', 'info'])
  sourceTypes.shift()
  assert.ok((await client.managed(row, signal)).every(item => cardAction(item, 'continue') === 'info'))
  for (const name of ['next', 'resume']) {
    assert.equal(cardAction((await client.shelf(name, signal))[0], 'continue'), 'resume')
  }
})

test('TV spotlight keeps only verified series facts for the current account', async () => {
  let requests = 0
  const client = user => fixture((path, query) => {
    assert.equal(path, '/jf/Items/show')
    assert.equal(query.get('userId'), user)
    requests++
    return { data: { Id: 'show', Type: requests === 1 ? 'Episode' : 'Series',
      Genres: ['Adventure'], GenreItems: [{ Name: ' Documentary ' }], OfficialRating: 'TV-PG' } }
  }, undefined, user).spotlight
  const viewer = client('viewer')
  const signal = new AbortController().signal
  await viewer.load('show', signal)
  assert.equal(viewer.cached('show'), undefined)
  await viewer.load('show', signal)
  assert.deepEqual(viewer.cached('show'), { genres: ['Documentary'], certificate: 'TV-PG' })
  await viewer.load('show', signal)
  assert.equal(requests, 2)
  assert.equal(client('other').cached('show'), undefined)
})

test('Home uses calendar dates, season counts and remaining episode time without a detail fetch', async () => {
  const client = fixture((path, query) => {
    assert.equal(path, '/jf/Items')
    assert.ok(query.getAll('fields').includes('ChildCount'))
    return { data: { Items: [
      { Id: 'film', Type: 'Movie', PremiereDate: '2024-01-01T00:00:00Z', CriticRating: 83 },
      { Id: 'show', Type: 'Series', ProductionYear: 2020, EndDate: '2024-02-29', ChildCount: 4 },
      { Id: 'e', Type: 'Episode', ParentIndexNumber: 0, IndexNumber: 12, Name: 'Snow',
        PremiereDate: '2023-09-04T00:00:00Z', RunTimeTicks: 36000000000, UserData: { PlaybackPositionTicks: 9050000000 } }
    ] } }
  })
  const [movie, show, episode] = await client.shelf('recent', new AbortController().signal)
  assert.equal(movie.premiere, '2024')
  assert.equal(movie.criticRating, 83)
  assert.equal(show.premiere, '2020 – 2024')
  assert.equal(show.seasonCount, 4)
  assert.equal(episode.episodeHeading, 'S00E12 Snow')
  assert.equal(episode.premiere, '04-09-2023')
  assert.equal(episode.remaining, '45m')
  assert.equal(episode.runtime, '1h 0m')
})

test('movie details expose only user-visible collections and usable playback options', async () => {
  const client = fixture((path, params) => {
    assert.equal(params.get('userId'), 'viewer')
    if (path === '/jf/Items/movie') return { data: { Id: 'movie', Type: 'Movie', MediaSourceCount: 1,
      MediaSources: [{ Id: 'one', Name: 'Cinema' }, { Id: 'two', Name: 'Extended' }] } }
    assert.equal(path, '/jf/Items/movie/Collections')
    return { data: { Items: [{ Id: 'box', Type: 'BoxSet' }, { Id: 'other', Type: 'Movie' },
      { Id: 'movie', Type: 'BoxSet' }, { Id: 'missing', Type: 'BoxSet', LocationType: 'Virtual' }] } }
  })
  const signal = new AbortController().signal
  const item = await client.detail('movie', signal)
  assert.equal(item.versionCount, 2)
  assert.deepEqual(item.sources.map(s => s.label), ['Cinema', 'Extended'])
  assert.deepEqual((await client.collections('movie', signal)).map(i => i.id), ['box'])
})

test('episode details and the focused season lookup agree on editions and tracks without requiring stream metadata', async () => {
  const signal = new AbortController().signal
  const base = { Type: 'Episode', SeriesId: 'series', MediaSourceCount: 1 }
  const client = fixture((path, query) => {
    assert.equal(query.get('userId'), 'viewer')
    if (path.endsWith('/other')) return { data: { ...base, Id: 'other' } }
    return { data: { ...base, Id: 'ep', MediaSources: [
      { Id: 'ep', Name: 'Broadcast' },
      { Id: 'cut', Name: 'Extended', MediaStreams: [
        { Type: 'Audio', Codec: 'aac', Index: 4, Language: 'fra', Channels: 2 },
        { Type: 'Subtitle', Codec: 'srt', Index: 0, Language: 'spa', IsExternal: true }
      ] }
    ] } }
  })
  const episode = await client.detail('ep', signal)
  const focused = await client.detail('ep', signal, 'Episode')
  assert.equal(focused.versionCount, 2)
  assert.deepEqual(focused.sources, episode.sources)
  assert.deepEqual(focused.sources.map(source => source.value), ['ep', 'cut'])
  assert.deepEqual(focused.sources[1].audio.map(option => option.value), ['4'])
  assert.equal(focused.sources[1].subtitles[0].index, 0)
  const other = await client.detail('other', signal, 'Episode')
  assert.equal(other.playable, true)
  assert.equal(other.sources, undefined)
})

test('series and episode credits preserve roles and identity, ignore stale results and leave unknown names unlinked', async () => {
  const regular = { Id: 'cast', Type: 'Actor', Name: 'Sam', Role: 'Guide' }
  const guest = { Id: 'guest', Type: 'GuestStar', Name: 'Sam', Role: 'Visitor' }
  const crew = { Id: 'director', Type: 'Director', Name: 'Rae' }
  const signal = new AbortController().signal
  const client = fixture((path, query) => {
    assert.equal(query.get('userId'), 'viewer')
    return { data: path.endsWith('/series')
      ? { Type: 'Series', Id: 'series', People: [regular, regular, crew] }
      : { Type: 'Episode', Id: 'ep', SeriesId: 'series', ParentIndexNumber: 1, IndexNumber: 3,
          People: [regular, guest, guest, { Type: 'Writer', Name: 'Lee' }, { Id: 'blank', Name: ' ' }] } }
  })
  const series = await client.detail('series', signal)
  const episode = await client.detail('ep', signal)
  const people = (await client.detail('ep', signal, 'Episode')).credits
  assert.deepEqual(people, episode.credits)
  const rows = castGroups(series.credits, people, episode.episode)
  assert.deepEqual(rows.map(row => row.credits.map(c => c.id)), [['cast', 'director'], ['guest', undefined]])
  assert.equal(rows[0].credits[1].kind, 'Director')
  assert.equal(rows[1].credits[0].role, 'Visitor')
  assert.match(rows[1].label, /S1 E3/)
  assert.deepEqual(castGroups([], []), [])
  await assert.rejects(client.detail('other', signal, 'Episode'), /Item unavailable/)
  await assert.rejects(client.detail('ep', signal, 'Series'), /Item unavailable/)
})

test('person metadata, favourite and filmography stay scoped to the Jellyfin person and media type', async () => {
  const signal = new AbortController().signal
  const client = fixture((path, query, _, config) => {
    assert.equal(query.get('userId'), 'viewer')
    if (path === '/jf/Items/invalid') return { data: { Id: 'invalid', Name: 'A', Type: 'Person', ProviderIds: { Tmdb: '../137' } } }
    if (path === '/jf/Items/actor') return { data: { Id: 'actor', Name: 'A', Type: 'Person', ProviderIds: { Tmdb: '137' },
      PremiereDate: '1970-01-02T00:00:00.000Z', EndDate: '2024-05-06T00:00:00.000Z',
      ProductionLocations: [' ', 'Bristol'], ImageTags: { Primary: 'portrait' }, UserData: { IsFavorite: false } } }
    if (path === '/jf/UserFavoriteItems/actor') {
      assert.equal(config.method, 'post')
      return { data: {} }
    }
    assert.equal(path, '/jf/Items')
    assert.equal(query.get('personIds'), 'actor')
    assert.deepEqual(query.getAll('sortBy'), ['PremiereDate', 'ProductionYear', 'SortName'])
    assert.deepEqual(query.getAll('sortOrder'), ['Descending', 'Descending', 'Ascending'])
    assert.equal(query.get('startIndex'), '15')
    const type = query.get('includeItemTypes')
    return { data: { Items: [{ Id: 'missing', LocationType: 'Virtual', Type: type }, { Id: type, Type: type }], TotalRecordCount: 20 } }
  })
  const result = await client.person('actor', signal)
  assert.equal(result.tmdb, 137)
  assert.equal((await client.person('invalid', signal)).tmdb, undefined)
  assert.deepEqual(result.facts, ['Born 02-01-1970', 'Bristol', 'Died 06-05-2024'])
  assert.equal(result.favorite, false)
  assert.match(result.person.poster, /Items\/actor\/Images\/Primary/)
  assert.equal(new URL(result.person.poster).searchParams.get('quality'), '75')
  await client.change(result.person, 'favorite', signal)
  for (const type of ['Movie', 'Series', 'Episode']) {
    const page = await client.filmography('actor', type, 15, signal)
    assert.equal(page.next, 17)
    assert.equal(page.consumed, 17)
    assert.deepEqual(page.items.map(item => item.id), [type])
  }
  await assert.rejects(fixture(() => ({ data: { Id: 'actor', Type: 'Movie' } })).person('actor', signal), /Person unavailable/)
})

test('movie credits browse by scoped Jellyfin IDs and exclude the current movie without losing page offsets', async () => {
  const signal = new AbortController().signal
  const movie = { Id: 'film', Type: 'Movie', Genres: ['Drama', 'History'], GenreItems: [{ Name: 'Drama', Id: 'genre' }],
    People: [{ Type: 'Director', Id: 'director', Name: 'A' }, { Type: 'Actor', Id: 'actor', Name: 'B' }],
    Studios: [{ Name: 'Studio', Id: 'studio' }] }
  const filters = []
  const client = fixture((path, query) => {
    if (path.endsWith('/film')) return { data: movie }
    assert.equal(path, '/jf/Items')
    assert.equal(query.get('userId'), 'viewer')
    assert.equal(query.get('excludeItemIds'), 'film')
    assert.equal(query.get('startIndex'), '36')
    filters.push([query.get('genreIds'), query.get('personIds'), query.get('studioIds')])
    return { data: { Items: [movie, { Id: 'other', Type: 'Series' }], TotalRecordCount: 50 } }
  })
  const detail = await client.detail('film', signal)
  assert.deepEqual(detail.credits.map(c => c.name), ['Drama', 'History', 'A', 'B', 'Studio'])
  for (const credit of detail.credits.filter(c => c.id)) {
    const result = await client.creditTitles(credit, detail.id, 36, signal)
    assert.deepEqual(result.items.map(i => i.id), ['other'])
    assert.equal(result.next, 38)
  }
  assert.deepEqual(filters, [['genre', null, null], [null, 'director', null], [null, 'actor', null], [null, null, 'studio']])
  await assert.rejects(client.creditTitles(detail.credits[1], detail.id, 0, signal), /Missing credit/)
  movie.People.push(movie.People[1], ...Array.from({ length: 12 }, (_, i) => ({ Type: 'Actor', Id: 'a' + i, Name: 'Actor ' + i })))
  const cast = (await client.detail('film', signal)).credits.filter(c => c.kind === 'Cast')
  assert.equal(cast.length, 7)
  assert.equal(cast.at(-1).name, 'Actor 5')
})

test('movie supplements are optional, restricted to available videos and independent of remote trailers', async () => {
  const signal = new AbortController().signal
  const movie = { Type: 'Movie', Id: 'film', RemoteTrailers: [{ Url: 'https://example.invalid/video' }] }
  const trailer = { Type: 'Trailer', Id: 'teaser' }
  const calls = []
  const client = fixture((path, query) => {
    if (path.endsWith('/film')) return { data: movie }
    assert.equal(query.get('userId'), 'viewer')
    calls.push(path)
    if (path.endsWith('/LocalTrailers')) return { data: [trailer, { ...trailer, Id: 'second' }, trailer] }
    if (path.endsWith('/SpecialFeatures')) return { data: [movie, trailer, { Type: 'Video', Id: 'extra' },
      { Type: 'Video', Id: 'blocked', PlayAccess: 'None' }, { Type: 'Video', Id: 'missing', IsPlaceHolder: true }] }
    throw Error(path)
  })
  const load = async () => client.supplements(await client.detail('film', signal), signal)
  assert.equal((await load()).trailer, undefined)
  assert.equal(calls.length, 0)
  movie.RemoteTrailers.push(
    { Name: 'Teaser trailer', Url: 'https://youtu.be/test_B-1234' },
    { Name: 'Trailer', Url: 'https://www.youtube.com/watch?v=test_A-1234' },
    { Name: 'Official Trailer', Url: 'https://youtu.be/test_A-1234' })
  assert.deepEqual((await client.detail('film', signal)).remoteTrailers.map(t => t.name), ['Official Trailer', 'Teaser trailer'])
  movie.LocalTrailerCount = 2
  movie.SpecialFeatureCount = 4
  const result = await load()
  assert.equal(result.trailer.id, 'teaser')
  assert.equal(result.trailer.playable, true)
  assert.deepEqual(result.localTrailers.map(t => t.id), ['teaser', 'second'])
  assert.deepEqual(result.extras.map(i => i.id), ['extra'])
})

test('series starts on resumable Next Up and keeps a manual season independent of other shows', async () => {
  const signal = new AbortController().signal
  const show = { id: 'series', type: 'Series' }
  const seasons = [1, 2].map(n => ({ Type: 'Season', Id: 's' + n, IndexNumber: n, Name: 'Season ' + n,
    UserData: { UnplayedItemCount: 3 } }))
  const pilot = { Type: 'Episode', Id: 'pilot', SeriesId: 'series', SeasonId: 's1', IndexNumber: 1 }
  const current = { ...pilot, Id: 'current', Name: 'Arrival', SeasonId: 's2', ParentIndexNumber: 2,
    ImageTags: { Primary: 'still', Thumb: 'generic' }, SeriesPrimaryImageTag: 'poster',
    IndexNumber: 3, MediaSourceCount: 2, UserData: { PlaybackPositionTicks: 450000000 } }
  let upcoming = current
  const calls = []
  const client = fixture((path, query) => {
    calls.push([path, query])
    if (path.endsWith('/Seasons')) return { data: { Items: seasons } }
    if (path.endsWith('/NextUp')) return upcoming ? { data: { Items: [upcoming] } } : { status: 404 }
    if (path.endsWith('/Episodes')) return { data: { Items: query.get('seasonId') === 's2'
      ? [{ ...current, Id: 'earlier', IndexNumber: 1, UserData: {} }, current]
      : [{ ...pilot, Id: 'missing', LocationType: 'Virtual' }, { ...pilot, Id: 'blocked', PlayAccess: 'None' }, current, pilot] } }
    throw Error(path)
  })
  const guide = await client.seasonGuide(show, signal)
  assert.equal(guide.season.id, 's2')
  assert.equal(guide.season.seriesId, 'series')
  const result = await client.children(guide.season, 0, signal, 0, guide.nextUp)
  assert.equal(result.playTarget.itemName, 'Arrival')
  assert.equal(result.playTarget.episode, 'S2 E3')
  assert.match(result.playTarget.wide, /current\/Images\/Primary/)
  assert.match(result.playTarget.poster, /series\/Images\/Primary/)
  assert.equal(result.playTarget.episodeCode, 'S02E03')
  assert.equal(result.playTarget.versionCount, 2)
  assert.equal(result.playTarget.resume, 45)
  const manual = await client.seasonGuide(show, signal, 's1')
  assert.equal((await client.seasonGuide({ ...show, seasonNumber: 1 }, signal, 'obsolete')).season.id, 's1')
  assert.equal((await client.seasonGuide(show, signal, 'obsolete')).scopeId, 'all')
  const first = await client.children(manual.season, 0, signal, 0, manual.nextUp)
  assert.deepEqual(first.items.map(item => item.id), ['pilot'])
  assert.equal(first.playTarget.id, 'pilot')
  const nextQuery = calls.find(([path]) => path === '/jf/Shows/NextUp')[1]
  assert.equal(nextQuery.get('enableResumable'), 'true')
  assert.equal(nextQuery.get('seriesId'), 'series')
  assert.ok(calls.every(([, query]) => query.get('userId') === 'viewer'))
  upcoming = { ...current, SeriesId: 'other' }
  assert.equal((await client.seasonGuide(show, signal)).season.id, 's1')
  upcoming = undefined
  seasons[0].UserData.UnplayedItemCount = 0
  assert.equal((await client.seasonGuide(show, signal)).season.id, 's2')
})

test('long seasons find unwatched episodes beyond the first page and retain raw page offsets', async () => {
  const season = { id: 's1', type: 'Season', seriesId: 'series' }
  const watched = { Id: 'first', Type: 'Episode', SeasonId: 's1', SeriesId: 'series', UserData: { Played: true } }
  const later = { ...watched, Id: 'later', UserData: { Played: false } }
  const signal = new AbortController().signal
  let pending = [later]
  let lookups = 0
  const client = fixture((path, query) => {
    if (path.endsWith('/Items')) {
      lookups++
      assert.equal(query.get('parentId'), 's1')
      assert.equal(query.get('isPlayed'), 'false')
      assert.equal(query.get('limit'), '1')
      return { data: { Items: pending } }
    }
    if (path.endsWith('/Episodes')) return { data: { Items: query.get('startIndex') === '2'
      ? [later] : [watched, { ...watched, Id: 'hidden', IsPlaceHolder: true }], TotalRecordCount: 3 } }
    throw Error(path)
  })
  const first = await client.children(season, 0, signal)
  assert.equal(first.next, 2)
  assert.equal(first.consumed, 2)
  assert.equal(first.playTarget.id, 'later')
  assert.equal((await client.children(season, first.next, signal)).items[0].id, 'later')
  assert.equal(lookups, 1)
  const stale = { id: 'hidden', seasonId: 's1', seriesId: 'series', type: 'Episode', playable: true }
  assert.equal((await client.children(season, 0, signal, 0, stale)).playTarget.id, 'later')
  pending = []
  assert.equal((await client.children(season, 0, signal)).playTarget.id, 'first')
})

test('All episode scope pages across seasons and rebuilds a retained anchor without changing season browsing', async () => {
  const signal = new AbortController().signal
  const series = { id: 'series', type: 'Series' }
  const episodes = Array.from({ length: 80 }, (_, index) => ({ Id: 'ep' + index, Type: 'Episode', SeriesId: 'series',
    SeasonId: index < 32 ? 's1' : 's2', ParentIndexNumber: index < 32 ? 1 : 2, IndexNumber: index + 1,
    UserData: { Played: true } }))
  episodes[4] = { ...episodes[4], IsPlaceHolder: true }
  episodes[6] = { ...episodes[6], SeriesId: 'other' }
  const queries = []
  const client = fixture((path, query) => {
    assert.equal(query.get('userId'), 'viewer')
    if (path.endsWith('/Seasons')) return { data: { Items: [1, 2].map(n => ({ Id: 's' + n, Type: 'Season', IndexNumber: n })) } }
    if (path.endsWith('/NextUp')) return { data: { Items: [episodes[50]] } }
    assert.ok(path.endsWith('/Episodes'))
    queries.push(query)
    const scoped = query.has('seasonId') ? episodes.filter(e => e.SeasonId === query.get('seasonId')) : episodes
    const start = Number(query.get('startIndex'))
    return { data: { Items: scoped.slice(start, start + Number(query.get('limit'))), TotalRecordCount: scoped.length } }
  })
  const normal = await client.seasonGuide(series, signal)
  assert.equal(normal.scopeId, 's2')
  assert.equal(normal.season.id, 's2')
  const all = await client.seasonGuide(series, signal, 'all')
  assert.equal(all.scopeId, 'all')
  assert.equal(all.season, undefined)
  const first = await client.children(series, 0, signal, 0, all.nextUp)
  assert.equal(first.next, 36)
  assert.equal(first.consumed, 36)
  assert.equal(first.playTarget.id, 'ep50')
  assert.equal(first.items.some(e => e.id === 'ep4' || e.id === 'ep6'), false)
  assert.deepEqual([...new Set(first.items.map(e => e.seasonId))], ['s1', 's2'])
  assert.equal(queries.at(-1).has('seasonId'), false)
  const second = await client.children(series, first.next, signal)
  const anchor = second.items[8].id
  const restored = await client.children(series, 0, signal, second.consumed, all.nextUp)
  assert.equal(queries.at(-1).get('limit'), '72')
  assert.equal(restored.next, second.next)
  assert.ok(restored.items.some(e => e.id === anchor))
  const manual = await client.seasonGuide(series, signal, 's1')
  const season = await client.children(manual.season, 0, signal, 0, manual.nextUp)
  assert.equal(queries.at(-1).get('seasonId'), 's1')
  assert.ok(season.items.every(e => e.seasonId === 's1'))
})

test('All episode scope rejects stale Next Up and finds later unwatched episodes in series order', async () => {
  const signal = new AbortController().signal
  let laterQuery
  const raw = [
    { Id: 'hidden', Type: 'Episode', SeriesId: 'series', IsPlaceHolder: true },
    { Id: 'first', Type: 'Episode', SeriesId: 'series', SeasonId: 's1', UserData: { Played: true } },
    { Id: 'foreign', Type: 'Episode', SeriesId: 'other' }
  ]
  const client = fixture((path, query) => {
    if (path.endsWith('/Episodes')) return { data: { Items: raw, TotalRecordCount: 50 } }
    assert.equal(path, '/jf/Items')
    laterQuery = query
    return { data: { Items: [{ Id: 'next', Type: 'Episode', SeriesId: 'series', SeasonId: 's2' }] } }
  })
  const result = await client.children({ id: 'series', type: 'Series' }, 0, signal, 0,
    { id: 'hidden', type: 'Episode', seriesId: 'series', playable: true })
  assert.deepEqual(result.items.map(e => e.id), ['first'])
  assert.equal(result.next, 3)
  assert.ok(laterQuery)
  assert.equal(laterQuery.get('parentId'), 'series')
  assert.equal(laterQuery.get('isPlayed'), 'false')
  assert.deepEqual(laterQuery.getAll('sortBy'), ['ParentIndexNumber', 'IndexNumber', 'SortName'])
  assert.equal(result.playTarget.id, 'next')
  assert.equal(result.playTarget.seasonId, 's2')
})

test('series genre links stay separate from cast and use scoped IDs without losing result offsets', async () => {
  const signal = new AbortController().signal
  const client = fixture((path, query) => {
    if (path.endsWith('/series')) return { data: { Id: 'series', Type: 'Series',
      GenreItems: [{ Id: 'genre', Name: 'Drama' }], Genres: ['Drama', 'Unknown'],
      People: [{ Id: 'actor', Name: 'Actor', Type: 'Actor' }] } }
    assert.equal(path, '/jf/Items')
    assert.equal(query.get('genreIds'), 'genre')
    assert.equal(query.get('excludeItemIds'), 'series')
    assert.equal(query.get('startIndex'), '36')
    return { data: { Items: [{ Id: 'series', Type: 'Series' }, { Id: 'other', Type: 'Series' }], TotalRecordCount: 50 } }
  })
  const detail = await client.detail('series', signal)
  assert.deepEqual(detail.credits.map(c => c.id), ['actor'])
  assert.deepEqual(detail.genreCredits, [{ kind: 'Genre', id: 'genre', name: 'Drama' }, { kind: 'Genre', id: undefined, name: 'Unknown' }])
  const result = await client.creditTitles(detail.genreCredits[0], detail.id, 36, signal)
  assert.deepEqual(result.items.map(i => i.id), ['other'])
  assert.equal(result.next, 38)
  await assert.rejects(client.creditTitles(detail.genreCredits[1], detail.id, 0, signal), /Missing credit/)
})

test('series recommendations filter media type and season supplements never fetch trailers or known empty seasons', async () => {
  const signal = new AbortController().signal
  const requests = []
  const client = fixture((path, query) => {
    requests.push(path)
    assert.equal(query.get('userId'), 'viewer')
    if (path.endsWith('/Similar')) return { data: { Items: [
      { Id: 'series', Type: 'Series' }, { Id: 'related', Type: 'Series' }, { Id: 'film', Type: 'Movie' }, { Id: 'ep', Type: 'Episode' }
    ] } }
    if (path.endsWith('/season')) return { data: { Id: 'season', Type: 'Season', SeriesId: 'series', SpecialFeatureCount: 2, LocalTrailerCount: 1 } }
    assert.equal(path, '/jf/Items/season/SpecialFeatures')
    return { data: [{ Id: 'extra', Type: 'Video' }, { Id: 'missing', Type: 'Video', IsPlaceHolder: true }, { Id: 'episode', Type: 'Episode' }] }
  })
  assert.deepEqual((await client.similar('series', signal, 'Series')).map(i => i.id), ['related'])
  assert.deepEqual((await client.similar('series', signal)).map(i => i.id), ['film'])
  const season = await client.detail('season', signal)
  assert.equal(season.hasExtras, true)
  const result = await client.supplements(season, signal)
  assert.deepEqual(result.extras.map(i => i.id), ['extra'])
  assert.equal(result.trailer, undefined)
  const count = requests.length
  await client.supplements({ ...season, hasExtras: false }, signal)
  assert.equal(requests.length, count)
  assert.equal(requests.some(path => path.includes('LocalTrailers')), false)
})

test('Manager pages 100-item shelves, genres and genre titles by raw server offset', async () => {
  const requests = []
  const client = fixture((path, query) => {
    requests.push({ path, query })
    const start = Number(query.get('startIndex'))
    const Items = Array.from({ length: Math.min(102 - start, Number(query.get('limit'))) },
      (_, i) => ({ Id: String(start + i), Name: 'Item ' + (start + i) }))
    if (start) Items[0].LocationType = 'Virtual'
    return { data: path.endsWith('/NextUp') ? { Items } : { Items, TotalRecordCount: 102 } }
  })
  for (const kind of ['Genres', 'ByParent', 'RecentlyAdded', 'RecentlyReleased', 'Collections', 'TopUnwatched', 'NextUp', 'ContinueWatching']) {
    const row = { id: kind, kind, limit: 100, parentId, showViewMore: true }
    const shelf = await client.managed(row, signal)
    const more = shelf[100].explore
    const first = await client.explorePage(more, 0, signal)
    assert.equal(first.next, 100, kind)
    const second = await client.explorePage(more, first.next, signal)
    assert.deepEqual(second.items.map(x => x.id), ['101'])
    assert.equal(second.next, undefined)
    const { path, query } = requests[requests.length - 1]
    assert.equal(query.get('startIndex'), '100')
    assert.equal(query.get('enableTotalRecordCount'), 'true')
    assert.equal(query.get('parentId'), parentId)
    if (kind === 'Genres') {
      assert.equal(path, '/jf/Genres')
      const restored = await client.explorePage(more, 0, signal, 102)
      assert.equal(restored.items[101].id, '101')
      assert.equal(restored.next, undefined)
      const genre = second.items[0].explore
      assert.equal((await client.explorePage(genre, 0, signal)).next, 100)
      assert.equal(requests[requests.length - 1].query.get('genreIds'), '101')
    }
    if (kind === 'RecentlyAdded') assert.equal(query.get('sortBy'), 'DateLastContentAdded')
  }
})

test('unified search keeps Jellyfin versions and deduplicates Discover by type and provider ID', async () => {
  const client = fixture((path, query) => {
    assert.equal(path, '/jf/Items')
    assert.equal(query.get('searchTerm'), 'orbit')
    assert.ok(query.getAll('fields').join(',').includes('ProviderIds'))
    return { data: { Items: [
      { Id: 'original', Name: 'Orbit', Type: 'Movie', ProviderIds: { Tmdb: '12' } },
      { Id: 'edition', Name: 'Orbit', Type: 'Movie', ProviderIds: { TMDB: '12' } },
      { Id: 'episode', Type: 'Episode', ProviderIds: { Tmdb: '44' } },
      { Id: 'series', Type: 'Series', ProviderIds: { tmdb: '19' } }
    ] } }
  })
  const { items } = await client.browse('search', 'orbit', 0, signal)
  const remote = ['movie:12', 'tv:12', 'movie:44', 'movie:44', 'tv:19'].map(key => ({
    key, kind: key.split(':')[0], title: 'Orbit', year: '2026', status: 'Pending'
  }))
  const merged = mergeSearch(items, remote)
  assert.deepEqual(merged.map(i => i.id), ['original', 'edition', 'episode', 'series', 'discover:tv:12', 'discover:movie:44'])
  assert.equal(merged[4].discovery.status, 'Pending')
  assert.equal(cardAction(merged[4], 'all'), 'info')
  assert.equal(cardAction(merged[5], 'movies'), 'info')
  assert.equal(mergeSearch([...items, { providerKey: 'tv:12' }], remote).filter(i => i.discovery).length, 1)
})

test('dismissals preserve personal Siarr settings, limit episode resets and respect session cancellation', async () => {
  const calls = []
  const seriesId = 'abcdef01abcdef01abcdef01abcdef01'
  const movie = { type: 'Movie', id: 'a'.repeat(32), continuation: true }
  const episode = { type: 'Episode', id: 'b'.repeat(32), seriesId, continuation: true }
  const seriesKey = 'abcdef01-abcd-ef01-abcd-ef01abcdef01'
  const other = 'cccccccc-cccc-cccc-cccc-cccccccccccc'
  const existing = { [other]: '2024-01-01T01:02:03.123456789' }
  let dto = { Id: 'default', SortBy: 'Name', CustomPrefs: { other: 'keep', removeNextUp: JSON.stringify({ value: existing }) } }
  let rejectWrite = false, rejectReset = false, abort
  const client = fixture((path, query, auth, config) => {
    assert.match(auth, /secret-token/)
    assert.equal(query.get('userId'), 'viewer')
    calls.push(config.method)
    if (config.method === 'delete') {
      assert.equal(path, '/jf/UserPlayedItems/' + episode.id)
      return { status: rejectReset ? 403 : 200 }
    }
    assert.equal(path, '/jf/DisplayPreferences/default')
    assert.equal(query.get('client'), 'Siarr')
    if (config.method === 'get') {
      abort?.abort()
      return { data: dto }
    }
    if (rejectWrite) return { status: 403 }
    dto = JSON.parse(config.data)
    return { status: 204 }
  })
  await assert.rejects(client.dismiss({ ...episode, continuation: false }, signal))
  assert.deepEqual(calls, [])
  assert.equal(await client.dismiss(movie, signal), true)
  assert.deepEqual(calls, ['get', 'post'])
  assert.equal(await client.dismiss(episode, signal), true)
  assert.deepEqual(calls.slice(2), ['get', 'post', 'delete'])
  const parsed = JSON.parse(dto.CustomPrefs.removeNextUp)
  assert.equal(parsed.value[other], existing[other])
  assert.match(parsed.value[seriesKey], /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}$/)
  assert.ok(parsed.value['aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'])
  assert.equal(dto.CustomPrefs.other, 'keep')
  assert.equal(dto.SortBy, 'Name')
  rejectReset = true
  assert.equal(await client.dismiss(episode, signal), false)
  rejectWrite = true
  calls.length = 0
  await assert.rejects(client.dismiss(episode, signal))
  assert.deepEqual(calls, ['get', 'post'])
  calls.length = 0
  abort = new AbortController()
  await assert.rejects(client.dismiss(episode, abort.signal))
  assert.deepEqual(calls, ['get'])
  dto.CustomPrefs.removeNextUp = '{bad data'
  await assert.rejects(client.dismiss(episode, signal))
  assert.deepEqual(calls, ['get', 'get'])
})

test('removed entries filter only continuation sources, refill ranked windows and return after newer playback', async () => {
  const seriesId = '12345678-1234-1234-1234-123456789abc'
  const movie = { Id: 'a'.repeat(32), Type: 'Movie' }
  const episode = { Id: 'b'.repeat(32), Type: 'Episode', SeriesId: seriesId.replaceAll('-', '') }
  const next = { Id: 'c'.repeat(32), Type: 'Movie' }
  const rows = [episode, movie, next]
  const time = '2025-04-01T18:00:00.000'
  let later = new Date(time).toISOString()
  let reads = 0
  let failed = false
  const client = fixture((path, q) => {
    if (path.endsWith('/DisplayPreferences/default')) {
      reads++
      return failed ? { status: 503 } : { data: { CustomPrefs: { removeNextUp: JSON.stringify({ value: {
        [seriesId]: time, [movie.Id]: time
      } }) } } }
    }
    if (path.endsWith('/Items')) {
      assert.equal(q.get('parentId'), episode.SeriesId)
      return { data: { Items: [{ UserData: { LastPlayedDate: later } }] } }
    }
    if (path.endsWith('/mixed/items')) return { data: {
      items: [movie, episode, movie], sourceTypes: ['Latest', 'NextUp', 'ContinueWatching']
    } }
    const start = Number(q.get('startIndex'))
    return { data: { Items: rows.slice(start, start + Number(q.get('limit'))), TotalRecordCount: rows.length } }
  })
  const view = new AbortController().signal
  for (const kind of ['NativeContinuation', 'NextUp', 'ContinueWatching', 'ContinueWatchingCombined']) {
    assert.deepEqual((await client.managed({ kind, limit: 1 }, view)).map(x => x.id), [next.Id])
  }
  const composite = await client.managed({ kind: 'Composite', limit: 3, compositeId: 'mixed' }, view)
  assert.deepEqual(composite.map(i => [i.id, i.continuation]), [[movie.Id, false]])
  assert.equal(reads, 1)
  later = new Date(Date.parse(later) + 1000).toISOString()
  movie.UserData = { LastPlayedDate: later }
  assert.deepEqual((await client.shelf('next', new AbortController().signal)).map(i => i.id), rows.map(i => i.Id))
  failed = true
  assert.equal((await client.shelf('resume', new AbortController().signal)).length, 3)
})

test('Next Up preferences follow each feed contract across Home, managed rows and fallback pages', async () => {
  const calls = []
  const client = fixture((path, query) => {
    calls.push([path, query])
    return path.endsWith('/Continuation') ? { status: 404 } : { data: { Items: [] } }
  })
  const preferences = { rewatchNextUp: true, nextUpDays: 30 }
  const composite = { kind: 'Composite', compositeId: 'mixed', limit: 12 }
  await client.shelf('next', signal)
  await client.managed(composite, signal)
  assert.equal(calls[0][1].get('enableRewatching'), 'true')
  assert.equal(calls[0][1].has('nextUpDateCutoff'), false)
  assert.equal(calls[1][1].get('nextUpMaxDays'), '0')
  calls.length = 0

  await client.shelf('next', signal, { rewatchNextUp: false, nextUpDays: -1 })
  assert.equal(calls[0][1].get('enableRewatching'), 'false')
  calls.length = 0

  const span = 30 * 86_400_000
  const earliest = Date.now() - span
  await client.shelf('next', signal, preferences)
  await client.managed({ kind: 'NextUp', limit: 12 }, signal, preferences)
  await client.explorePage({ row: { kind: 'NativeContinuation', parentId } }, 100, signal, 0, preferences)
  await client.managed(composite, signal, preferences)
  const next = calls.filter(([path]) => path.endsWith('/NextUp'))
  assert.equal(next.length, 3)
  for (const [, query] of next) {
    const cutoff = Date.parse(query.get('nextUpDateCutoff'))
    assert.ok(cutoff >= earliest && cutoff <= Date.now() - span)
    assert.equal(query.get('enableRewatching'), 'true')
  }
  const native = calls.find(([path]) => path.endsWith('/Continuation'))[1]
  assert.equal(native.get('startIndex'), '100')
  assert.equal(native.get('enableRewatching'), 'true')
  assert.equal(native.has('nextUpDateCutoff'), false)
  const mixed = calls.find(([path]) => path.endsWith('/mixed/items'))[1]
  assert.equal(mixed.get('enableRewatching'), 'true')
  assert.equal(mixed.get('nextUpMaxDays'), '30')
})

test('Manager native continuation keeps Jellyfin order and advances past sparse ranked windows', async () => {
  const offsets = []
  const client = fixture((path, query, auth) => {
    assert.match(auth, /secret-token/)
    assert.equal(path, '/jf/Items/Continuation')
    assert.equal(query.get('userId'), 'viewer')
    assert.equal(query.get('parentId'), parentId)
    const start = Number(query.get('startIndex'))
    offsets.push([start, Number(query.get('limit'))])
    const Items = start === 0 ? [{ Id: 'next', SeriesId: 'show' }, { Id: 'film', UserData: { PlaybackPositionTicks: 50000000 } }]
      : [{ Id: 'after' + start }]
    return { data: { Items, TotalRecordCount: 101 } }
  })
  const row = { kind: 'NativeContinuation', limit: 3, parentId }
  assert.deepEqual((await client.managed(row, signal)).map(x => x.id), ['next', 'film', 'after3'])
  assert.deepEqual(offsets, [[0, 3], [3, 1]])
  const first = await client.explorePage({ row }, 0, signal)
  assert.equal(first.next, undefined)
  assert.deepEqual(offsets.slice(2), [[0, 100], [100, 1]])
})

test('Manager suggestions mix recent genres, fresh and random unseen titles then page in stable order', async () => {
  const requests = []
  const client = fixture((path, query) => {
    requests.push(query)
    assert.equal(query.get('parentId'), parentId)
    if (query.get('isPlayed') === 'true') return { data: { Items: [
      { Id: 'ep1', SeriesId: 'show', GenreItems: [{ Id: 'drama' }] },
      { Id: 'ep2', SeriesId: 'show', GenreItems: [{ Id: 'skip' }] },
      { Id: 'movie', GenreItems: [{ Id: 'crime' }] }
    ] } }
    assert.equal(query.get('isPlayed'), 'false')
    if (query.has('startIndex')) return { data: { Items: [{ Id: 'extra' }], TotalRecordCount: 1 } }
    const ids = query.has('genreIds') ? ['match', 'movie'] :
      query.get('sortBy') === 'DateCreated' ? ['fresh', 'match'] : ['show', 'random', 'fresh']
    return { data: { Items: ids.map(Id => ({ Id })) } }
  })
  const shelf = await client.managed({ kind: 'Suggestions', limit: 3, parentId, showViewMore: true }, signal)
  const context = requests.find(q => q.has('genreIds'))
  assert.deepEqual(context.getAll('genreIds'), ['drama', 'crime'])
  assert.deepEqual(context.getAll('excludeItemIds'), ['show', 'movie'])
  const expanded = await client.explorePage(shelf[3].explore, 0, signal)
  assert.deepEqual(expanded.items.map(x => x.id), ['match', 'fresh', 'random', 'extra'])
  assert.equal(requests[4].get('sortBy'), 'DateCreated')
  assert.deepEqual(requests[4].getAll('excludeItemIds'), ['match', 'fresh', 'random'])
})

test('Manager snapshots survive restart only for the same server, user and capabilities, until revoked', async () => {
  const records = new Map()
  const store = {
    serverId: 'server-a',
    async read(key) { return records.get(key) ?? null },
    async write(key, value) { records.set(key, value) },
    async remove(key) { records.delete(key) }
  }
  const profile = { schemaVersion: 1, revision: 'rev', profile: { id: 'p', name: 'Home', updatedAt: '2025-02-01T12:00:00Z' }, home: { rows: [] }, hubs: {} }
  const live = () => ({ data: profile })
  const offline = () => ({ status: 503 })
  const result = await fixture(live, store).layout(signal)
  assert.equal(result.source, 'server')
  assert.ok(result.refreshedAt > 0)
  const status = layoutStatus(result, true)
  assert.ok(status.refreshing)
  assert.equal(status.fields.find(x => x.label === 'Updated').value, new Date('2025-02-01T12:00:00Z').toLocaleString())
  const key = layoutKey(server, 'viewer', store.serverId)
  assert.doesNotMatch(records.get(key), /secret-token/)
  const cached = { ...result, source: 'cache' }
  assert.match(layoutStatus(cached, false).message, /out of date/)
  assert.match(layoutStatus({ source: 'unavailable' }, false).message, /Could not check/)
  assert.match(layoutStatus({ source: 'local' }, false).message, /No managed layout/)
  assert.deepEqual(await fixture(offline, store).layout(signal), cached)
  assert.deepEqual(await fixture(offline, store, 'other').layout(signal), { source: 'unavailable' })
  assert.deepEqual(await fixture(offline, store, 'viewer', server + '/other').layout(signal), { source: 'unavailable' })
  assert.deepEqual(await fixture(offline, { ...store, serverId: 'replacement' }).layout(signal), { source: 'unavailable' })
  assert.deepEqual(await fixture(offline, { ...store, read: async () => records.get(key) }, 'other').layout(signal), { source: 'unavailable' })
  assert.deepEqual(await fixture(() => ({ data: {} }), store).layout(signal), cached)
  for (const status of [204, 404]) {
    await fixture(live, store).layout(signal)
    assert.deepEqual(await fixture(() => ({ status }), store).layout(signal), { source: 'local' })
    assert.equal(records.size, 0)
    assert.deepEqual(await fixture(offline, store).layout(signal), { source: 'unavailable' })
  }
  records.set(key, JSON.stringify({ key, data: profile }))
  const legacy = await fixture(offline, store).layout(signal)
  assert.equal(legacy.source, 'cache')
  assert.equal(layoutStatus(legacy, false).fields.find(x => x.label === 'Last refreshed').value, 'Unknown')
  records.set(key, 'broken')
  assert.deepEqual(await fixture(offline, store).layout(signal), { source: 'unavailable' })
  assert.deepEqual((await fixture(live, { ...store, async write() { throw new Error('full') } }).layout(signal)).layout, result.layout)
})

test('Manager fallback merges legacy continuation pages without repeating a resumed show', async () => {
  const client = fixture((path, query) => {
    if (path.endsWith('/Continuation')) return { status: 404 }
    const source = path.endsWith('/Resume')
      ? [{ Id: 'watching', SeriesId: 'show' }]
      : Array.from({ length: 102 }, (_, i) => ({ Id: String(i), SeriesId: i ? String(i) : 'show' }))
    return { data: { Items: source.slice(0, Number(query.get('limit'))), TotalRecordCount: source.length } }
  })
  for (const kind of ['NativeContinuation', 'ContinueWatchingCombined']) {
    const target = { row: { kind, parentId } }
    const first = await client.explorePage(target, 0, signal)
    assert.equal(first.items[0].id, 'watching')
    assert.equal(first.items[1].id, '1')
    assert.equal(first.next, 100)
    const last = await client.explorePage(target, first.next, signal)
    assert.deepEqual(last.items.map(item => item.id), ['100', '101'])
    assert.equal(last.next, undefined)
  }
})

test('Manager suggestions still show fresh titles if history and random results fail', async () => {
  const client = fixture((path, query) => query.get('sortBy') === 'DateCreated'
    ? { data: { Items: [{ Id: 'new' }] } } : { status: 503 })
  const items = await client.managed({ kind: 'Suggestions', parentId, limit: 4 }, signal)
  assert.deepEqual(items.map(x => x.id), ['new'])
})

test('Manager delayed refresh cannot save a snapshot after a newer removal', async () => {
  let finish
  const delayed = new Promise(resolve => { finish = resolve })
  let first = true
  const writes = []
  const client = fixture(() => {
    if (!first) return { status: 204 }
    first = false
    return delayed
  }, {
    async read() { return null },
    async write() { writes.push('saved') },
    async remove() { writes.push('removed') }
  })
  const old = client.layout(signal)
  assert.deepEqual(await client.layout(signal), { source: 'local' })
  finish({ data: { schemaVersion: 1, revision: 'r', profile: { id: 'old', name: 'Old' }, home: { rows: [] }, hubs: {} } })
  assert.equal(await old, undefined)
  assert.deepEqual(writes, ['removed'])
})

test('explicit markPlayed and markUnplayed actions target the requested Jellyfin endpoint', async () => {
  const calls = []
  const client = fixture((path, _query, _auth, config) => {
    calls.push({ method: config.method.toUpperCase(), path })
    return { data: {} }
  })
  const playedItem = { id: 'm1', type: 'Movie', played: true }
  const unseenItem = { id: 'm2', type: 'Movie', played: false }
  await client.change(playedItem, 'markPlayed', signal)
  await client.change(unseenItem, 'markUnplayed', signal)
  assert.deepEqual(calls, [
    { method: 'POST', path: '/jf/UserPlayedItems/m1' },
    { method: 'DELETE', path: '/jf/UserPlayedItems/m2' }
  ])
})

test('detail fetches movie sources and remote trailers for held movie context menus', async () => {
  const client = fixture(path => {
    assert.equal(path, '/jf/Items/m1')
    return { data: {
      Id: 'm1', Type: 'Movie', Name: 'Signal', LocalTrailerCount: 1,
      RemoteTrailers: [{ Name: 'Official Trailer', Url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }],
      MediaSources: [{ Id: 's1', Name: 'Main', Container: 'mkv', MediaStreams: [
        { Type: 'Video', Width: 1920, Height: 1080, Codec: 'h264' },
        { Type: 'Audio', Index: 1, Codec: 'aac', Channels: 2, Language: 'eng' }
      ] }]
    } }
  })
  const item = await client.detail('m1', signal, 'Movie')
  assert.equal(item.hasTrailer, true)
  assert.equal(item.remoteTrailers.length, 1)
  assert.equal(item.sources.length, 1)
  assert.equal(item.sources[0].videoSpec, '1080p H264 SDR')
})

test('BoxSet children support sort, watched filter and strictly video-only item types', async () => {
  const queries = []
  const client = fixture((path, query) => {
    queries.push({ path, query })
    return { data: { Items: [{ Id: 'm1', Type: 'Movie', Name: 'Part 1' }], TotalRecordCount: 1 } }
  })
  const box = { id: 'box1', type: 'BoxSet' }
  const res = await client.children(box, 0, signal, 0, undefined, {
    sort: 'CommunityRating', descending: true, played: 'unwatched', grouped: false
  })
  assert.equal(res.items.length, 1)
  const q = queries[0].query
  assert.equal(q.get('parentId'), 'box1')
  assert.deepEqual(q.getAll('sortBy'), ['CommunityRating', 'SortName'])
  assert.equal(q.get('sortOrder'), 'Descending')
  assert.equal(q.get('isPlayed'), 'false')
  assert.deepEqual(q.getAll('includeItemTypes'), ['Movie', 'Series', 'Episode', 'Video'])
})

test('search browse scopes by selected libraries, keeps episodes, interleaves and skips when empty', async () => {
  const calls = []
  const client = fixture((path, query) => {
    calls.push({ path, parentId: query.get('parentId'), types: query.getAll('includeItemTypes'), start: query.get('startIndex') })
    const parent = query.get('parentId')
    if (parent === 'lib-movies') {
      return { data: { Items: [{ Id: 'm1', Type: 'Movie', Name: 'Alpha' }, { Id: 'shared', Type: 'Movie', Name: 'Shared' }], TotalRecordCount: 5 } }
    }
    if (parent === 'lib-shows') {
      return { data: { Items: [{ Id: 'shared', Type: 'Movie', Name: 'Shared' }, { Id: 'e1', Type: 'Episode', Name: 'Ep 1' }], TotalRecordCount: 2 } }
    }
    return { data: { Items: [{ Id: 'all1', Type: 'Movie', Name: 'Any' }], TotalRecordCount: 1 } }
  })

  // Empty selection makes zero HTTP requests.
  const none = await client.browse('search', 'alpha', 0, signal, 0, undefined, undefined, undefined, undefined, 2, [])
  assert.deepEqual(none, { items: [], next: undefined })
  assert.equal(calls.length, 0)

  // Single selected library keeps Episode in includeItemTypes and passes parentId.
  const one = await client.browse('search', 'alpha', 0, signal, 0, undefined, undefined, undefined, undefined, 2, ['lib-shows'])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].parentId, 'lib-shows')
  assert.ok(calls[0].types.includes('Episode'))
  assert.deepEqual(one.items.map(i => i.id), ['shared', 'e1'])
  assert.equal(one.next, undefined)

  // Multi-library selection queries in parallel, interleaves & deduplicates, and reports next when any library has more.
  calls.length = 0
  const multi = await client.browse('search', 'alpha', 0, signal, 0, undefined, undefined, undefined, undefined, 2, ['lib-movies', 'lib-shows'])
  assert.equal(calls.length, 2)
  assert.deepEqual(calls.map(c => c.parentId), ['lib-movies', 'lib-shows'])
  assert.deepEqual(multi.items.map(i => i.id), ['m1', 'shared', 'e1'])
  assert.equal(multi.next, 2)

  // Default (undefined) runs a single unscoped query.
  calls.length = 0
  const all = await client.browse('search', 'alpha', 0, signal, 0, undefined, undefined, undefined, undefined, 2)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].parentId, null)
  assert.deepEqual(all.items.map(i => i.id), ['all1'])
})
