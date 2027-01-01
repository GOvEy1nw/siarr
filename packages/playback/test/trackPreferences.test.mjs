import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parsePlayerSettings, mergeSettings, defaultPlayerSettings } from '../src/controls.ts'
import { userOptions } from '../src/authentication.ts'
import { addedSubtitle } from '../src/remoteSubtitles.ts'
import { Api } from '@jellyfin/sdk'
import axios from 'axios'
import { AudioConversionError, buildClient } from '../src/index.ts'
import { canCopyAudio, moviePlayback, movieSources } from '../src/movieOptions.ts'
import { preferredTracks, trackDefaults } from '../src/trackPreferences.ts'

const title = { id: 'film', name: 'Film', resume: 5, duration: 60 }
const english = { Index: 1, Type: 'Audio', Language: 'eng', Codec: 'aac', Channels: 2, IsDefault: true }
const french = { ...english, Index: 4, Language: 'fre', IsDefault: false }
const text = { Index: 0, Type: 'Subtitle', Language: 'eng', Codec: 'srt' }
const forced = { ...text, Index: 3, IsForced: true }
const tracks = [english, french, text, forced]
const profile = { AudioLanguagePreference: 'fra', SubtitleLanguagePreference: 'eng', SubtitleMode: 'OnlyForced' }
const settings = { audioLanguage: 'any', subtitleLanguage: 'eng', subtitleMode: 'smart' }

// Use PlaybackInfo responses in memory, including the exact cut and negotiated stream indices.
function fixture({ platform = 'android', restricted = false, trackProfile, media = tracks, reply, policy, remote, nativeAss = false } = {}) {
  const requests = []
  const source = { Id: 'main', Container: 'mp4', SupportsDirectPlay: true, MediaStreams: media }
  const api = new Api('https://media.invalid', { name: 'Test', version: '1' }, { name: 'Test', id: 'a' }, '', axios.create())
  api.axiosInstance.defaults.adapter = async config => {
    const path = new URL(api.axiosInstance.getUri(config)).pathname
    let data
    if (path.endsWith('/PlaybackInfo')) {
      const body = JSON.parse(config.data)
      requests.push(body)
      const url = new URLSearchParams()
      if (body.AudioStreamIndex != null) url.set('AudioStreamIndex', body.AudioStreamIndex)
      if (body.SubtitleStreamIndex >= 0) {
        url.set('SubtitleStreamIndex', body.SubtitleStreamIndex)
        url.set('SubtitleMethod', 'Encode')
      }
      const result = { ...source, SupportsTranscoding: true, TranscodingUrl: '/videos/film/master.m3u8?' + url }
      data = { MediaSources: reply ? reply(result, body) : [result], PlaySessionId: 'play' }
    } else if (path.endsWith('/Stream.ass')) {
      assert.equal(path, '/Videos/film/main/Subtitles/3/Stream.ass')
      assert.equal(config.responseType, 'text')
      assert.ok(config.headers.Authorization)
      data = '[Script Info]\n[Events]\nDialogue: 0,0:00:00.00,0:00:03.00,Default,,0,0,0,,Test'
    } else if (path.endsWith('/Items')) {
      data = { Items: [{ Id: title.id, MediaSources: [source] }] }
    } else if (remote) data = remote(config.method, path)
    else assert.ok(path.includes('/Sessions/') || path.includes('/ActiveEncodings'), path)
    return { data, config, status: 200, headers: {} }
  }
  const client = buildClient(api, 'viewer', { ...userOptions({ Policy: policy }), audioConversionDenied: restricted, trackProfile }, platform, undefined, undefined, nativeAss)
  return { client, requests, source }
}

test('remote subtitles require the explicit permission, target the playing cut and preserve shifted HLS audio', async () => {
  const movie = { ...title, type: 'Movie', markerId: 'main', versionCount: 2 }
  const denied = fixture({ policy: { IsAdministrator: true } })
  assert.equal((await denied.client.open(movie, assert.fail, false, 'main')).downloads, undefined)
  const calls = []
  const media = [english, french]
  const { client } = fixture({
    media: [...media], policy: { EnableSubtitleManagement: true },
    remote(method, path) {
      calls.push([method, path])
      if (path === '/Items/main') return { Id: 'main', MediaSources: [{ Id: 'main', MediaStreams: [...media] }] }
      if (path === '/Items/main/RemoteSearch/Subtitles/eng') return [
        { Id: 'low', Name: 'Other' }, { Id: 'best', Name: 'Matched', IsHashMatch: true }, { Id: 'best' }, {}
      ]
      assert.equal(path, '/Items/main/RemoteSearch/Subtitles/best')
      assert.equal(method, 'post')
      media[1] = { ...french, Index: 5 }
      media.push({ ...text, IsExternal: true, Index: 4 })
    }
  })
  const stream = await client.open(movie, assert.fail, false, 'main', { audio: french.Index })
  const { signal } = new AbortController()
  const results = await stream.downloads.search('eng', signal)
  assert.deepEqual(results.map(row => row.label), ['Matched', 'Other'])
  assert.deepEqual(calls, [['get', '/Items/main/RemoteSearch/Subtitles/eng']])
  const selection = await results[0].download(signal)
  assert.deepEqual(selection, { audio: 5, subtitle: 4, burn: false, libass: false })
  assert.equal(calls.filter(([method]) => method === 'post').length, 1)
})

