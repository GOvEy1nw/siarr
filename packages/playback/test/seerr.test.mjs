import assert from 'node:assert/strict'
import { test } from 'node:test'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { Api } from '@jellyfin/sdk'
import { defaultFilters } from '../src/discoverFilters.ts'
import { changeOption, optionGroups, requestSummary } from '../src/requestOptions.ts'
import { allowed, cancellationOptions, canReport, connectionStatus, DiscoverError, loadDiscoverShelves, seerrFor } from '../src/seerr.ts'

const movieId = '11111111111111111111111111111111'
const episodeId = '22222222222222222222222222222222'
const seriesId = '33333333333333333333333333333333'

test('TV Discover preserves row order and partial results, but stops on cancellation or a lost link', async () => {
  const controller = new AbortController()
  const { signal } = controller
  const seen = []
  const publish = rows => seen.push(rows)
  const calls = []
  const link = { id: 5, permissions: 0 }
  const feed = async (id, query, page, current) => {
    calls.push([id, query, page])
    assert.equal(current, signal)
    if (id === 'movies') throw new DiscoverError('Try again')
    return { items: [{ key: id }], more: true }
  }
  await loadDiscoverShelves(feed, link, signal, [], publish)
  assert.deepEqual(calls, [['trending', '', 1], ['movies', '', 1], ['tv', '', 1]])
  assert.deepEqual(seen.at(-1).map(row => [row.id, !!row.failed]),
    [['trending', false], ['movies', true], ['tv', false]])
  const saved = seen.at(-1).filter(row => !row.failed)
  calls.length = 0
  await loadDiscoverShelves(feed, { ...link, upcoming: true }, signal, saved, publish)
  assert.deepEqual(calls.map(([id]) => id), ['movies', 'movies/upcoming', 'tv/upcoming'])
  assert.deepEqual(seen.at(-1).map(row => row.id), ['trending', 'movies', 'movies/upcoming', 'tv', 'tv/upcoming'])
  seen.length = 0
  await assert.rejects(loadDiscoverShelves(async () => {
    throw new DiscoverError('No linked account', true, 'unlinked')
  }, link, signal, [], publish), { issue: 'unlinked' })
  await loadDiscoverShelves(async () => {
    controller.abort()
    return { items: [], more: false }
  }, link, signal, [], publish)
  assert.deepEqual(seen, [])
})

async function setup(t) {
  const calls = []
  const series = { id: 23, name: 'Orbit', mediaType: 'tv', posterPath: 'https://unexpected.example/poster',
    seasons: [{ seasonNumber: 0 }, { seasonNumber: 1 }, { seasonNumber: 2 }],
    mediaInfo: { id: 123, tmdbId: 23, mediaType: 'tv', status: 4, seasons: [{ seasonNumber: 1, status: 5 }] } }
  const movie = { id: 42, title: 'Moon', mediaType: 'movie', mediaInfo: { id: 142, tmdbId: 42, mediaType: 'movie' } }
  const localItems = {
    [movieId]: { Id: movieId, Name: 'Moon', Type: 'Movie', ProviderIds: { Tmdb: '42' } },
    [episodeId]: { Id: episodeId, Name: 'Orbit special', Type: 'Episode', SeriesId: seriesId,
      ParentIndexNumber: 0, IndexNumber: 1, ProviderIds: { Tmdb: '999' } },
    [seriesId]: { Id: seriesId, Name: 'Orbit', Type: 'Series', ProviderIds: { Tmdb: '23' } }
  }
  const fixture = { status: 200, permissions: 524288, calls, series, movie, localItems, drop: false, issueReporting: undefined }
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    let body = ''
    for await (const part of req) body += part
    calls.push({ url, method: req.method, auth: req.headers.authorization, expected: req.headers['x-siarr-seerr-user'], body })
    if (fixture.drop && req.method === 'POST') return req.socket.destroy()
    const data = url.pathname.endsWith('/auth/me') ? { id: 5, permissions: fixture.permissions, requestOptions: fixture.requestOptions, issueReporting: fixture.issueReporting, requestCancellation: fixture.requestCancellation, upcoming: fixture.upcoming, discoverFilters: fixture.discoverFilters, relatedTitles: fixture.relatedTitles, personCredits: fixture.personCredits }
      : url.pathname.endsWith('/genres') ? { results: fixture.genres }
      : url.pathname.includes('/request-options/') ? fixture.options
      : url.pathname.endsWith('/combined_credits') ? fixture.credits
      : url.pathname.endsWith('/similar') ? { results: fixture.similar }
      : url.pathname.endsWith('/recommendations') ? { results: fixture.recommendations }
      : url.pathname.endsWith('/upcoming') ? { results: fixture.upcomingItems, totalPages: 3 }
      : url.pathname.endsWith('/tv/23') ? series
      : url.pathname.endsWith('/movie/42') ? movie
      : url.pathname.startsWith('/base/Items/') ? fixture.localItems[url.pathname.slice('/base/Items/'.length)] ?? {}
      : url.pathname.endsWith('/Items') ? { Items: [
          { Type: 'Series', Id: 'different', ProviderIds: { Tmdb: '12' } },
          { Type: 'Movie', Id: 'wrong-kind', ProviderIds: { Tmdb: '23' } },
          { Type: 'Series', Id: 'match', ProviderIds: { Tmdb: '23' } }
        ] }
      : req.method === 'POST' ? { id: 9 }
      : url.pathname.endsWith('/request') ? { pageInfo: { pages: 1 }, results: [
          { id: 9, status: 1, media: { mediaType: 'tv', tmdbId: 23 } }
        ] }
      : { results: [series, { id: 1, mediaType: 'person' }, { id: 2, mediaType: 'movie', title: 'Moon' }], totalPages: 2 }
    res.writeHead(url.pathname.endsWith('/similar') && fixture.similarError || fixture.status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(data))
  })
  server.listen(0, '127.0.0.1')
  t.after(() => server.close())
  await once(server, 'listening')
  const api = new Api('http://127.0.0.1:' + server.address().port + '/base',
    { name: 'Siarr', version: '1' }, { name: 'Test', id: 'a' }, 'demo-token')
  return { fixture, client: seerrFor(api, 'viewer'), signal: new AbortController().signal }
}

