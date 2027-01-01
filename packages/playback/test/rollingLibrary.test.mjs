import { test } from 'node:test'
import assert from 'node:assert/strict'
import axios from 'axios'
import { Api } from '@jellyfin/sdk'
import { artworkWindow, rollingHubArtwork, rollingLibrary } from '../src/rollingLibrary.ts'
import { profileStore } from '../src/profileStore.ts'
import { defaultPlayerSettings, mergeSettings, parsePlayerSettings } from '../src/controls.ts'

test('hub changes protect tagged posters and thumbs without admitting stills, backdrops or old releases', () => {
  const poster = id => 'https://media/jf/Items/' + id + '/Images/Primary?tag=version'
  const thumb = 'https://media/jf/Items/movie/Images/Thumb?tag=t'
  const movie = { id: 'movie', type: 'Movie', poster: poster('movie'), wide: thumb }
  const episode = { type: 'Episode', seriesId: 'series', continuation: true,
    poster: poster('series'), wide: poster('episode') }
  const rows = items => [{ items }]
  const now = new Date('2026-06-01')
  assert.deepEqual(rollingHubArtwork(rows([movie, { ...movie, artworkDate: Date.parse('2025-05-31') }]), now), [])
  assert.deepEqual(rollingHubArtwork(rows([{ ...movie, favorite: true }, episode, episode,
    { ...movie, id: 'bad', poster: poster('bad').split('?')[0], wide: thumb.replace('Thumb', 'Backdrop'), favorite: true }
  ]), now), [movie.poster, thumb, episode.poster])
  assert.deepEqual(rollingHubArtwork(rows([{ ...movie, artworkDate: Date.parse('2025-06-01') }]), now), [movie.poster, thumb])
})

test('rolling artwork uses the permitted parent series, recent additions or releases and the exact display variants', async () => {
  assert.equal(artworkWindow(new Date('2024-02-29T12:00Z')).toISOString(), '2023-02-28T12:00:00.000Z')
  const entry = (Id, dates = {}) => ({ Id, Type: 'Movie', ImageTags: { Primary: 'p', Thumb: 't' }, ...dates })
  const http = axios.create({ adapter: async config => {
    const url = new URL(config.url)
    const q = url.searchParams
    assert.equal(q.get('userId'), 'viewer')
    if (url.pathname.endsWith('/NextUp')) {
      assert.equal(q.get('enableResumable'), 'false')
      assert.equal(q.get('enableRewatching'), 'true')
      assert.equal(q.get('nextUpDateCutoff'), '2025-12-25T00:00:00.000Z')
    }
    const Items = url.pathname.endsWith('/Resume') ? [entry('episode', { Type: 'Episode', SeriesId: 'parent' })]
      : q.has('ids') ? [entry('parent', { Type: 'Series' })]
      : url.pathname.endsWith('/NextUp') ? [entry('next'), entry('parent', { Type: 'Series' })]
      : q.has('isFavorite') ? [entry('favourite')]
      : q.has('minPremiereDate') ? [entry('release', { PremiereDate: '2025-11-03' }), entry('old', { PremiereDate: '2023-01-01' })]
      : [entry('added', { DateCreated: '2025-02-08' }), entry('old', { DateCreated: '2024-02-01' })]
    return { status: 200, config, headers: {}, data: { Items, TotalRecordCount: Items.length } }
  } })
  const api = new Api('https://server.invalid/jf', { name: 'Siarr', version: '1' }, { name: 'Test', id: 'a' }, 'private-token', http)
  const scan = rollingLibrary(api, 'viewer')
  const signal = new AbortController().signal
  const urls = []
  for await (const page of scan(signal, { rewatchNextUp: true, nextUpDays: 7 }, new Date('2026-01-01'))) urls.push(...page)
  assert.equal(urls.length, 10)
  for (const id of ['parent', 'next', 'favourite', 'added', 'release']) {
    for (const [kind, tag, w, h] of [['Primary', 'p', 280, 420], ['Thumb', 't', 747, 420]]) {
      assert.ok(urls.includes(`https://server.invalid/jf/Items/${id}/Images/${kind}?tag=${tag}&maxWidth=${w}&maxHeight=${h}&quality=75&format=Webp`))
    }
  }
})

