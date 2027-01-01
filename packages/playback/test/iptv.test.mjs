import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { guideGroups, refreshDue, orderedCategories, parsePreferences, preferenceScope, readManualProvider } from '../src/iptvPreferences.ts'
import { gzipSync } from 'node:zlib'
import { dayLength, guideCellAtTime, guideCells, guideCellsInWindow, guideTimeline, guideWindow, halfHour, lastPage, pageLength } from '../src/guideGrid.ts'
import { decodeGuideWindow } from '../src/guideStore.ts'
import { guideParser } from '../src/xmltv.ts'
import { connect } from '../src/index.ts'
import { liveFormat, liveUrl, loadChannels, loadGuide, managedProvider, onAir, parseGuide, provider } from '../src/iptv.ts'

test('manager uses the signed-in Jellyfin origin, Xtream and custom guide remain separate', async t => {
  const calls = []
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost')
    const path = url.pathname
    calls.push({ path, auth: request.headers.authorization, params: url.searchParams })
    const send = body => response.end(JSON.stringify(body))
    if (path === '/jf/Users/AuthenticateByName') return send({ User: { Id: 'u' }, AccessToken: 'fixture-only' })
    if (path === '/jf/SiarrLayout/v1/iptv') return send({
      enabled: true, serverUrl: base + '/tv/player_api.php', username: 'a b', password: 'p&/',
      customEpgUrl: base + '/guide?key=public', streamFormat: 'AUTO',
      pillGroups: [{ items: [{ categoryId: '2', label: 'Top' }, { categoryId: '99', label: 'Gone' }] }]
    })
    if (path === '/guide') return response.end('<tv/>')
    if (path !== '/tv/player_api.php') return response.writeHead(404).end()
    switch (url.searchParams.get('action')) {
      case 'get_live_categories': return send([{ category_id: 1, category_name: 'News' }, { category_id: 2 }])
      case 'get_live_streams': return send([
        { stream_id: 3, category_id: 1, name: 'News', epg_channel_id: 'abc' },
        { stream_id: '4', category_id: '2', name: 'Film' }, { stream_id: 3, category_id: 1 }, { stream_id: '../bad' },
        { stream_id: '5', category_id: 2, name: 'Action' }
      ])
      default: return send({ user_info: { auth: '1', allowed_output_formats: ['ts', 'm3u8'] } })
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const base = 'http://127.0.0.1:' + server.address().port
  const signal = new AbortController().signal
  const client = await connect(base + '/jf', 'one', 'test', 'node')
  const settings = managedProvider(await client.iptvSettings(signal))
  const { format, groups, channels } = await loadChannels(settings, signal, 'web')
  await loadGuide(settings, channels, signal)
  assert.equal(calls[1].path, '/jf/SiarrLayout/v1/iptv')
  assert.match(calls[1].auth, /fixture-only/)
  assert.equal(calls.length, 6)
  for (const call of calls.slice(2)) assert.equal(call.auth, undefined)
  assert.equal(calls.at(-1).params.toString(), 'key=public')
  assert.equal(calls[2].params.get('password'), 'p&/')
  assert.deepEqual(groups.map(g => g.label), ['Top', 'News'])
  assert.deepEqual(groups.map(g => g.channelCount), [2, 1])
  assert.deepEqual(channels.map(c => c.id), ['3', '4', '5'])
  assert.equal(liveUrl(settings, '3', format), base + '/tv/live/a%20b/p%26%2F/3.m3u8')
  assert.throws(() => liveUrl(settings, '../bad', format))
  const managed = await loadChannels({ ...settings, streamFormat: 'HLS' }, signal, 'android')
  assert.equal(managed.format, 'm3u8')
  assert.equal(liveFormat('AUTO', managed.automatic), 'ts')
  assert.equal(liveFormat('HLS', managed.automatic), 'm3u8')
  assert.equal(liveFormat('TS', 'm3u8'), 'ts')
  assert.equal((await loadChannels(settings, signal, 'android')).format, 'ts')
  assert.equal((await loadChannels({ ...settings, streamFormat: 'TS' }, signal, 'web')).format, 'ts')
})

test('only explicit disable revokes a managed provider and invalid credentials stay out of URLs', () => {
  assert.equal(managedProvider({ enabled: false }), null)
  for (const response of [undefined, {}, { enabled: true }, { enabled: 'false' }]) {
    assert.equal(managedProvider(response), undefined)
  }
  assert.throws(() => provider({ serverUrl: 'file:///tmp', username: 'tv', password: 'pass' }))
  assert.throws(() => provider({ serverUrl: 'https://user:pass@example.com', username: 'tv', password: 'pass' }))
})

test('XMLTV times include offset, schedule boundaries and missing channels', () => {
  const now = Date.UTC(2026, 0, 1, 9)
  const xml = '<tv>' +
    '<programme channel="TV" start="20260101103000 +0100" stop="20260101110000 +0100"><title>Next</title></programme>' +
    '<programme channel="tv" start="20260101100000 +0100" stop="20260101103000 +0100"><title lang="en">A &amp; B</title></programme>' +
    '<programme channel="tv" start="20260101080000 +0000" stop="20260101090000 +0000"><title>Earlier</title></programme>' +
    '</tv>'
  const entries = parseGuide(xml, new Set(['tv']), now).get('tv')
  assert.deepEqual(onAir(entries, now), { now: 'A & B', next: 'Next' })
  assert.deepEqual(onAir(entries, now + 1800000), { now: 'Next', next: undefined })
  const shifted = parseGuide(xml, new Set(['tv']), now, 3600000).get('tv')
  assert.equal(onAir(shifted, now - 1800000).now, 'Earlier')
  assert.equal(onAir(undefined, now).now, undefined)
  assert.throws(() => parseGuide('<!ENTITY custom "x"><tv/>', new Set()))
})

test('guide preferences stay with one Jellyfin profile, provider and management mode', () => {
  const login = { serverUrl: 'https://iptv.test/', username: 'viewer', password: 'secret', streamFormat: 'AUTO' }
  const account = readManualProvider(JSON.stringify(login))
  assert.equal(account.serverUrl, 'https://iptv.test')
  assert.throws(() => readManualProvider(JSON.stringify({ ...login, streamFormat: 'unknown' })))
  const scope = preferenceScope('one', account, false)
  assert.equal(scope, preferenceScope('one', { ...account, password: 'rotated' }, false))
  assert.notEqual(scope, preferenceScope('two', account, false))
  assert.notEqual(scope, preferenceScope('one', account, true))
  assert.notEqual(scope, preferenceScope('one', { ...account, serverUrl: 'https://other.test' }, false))
  assert.notEqual(scope, preferenceScope('one', { ...account, username: 'other' }, false))
  const prefs = parsePreferences(JSON.stringify({ favorites: ['2', '2', true, 'bad'], offset: 999,
    hidden: ['all', 'category:2'], order: ['category:9', 'category:2'] }))
  assert.deepEqual(prefs.favorites, ['2'])
  assert.deepEqual(prefs.hidden, ['category:2'])
  assert.equal(prefs.offset, 0)
  assert.equal(prefs.managedFormat, undefined)
  assert.equal(parsePreferences('{"managedFormat":"TS"}').managedFormat, 'TS')
  assert.equal(parsePreferences('{"managedFormat":"invalid"}').managedFormat, undefined)
  const groups = [1, 2, 3].map(id => ({ id: 'category:' + id, label: String(id) }))
  assert.deepEqual(orderedCategories(groups, prefs.order), [groups[1], groups[0], groups[2]])
})

test('independent channel group order preserves fixed tabs, categories and hidden groups', () => {
  const categories = [1, 2, 3, 4].map(id => ({ id: 'category:' + id, label: 'Category ' + id }))
  const config = [
    { id: 'a', items: [{ categoryId: '1' }, { categoryId: '2' }] },
    { id: 'b', items: [{ categoryId: '4' }] },
    { id: 'a', items: [{ categoryId: '3' }] }
  ]
  const { groupOrder } = parsePreferences(JSON.stringify({ groupOrder: ['all', 'pill:gone', 'pill:b', 'pill:b', 'category:3', 'pill:a'] }))
  assert.deepEqual(groupOrder, ['pill:gone', 'pill:b', 'pill:a'])
  const groups = guideGroups(categories, config, true, groupOrder)
  assert.deepEqual(groups.map(g => g.id), ['favorites', 'all', 'pill:b', 'category:3', 'pill:a'])
  assert.deepEqual(groups.at(-1).items.map(c => c.id), ['category:1', 'category:2'])
  assert.deepEqual(guideGroups(categories.slice(0, 3), config, false, groupOrder).map(g => g.id), ['all', 'pill:a', 'category:3'])
  assert.equal(guideGroups(categories, config, false, [])[1].id, 'pill:a')
})

test('Manager groups retain child choices, follow user order and preserve unmapped categories', () => {
  const categories = [2, 1, 3].map(id => ({ id: 'category:' + id, label: 'Category ' + id }))
  const config = [
    { id: 'empty', items: [{ categoryId: '9' }] },
    { id: 'local', icon: 'flag_uk', label: 'Local', items: [{ categoryId: '1', label: 'News' }, { categoryId: '2' }] }
  ]
  const groups = guideGroups(categories, config, true)
  assert.deepEqual(groups.map(g => g.id), ['favorites', 'all', 'pill:local', 'category:3'])
  assert.equal(groups[2].icon, '🇬🇧')
  assert.deepEqual(groups[2].items.map(c => c.label), ['Category 2', 'News'])
  assert.deepEqual(guideGroups(categories.slice(1), config, false)[1].items.map(c => c.label), ['News'])
  const prefs = parsePreferences('{"refreshHours":6,"showNames":false}')
  assert.equal(prefs.showNames, false)
  assert.equal(prefs.showLogos, true)
  assert.equal(refreshDue(100, prefs.refreshHours, 21600100), true)
  assert.equal(refreshDue(100, 6, 21600099), false)
  assert.equal(refreshDue(100, 0, 999999999), false)
})

test('stream XMLTV across split text, timezones and bad input without publishing partial entries', () => {
  const parser = guideParser(new Set(['abc']), Date.UTC(2026, 2, 29, 1))
  for (const chunk of ['<tv><programme channel="ABC" start="20260329003000 +0000" stop="20260329023000 +0100">',
    '<title>News &am', 'p; Sport</title><title>Other language</title><desc><![CDATA[One < Two]]></desc></programme></tv>']) {
    parser.write(chunk)
  }
  assert.deepEqual(parser.finish().get('abc'), [{
    start: Date.UTC(2026, 2, 29, 0, 30), stop: Date.UTC(2026, 2, 29, 1, 30), title: 'News & Sport', description: 'One < Two'
  }])
  assert.throws(() => parseGuide('<!DOCTYPE tv [<!ENTITY x "hello">]><tv/>', new Set()))
  assert.throws(() => parseGuide('<tv><programme>', new Set()))
})

test('gzip guide larger than the old limit retains only matching channels and cancels stale reads', async t => {
  const body = gzipSync('<tv>' + '<programme channel="skip"><title>Other channel</title></programme>'.repeat(125000) +
    '<programme channel="abc" start="20200101000000 +0000" stop="20990101000000 +0000"><title>世界 🌍</title></programme></tv>')
  const server = createServer((req, res) => {
    res.write(body.subarray(0, 1))
    setImmediate(() => res.end(body.subarray(1)))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const login = { serverUrl: 'http://127.0.0.1:' + server.address().port, username: 'a', password: 'b' }
  const controller = new AbortController()
  const channels = [{ epg: 'abc' }]
  const guide = await loadGuide(login, channels, controller.signal)
  assert.equal(guide.size, 1)
  assert.equal(guide.get('abc')[0].title, '世界 🌍')
  await assert.rejects(loadGuide(login, channels, controller.signal, async (_, signal, accept) => {
    accept('<tv/>')
    controller.abort()
    assert.equal(signal.aborted, true)
  }), /cancelled/)
})

test('guide spans eight three-hour pages, clips overlaps and fills gaps after applying the offset', () => {
  const now = Date.UTC(2026, 3, 4, 23, 46)
  const first = guideWindow(now, 0)
  assert.equal(first.labels.length, 6)
  assert.equal(guideWindow(now, lastPage).start + pageLength - first.start, 86400000)
  const from = first.start
  const row = guideCells([
    { start: from - 2 * halfHour, stop: from, title: 'Across boundary' },
    { start: from - 3000, stop: from + halfHour, title: 'Overlap' },
    { start: from + 2 * halfHour, stop: from + pageLength, title: 'Next day' }
  ], from, now, 30)
  assert.deepEqual(row.map(cell => cell.fraction), [1/6, 1/6, 1/6, 1/2])
  assert.equal(row[0].start, from - halfHour)
  assert.equal(row[2].missing, true)
  assert.equal(row[3].future, true)
  assert.equal(guideCells(undefined, from, now, 0)[0].fraction, 1)
})

test('guide vertical navigation retains its time anchor through unequal programmes and missing listings', () => {
  const start = Date.UTC(2026, 3, 4, 18)
  const now = start + 10 * 60_000
  const first = guideCells([
    { start, stop: start + halfHour, title: 'Short' },
    { start: start + halfHour, stop: start + pageLength, title: 'Long' }
  ], start, now, 0)
  const second = guideCells([
    { start: start - halfHour, stop: start + halfHour, title: 'Offset programme' },
    { start: start + 2 * halfHour, stop: start + pageLength, title: 'Later' }
  ], start, now, 30)
  const anchor = start + halfHour
  assert.equal(guideCellAtTime(first, anchor).title, 'Long')
  assert.equal(guideCellAtTime(second, anchor).title, 'Offset programme')
  assert.equal(guideCellAtTime(first, anchor).title, 'Long')
  assert.equal(guideCellAtTime(second, start + 2 * halfHour).missing, true)
  assert.equal(guideCellAtTime(guideCells(undefined, start, now, 0), anchor).missing, true)
  assert.equal(guideCellAtTime(first, start - 1), first[0])
  assert.equal(guideCellAtTime(first, start + pageLength), first.at(-1))
  assert.equal(guideCellAtTime([], anchor), undefined)
})

test('continuous 24h timeline splits filler gaps, retains XMLTV subtitles, iconKeys and account info', async t => {
  const now = Date.UTC(2026, 3, 4, 18, 12)
  const timeline = guideTimeline(now, 24)
  assert.equal(timeline.ticks.length, 48)
  assert.equal(timeline.duration, dayLength)
  const xml = '<tv><programme channel="ch1" start="20260404180000 +0000" stop="20260404190000 +0000">' +
    '<title>Evening News</title><sub-title>Special Report</sub-title><desc>Live coverage</desc></programme></tv>'
  const parsed = parseGuide(xml, new Set(['ch1']), now)
  assert.equal(parsed.get('ch1')[0].subtitle, 'Special Report')
  const cells = guideCellsInWindow(parsed.get('ch1'), timeline.start, timeline.duration, now, 0, 2 * halfHour)
  assert.equal(cells[0].title, 'Evening News')
  assert.equal(cells[0].subtitle, 'Special Report')
  assert.equal(cells.length, 24)
  assert.equal(cells[1].missing, true)
  const decoded = decodeGuideWindow('[["ch1",1,2,"News","Desc","Sub"]]')
  assert.equal(decoded.get('ch1')[0].subtitle, 'Sub')
  const groups = guideGroups([{ id: 'category:1', label: 'UK' }], [{ id: 'uk', icon: 'flag_uk', label: 'UK', items: [{ categoryId: '1' }] }], true)
  assert.equal(groups[0].iconKey, 'favorites')
  assert.equal(groups[2].iconKey, 'flag_uk')
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const action = url.searchParams.get('action')
    if (action === 'get_live_categories') return res.end(JSON.stringify([{ category_id: '1', category_name: 'News' }]))
    if (action === 'get_live_streams') return res.end(JSON.stringify([{ stream_id: '10', category_id: '1', name: 'News HD' }]))
    return res.end(JSON.stringify({ user_info: { auth: '1', status: 'Active', exp_date: '1800000000', max_connections: '2' } }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const base = 'http://127.0.0.1:' + server.address().port
  const res = await loadChannels(provider({ serverUrl: base, username: 'u', password: 'p', streamFormat: 'AUTO' }), new AbortController().signal, 'android')
  assert.equal(res.accountInfo.status, 'Active')
  assert.equal(res.accountInfo.expiresAt, 1800000000 * 1000)
  assert.equal(res.accountInfo.maxConnections, 2)
  const appleRes = await loadChannels(provider({ serverUrl: base, username: 'u', password: 'p', streamFormat: 'TS' }), new AbortController().signal, 'apple')
  assert.equal(appleRes.automatic, 'ts')
  assert.equal(appleRes.format, 'ts')
})