test('Discover filters stay on movie and show pages, with different sort keys and TV-only status', async t => {
  const { fixture, client, signal } = await setup(t)
  assert.equal((await client.link(signal)).discoverFilters, false)
  fixture.discoverFilters = true
  assert.equal((await client.link(signal)).discoverFilters, true)
  fixture.genres = [{ id: 5, name: ' Comedy ', backdrops: ['/happy.jpg'] }, { id: 5, name: 'Duplicate' },
    { id: -1, name: 'Invalid' }, { id: 7, name: 'Drama', backdrops: ['https://wrong.example/image.jpg'] }]
  const genres = await client.discoverChoices('tv', 'genres', signal)
  const last = () => fixture.calls.at(-1).url
  assert.equal(last().pathname, '/base/SiarrLayout/v1/seerr/discover/tv/genres')
  assert.equal(last().search, '')
  assert.deepEqual(genres, [{ id: 5, name: 'Comedy', backdrop: 'https://image.tmdb.org/t/p/w500/happy.jpg' },
    { id: 7, name: 'Drama', backdrop: undefined }])
  const filters = { ...defaultFilters(genres[0]), sort: 'title', ascending: true, status: [0, 2], watchProviders: [3, 7],
    certification: ['TV-G', 'TV-PG'], voteAverageGte: 7 }
  await client.feed('tv', '', 2, signal, filters)
  assert.deepEqual(Object.fromEntries(last().searchParams), { page: '2', sortBy: 'original_name.asc', status: '0|2',
    watchProviders: '3,7', genre: '5', certification: 'TV-G|TV-PG', voteAverageGte: '7' })
  await client.feed('movies', '', 1, signal, { ...defaultFilters(), sort: 'date', genre: [1, 2], status: [0] })
  assert.deepEqual(Object.fromEntries(last().searchParams), { page: '1', sortBy: 'release_date.desc', genre: '1,2' })
  fixture.upcomingItems = []
  for (const section of ['trending', 'tv/upcoming', 'movies/upcoming']) {
    await client.feed(section, '', 1, signal, filters)
    assert.equal(last().search, '?page=1')
  }
})

