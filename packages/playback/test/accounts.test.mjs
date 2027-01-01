import { test } from 'node:test'
import assert from 'node:assert/strict'
import { changeSubtitleStyle, subtitleColours } from '../src/subtitleStyle.ts'
import { androidTvPlayerSettings, bitrateLabel, captionStyle, changeBitrate, defaultPlayerSettings, mergeSettings, parsePlayerSettings, segmentMode, setSegmentMode, videoFit } from '../src/controls.ts'
import { playbackPicks, subtitleDelayKey } from '../src/playbackPicks.ts'
import { automaticAccount, canRestore, failedPin, protectedAccount, storedAccounts } from '../src/accounts.ts'
import { accountKey, playbackPicksKey, pickerItem, playerSettingsKey, profileGuides, savedAccounts, saveAccount } from '../src/accounts.ts'

test('profile protection survives restart and cannot expose a credential through the picker', () => {
  const session = { server: 'https://media.test/jf', serverId: 'A', userId: 'user', username: 'Viewer',
    serverName: 'Media', deviceId: 'device', token: 'private-value', imageTag: 'tag&1' }
  const account = { session, remember: 'automatic' }
  const reopen = entry => savedAccounts(storedAccounts([entry]))[0]
  const verifier = 'f'.repeat(64)
  assert.deepEqual(automaticAccount([reopen(account)]), account)
  const pin = protectedAccount(account, 'pin', verifier)
  assert.equal(automaticAccount([{ ...pin, remember: 'automatic' }]), undefined)
  assert.equal(reopen({ ...pin, remember: 'automatic' }).remember, 'saved')
  assert.throws(() => reopen({ ...pin, lock: false }))
  assert.throws(() => protectedAccount(account, 'pin', '1234'))
  assert.equal(JSON.stringify(pickerItem(pin)).includes(verifier), false)
  assert.equal(pickerItem(pin).portrait, 'https://media.test/jf/UserImage?userId=user&format=Webp&tag=tag%261')
  let current = reopen(pin)
  for (let i = 1; i <= 2; i++) {
    current = reopen(failedPin(current))
    assert.equal(current.lock.failures, i)
    assert.equal(pickerItem(current).access, 'pin')
  }
  const locked = reopen(failedPin(current))
  assert.equal(canRestore(locked), false)
  assert.equal(locked.session.token, '')
  assert.equal(storedAccounts([protectedAccount(account, 'login')]).includes(session.token), false)
  assert.equal(storedAccounts([{ ...pin, remember: 'session' }]), null)
  assert.equal(automaticAccount([reopen(protectedAccount(pin, 'saved'))]), undefined)
})

test('subtitle timing stays on one local track and resets without changing playback picks', () => {
  const stream = { item: { id: 'episode' }, sourceId: 'cut', subtitleUri: 'temporary-path',
    selectedSubtitleOption: { value: '0:plain', label: 'Plain', language: 'spa', burn: false } }
  const key = subtitleDelayKey(stream)
  assert.ok(key)
  assert.equal(subtitleDelayKey({ ...stream, subtitleUri: undefined }), undefined)
  assert.equal(subtitleDelayKey({ ...stream, selectedSubtitleOption: { ...stream.selectedSubtitleOption, burn: true } }), undefined)
  const first = playbackPicks()
  first.set('episode', { sourceId: 'cut' })
  for (const step of [-1000, -250, -50, 250]) first.adjustDelay(key, step)
  const stored = first.serialize()
  assert.ok(!stored.includes('temporary-path'))
  const next = playbackPicks()
  assert.equal(next.delay(key), 0)
  next.restore(stored)
  assert.equal(next.delay(subtitleDelayKey({ ...stream, subtitleUri: 'new-path' })), -1050)
  for (const other of [{ item: { id: 'next' } }, { sourceId: 'another' },
    { selectedSubtitleOption: { ...stream.selectedSubtitleOption, value: '1:plain' } },
    { selectedSubtitleOption: { ...stream.selectedSubtitleOption, language: 'eng' } }]) {
    assert.equal(next.delay(subtitleDelayKey({ ...stream, ...other })), 0)
  }
  next.adjustDelay(key, 1000)
  next.adjustDelay(key, 250)
  assert.equal(next.delay(key), 200)
  next.adjustDelay(key, 0)
  const reset = playbackPicks()
  reset.restore(next.serialize())
  assert.equal(reset.delay(key), 0)
  assert.equal(reset.get('episode').sourceId, 'cut')
})