test('subtitle refresh rejects ambiguous, unrelated and merely renumbered external tracks', () => {
  const sidecar = { ...text, IsExternal: true, Path: 'old.srt' }
  const next = { ...sidecar, Path: 'new.srt', Index: 5 }
  const original = { Id: 'main', MediaStreams: [sidecar] }
  const find = (...rows) => addedSubtitle(original, { Id: 'main', MediaStreams: rows }, 'eng')
  assert.equal(find({ ...sidecar, Index: 7 }), undefined)
  assert.equal(find(sidecar, { ...next, Language: 'fra' }), undefined)
  assert.equal(find(sidecar, next, { ...next, Path: 'third.srt' }), undefined)
  assert.equal(find(sidecar, { ...sidecar, Index: 5 }), undefined)
  assert.equal(find({ ...sidecar, Index: 7 }, next), next)
})

test('Only forced follows spoken language across episodes and never saves the resolved subtitle index', async () => {
  const media = [...tracks, { ...text, Language: 'fra', Title: 'Signs and songs', Index: 6 }]
  const episode = { ...title, type: 'Episode', seriesId: 'series', seasonId: 'season' }
  const { client, requests } = fixture({ media })
  const first = await client.open(episode, assert.fail, false, 'main', { onlyForced: true })
  assert.equal(first.selection.subtitle, 3)
  assert.equal(first.selection.onlyForced, true)
  assert.equal(requests.at(-1).SubtitleStreamIndex, -1)
  first.playing()
  await first.stop()
  const switched = await client.open(episode, assert.fail, false, 'main', { audio: 4, onlyForced: true }, { audio: 4 })
  assert.equal(switched.selection.subtitle, 6)
  assert.match(switched.subtitleUri, /Subtitles\/6\//)
  switched.playing()
  await switched.stop()
  const other = fixture({ media: [...tracks, { ...forced, Language: 'fre', Index: 9 }] })
  other.client.picks.restore(client.picks.serialize())
  const next = { ...episode, id: 'next' }
  const source = movieSources([other.source], 'android', false)[0]
  const pick = other.client.picks.resolve(next, source)
  assert.equal(pick.subtitle.value, 'only-forced')
  const playback = moviePlayback([source], false, pick)
  assert.equal(playback.menus.find(menu => menu.kind === 'Subtitles').label, 'Only forced')
  const replay = await other.client.openMovie(next, playback.start, assert.fail)
  assert.equal(replay.selection.subtitle, 9)
  const off = await other.client.open(next, assert.fail, false, 'main', { subtitle: -1 })
  off.playing()
  await off.stop()
  assert.equal(other.client.picks.resolve({ ...next, id: 'later' }, source).subtitle, null)
})

test('Only forced prefers configured language, then audio, then unknown and never an unrelated track', async () => {
  const media = [english, french, forced, { ...forced, Language: 'und', Index: 7 }]
  const { client } = fixture({ media, trackProfile: profile })
  const rule = { audio: 4, onlyForced: true }
  assert.equal((await client.open(title, assert.fail, false, 'main', rule)).selection.subtitle, 3)
  client.setTrackPreferences({ ...settings, subtitleLanguage: 'any' })
  assert.equal((await client.open(title, assert.fail, false, 'main', rule)).selection.subtitle, 7)
  const none = await fixture().client.open(title, assert.fail, false, 'main', rule)
  assert.equal(none.selection.subtitle, -1)
  assert.equal(none.selection.onlyForced, true)
})

test('refreshing the current viewer updates inherited tracks and Latest, keeping picks and local overrides', async () => {
  const viewer = { Id: 'viewer', Configuration: { ...profile, HidePlayedInLatest: true } }
  const { client } = fixture({ remote(method, path) {
    if (path.startsWith('/Sessions/') || path.endsWith('/ActiveEncodings')) return
    assert.equal(method, 'get')
    assert.equal(path, '/Users/Me')
    return viewer
  } })
  const refresh = () => client.refreshProfile(new AbortController().signal)
  assert.equal(await refresh(), true)
  assert.equal(client.library.hidePlayedInLatest, true)
  assert.deepEqual(client.trackLanguages.profile, { audio: 'fra', subtitle: 'eng', mode: 'forced' })
  assert.deepEqual((await client.open(title, assert.fail)).selection, { audio: 4, subtitle: 3 })
  assert.equal(await refresh(), false)
  const manual = await client.open(title, assert.fail, false, 'main', { subtitle: -1 })
  manual.playing()
  await manual.stop()
  const saved = client.picks.serialize()
  assert.ok(saved)
  client.setTrackPreferences({ ...settings, audioLanguage: 'fra', subtitleMode: 'always' })
  viewer.Configuration = { AudioLanguagePreference: 'eng', SubtitleLanguagePreference: 'fra', SubtitleMode: 'None', HidePlayedInLatest: false }
  assert.equal(await refresh(), true)
  assert.equal(client.library.hidePlayedInLatest, false)
  assert.equal(client.picks.serialize(), saved)
  assert.deepEqual((await client.open(title, assert.fail)).selection, { audio: 4, subtitle: -1 })
  assert.deepEqual((await client.open({ ...title, id: 'other' }, assert.fail)).selection, { audio: 4, subtitle: 0 })
  for (const invalid of [{ Id: 'other', Configuration: profile }, { Id: 'viewer', Configuration: undefined },
    { Id: 'viewer', Configuration: profile, Policy: { IsDisabled: true } }]) {
    Object.assign(viewer, invalid)
    assert.equal(await refresh(), false)
    assert.equal(client.trackLanguages.profile.audio, 'eng')
  }
})

test('Details previews automatic subtitles without pinning a track and can undo Off across episodes', () => {
  const { client } = fixture({ trackProfile: profile })
  const item = { ...title, id: 'episode', type: 'Episode', seriesId: 'show', seasonId: 's1' }
  const next = { ...item, id: 'next' }
  const sources = movieSources([{ Id: 'main', MediaStreams: tracks }], 'android', false)
  const details = () => moviePlayback(sources, false, client.picks.resolve(item, sources[0]), client.trackLanguages.preview)
  const subtitles = () => details().menus.find(m => m.kind === 'Subtitles')
  const choose = value => client.picks.save(item, 'main', { subtitle: details().choose('Subtitles', value).subtitle })
  assert.match(subtitles().label, /^Auto · .*Forced/)
  assert.equal(details().start, undefined)
  assert.equal(client.picks.serialize(), null)
  choose('')
  assert.equal(subtitles().label, 'Off')
  assert.equal(client.picks.resolve(next, sources[0]).subtitle, null)
  client.picks.save(item, 'main', { audio: sources[0].audio[0] })
  assert.equal(details().start.tracks.subtitle, -1)
  choose('auto')
  assert.equal(details().start.tracks.subtitle, undefined)
  assert.equal(details().start.tracks.audio, 1)
  assert.equal(subtitles().options.find(o => o.selected).value, 'auto')
  assert.equal(client.picks.resolve(next, sources[0]).subtitle, undefined)
  client.setTrackPreferences({ ...settings, audioLanguage: 'eng' })
  assert.match(subtitles().label, /Forced/)
  client.picks.save(item, 'main', { audio: sources[0].audio[1] })
  assert.doesNotMatch(subtitles().label, /Forced/)
  assert.match(subtitles().label, /^Auto · eng/)
  const other = fixture().client
  other.picks.restore(client.picks.serialize())
  assert.equal(other.picks.resolve(next, sources[0]).subtitle, undefined)
  assert.equal(other.picks.resolve(next, sources[0]).audio.value, '4')

  // An explicit Off stays disabled even if the profile later enables subtitles.
  client.setTrackPreferences({ ...settings, subtitleMode: 'none' })
  client.picks.save(title, 'main', { subtitle: null })
  client.setTrackPreferences({ ...settings, subtitleMode: 'always' })
  assert.equal(client.picks.resolve(title, sources[0]).subtitle, null)
  client.picks.save(title, 'main', { subtitle: undefined })
  assert.equal(client.picks.has(title), false)
})

test('profile, any and per-language defaults respect forced, smart, always and none', () => {
  const source = { MediaStreams: [...tracks, { ...french, Index: 2, Title: 'Commentary' }] }
  const select = (overrides, audio) => {
    const defaults = trackDefaults(profile, overrides && { ...settings, ...overrides })
    const chosen = preferredTracks(source, defaults, audio, true, false, false, false)
    return [chosen.audio, chosen.subtitle?.index]
  }
  assert.deepEqual(select(), [4, 3])
  assert.deepEqual(select({}), [undefined, 3])
  assert.deepEqual(select({}, 4), [4, 0])
  assert.deepEqual(select({ subtitleMode: 'default' }), [undefined, 3])
  assert.deepEqual(select({ subtitleMode: 'always' }), [undefined, 0])
  assert.deepEqual(select({ subtitleMode: 'none', audioLanguage: 'eng' }), [undefined, undefined])
  assert.deepEqual(select({ subtitleMode: 'forced', subtitleLanguage: 'spa' }), [undefined, undefined])
  assert.deepEqual(select({ subtitleMode: 'always', subtitleLanguage: 'any' }), [undefined, 0])
})

test('inherited subtitle rules use the default track when Jellyfin omits the mode and honour explicit Off', async () => {
  const media = [english, { ...text, IsDefault: true }, forced]
  for (const SubtitleMode of [undefined, null, 'Default', 'None']) {
    const { client, requests } = fixture({ media, trackProfile: { SubtitleMode } })
    const stream = await client.open(title, assert.fail)
    assert.equal(stream.selection.subtitle, SubtitleMode === 'None' ? -1 : 0)
    assert.equal(stream.hls, false)
    assert.equal(requests.length, 1)
  }
  const forcedOnly = fixture({ media: [english, forced] }).client
  assert.equal((await forcedOnly.open(title, assert.fail)).selection.subtitle, 3)
  const { client } = fixture({ media })
  client.setTrackPreferences({ ...settings, subtitleMode: 'none' })
  assert.equal((await client.open(title, assert.fail)).selection.subtitle, -1)
})

test('Smart respects external and default priority, Always prefers full captions including unlabelled tracks', () => {
  const select = (mode, ...subtitles) => preferredTracks({ MediaStreams: [french, ...subtitles] },
    { audio: 'eng', subtitle: 'eng', mode }, 4, true, false, false, false).subtitle?.index
  const unknown = { ...text, Index: 5, Language: 'und' }
  assert.equal(select('smart', text, { ...forced, IsExternal: true }), 3)
  assert.equal(select('smart', text, { ...forced, IsDefault: true }), 3)
  assert.equal(select('smart', forced, text), 0)
  assert.equal(select('always', forced, unknown), 5)
  assert.equal(select('always', unknown, text), 0)
  assert.equal(select('always', { ...text, Language: 'ara' }), undefined)
})

test('unflagged text keeps direct play, local text needs no remux, saved Off overrides automatic subtitles', async () => {
  const { client, requests } = fixture({ media: [english, french, text] })
  const first = await client.open(title, assert.fail)
  assert.equal(first.selection.subtitle, -1)
  client.setTrackPreferences({ ...settings, audioLanguage: 'eng', subtitleMode: 'always' })
  const next = await client.open(title, assert.fail)
  assert.equal(next.hls, false)
  assert.equal(next.selection.subtitle, 0)
  assert.equal(requests.length, 2)
  assert.equal(requests.at(-1).AudioStreamIndex, undefined)
  next.playing()
  await next.stop()
  assert.equal(client.picks.serialize(), null)
  const off = await client.open(title, assert.fail, false, 'main', { subtitle: -1 })
  off.playing()
  await off.stop()
  const restored = fixture({ trackProfile: profile }).client
  restored.picks.restore(client.picks.serialize())
  const replay = await restored.open(title, assert.fail)
  assert.deepEqual(replay.selection, { audio: 4, subtitle: -1 })
})

test('auto language and styled rendering are pinned to the playable source, manual tracks win', async () => {
  const { client, requests, source } = fixture({ trackProfile: profile,
    media: [english, french, { ...forced, Codec: 'ass' }],
    reply: result => [{ Id: 'other', MediaStreams: [{ ...french, Index: 12 }] }, result] })
  const stream = await client.open(title, assert.fail)
  assert.equal(stream.burn, true)
  assert.equal(stream.sourceId, 'main')
  assert.deepEqual(stream.selection, { audio: 4, subtitle: 3 })
  assert.equal(requests.at(-1).MediaSourceId, 'main')
  assert.equal(requests.at(-1).SubtitleStreamIndex, 3)
  assert.equal(requests.at(-1).AudioStreamIndex, 4)
  const sources = movieSources([source], 'android', false)
  const pick = moviePlayback(sources, false).choose('Audio', '1')
  const manual = await client.openMovie(title, moviePlayback(sources, false, pick).start, assert.fail)
  assert.deepEqual(manual.selection, { audio: 1, subtitle: 3 })
  assert.equal(manual.burn, true)
})

test('Android preserves styled script, server rendering and plain text as three distinct choices', async () => {
  const media = [english, { ...forced, Codec: 'ssa' }]
  const { client, requests } = fixture({ media, nativeAss: true, trackProfile: { SubtitleMode: 'OnlyForced' } })
  const stream = await client.open(title, assert.fail)
  assert.equal(stream.hls, false)
  assert.equal(stream.burn, false)
  assert.deepEqual(stream.subtitleOptions.map(o => o.value), ['3:ass', '3', '3:plain'])
  assert.equal(stream.selectedSubtitleOption.value, '3:ass')
  assert.equal(requests.at(-1).SubtitleStreamIndex, -1)
  const controller = new AbortController()
  assert.match(await stream.loadAss(controller.signal), /Dialogue: /)
  controller.abort()
  await assert.rejects(stream.loadAss(controller.signal))
  const plain = await client.open(title, assert.fail, false, 'main', { subtitle: 3, burn: false })
  assert.equal(plain.selectedSubtitleOption.value, '3:plain')
  assert.equal(plain.loadAss, undefined)
  assert.match(plain.subtitleUri, /Stream.vtt$/)
  const legacy = parsePlayerSettings('{"preferLibass":false}')
  assert.equal(legacy.assMode, 'server')
  assert.equal(parsePlayerSettings('{"preferLibass":true}').assMode, 'libass')
  const saved = mergeSettings('languages', defaultPlayerSettings, { ...legacy, subtitleMode: 'always', assMode: 'plain' })
  client.setTrackPreferences(parsePlayerSettings(JSON.stringify(saved)))
  const automatic = await client.open(title, assert.fail)
  assert.equal(automatic.selectedSubtitleOption.value, '3:plain')
  assert.equal(automatic.hls, false)
  assert.equal(automatic.selection.burn, false)
  assert.match(automatic.subtitleUri, /Stream.vtt$/)
  assert.equal((await client.open(title, assert.fail, false, 'main', { onlyForced: true })).selectedSubtitleOption.value, '3:plain')
  assert.equal((await client.open(title, assert.fail, false, 'main', { subtitle: 3, libass: true })).selectedSubtitleOption.value, '3:ass')
  assert.equal((await client.open(title, assert.fail, false, 'main', { subtitle: 3, burn: true })).burn, true)
  const pgs = fixture({ nativeAss: true, media: [english, { ...forced, Codec: 'pgs' }] }).client
  pgs.setTrackPreferences(saved)
  assert.equal((await pgs.open(title, assert.fail)).burn, true)
  client.setTrackPreferences({ ...settings, subtitleMode: 'always', assMode: legacy.assMode })
  const server = await client.open(title, assert.fail)
  assert.equal(server.selectedSubtitleOption.value, '3')
  assert.equal(server.burn, true)
  assert.equal(server.loadAss, undefined)
  assert.equal(requests.at(-1).SubtitleStreamIndex, 3)
  const web = await fixture({ media, nativeAss: true, platform: 'web' }).client.open(title, assert.fail)
  assert.deepEqual(web.subtitleOptions.map(o => o.value), ['3', '3:plain'])
})

test('TV Media3 can select a unique embedded MKV language and falls back on ambiguous or unverified tracks', async () => {
  const surround = { ...french, Index: 7, Channels: 6, ChannelLayout: '5.1' }
  const video = { Type: 'Video', Width: 1920, Height: 1080, Codec: 'h264' }
  const mkv = result => [{ ...result, Container: 'mkv', MediaStreams: [video, ...result.MediaStreams] }]
  const { client, requests } = fixture({ restricted: true, media: [english, surround, text], trackProfile: profile, reply: mkv })
  client.setLocalAudio(true, true)
  const direct = await client.open(title, assert.fail)
  assert.equal(direct.hls, false)
  assert.deepEqual(direct.fileAudio, { codec: 'aac', channels: 6, language: 'fra', count: 2 })
  assert.equal(direct.selection.audio, 7)
  assert.equal(direct.requiresMpvAudio, false)
  assert.equal(direct.mpvContainer, undefined)
  assert.equal(requests.at(-1).EnableDirectPlay, true)
  assert.equal(requests.at(-1).MediaSourceId, 'main')
  const manual = await client.open(title, assert.fail, false, 'main', { audio: 1, subtitle: 0 })
  assert.equal(manual.fileAudio.language, 'eng')
  assert.ok(manual.subtitleUri)
  assert.equal(manual.hls, false)
  const retry = await client.open(title, assert.fail, false, 'main', direct.selection, direct.intent, 'media3')
  assert.equal(retry.hls, true)
  assert.equal(retry.fileAudio, undefined)
  assert.equal(requests.at(-1).AudioStreamIndex, 7)
  assert.equal(requests.at(-1).StartTimeTicks, 50000000)
  for (const media of [[english, { ...surround, IsExternal: true }],
    [english, surround, { ...surround, Index: 4, Language: 'fra' }]]) {
    const { client } = fixture({ media, reply: mkv })
    client.setLocalAudio(true, true)
    const fallback = await client.open(title, assert.fail, false, 'main', { audio: 7 })
    assert.equal(fallback.fileAudio, undefined)
    assert.equal(fallback.hls, true)
  }
})

test('local audio is Android-only, opt-in and permits supported tracks without server conversion permission', async () => {
  const media = [{ ...english, Channels: 6, ChannelLayout: '5.1(side)' },
    { ...french, Codec: 'ac3', Channels: 6 }, { ...french, Index: 5, Codec: 'eac3', Channels: 6 },
    { ...french, Index: 6, Codec: 'dts', Channels: 6 } ]
  for (const platform of ['android', 'web', 'apple']) {
    const { client, requests, source } = fixture({ platform, media, restricted: true })
    if (platform === 'apple') {
      // Apple AVPlayer natively decodes AAC/AC-3/E-AC-3 up to 5.1; DTS still needs server conversion even if setLocalAudio is called.
      const direct = await client.open(title, assert.fail)
      assert.equal(direct.hls, false)
      assert.equal(requests.at(-1).MaxAudioChannels, 6)
      assert.equal(requests.at(-1).DeviceProfile.DirectPlayProfiles[0].AudioCodec, 'aac,ac3,eac3')
      assert.deepEqual(movieSources([source], platform, true, false)[0].audio.map(t => t.value), ['1', '4', '5'])
      client.setLocalAudio(true)
      await assert.rejects(client.open(title, assert.fail, false, 'main', { audio: 6 }), AudioConversionError)
      continue
    }
    await assert.rejects(client.open(title, assert.fail), AudioConversionError)
    assert.equal(requests.at(-1).MaxAudioChannels, 2)
    client.setLocalAudio(true)
    if (platform !== 'android') {
      await assert.rejects(client.open(title, assert.fail), AudioConversionError)
      assert.equal(requests.at(-1).MaxAudioChannels, 2)
      continue
    }
    const direct = await client.open(title, assert.fail)
    assert.equal(direct.hls, false)
    assert.equal(requests.at(-1).MaxAudioChannels, 8)
    assert.equal(requests.at(-1).DeviceProfile.DirectPlayProfiles[0].AudioCodec, 'aac,ac3,eac3')
    assert.equal(requests.at(-1).DeviceProfile.TranscodingProfiles[0].MaxAudioChannels, '8')
    assert.deepEqual(direct.audioTracks.map(track => track.index), [1, 4, 5])
    assert.deepEqual(movieSources([source], platform, true, true)[0].audio.map(t => t.value), ['1', '4', '5'])
    for (const audio of [4, 5]) {
      const switched = await client.open(title, assert.fail, false, 'main', { audio })
      assert.equal(switched.selection.audio, audio)
    }
    await assert.rejects(client.open(title, assert.fail, false, 'main', { audio: 6 }), AudioConversionError)
    client.setLocalAudio(false)
    await assert.rejects(client.open(title, assert.fail), AudioConversionError)
  }
})

test('forced Dolby Digital with FFmpeg off only copies native AC-3 and rechecks the route', async () => {
  const media = [{ ...english, Codec: 'ac3', Channels: 6 },
    { ...french, Codec: 'eac3', Channels: 6 }, { ...french, Index: 5, Channels: 6 }]
  const { client, requests } = fixture({ restricted: true, media })
  let connected = true
  client.setLocalAudio({ canPassAc3: async () => connected })
  const dolby = await client.open(title, assert.fail)
  assert.equal(dolby.hls, false)
  assert.equal(dolby.nativeAc3, true)
  await assert.rejects(client.open(title, assert.fail, false, dolby.sourceId, dolby.selection, dolby.intent, 'stereo'), AudioConversionError)
  assert.equal(requests.length, 1)
  assert.deepEqual(dolby.audioTracks.map(track => track.index), [1])
  const profile = requests.at(-1).DeviceProfile
  assert.deepEqual(profile.CodecProfiles.map(p => [p.Codec, p.Conditions[0].Value]), [['aac', '2'], ['ac3', '6']])
  assert.equal(profile.TranscodingProfiles[0].AudioCodec, 'aac,ac3')
  for (const audio of [4, 5]) {
    await assert.rejects(client.open(title, assert.fail, false, 'main', { audio }), AudioConversionError)
  }

  connected = false
  await assert.rejects(client.open(title, assert.fail), AudioConversionError)
  assert.equal(requests.at(-1).MaxAudioChannels, 2)
  client.setLocalAudio({ canPassAc3: async () => { throw new Error('route unavailable') } })
  await assert.rejects(client.open(title, assert.fail), AudioConversionError)
  assert.equal(requests.at(-1).DeviceProfile.DirectPlayProfiles[0].AudioCodec, 'aac')
})

test('auto Dolby passthrough with FFmpeg off copies E-AC-3 directly and requests server AC-3 5.1 for E-AC-3 on AC-3-only receivers', async () => {
  const media = [{ ...english, Codec: 'eac3', Channels: 6 }]
  const dolby = fixture({ media, restricted: true })
  dolby.client.setLocalAudio({ canPassAc3: async () => true, canPassEac3: async () => true })
  const direct = await dolby.client.open(title, assert.fail)
  assert.equal(direct.hls, false)
  assert.equal(direct.nativeAc3, true)

  const ac3Only = fixture({ media, reply: (source, body) =>
    [body.AllowAudioStreamCopy ? source : { ...source, SupportsDirectPlay: false,
      TranscodingUrl: source.TranscodingUrl + '&AudioCodec=ac3&TranscodingMaxAudioChannels=6&VideoCodec=h264' }] })
  ac3Only.client.setLocalAudio({ canPassAc3: async () => true })
  const serverAc3 = await ac3Only.client.open(title, assert.fail)
  assert.equal(serverAc3.hls, true)
  assert.equal(serverAc3.nativeAc3, true)
  assert.match(serverAc3.route, /AC-3 5\.1/)
})

test('an AC-3 receiver without local encoding requests verified server surround before stereo', async () => {
  const media = [english, { ...french, Channels: 6, ChannelLayout: '5.1' }, text]
  for (const result of ['confirmed', 'wrong-codec', 'wrong-limit', 'missing', 'wrong-index']) {
    const { client, requests } = fixture({ media, trackProfile: { AudioLanguagePreference: 'fra' }, reply: (source, body) => {
      if (body.AllowAudioStreamCopy) return [source]
      const surround = body.MaxAudioChannels === 6
      if (surround && result === 'missing') return []
      const codec = surround && result !== 'wrong-codec' ? 'ac3' : 'aac'
      const channels = surround && result !== 'wrong-limit' ? 6 : 2
      const url = new URL(source.TranscodingUrl, 'https://media.invalid')
      if (surround && result === 'wrong-index') url.searchParams.set('AudioStreamIndex', '1')
      return [{ ...source, TranscodingUrl: url.pathname + url.search +
        '&AudioCodec=' + codec + '&TranscodingMaxAudioChannels=' + channels + '&VideoCodec=h264' }]
    } })
    client.setLocalAudio({ canPassAc3: async () => true }, true)
    const stream = await client.open(title, assert.fail, false, 'main',
      { audio: result === 'confirmed' ? undefined : 4, subtitle: 0 })
    const request = requests[1]
    assert.equal(request.AllowAudioStreamCopy, false)
    assert.equal(request.MaxAudioChannels, 6)
    assert.equal(request.DeviceProfile.TranscodingProfiles[0].AudioCodec, 'ac3')
    assert.equal(request.AllowVideoStreamCopy, true)
    assert.equal(request.EnableDirectPlay, false)
    assert.equal(request.AudioStreamIndex, 4)
    assert.equal(request.MediaSourceId, 'main')
    assert.equal(request.StartTimeTicks, title.resume * 1e7)
    assert.equal(stream.hls, true)
    assert.equal(stream.selection.audio, 4)
    assert.ok(stream.subtitleUri)
    assert.equal(stream.nativeAc3, result === 'confirmed')
    if (result === 'confirmed') {
      assert.match(stream.route, /AC-3 5\.1/)
      const retry = await client.open(title, assert.fail, false, 'main', stream.selection, stream.intent, 'stereo')
      assert.equal(retry.nativeAc3, false)
      assert.equal(retry.selection.audio, 4)
      assert.ok(retry.subtitleUri)
    } else assert.match(stream.route, /AAC stereo/)
    assert.equal(requests.at(-1).MaxAudioChannels, 2)
    assert.equal(requests.at(-1).DeviceProfile.TranscodingProfiles[0].AudioCodec, 'aac')
  }
})

test('a rejected Dolby output retries the same audio in stereo without forcing video conversion', async () => {
  const media = [{ ...english, Codec: 'ac3', Channels: 6 }]
  const { client, requests } = fixture({ media, reply: (source, body) =>
    [body.AllowAudioStreamCopy ? source : { ...source, SupportsDirectPlay: false,
      TranscodingUrl: source.TranscodingUrl + '&AudioCodec=aac&TranscodingMaxAudioChannels=2&VideoCodec=h264' }] })
  client.setLocalAudio({ canPassAc3: async () => true })
  const first = await client.open(title, assert.fail)
  const retry = await client.open(title, assert.fail, false, first.sourceId, first.selection, first.intent, 'stereo')
  assert.equal(retry.nativeAc3, false)
  assert.equal(retry.hls, true)
  assert.equal(retry.selection.audio, 1)
  const request = requests.at(-1)
  assert.equal(request.MediaSourceId, first.sourceId)
  assert.equal(request.MaxAudioChannels, 2)
  assert.equal(request.AllowVideoStreamCopy, true)
  assert.equal(request.AllowAudioStreamCopy, false)
  assert.equal(request.EnableDirectPlay, false)
  assert.equal(request.StartTimeTicks, title.resume * 1e7)
})

test('a blocked default prefers a playable language over the first compatible track', async () => {
  const media = [{ ...english, Codec: 'dts', Channels: 8 }, { ...english, IsDefault: false, Index: 2 },
    { ...french, Codec: 'eac3', Channels: 6 }]
  const { client } = fixture({ restricted: true, media, trackProfile: profile })
  client.setLocalAudio(true)
  assert.equal((await client.open(title, assert.fail)).selection.audio, 4)
})

test('unsupported local codecs require confirmed stereo AAC and permission', async () => {
  for (const [Codec, Channels] of [['aac', 4], ['aac', 8], ['eac3', 8]]) {
    assert.equal(canCopyAudio({ Codec, Channels }, true), true)
  }
  for (const [Codec, Channels] of [['aac', 9], ['eac3', 0], ['truehd', 6], ['dts', 2]]) {
    assert.equal(canCopyAudio({ Codec, Channels }, true), false)
  }
  assert.equal(canCopyAudio({ Codec: 'truehd', Channels: 8 }, true, ['truehd']), true)
  assert.equal(canCopyAudio({ Codec: 'dts', Channels: 6 }, true, ['dts']), true)
  const media = [{ ...english, Codec: 'dts', Channels: 6 }]
  for (const restricted of [true, false]) {
    const { client, requests } = fixture({ restricted, media, reply: source => [{ ...source, SupportsDirectPlay: false,
      TranscodingUrl: '/videos/film/master.m3u8?AudioCodec=aac&TranscodingMaxAudioChannels=2' }] })
    client.setLocalAudio(true)
    if (restricted) await assert.rejects(client.open(title, assert.fail), AudioConversionError)
    else {
      assert.match((await client.open(title, assert.fail)).route, /AAC stereo requested/)
      assert.equal(requests.at(-1).MaxAudioChannels, 2)
      assert.equal(requests.at(-1).AllowAudioStreamCopy, false)
      assert.equal(requests.at(-1).DeviceProfile.TranscodingProfiles[0].AudioCodec, 'aac')
    }
  }
  const { client } = fixture({ media })
  client.setLocalAudio(true)
  await assert.rejects(client.open(title, assert.fail), AudioConversionError)
  const unconfirmed = fixture({ media, reply: source => [{ ...source, SupportsDirectPlay: false,
    TranscodingUrl: '/videos/film/master.m3u8?AudioCodec=aac&TranscodingMaxAudioChannels=6' }] })
  unconfirmed.client.setLocalAudio(true)
  await assert.rejects(unconfirmed.client.open(title, assert.fail), AudioConversionError)
  assert.equal(unconfirmed.requests.at(-1).MaxAudioChannels, 2)
})

test('Off is source-specific even when the saved cut cannot be refreshed', async () => {
  const { client } = fixture({ trackProfile: profile })
  client.picks.save(title, 'main', { subtitle: null })
  client.versions = async () => { throw new Error('metadata unavailable') }
  const off = await client.open(title, assert.fail)
  assert.equal(off.selection.subtitle, -1)
  client.picks.save(title, 'other', { subtitle: null })
  const auto = await client.open(title, assert.fail)
  assert.equal(auto.selection.subtitle, 3)
})