test('Discover movie and series trailers only hand off named, distinct YouTube videos', async t => {
  const { fixture, client, signal } = await setup(t)
  const first = { type: 'Trailer', name: 'First look', url: 'https://www.youtube.com/watch?v=test_A-1234' }
  fixture.movie.relatedVideos = [
    first, { ...first, url: 'https://youtu.be/test_A-1234' },
    { ...first, type: 'Teaser', url: 'https://youtu.be/test_B-1234' },
    ...['intent://video', 'https://www.youtube.com.evil.test/watch?v=test_C-1234',
      'https://www.youtube.com/watch?v=test_D-1234&next=other', 'https://youtu.be/short'].map(url => ({ ...first, url })),
    { ...first, name: '  ', url: 'https://youtu.be/test_E-1234' }, null,
    { ...first, name: 'Final trailer', url: 'https://youtu.be/test_F-1234' }
  ]
  const movie = await client.detail({ kind: 'movie', id: 42 }, signal)
  assert.deepEqual(movie.trailers, [{ name: first.name, url: first.url },
    { name: 'Final trailer', url: 'https://www.youtube.com/watch?v=test_F-1234' }])
  const series = { kind: 'tv', id: 23 }
  assert.equal((await client.detail(series, signal)).trailers, undefined)
  fixture.series.relatedVideos = [first]
  assert.deepEqual((await client.detail(series, signal)).trailers, [{ name: first.name, url: first.url }])
})

test('Discover people combine roles and retain separate film and television IDs in newest-first credits', async t => {
  const { fixture, client, signal } = await setup(t)
  assert.equal((await client.link(signal)).personCredits, false)
  fixture.personCredits = true
  assert.equal((await client.link(signal)).personCredits, true)
  fixture.series.credits = {
    cast: [{ id: 8, name: 'Alex', character: 'Pilot', profilePath: 'https://other.example/a.jpg' }, { id: -1, name: 'Bad' }],
    crew: [{ id: 8, name: 'Alex', job: 'Director' }, { id: 9, name: 'Lou', job: 'Producer', profilePath: '/abc.jpg' }]
  }
  const { people } = await client.detail({ kind: 'tv', id: 23 }, signal)
  assert.deepEqual(people.map(p => [p.title, p.role, p.poster]), [
    ['Alex', 'Pilot · Director', undefined], ['Lou', 'Producer', 'https://image.tmdb.org/t/p/w185/abc.jpg']
  ])
  fixture.credits = {
    id: 8,
    cast: [{ ...fixture.movie, releaseDate: '2025-01-05' }, { ...fixture.series, id: 42, firstAirDate: '2025-07-11' }],
    crew: [fixture.movie, { ...fixture.movie, id: 13, adult: true }, { ...fixture.movie, id: 12, job: 'Thanks' },
      { id: 7, mediaType: 'movie', title: 'Undated' }]
  }
  const titles = await client.filmography(people[0], signal)
  assert.equal(fixture.calls.at(-1).url.pathname, '/base/SiarrLayout/v1/seerr/person/8/combined_credits')
  assert.deepEqual(titles.map(item => item.key), ['tv:42', 'movie:42', 'movie:7'])
  await assert.rejects(client.filmography(people[1], signal), /Credits unavailable/)
  fixture.credits = { id: 9, cast: [], crew: [] }
  assert.deepEqual(await client.filmography(people[1], signal), [])
})

test('Related shelves are scoped to the title, filter duplicates and tolerate independent failures', async t => {
  const { fixture, client, signal } = await setup(t)
  assert.equal((await client.link(signal)).relatedTitles, false)
  fixture.relatedTitles = true
  assert.equal((await client.link(signal)).relatedTitles, true)
  fixture.similar = [fixture.movie, fixture.series, { id: 9, name: 'One' }, { id: 9, name: 'Duplicate' }]
  fixture.recommendations = [{ id: 41, name: 'Two' }]
  const rows = await client.related({ kind: 'tv', id: 23 }, signal)
  assert.deepEqual(rows.map(row => [row.id, row.items.map(item => item.key)]),
    [['similar', ['tv:9']], ['recommendations', ['tv:41']]])
  assert.deepEqual(fixture.calls.slice(-2).map(({ url }) => url.pathname + url.search).sort(),
    ['recommendations', 'similar'].map(op => '/base/SiarrLayout/v1/seerr/tv/23/' + op + '?page=1'))
  fixture.similarError = 502
  const films = await client.related({ kind: 'movie', id: 42 }, signal)
  assert.deepEqual(films.map(row => row.items[0].key), ['movie:41'])
  fixture.similarError = 204
  await assert.rejects(client.related({ kind: 'movie', id: 42 }, signal), { issue: 'unlinked' })
})