test('removing a profile drains queued writes, excludes late writes and preserves other accounts', async () => {
  const map = new Map()
  const vault = { async read(key) { return map.get(key) ?? null }, async write(key, value) {
    if (value === null) map.delete(key)
    else map.set(key, value)
  } }
  const a = profileStore(vault, 'one')
  const b = profileStore(vault, 'two')
  await b.write('home', 'theirs')
  await Promise.all([a.write('home', 'ours'), a.write('lastScan', 'today'), a.remove(), a.write('home', 'late')])
  assert.equal(await b.read('home'), 'theirs')
  assert.equal(await profileStore(vault, 'one').read('home'), null)
  assert.equal(map.size, 2)
})

test('settings validate device limits, isolate each section and never expose layout or wall types', () => {
  const value = parsePlayerSettings(JSON.stringify({ itemsPerRow: 35, centreBoostDb: 12, audioOutput: 'ac3', audioDecoder: 'preferred',
    imageCacheMB: 250, matchResolution: true, convertHdr: true, layoutStyle: 'classic', wallType: 'thumb' }))
  assert.equal(value.itemsPerRow, 35)
  assert.equal(value.posterSize, 'Medium')
  assert.equal(parsePlayerSettings('{"posterSize":"Large"}').posterSize, 'Large')
  assert.equal(value.matchRate, true)
  assert.equal(mergeSettings('player', defaultPlayerSettings, value).convertHdr, true)
  assert.equal(parsePlayerSettings('{"convertHdr":"false"}').convertHdr, false)
  const hdr = parsePlayerSettings(JSON.stringify({ convertDv7: true, preferDv: true, allowInvalidDv: 'yes', hdrOverrides: {
    HDR10: 'disable', DV5: 'enable', DV7: 'true', DV8: true, unknown: 'enable' } }))
  const mpv = parsePlayerSettings('{"preferMpv":true}')
  assert.equal(mergeSettings('player', defaultPlayerSettings, mpv).preferMpv, true)
  assert.equal(mergeSettings('player', mpv, defaultPlayerSettings).preferMpv, false)
  assert.equal(parsePlayerSettings('{"preferMpv":true,"externalPlayer":""}').preferMpv, false)
  for (const externalPlayer of ['', 'example.video/example.video.Player']) {
    const choice = parsePlayerSettings(JSON.stringify({ externalPlayer }))
    assert.equal(mergeSettings('player', defaultPlayerSettings, choice).externalPlayer, externalPlayer)
    assert.equal(mergeSettings('player', choice, defaultPlayerSettings).externalPlayer, null)
  }
  assert.equal(parsePlayerSettings('{"externalPlayer":true}').externalPlayer, null)
  const experimental = mergeSettings('player', defaultPlayerSettings, hdr)
  assert.deepEqual([experimental.convertDv7, experimental.preferDv, experimental.allowInvalidDv], [true, true, false])
  assert.equal(mergeSettings('player', hdr, defaultPlayerSettings).convertDv7, false)
  assert.deepEqual(mergeSettings('player', defaultPlayerSettings, hdr).hdrOverrides, { HDR10: 'disable', DV5: 'enable' })
  assert.deepEqual(mergeSettings('player', hdr, defaultPlayerSettings).hdrOverrides, {})
  assert.deepEqual(mergeSettings('appearance', hdr, defaultPlayerSettings).hdrOverrides, hdr.hdrOverrides)
  assert.equal(value.imageCacheMB, 250)
  for (const imageCacheMB of [25, 475, 1000, 1500, 2000]) {
    assert.equal(parsePlayerSettings(JSON.stringify({ imageCacheMB })).imageCacheMB, imageCacheMB)
  }
  for (const imageCacheMB of [0, 251, 2025]) {
    assert.equal(parsePlayerSettings(JSON.stringify({ imageCacheMB })).imageCacheMB, defaultPlayerSettings.imageCacheMB)
  }
  assert.equal('layoutStyle' in value || 'wallType' in value, false)
  assert.deepEqual(mergeSettings('audio', defaultPlayerSettings, value), { ...defaultPlayerSettings, audioOutput: 'ac3', audioDecoder: 'preferred', centreBoostDb: 12 })
  assert.deepEqual(parsePlayerSettings('{"itemsPerRow":4,"centreBoostDb":13,"imageCacheMB":9999,"audioDecoder":"unknown"}'), defaultPlayerSettings)
})