test('playback picks bound device storage and discard malformed or unrelated fields', () => {
  const key = (serverId, userId) => playbackPicksKey(accountKey({ serverId, userId }))
  assert.notEqual(key('a', 'one'), key('a', 'two'))
  assert.notEqual(key('a', 'one'), key('b', 'one'))
  const picks = playbackPicks()
  picks.restore('{')
  picks.restore('[null, ["id", {}], ["other", null]]')
  assert.equal(picks.serialize(), null)
  for (let i = 0; i <= 100; i++) picks.set(String(i), { sourceId: 'cut', token: 'private-value' })
  assert.equal(picks.get('0'), undefined)
  assert.equal(JSON.parse(picks.serialize()).length, 100)
  assert.ok(!picks.serialize().includes('private-value'))
  picks.set('100', undefined)
  assert.equal(picks.get('100'), undefined)
})

test('saved accounts use server and user IDs, do not expose tokens to the picker, and have one default', () => {
  const session = { server: 'https://one.test/jf', serverId: 'A', serverName: 'Media', username: 'viewer',
    userId: 'user', deviceId: 'device', token: 'private-value' }
  const first = { session, remember: 'automatic' }
  const second = { session: { ...session, server: 'https://two.test', serverId: 'B' }, remember: 'automatic' }
  const list = savedAccounts(JSON.stringify(saveAccount([first], second)))
  assert.equal(list.length, 2)
  assert.equal(list[1].remember, 'saved')
  assert.notEqual(accountKey(first.session), accountKey(second.session))
  assert.equal(saveAccount(list, second).length, 2)
  assert.equal(JSON.stringify(pickerItem(first)).includes('private-value'), false)
  assert.throws(() => savedAccounts('[{"remember":"saved","session":{}}]'))
})

test('TV controls recover invalid timeouts and isolate diagnostics from appearance preferences', () => {
  const saved = parsePlayerSettings(JSON.stringify({
    controllerTimeoutMs: 3100, oneClickPause: false, showDebugInfo: true, showPeopleImages: true, showVoiceSearch: false
  }))
  const player = mergeSettings('player', defaultPlayerSettings, saved)
  assert.equal(player.controllerTimeoutMs, 3100)
  assert.equal(player.oneClickPause, false)
  assert.equal(player.showDebugInfo, true)
  assert.equal(player.showPeopleImages, false)
  const appearance = mergeSettings('appearance', defaultPlayerSettings, saved)
  assert.equal(appearance.showPeopleImages, true)
  assert.equal(appearance.showVoiceSearch, false)
  assert.equal(player.showVoiceSearch, true)
  assert.equal(parsePlayerSettings('{}').showVoiceSearch, true)
  assert.equal(appearance.showDebugInfo, false)
  assert.equal(appearance.oneClickPause, true)
  for (const controllerTimeoutMs of [0, 550, 15100, '1000']) {
    assert.equal(parsePlayerSettings(JSON.stringify({ controllerTimeoutMs })).controllerTimeoutMs, 5000)
  }
})

test('Android TV defaults use the personal ceiling and keep explicit decimal choices on restore', () => {
  const fresh = parsePlayerSettings(null, androidTvPlayerSettings)
  assert.equal(fresh.maxBitrate, 209_715_200)
  assert.equal(bitrateLabel(fresh.maxBitrate), '209.72 Mbps')
  const prev = changeBitrate(fresh.maxBitrate, -1, androidTvPlayerSettings)
  assert.equal(prev, 200_000_000)
  assert.equal(changeBitrate(prev, 1, androidTvPlayerSettings), fresh.maxBitrate)
  for (const maxBitrate of [750_000, 120_000_000, prev, fresh.maxBitrate]) {
    const saved = parsePlayerSettings(JSON.stringify({ maxBitrate }), androidTvPlayerSettings)
    assert.equal(saved.maxBitrate, maxBitrate)
    assert.equal(mergeSettings('player', saved, androidTvPlayerSettings).maxBitrate, fresh.maxBitrate)
  }
  assert.equal(parsePlayerSettings(null).maxBitrate, 120_000_000)
})

test('bitrate presets survive player edits and are isolated from other preferences', () => {
  const saved = parsePlayerSettings('{"maxBitrate":750000}')
  assert.equal(bitrateLabel(saved.maxBitrate), '750 kbps')
  assert.equal(changeBitrate(saved.maxBitrate, 1), 1_000_000)
  assert.equal(changeBitrate(500_000, -1), 500_000)
  assert.equal(changeBitrate(200_000_000, 1), 200_000_000)
  assert.equal(mergeSettings('player', defaultPlayerSettings, saved).maxBitrate, 750_000)
  assert.equal(mergeSettings('binge', saved, defaultPlayerSettings).maxBitrate, 750_000)
  for (const raw of ['{}', '{"maxBitrate":0}', '{"maxBitrate":"750000"}', '{"maxBitrate":1250000}']) {
    assert.equal(parsePlayerSettings(raw).maxBitrate, 120_000_000)
  }
})