test('Upcoming feeds use the matching kind and calendar day, including after opening details', async t => {
  const { fixture, client, signal } = await setup(t)
  assert.equal((await client.link(signal)).upcoming, false)
  fixture.upcoming = true
  assert.equal((await client.link(signal)).upcoming, true)
  fixture.movie.releaseDate = '2032-02-29'
  fixture.upcomingItems = [{ ...fixture.movie, mediaType: undefined }, fixture.series]
  const movies = await client.feed('movies/upcoming', '', 2, signal)
  assert.equal(fixture.calls.at(-1).url.pathname, '/base/SiarrLayout/v1/seerr/discover/movies/upcoming')
  assert.equal(fixture.calls.at(-1).url.searchParams.get('page'), '2')
  assert.equal(movies.more, true)
  assert.deepEqual(movies.items.map(item => item.key), ['movie:42'])
  const expected = new Date(2032, 1, 29).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
  assert.equal(movies.items[0].premiere, expected)
  assert.equal((await client.detail(movies.items[0], signal)).premiere, expected)
  fixture.upcomingItems = [{ id: 23, name: 'Orbit', firstAirDate: '2031-02-29' }, fixture.movie]
  const shows = await client.feed('tv/upcoming', '', 3, signal)
  assert.equal(fixture.calls.at(-1).url.pathname, '/base/SiarrLayout/v1/seerr/discover/tv/upcoming')
  assert.equal(shows.more, false)
  assert.deepEqual(shows.items.map(item => item.key), ['tv:23'])
  assert.equal(shows.items[0].premiere, undefined)
})

test('Discover keeps season counts and excludes specials, duplicates and unavailable seasons from requests', async t => {
  const { fixture, client, signal } = await setup(t)
  Object.assign(fixture.series, {
    firstAirDate: '2021-06-20', lastAirDate: '2024-05-01', inProduction: false, episodeRunTime: [40, 44, null, 0],
    seasons: [{ seasonNumber: 0 }, { seasonNumber: 1 }, { seasonNumber: 2, episodeCount: 8 },
      { seasonNumber: 2 }, { seasonNumber: 3 }, { seasonNumber: 4 }, { seasonNumber: 5, episodeCount: 1 }]
  })
  fixture.series.mediaInfo.seasons.push({ seasonNumber: 3, status: 2 }, { seasonNumber: 4, status: 6 },
    { seasonNumber: 4, status: 5 })
  const series = await client.detail({ kind: 'tv', id: 23 }, signal)
  assert.equal(series.yearRange, '2021–2024')
  assert.equal(series.runtime, '42m per episode')
  assert.deepEqual(series.seasons.map(s => s.number), [1, 2, 3, 4, 5])
  const available = series.seasons.filter(s => !s.disabled)
  assert.deepEqual(available.map(s => s.episodes), ['8 episodes', '1 episode'])
  const link = await client.link(signal)
  await assert.rejects(client.submit(link, series, [2, 4, 5], signal))
  await client.submit(link, series, available.map(s => s.number), signal)
  assert.deepEqual(JSON.parse(fixture.calls.at(-1).body).seasons, [2, 5])
})

test('Discover stays on the current Jellyfin origin, reconciles provider IDs and limits season requests', async t => {
  const { fixture, client, signal } = await setup(t)
  const link = await client.link(signal)
  const { items, more } = await client.feed('search', 'Moon & Orbit', 1, signal)
  assert.equal(items.length, 2)
  assert.equal(more, true)
  assert.equal(items[0].poster, undefined)
  assert.equal(fixture.calls[1].url.pathname, '/base/SiarrLayout/v1/seerr/search')
  assert.equal(fixture.calls[1].url.searchParams.get('query'), 'Moon & Orbit')
  assert.equal(allowed(link, items[1]), false)
  assert.equal(allowed({ id: 5, permissions: 262144 }, items[1]), true)
  const series = await client.detail(items[0], signal)
  assert.equal(await client.local(series, signal), 'match')
  assert.equal(allowed(link, series), true)
  assert.deepEqual(series.seasons.map(s => s.disabled), [true, false])
  await assert.rejects(client.submit(link, series, [1], signal))
  await assert.rejects(client.submit(link, series, [], signal))
  await assert.rejects(client.submit(link, items[1], [], signal))
  await client.submit(link, series, [2, 2], signal)
  await assert.rejects(client.submit(link, series, [2], signal))
  const writes = fixture.calls.filter(c => c.body)
  assert.equal(writes.length, 1)
  assert.equal(writes[0].expected, '5')
  assert.deepEqual(JSON.parse(writes[0].body), { mediaType: 'tv', mediaId: 23, seasons: [2] })
  assert.ok(fixture.calls.every(c => c.auth.includes('demo-token') && !c.url.href.includes('demo-token')))
  const history = await client.feed('requests', '', 1, signal)
  assert.equal(history.items[0].status, 'Pending')
  assert.equal(history.items[0].title, 'Orbit')
})

test('request options are scoped to the linked account, edition and live season availability', async t => {
  const { fixture, client, signal } = await setup(t)
  fixture.permissions = 32 | 4096 | 8192
  const older = await client.link(signal)
  await assert.rejects(client.requestOptions(older, 'tv', signal))
  fixture.requestOptions = true
  const link = await client.link(signal)
  fixture.options = { id: 5, editions: [{ is4k: false }, { is4k: true, serverId: 0,
    profiles: [{ id: 8, name: 'Cinema' }], folders: [{ id: 3, path: '/series/uhd' }] }] }
  const plan = await client.requestOptions(link, 'tv', signal)
  assert.equal(fixture.calls.at(-1).expected, '5')
  assert.equal(fixture.calls.at(-1).url.pathname, '/base/SiarrLayout/v1/seerr/request-options/tv')
  const uhd = changeOption(changeOption(changeOption(plan, 'edition', 1), 'profile', 8), 'folder', 3)
  assert.equal(requestSummary(uhd), '4K · Cinema · /series/uhd')
  assert.deepEqual(changeOption(uhd, 'edition', 0), { ...plan, profileId: undefined, folderId: undefined })
  fixture.series.seasons.push({ seasonNumber: 3 }, { seasonNumber: 4 })
  fixture.series.mediaInfo.seasons.push({ seasonNumber: 2, status4k: 5 })
  fixture.series.mediaInfo.requests = [{ status: 1, is4k: true, seasons: [{ seasonNumber: 4 }] }]
  const series = await client.detail({ id: 23, kind: 'tv' }, signal)
  assert.deepEqual(series.seasons.map(s => s.disabled), [true, false, false, false])
  assert.deepEqual(series.fourK.seasons.map(s => s.disabled), [false, true, false, true])
  await assert.rejects(client.submit(link, series, [2], signal, uhd))
  await assert.rejects(client.submit(link, series, [4], signal, uhd))
  await assert.rejects(client.submit(link, series, [3], signal, { ...uhd, folderId: 99 }))
  await assert.rejects(client.submit({ ...link, id: 6 }, series, [3], signal, uhd))
  await assert.rejects(client.submit({ ...link, permissions: 4096 }, series, [3], signal, uhd))
  await client.submit(link, series, [3], signal, uhd)
  await assert.rejects(client.submit(link, series, [3], signal, uhd), /Already submitted/)
  await client.submit(link, series, [3], signal, plan)
  assert.deepEqual(fixture.calls.filter(c => c.method === 'POST').map(c => JSON.parse(c.body)), [
    { mediaType: 'tv', mediaId: 23, seasons: [3], is4k: true, serverId: 0, profileId: 8, folderId: 3 },
    { mediaType: 'tv', mediaId: 23, seasons: [3] }
  ])
})

test('4K-only viewers must explicitly select the advertised edition and cannot override service defaults', async t => {
  const { fixture, client, signal } = await setup(t)
  fixture.permissions = 2048
  fixture.requestOptions = true
  const link = await client.link(signal)
  fixture.options = { id: 5, editions: [{ is4k: false }, { is4k: true, serverId: 1, profiles: [{ id: 8, name: 'Cinema' }] }] }
  const initial = await client.requestOptions(link, 'movie', signal)
  const uhd = changeOption(initial, 'edition', 1)
  assert.deepEqual(optionGroups(uhd).map(g => g.id), ['edition'])
  const movie = await client.detail({ id: 42, kind: 'movie' }, signal)
  await assert.rejects(client.submit(link, movie, [], signal, initial))
  await assert.rejects(client.submit(link, { ...movie, status: 'Blocked' }, [], signal, uhd))
  await client.submit(link, movie, [], signal, uhd)
  assert.deepEqual(JSON.parse(fixture.calls.at(-1).body), { mediaType: 'movie', mediaId: 42, is4k: true })
})