test('HDR caption styles are opt-in, independent and preserved when disabled', () => {
  const prefs = parsePlayerSettings(JSON.stringify({
    separateHdrSubtitles: true, subtitles: { size: 30, imageOpacity: 75 },
    hdrSubtitles: { size: 34, colour: 'Yellow', imageOpacity: 40, opacity: -1 }
  }))
  assert.equal(captionStyle(prefs, false).size, 30)
  assert.equal(captionStyle(prefs, true).size, 34)
  assert.equal(captionStyle(prefs, true).imageOpacity, 40)
  assert.equal(captionStyle(prefs, true).opacity, 100)
  const off = mergeSettings('subtitles', defaultPlayerSettings, { ...prefs, separateHdrSubtitles: false })
  assert.equal(captionStyle(off, true).imageOpacity, 75)
  assert.deepEqual(parsePlayerSettings(JSON.stringify(off)).hdrSubtitles, prefs.hdrSubtitles)
  assert.equal(parsePlayerSettings('{"separateHdrSubtitles":"true"}').separateHdrSubtitles, false)
})

test('caption preferences recover invalid fields and reset independently of playback controls', () => {
  const defaults = defaultPlayerSettings.subtitles
  const subtitles = { ...defaults, colour: 'Yellow', size: 32, backgroundOpacity: 40, edge: 'Shadow' }
  const saved = parsePlayerSettings(JSON.stringify({ forward: 45, subtitles: {
    ...subtitles, background: 'constructor', edgeColour: '__proto__', margin: 101, opacity: 0
  } }))
  assert.deepEqual(saved.subtitles, subtitles)
  const legacy = parsePlayerSettings('{"subtitles":{"backgroundOpacity":60}}')
  assert.equal(legacy.subtitles.backgroundStyle, 'Wrap')
  assert.equal(legacy.subtitles.outlineWidth, 2)
  const styled = { ...defaults, backgroundStyle: 'Boxed', bold: true, italic: true, outlineWidth: 2.5 }
  assert.deepEqual(parsePlayerSettings(JSON.stringify({ subtitles: styled })).subtitles, styled)
  assert.equal(changeSubtitleStyle(styled, 'outlineWidth', -1).outlineWidth, 2)
  assert.deepEqual(subtitleColours(saved.subtitles), {
    text: 'rgba(255,255,0,1)', background: 'rgba(0,0,0,0.4)', edge: 'rgba(0,0,0,1)'
  })
  assert.equal(changeSubtitleStyle(defaults, 'colour', -1).colour, 'Magenta')
  assert.equal(changeSubtitleStyle(defaults, 'opacity', 1).opacity, 100)
  assert.deepEqual(mergeSettings('subtitles', saved, defaultPlayerSettings), { ...defaultPlayerSettings, forward: 45 })
  assert.deepEqual(mergeSettings('player', saved, defaultPlayerSettings).subtitles, subtitles)
})