test('cancellation uses only the selected pending request and releases only its submission lock', async t => {
  const { fixture, client, signal } = await setup(t)
  fixture.requestCancellation = true
  const link = await client.link(signal)
  const before = await client.detail({ id: 23, kind: 'tv' }, signal)
  await client.submit(link, before, [2], signal)
  const pending = { id: 9, type: 'tv', requestedBy: { id: 5 }, status: 1, is4k: false, seasons: [{ seasonNumber: 2 }] }
  fixture.series.mediaInfo.requests = [
    pending, { ...pending, id: 10, seasons: [{ seasonNumber: 7 }] }, { ...pending, id: 11, status: 2 },
    { ...pending, id: 12, requestedBy: { id: 8 } }, { ...pending, id: 13, is4k: true },
    { ...pending, id: 14, seasons: [{ seasonNumber: 0 }] }, { ...pending, id: 15, seasons: [] },
    { ...pending, id: 16 }, { ...pending, id: 16, status: 3 }
  ]
  const series = await client.detail({ id: 23, kind: 'tv' }, signal)
  const options = user => cancellationOptions(user, series).map(req => req.id)
  assert.deepEqual(options(link), [9, 10])
  assert.deepEqual(options({ ...link, id: 7, permissions: 2 }), [])
  assert.deepEqual(options({ ...link, requestCancellation: false }), [])
  assert.deepEqual(options({ ...link, permissions: 4096 }), [13])
  const history = await client.feed('requests', '', 1, signal)
  const detail = await client.detail(history.items[0], signal)
  assert.deepEqual(cancellationOptions(link, detail).map(req => req.label), ['Standard · Season 2 · #9'])
  await assert.rejects(client.cancelRequest(link, detail, 10, signal))
  await assert.rejects(client.submit(link, before, [2], signal), /Already submitted/)
  await assert.rejects(client.submit(link, series, [2], signal))
  await client.cancelRequest(link, detail, 9, signal)
  await assert.rejects(client.cancelRequest(link, detail, 9, signal))
  const writes = fixture.calls.filter(c => c.url.pathname.endsWith('/cancel'))
  assert.equal(writes.length, 1)
  assert.equal(writes[0].method, 'POST')
  assert.equal(writes[0].url.pathname, '/base/SiarrLayout/v1/seerr/request/9/cancel')
  assert.equal(writes[0].expected, '5')
  assert.deepEqual(JSON.parse(writes[0].body), { mediaType: 'tv', tmdbId: 23, is4k: false, seasons: [2] })
  await client.submit(link, before, [2], signal)
})

test('ambiguous cancellation is never replayed, even after a fresh detail lookup', async t => {
  const { fixture, client, signal } = await setup(t)
  fixture.requestCancellation = true
  fixture.permissions = 32
  fixture.movie.mediaInfo.requests = [{ id: 9, type: 'movie', requestedBy: { id: 5 }, status: 1, is4k: false }]
  const link = await client.link(signal)
  const movie = () => client.detail({ id: 42, kind: 'movie' }, signal)
  fixture.drop = true
  await assert.rejects(client.cancelRequest(link, await movie(), 9, signal), /status unknown/)
  fixture.drop = false
  await assert.rejects(client.cancelRequest(link, await movie(), 9, signal), /already sent/)
  assert.equal(fixture.calls.filter(c => c.method === 'POST').length, 1)
})

test('Missing, expired and restricted links are distinct, ambiguous writes are never replayed', async t => {
  const { fixture, client, signal } = await setup(t)
  for (const [code, status] of [[204, 'Not linked'], [404, 'Not configured'], [401, 'Session expired'],
    [403, 'Access denied'], [502, 'Unavailable']]) {
    fixture.status = code
    await assert.rejects(client.link(signal), error => {
      assert.equal(connectionStatus(error.issue).status, status)
      assert.equal(error.message, connectionStatus(error.issue).message)
      return true
    })
  }
  fixture.status = 200
  fixture.permissions = '32'
  await assert.rejects(client.link(signal), { issue: 'unavailable' })
  for (const [permissions, message] of [[0, /no request permission/], [2, /movies and shows/],
    [32, /movies and shows/], [262144, /request movies\./], [524288, /request shows\./]]) {
    fixture.permissions = permissions
    assert.match(connectionStatus(await client.link(signal)).message, message)
  }
  const account = await client.link(signal)
  const series = (await client.feed('tv', '', 1, signal)).items[0]
  fixture.status = 404
  await assert.rejects(client.detail(series, signal), error => error.issue === undefined)
  fixture.status = 403
  await assert.rejects(client.feed('requests', '', 1, signal), error => error.issue === undefined)
  fixture.status = 200
  fixture.drop = true
  await assert.rejects(client.submit(account, series, [2], signal), /unknown/)
  await assert.rejects(client.submit(account, series, [2], signal), /Already submitted/)
  assert.equal(fixture.calls.filter(c => c.body).length, 1)
})

test('Issue reporting requires explicit server support and an issue permission, not just request permission', async t => {
  const { fixture, client, signal } = await setup(t)
  assert.equal(canReport(), false)
  for (const permissions of [2, 1048576, 4194304, 1048576 | 524288]) {
    assert.equal(canReport({ id: 5, permissions, issueReporting: true }), true)
    assert.equal(canReport({ id: 5, permissions }), false)
    assert.equal(canReport({ id: 5, permissions, issueReporting: false }), false)
  }
  for (const permissions of [0, 32, 262144, 524288]) {
    assert.equal(canReport({ id: 5, permissions, issueReporting: true }), false)
  }
  fixture.permissions = 1048576
  fixture.issueReporting = true
  const supported = await client.link(signal)
  assert.equal(supported.issueReporting, true)
  assert.equal(canReport(supported), true)
  for (const flag of [undefined, false]) {
    fixture.issueReporting = flag
    assert.equal(canReport(await client.link(signal)), false)
  }
  for (const flag of ['true', 1]) assert.equal(canReport({ id: 5, permissions: 2, issueReporting: flag }), false)
})

for (const problem of ['video', 'audio', 'sync', 'freezing', 'subtitles', 'wrong']) {
  test('Movie issue reports ' + problem + ' with verified target, expected identity and duplicate protection', async t => {
    const { fixture, client, signal } = await setup(t)
    fixture.permissions = 1048576
    fixture.issueReporting = true
    const link = await client.link(signal)
    const target = await client.issueTarget({ id: movieId, type: 'Movie' }, signal)
    assert.deepEqual(target, { title: 'Moon', itemId: movieId, mediaType: 'movie', tmdbId: 42, mediaId: 142 })
    assert.ok(fixture.calls.some(c => c.url.pathname === '/base/Items/' + movieId && c.method === 'GET'))
    assert.ok(fixture.calls.some(c => c.url.pathname === '/base/SiarrLayout/v1/seerr/movie/42' && c.method === 'GET'))
    await client.report(link, target, problem, signal)
    await assert.rejects(client.report(link, target, problem, signal))
    const writes = fixture.calls.filter(c => c.method === 'POST')
    assert.equal(writes.length, 1)
    assert.equal(writes[0].url.pathname, '/base/SiarrLayout/v1/seerr/issue')
    assert.equal(writes[0].expected, '5')
    assert.deepEqual(JSON.parse(writes[0].body), { itemId: movieId, mediaType: 'movie', tmdbId: 42, mediaId: 142, problem })
    assert.ok(fixture.calls.every(c => c.auth.includes('demo-token') && !c.url.href.includes('demo-token')))
  })
}

test('Episode issues use the parent series TMDB mapping and preserve special season zero', async t => {
  const { fixture, client, signal } = await setup(t)
  fixture.permissions = 4194304
  fixture.issueReporting = true
  const link = await client.link(signal)
  const target = await client.issueTarget({ id: episodeId, type: 'Episode' }, signal)
  const { title, ...identity } = target
  assert.equal(typeof title, 'string')
  assert.ok(title.length > 0)
  assert.deepEqual(identity, { itemId: episodeId, mediaType: 'tv', tmdbId: 23, mediaId: 123,
    problemSeason: 0, problemEpisode: 1 })
  assert.ok(fixture.calls.some(c => c.url.pathname === '/base/Items/' + episodeId && c.method === 'GET'))
  assert.ok(fixture.calls.some(c => c.url.pathname === '/base/Items/' + seriesId && c.method === 'GET'))
  assert.ok(fixture.calls.some(c => c.url.pathname === '/base/SiarrLayout/v1/seerr/tv/23'))
  assert.equal(fixture.calls.some(c => /\/999$/.test(c.url.pathname)), false)
  await client.report(link, target, 'subtitles', signal)
  const write = fixture.calls.find(c => c.method === 'POST')
  assert.equal(write.url.pathname, '/base/SiarrLayout/v1/seerr/issue')
  assert.equal(write.expected, '5')
  assert.deepEqual(JSON.parse(write.body), { ...identity, problem: 'subtitles' })
})

test('Issue target rejects malformed Jellyfin IDs and unsupported item kinds', async t => {
  const { client, signal } = await setup(t)
  for (const item of [{ id: 'not-a-jellyfin-id', type: 'Movie' }, { id: 'g'.repeat(32), type: 'Movie' },
    { id: movieId, type: 'Video' }]) {
    await assert.rejects(client.issueTarget(item, signal))
  }
})