test('player preferences are isolated by server and user and recover individual invalid fields', () => {
  const key = (serverId, userId) => playerSettingsKey(accountKey({ serverId, userId }))
  const settings = { posterSize: 'Small', showClock: false, imageCacheMB: 750, libraryOrder: ['library:tv', 'library:films'], libraryVisibility: { 'library:films': false }, includeDiscover: false, rewatchNextUp: false, nextUpDays: 30, oneClick: 'moviesContinue', scale: 'height', inactivityHours: 0, autoSkip: ['Intro', 'Outro'], forward: 300, back: 5, resumeBack: 10, seekMode: 'trickplay' }
  const saved = new Map([[key('one', 'a'), JSON.stringify(settings)]])
  assert.deepEqual(parsePlayerSettings(saved.get(key('one', 'a'))), { ...defaultPlayerSettings, ...settings })
  assert.deepEqual(mergeSettings('appearance', defaultPlayerSettings, settings),
    { ...defaultPlayerSettings, posterSize: 'Small', showClock: false, imageCacheMB: 750, libraryOrder: ['library:tv', 'library:films'], libraryVisibility: { 'library:films': false } })
  assert.deepEqual(parsePlayerSettings('{"libraryOrder":["library:tv","saved","library:tv",false,"library:","library:films"]}').libraryOrder,
    ['library:tv', 'library:films'])
  assert.deepEqual(parsePlayerSettings('{"posterSize":"huge","showClock":"false","libraryVisibility":{"home":false,"library:films":"no"}}'), defaultPlayerSettings)
  assert.deepEqual(parsePlayerSettings(saved.get(key('two', 'a'))), defaultPlayerSettings)
  assert.deepEqual(parsePlayerSettings(saved.get(key('one', 'b'))), defaultPlayerSettings)
  assert.deepEqual(parsePlayerSettings('{"autoSkip":["Recap","Unknown",1,"Recap"]}').autoSkip, ['Recap'])
  assert.deepEqual(parsePlayerSettings('{"autoSkip":["Intro","Outro"],"skipOff":["Outro","Unknown",2,"Outro"]}').skipOff, ['Outro'])
  assert.deepEqual(parsePlayerSettings('{"autoSkip":["Intro","Outro"],"skipOff":["Outro"]}').autoSkip, ['Intro'])
  const offIntro = setSegmentMode(defaultPlayerSettings, 'Intro', 'off')
  assert.equal(segmentMode('Intro', offIntro.autoSkip, offIntro.skipOff), 'off')
  const autoIntro = setSegmentMode(offIntro, 'Intro', 'auto')
  assert.equal(segmentMode('Intro', autoIntro.autoSkip, autoIntro.skipOff), 'auto')
  assert.deepEqual(autoIntro.skipOff, [])
  const askIntro = setSegmentMode(autoIntro, 'Intro', 'ask')
  assert.equal(segmentMode('Intro', askIntro.autoSkip, askIntro.skipOff), 'ask')
  assert.deepEqual(askIntro.autoSkip, [])
  assert.deepEqual(askIntro.skipOff, [])
  const mergedBinge = mergeSettings('binge', defaultPlayerSettings, { ...defaultPlayerSettings, autoSkip: ['Intro'], skipOff: ['Outro'], inactivityHours: 1, oneClick: 'moviesContinue', rewatchNextUp: false, nextUpDays: 30 })
  assert.deepEqual(mergedBinge.autoSkip, ['Intro'])
  assert.deepEqual(mergedBinge.skipOff, ['Outro'])
  assert.equal(mergedBinge.inactivityHours, 1)
  assert.equal(mergedBinge.oneClick, 'moviesContinue')
  assert.equal(mergedBinge.rewatchNextUp, false)
  assert.equal(mergedBinge.nextUpDays, 30)
  assert.equal(defaultPlayerSettings.rewatchNextUp, true)
  for (const raw of ['{', 'null', '{"scale":"unknown","inactivityHours":4,"forward":305,"back":0,"resumeBack":11,"seekMode":"unknown"}']) {
    assert.deepEqual(parsePlayerSettings(raw), defaultPlayerSettings)
  }
  assert.deepEqual(parsePlayerSettings('{"rewatchNextUp":"false","nextUpDays":12,"oneClick":"always","forward":7,"back":"15","resumeBack":1.5,"seekMode":"none"}'),
    { ...defaultPlayerSettings, seekMode: 'none' })
})

test('single-axis scaling keeps the picture ratio across viewport changes', () => {
  const tv = { width: 1920, height: 1080 }
  const classic = { width: 640, height: 480 }
  assert.equal(videoFit('width', classic, tv), 'crop')
  assert.equal(videoFit('height', classic, tv), 'fit')
  assert.equal(videoFit('width', tv, classic), 'fit')
  assert.equal(videoFit('height', tv, classic), 'crop')
  assert.equal(videoFit('height', undefined, tv), 'fit')
})

test('guide deletion covers all known providers for the selected profile only', async () => {
  const a = JSON.stringify(['guide-v1', 'me', true, 'tv', 'one'])
  const b = JSON.stringify(['guide-v1', 'me', false, 'tv', 'two'])
  const c = JSON.stringify(['guide-v1', 'other', false, 'tv', 'two'])
  const items = new Map([[a, 'old']])
  const store = profileGuides({
    async read(scope) { return items.get(scope) ?? null },
    async write(scope, value) { if (value === null) items.delete(scope); else items.set(scope, value) }
  })
  assert.equal(await store.read(a), 'old')
  assert.equal(items.has(a), false)
  await Promise.all([store.write(a, 'new'), store.write(b, 'manual'), store.write(c, 'keep')])
  assert.equal(await store.read(a), 'new')
  assert.equal(await store.read(b), 'manual')
  await store.remove('me')
  assert.equal(await store.read(a), null)
  assert.equal(await store.read(b), null)
  assert.equal(await store.read(c), 'keep')
})