for (const [label, change] of [
  ['missing Jellyfin item', f => { delete f.localItems[movieId] }],
  ['conflicting Jellyfin ID', f => { f.localItems[movieId].Id = episodeId }],
  ['conflicting Jellyfin kind', f => { f.localItems[movieId].Type = 'Episode' }],
  ['missing TMDB mapping', f => { f.localItems[movieId].ProviderIds = {} }],
  ['invalid TMDB mapping', f => { f.localItems[movieId].ProviderIds.Tmdb = '42-other' }],
  ['conflicting Seerr TMDB ID', f => { f.movie.id = 43 }],
  ['conflicting Seerr kind', f => { f.movie.mediaInfo.mediaType = 'tv' }],
  ['conflicting Seerr media TMDB ID', f => { f.movie.mediaInfo.tmdbId = 43 }],
  ['missing Seerr media ID', f => { delete f.movie.mediaInfo.id }]
]) {
  test('Issue target rejects ' + label, async t => {
    const { fixture, client, signal } = await setup(t)
    change(fixture)
    await assert.rejects(client.issueTarget({ id: movieId, type: 'Movie' }, signal))
  })
}

for (const [label, change] of [
  ['missing parent series', f => { delete f.localItems[episodeId].SeriesId }],
  ['invalid parent series ID', f => { f.localItems[episodeId].SeriesId = 'not-a-series-id' }],
  ['conflicting parent series ID', f => { f.localItems[seriesId].Id = movieId }],
  ['conflicting parent series kind', f => { f.localItems[seriesId].Type = 'Movie' }],
  ['missing parent TMDB mapping', f => { f.localItems[seriesId].ProviderIds = {} }]
]) {
  test('Episode issue target rejects ' + label, async t => {
    const { fixture, client, signal } = await setup(t)
    change(fixture)
    await assert.rejects(client.issueTarget({ id: episodeId, type: 'Episode' }, signal))
  })
}

test('Issue report cannot post without both permission and server support', async t => {
  const { fixture, client, signal } = await setup(t)
  const target = { title: 'Moon', itemId: movieId, mediaType: 'movie', tmdbId: 42, mediaId: 142 }
  for (const link of [{ id: 5, permissions: 2 }, { id: 5, permissions: 1048576, issueReporting: false },
    { id: 5, permissions: 524288, issueReporting: true }]) {
    await assert.rejects(client.report(link, target, 'video', signal))
  }
  assert.equal(fixture.calls.some(c => c.method === 'POST'), false)
})

test('Dropped issue response keeps the session lock and is never replayed', async t => {
  const { fixture, client, signal } = await setup(t)
  fixture.permissions = 2
  fixture.issueReporting = true
  const link = await client.link(signal)
  const target = await client.issueTarget({ id: movieId, type: 'Movie' }, signal)
  fixture.drop = true
  await assert.rejects(client.report(link, target, 'audio', signal))
  fixture.drop = false
  await assert.rejects(client.report(link, target, 'audio', signal))
  const writes = fixture.calls.filter(c => c.method === 'POST')
  assert.equal(writes.length, 1)
  assert.equal(writes[0].url.pathname, '/base/SiarrLayout/v1/seerr/issue')
  assert.equal(writes[0].expected, '5')
})

test('Discover details preserve genre IDs and request folder options include free space when provided', async t => {
  const { fixture, client, signal } = await setup(t)
  fixture.permissions = 2
  fixture.requestOptions = true
  fixture.movie.genres = [{ id: 878, name: 'Science Fiction' }, { id: 18, name: 'Drama' }, { id: 0, name: 'Ignored' }]
  const detail = await client.detail({ id: 42, kind: 'movie' }, signal)
  assert.deepEqual(detail.genres, ['Science Fiction', 'Drama', 'Ignored'])
  assert.deepEqual(detail.genreItems, [{ id: 878, name: 'Science Fiction' }, { id: 18, name: 'Drama' }])

  fixture.options = {
    id: 5, editions: [{ is4k: false, serverId: 1, profiles: [{ id: 1, name: 'HD' }],
      folders: [{ id: 2, path: '/movies', freeSpace: 420_000_000_000 }, { id: 3, path: '/archive', freeSpace: 2_400_000_000_000 }] }]
  }
  const link = await client.link(signal)
  const plan = await client.requestOptions(link, 'movie', signal)
  const folders = optionGroups(plan).find(g => g.id === 'folder')
  assert.deepEqual(folders.choices.map(c => c.label), ['Server default', '/movies (420 GB free)', '/archive (2.4 TB free)'])
})
