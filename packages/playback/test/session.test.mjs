import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { canAutoPlay, segmentAction } from '../src/segments.ts'
import { activeCues, parseWebVtt } from '../src/webvtt.ts'
import { moviePlayback, movieSources, videoSpec } from '../src/movieOptions.ts'
import { debugTrackList, sourceMediaInfo, transcodeDetails } from '../src/playbackInformation.ts'
import { Api } from '@jellyfin/sdk'
import axios from 'axios'
import { buildClient, connect, BitrateLimitError, AudioConversionError, HdrConversionError } from '../src/index.ts'

async function fixture(t, { direct = true, platform = 'web', container = 'mp4', playlist, streams, versions, supports, policy, configuration, directStreamOnly = false, failStop = false, episodes, nextUp, markers, extended } = {}) {
  const events = []
  const server = createServer(async (request, response) => {
    const { pathname, searchParams } = new URL(request.url, 'http://localhost')
    let body = ''
    for await (const chunk of request) body += chunk
    events.push({ path: pathname, method: request.method, searchParams, data: body && JSON.parse(body), auth: request.headers.authorization })
    const routes = {
      '/jf/Users/AuthenticateByName': { User: { Id: 'u1', Policy: policy, Configuration: configuration }, AccessToken: 'test-session' },
      '/jf/Shows/NextUp': nextUp ? { Items: nextUp } : undefined,
      '/jf/Shows/show/Episodes': searchParams.has('startIndex') ? {
        Items: episodes.slice(+searchParams.get('startIndex'), +searchParams.get('startIndex') + +searchParams.get('limit')),
        TotalRecordCount: episodes.length
      } : { Items: episodes },
      '/jf/MediaSegments/extended': { Items: [{ ItemId: 'extended', Type: 'Intro', StartTicks: 0, EndTicks: 50_000_000 }] },
      '/jf/MediaSegments/one': { Items: markers },
      '/jf/SiarrLayout/v1/rows/mixed/items': { items: [], sourceTypes: [] },
      '/jf/Items': { Items: episodes ?? [{ Id: 'film', Name: 'Probe', MediaSourceCount: versions?.length,
        MediaSources: searchParams.has('ids') ? versions : undefined, UserData: { PlaybackPositionTicks: 125000000 } }] },
      '/jf/Items/extended': extended ?? { Id: 'extended', UserData: { PlaybackPositionTicks: 270000000 } },
      '/jf/Items/film/PlaybackInfo': {
        PlaySessionId: 'play-id',
        MediaSources: versions ?? [{
          Id: 'media-id', MediaStreams: streams, Container: container, SupportsDirectPlay: direct,
          SupportsDirectStream: directStreamOnly, SupportsTranscoding: !!playlist && !directStreamOnly,
          TranscodingUrl: typeof playlist === 'function' ? playlist(events.at(-1).data) : playlist, TranscodingSubProtocol: 'hls'
        }]
      }
    }
    if (routes[pathname]) {
      response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify(routes[pathname]))
    } else if (failStop && pathname === '/jf/Sessions/Playing/Stopped') {
      response.writeHead(500).end()
    } else {
      response.writeHead(pathname.startsWith('/jf/Sessions/') || pathname === '/jf/Videos/ActiveEncodings' ? 204 : 404).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const base = 'http://127.0.0.1:' + server.address().port + '/jf/'
  const client = await connect(base, 'demo', 'fixture', 'node', platform, supports)
  const [title] = await client.titles()
  return { client, title, events, base }
}

test('recent shelves and composite feeds honour the current Jellyfin user before paging', async t => {
  const signal = new AbortController().signal
  for (const hide of [true, false]) {
    const { client, events } = await fixture(t, { episodes: [], configuration: { HidePlayedInLatest: hide } })
    const recent = { kind: 'RecentlyAdded', parentId: 'movies', limit: 12 }
    const expected = hide ? 'false' : null
    const query = () => events.at(-1).searchParams
    await client.library.shelf('recent', signal)
    assert.equal(query().get('isPlayed'), expected)
    await client.library.managed(recent, signal)
    assert.equal(query().get('isPlayed'), expected)
    await client.library.explorePage({ row: recent }, 100, signal)
    assert.equal(query().get('startIndex'), '100')
    assert.equal(query().get('isPlayed'), expected)
    await client.library.managed({ kind: 'Composite', compositeId: 'mixed', limit: 100 }, signal)
    assert.equal(query().get('hidePlayed'), String(hide))
    assert.equal(query().get('limit'), '100')
    await client.library.managed({ ...recent, kind: 'RecentlyReleased' }, signal)
    assert.equal(query().has('isPlayed'), false)
    await client.library.shelf('saved', signal)
    assert.equal(query().has('isPlayed'), false)
  }
})

test('verified Android decoders enable full FFmpeg audio tracks across containers without broadening Apple or MPV when off', async t => {
  const policy = { EnableAudioPlaybackTranscoding: false }
  const main = { Type: 'Audio', Codec: 'flac', Channels: 2, Index: 1, IsDefault: true }
  const streams = [main, { ...main, IsDefault: false, Codec: 'opus', Index: 2 }]
  const { client, title, events } = await fixture(t, { platform: 'android', container: 'mkv', streams, policy })
  client.setLocalAudio(['flac', 'opus', 'unverified'])
  for (const tracks of [{}, { audio: 1 }]) {
    const stream = await client.open(title, assert.fail, false, 'media-id', tracks)
    const body = events.at(-1).data
    assert.equal(body.EnableDirectPlay, true)
    assert.match(body.DeviceProfile.DirectPlayProfiles[0].Container, /\bmkv\b/)
    assert.match(body.DeviceProfile.DirectPlayProfiles[0].AudioCodec, /\bflac\b/)
    assert.match(body.DeviceProfile.DirectPlayProfiles[0].AudioCodec, /\bopus\b/)
    assert.doesNotMatch(body.DeviceProfile.DirectPlayProfiles[0].AudioCodec, /unverified/)
    assert.equal(body.DeviceProfile.CodecProfiles[0].Conditions[0].Value, '8')
    assert.match(body.DeviceProfile.TranscodingProfiles[0].AudioCodec, /^aac,ac3,eac3,flac,opus$/)
    assert.equal(stream.hls, false)
    assert.equal(stream.mpvContainer, undefined)
    assert.equal(stream.requiresMpvAudio, false)
    assert.deepEqual(stream.audioTracks.map(track => track.index), [1, 2])
    await stream.stop()
  }
  main.Channels = 6
  const surroundFlac = await client.open(title, assert.fail)
  assert.equal(surroundFlac.hls, false)
  await surroundFlac.stop()
  main.Channels = 9
  await assert.rejects(client.open(title, assert.fail, false, 'media-id', { audio: 1 }), AudioConversionError)
  main.Channels = 2
  for (const capability of [false, true, ['opus']]) {
    client.setLocalAudio(capability)
    await assert.rejects(client.open(title, assert.fail, false, 'media-id', { audio: 1 }), AudioConversionError)
  }
  const off = await fixture(t, { platform: 'android', container: 'mkv', streams, policy, direct: false })
  off.client.setLocalAudio(false)
  await assert.rejects(off.client.open(off.title, assert.fail), AudioConversionError)
  const apple = await fixture(t, { platform: 'apple', container: 'mp4', streams, policy })
  apple.client.setLocalAudio(['flac'])
  await assert.rejects(apple.client.open(apple.title, assert.fail), AudioConversionError)
})

test('probed Android FFmpeg surround supports 5.1, 7.1, high sample rates, DTS-HD MA and TrueHD Atmos', async t => {
  const main = { Type: 'Audio', Codec: 'flac', Channels: 6, ChannelLayout: '5.1', SampleRate: 48000, Index: 1, IsDefault: true }
  const { client, title, events } = await fixture(t, { platform: 'android', container: 'mkv', streams: [main],
    policy: { EnableAudioPlaybackTranscoding: false } })
  for (const Codec of ['flac', 'dts', 'dca', 'truehd', 'mlp', 'alac', 'opus', 'vorbis']) {
    const track = { ...main, Codec, Profile: null, ChannelLayout: Codec === 'flac' ? '5.1' : '5.1(side)' }
    Object.assign(main, track)
    client.setLocalAudio(true)
    await assert.rejects(client.open(title, assert.fail), AudioConversionError)
    client.setLocalAudio([Codec])
    for (const variant of [
      {},
      { Channels: 8, ChannelLayout: '7.1' },
      { SampleRate: 96000 },
      ...(Codec === 'dts' ? [{ Profile: 'DTS-HD MA', Channels: 8 }] : []),
      ...(Codec === 'truehd' ? [{ Profile: 'Dolby TrueHD + Dolby Atmos', Channels: 8 }] : [])
    ]) {
      Object.assign(main, track, variant)
      const stream = await client.open(title, assert.fail, false, 'media-id', { audio: 1 })
      const { DeviceProfile } = events.at(-1).data
      assert.match(DeviceProfile.DirectPlayProfiles[0].AudioCodec, new RegExp('\\b' + Codec + '\\b'))
      assert.equal(DeviceProfile.CodecProfiles[0].Conditions[0].Value, '8')
      assert.equal(stream.hls, false)
      assert.equal(stream.requiresMpvAudio, false)
      await stream.stop()
    }
    Object.assign(main, track, { Channels: 9 })
    await assert.rejects(client.open(title, assert.fail, false, 'media-id', { audio: 1 }), AudioConversionError)
    Object.assign(main, track)
  }
})

test('embedded MPV accepts direct stereo and 5.1 with the correct embedded track and defers large frames', async t => {
  for (const [width, channels, eligible] of [[1920, 2, true], [1280, 6, true], [3840, 2, false]]) {
    const { client, title } = await fixture(t, { platform: 'android', streams: [
      { Type: 'Video', Codec: 'h264', Width: width, Height: 1080, Index: 0 },
      { Type: 'Audio', Codec: 'aac', Channels: 2, IsExternal: true, Index: 1 },
      { Type: 'Audio', Codec: 'aac', Channels: 2, Index: 3 },
      { Type: 'Audio', Codec: 'aac', Channels: channels, IsDefault: true, Index: 5 }
    ] })
    client.setLocalAudio(true)
    const stream = await client.open(title, assert.fail)
    assert.equal(stream.mpvContainer, eligible ? 'mp4' : undefined)
    assert.deepEqual(stream.mpvAudio, eligible ? { channels, codec: 'aac', track: 2, side: false } : undefined)
    await stream.stop()
  }
})

test('MPV can process direct 5.1 with ExoPlayer FFmpeg off but its fallback still requests stereo', async t => {
  const { client, title, events } = await fixture(t, { platform: 'android', streams: [
    { Type: 'Video', Codec: 'h264', Width: 1280, Height: 720, Index: 0 },
    { Type: 'Audio', Codec: 'aac', Channels: 6, ChannelLayout: '5.1', Index: 1, IsDefault: true }
  ], playlist: () => 'master.m3u8?AudioCodec=aac&TranscodingMaxAudioChannels=2&AudioStreamIndex=1' })
  client.setLocalAudio(false)
  client.setTrackPreferences({ preferMpv: true, subtitleMode: 'none' }, true)
  const file = await client.open(title, assert.fail)
  assert.equal(file.mpvAudio.channels, 6)
  assert.equal(file.requiresMpvAudio, true)
  const fallback = await client.open(title, assert.fail, false, file.sourceId, file.selection, file.intent, 'media3')
  assert.equal(fallback.hls, true)
  assert.equal(fallback.mpvContainer, undefined)
  const [first, retry] = events.filter(e => e.path.endsWith('/PlaybackInfo')).map(e => e.data)
  assert.equal(first.DeviceProfile.CodecProfiles[0].Conditions[0].Value, '8')
  assert.equal(first.DeviceProfile.TranscodingProfiles[0].MaxAudioChannels, '2')
  assert.equal(retry.MaxAudioChannels, 2)
  assert.equal(retry.EnableDirectPlay, false)
  await file.stop()
  await fallback.stop()
})

test('an ineligible MPV picture falls back to the device audio profile before starting playback', async t => {
  const { client, title, events } = await fixture(t, { platform: 'android', streams: [
    { Type: 'Video', Codec: 'h264', Width: 3840, Height: 2160, Index: 0 },
    { Type: 'Audio', Codec: 'aac', Channels: 2, Index: 1, IsDefault: true }
  ] })
  client.setLocalAudio({ canPassAc3: async () => true })
  client.setTrackPreferences({ preferMpv: true, subtitleMode: 'none' }, true)
  const file = await client.open(title, assert.fail)
  assert.equal(file.mpvContainer, undefined)
  assert.equal(file.requiresMpvAudio, false)
  const profiles = events.filter(e => e.path.endsWith('/PlaybackInfo')).map(e =>
    e.data.DeviceProfile.DirectPlayProfiles.map(p => p.AudioCodec))
  assert.match(profiles[0][0], /^aac,.*dts.*truehd/)
  assert.deepEqual(profiles[1], ['aac', 'ac3'])
  await file.stop()
})

test('MPV alternate audio requires native opt-in and falls back to the same paused muxed track', async t => {
  const { client, title, events } = await fixture(t, { platform: 'android', streams: [
    { Type: 'Video', Codec: 'h264', Width: 1920, Height: 1080, Index: 0 },
    { Type: 'Audio', Codec: 'aac', Channels: 2, Index: 5, Language: 'fra' },
    { Type: 'Audio', Codec: 'aac', Channels: 2, Index: 2, IsExternal: true },
    { Type: 'Audio', Codec: 'aac', Channels: 2, Index: 1, IsDefault: true, Language: 'eng' },
    { Type: 'Subtitle', Codec: 'srt', Index: 3, IsExternal: true }
  ], playlist: q => 'master.m3u8?VideoCodec=h264&AudioStreamIndex=' + q.AudioStreamIndex })
  const prefs = { preferMpv: true, subtitleMode: 'none' }
  client.setTrackPreferences(prefs)
  const first = await client.open(title, assert.fail, false, 'media-id', { audio: 5 })
  assert.equal(first.hls, true)
  await first.stop()
  client.setTrackPreferences(prefs, true)
  const direct = await client.open(title, assert.fail, false, 'media-id', { audio: 5 })
  assert.equal(direct.requiresMpvAudio, true)
  assert.equal(direct.mpvAudio.track, 2)
  assert.equal(direct.externalContainer, undefined)
  direct.playing()
  direct.progress(24, true)
  const retry = await client.open(title, assert.fail, false, direct.sourceId, direct.selection, direct.intent, 'media3')
  retry.handoff(direct)
  assert.equal(retry.hls, true)
  assert.equal(retry.mpvContainer, undefined)
  assert.equal(retry.startPaused, true)
  assert.equal(retry.position, 24)
  retry.playing(true)
  await retry.stop()
  assert.deepEqual(events.filter(e => e.path === '/jf/Sessions/Playing').map(e => e.data.AudioStreamIndex), [5, 5])
  const sub = await client.open(title, assert.fail, false, 'media-id', { audio: 5, subtitle: 3 })
  assert.equal(sub.hls, true)
  assert.equal(sub.mpvContainer, undefined)
  await sub.stop()
})

test('large MPV frames need confirmed hardware for the selected video', async t => {
  for (const hardware of [false, true]) {
    const { client, title } = await fixture(t, { platform: 'android', streams: [
      { Type: 'Video', Codec: 'h264', Width: 3840, Height: 2160, Index: 0,
        BitDepth: 8, PixelFormat: 'yuv420p', Profile: 'High', RealFrameRate: 24 },
      { Type: 'Audio', Codec: 'aac', Channels: 2, Index: 1 }
    ], supports: async v => v.hardwareOnly && v.width === 3840 && v.fps === 24 && hardware })
    client.setTrackPreferences({ preferMpv: true, subtitleMode: 'none' }, true)
    const stream = await client.open(title, assert.fail)
    assert.equal(stream.mpvContainer, hardware ? 'mp4' : undefined)
    assert.equal(stream.mpvHardwareOnly, hardware)
    await stream.stop()
  }
})

test('external players only receive fresh Android direct streams with no custom track selection', async t => {
  const { client, title } = await fixture(t, { platform: 'android', container: 'mkv',
    streams: [{ Type: 'Subtitle', Index: 1, Codec: 'srt', Language: 'spa' }] })
  const first = await client.open(title, assert.fail)
  assert.equal(first.externalContainer, 'mkv')
  const sub = await client.open(title, assert.fail, false, first.sourceId, { subtitle: 1 })
  assert.equal(sub.externalContainer, undefined)
  const retry = await client.open(title, assert.fail)
  retry.handoff(first)
  assert.equal(retry.externalContainer, undefined)
  await sub.stop()
  await retry.stop()
})

test('prefixed server, negotiated direct source, resume, ordered progress and one final stop', async t => {
  const { client, title, events, base } = await fixture(t)
  assert.equal(title.resume, 12.5)
  const errors = []
  const stream = await client.open(title, () => errors.push('report'))
  assert.equal(events[2].data.StartTimeTicks, 125000000)
  assert.equal(events[2].data.DeviceProfile.DirectPlayProfiles[0].VideoCodec, 'h264')
  assert.ok(stream.nativeSource.uri.startsWith(base + 'Videos/film/stream?'))
  assert.equal(stream.nativeSource.uri.includes('test-session'), false)
  assert.match(stream.nativeSource.headers.Authorization, /test-session/)
  assert.equal(new URL(stream.browserUrl).searchParams.get('api_key'), 'test-session')
  stream.playing()
  stream.progress(13)
  stream.progress(24, true, true)
  stream.progress(25.125)
  const stopping = stream.stop()
  stream.playing()
  stream.progress(50, false, true)
  await Promise.all([stopping, stream.stop()])
  await client.logout()
  assert.deepEqual(errors, [])
  assert.deepEqual(events.slice(3).map(e => e.path), [
    '/jf/Sessions/Playing', '/jf/Sessions/Playing/Progress',
    '/jf/Sessions/Playing/Stopped', '/jf/Sessions/Logout'
  ])
  for (const event of events.slice(3, 6)) {
    assert.equal(event.data.MediaSourceId, 'media-id')
    assert.equal(event.data.PlaySessionId, 'play-id')
    assert.match(event.auth, /test-session/)
  }
  assert.equal(events[4].data.IsPaused, true)
  assert.equal(events[5].data.PositionTicks, 251250000)
})

test('refuses a source that requires conversion without posting playback events', async t => {
  const { client, title, events } = await fixture(t, { direct: false })
  await assert.rejects(client.open(title, assert.fail), /No compatible/)
  assert.equal(events.length, 3)
})

test('rejects ambiguous server addresses before authentication', async () => {
  for (const url of ['file:///tmp/media', 'https://test:pass@invalid.example', 'https://example.org/?token=x']) {
    await assert.rejects(connect(url, 'demo', '', 'node'), /Invalid Jellyfin/)
  }
})

test('Android accepts compatible containers directly without opening a server encoder', async t => {
  for (const container of ['mkv', 'webm', 'mov', 'm4v', 'ts', 'avi', 'vob', 'ogv', 'wmv']) {
    const { client, title, events } = await fixture(t, { platform: 'android', container })
    const stream = await client.open(title, assert.fail)
    const containers = events[2].data.DeviceProfile.DirectPlayProfiles[0].Container.split(',')
    assert.ok(containers.includes(container), container)
    assert.equal(stream.hls, false)
    await stream.stop()
    assert.equal(events.length, 3)
  }
})

test('Apple requests MP4/MOV direct play, native Dolby audio, client-side WebVTT text subtitles, and server burn-in when requested', async t => {
  const streams = [{ Type: 'Subtitle', Index: 4, Codec: 'srt' }, { Type: 'Subtitle', Index: 5, Codec: 'ass' }]
  const direct = await fixture(t, { platform: 'apple', streams })
  const film = await direct.client.open(direct.title, assert.fail)
  const profile = direct.events[2].data.DeviceProfile
  assert.equal(profile.DirectPlayProfiles[0].Container, 'mp4,mov,m4v')
  assert.equal(profile.DirectPlayProfiles[0].VideoCodec, 'h264')
  assert.equal(profile.DirectPlayProfiles[0].AudioCodec, 'aac,ac3,eac3')
  assert.deepEqual(profile.SubtitleProfiles, [{ Format: 'vtt', Method: 'External' }])
  assert.equal(film.hls, false)
  assert.match(film.nativeSource.headers.Authorization, /test-session/)
  assert.deepEqual(film.subtitleOptions.map(option => [option.index, option.burn]), [[4, false], [5, true], [5, false]])
  await film.stop()

  const mkv = await fixture(t, { platform: 'apple', container: 'mkv', streams,
    playlist: '/videos/film/master.m3u8?ApiKey=old' })
  const hls = await mkv.client.open(mkv.title, assert.fail)
  assert.equal(hls.nativeSource.type, 'm3u8')
  assert.doesNotMatch(hls.nativeSource.uri, /ApiKey|test-session/i)
  await hls.stop()
  const textSub = await mkv.client.open(mkv.title, assert.fail, false, 'media-id', { subtitle: 4 })
  assert.equal(textSub.burn, false)
  assert.match(textSub.subtitleUri, /Subtitles\/4\/0\/Stream\.vtt$/)
  assert.equal(mkv.events.at(-1).data.AllowVideoStreamCopy, true)
  await textSub.stop()
  const burned = await fixture(t, { platform: 'apple', container: 'mkv', streams,
    playlist: '/videos/film/master.m3u8?ApiKey=old&SubtitleMethod=Encode&SubtitleStreamIndex=5' })
  const serverSub = await burned.client.open(burned.title, assert.fail, false, 'media-id', { subtitle: 5, burn: true })
  assert.equal(serverSub.burn, true)
  assert.equal(serverSub.subtitleUri, undefined)
  assert.equal(burned.events.at(-1).data.AllowVideoStreamCopy, false)
  await serverSub.stop()
})

test('parseWebVtt and activeCues parse cues, strip tags, skip notes, and apply subtitle delay', () => {
  const sample = [
    'WEBVTT',
    '',
    'NOTE ignored comment',
    '',
    'STYLE',
    '::cue { color: white; }',
    '',
    '1',
    '00:00:01.000 --> 00:00:03.500 align:center',
    '<i>Hello &amp; welcome</i>',
    'Second line',
    '',
    '00:02.500 --> 00:05.000',
    '{\\an8}Overlapping &quot;cue&quot;'
  ].join('\r\n')
  const cues = parseWebVtt(sample)
  assert.equal(cues.length, 2)
  assert.equal(activeCues(cues, 0.5), '')
  assert.equal(activeCues(cues, 1.5), 'Hello & welcome\nSecond line')
  assert.equal(activeCues(cues, 3.0), 'Hello & welcome\nSecond line\nOverlapping "cue"')
  assert.equal(activeCues(cues, 1.5, 1000), '')
  assert.equal(activeCues(cues, 2.0, 1000), 'Hello & welcome\nSecond line')
  assert.equal(activeCues(cues, 0.6, -500), 'Hello & welcome\nSecond line')
})

test('web MKV uses a prefixed HLS playlist and cleans up even before first frame', async t => {
  const playlist = '/videos/film/master.m3u8?VideoCodec=h264&ApiKey=old&PlaySessionId=play-id'
  const { client, title, events, base } = await fixture(t, { container: 'mkv', playlist })
  const stream = await client.open(title, assert.fail)
  assert.equal(stream.hls, true)
  assert.equal(events[2].data.AllowVideoStreamCopy, true)
  assert.equal(events[2].data.DeviceProfile.TranscodingProfiles[0].Protocol, 'hls')
  assert.equal(stream.nativeSource.uri, base + 'videos/film/master.m3u8?VideoCodec=h264&PlaySessionId=play-id')
  assert.equal(new URL(stream.browserUrl).searchParams.get('ApiKey'), 'test-session')
  await Promise.all([stream.stop(), stream.stop()])
  assert.equal(events.length, 4)
  const cleanup = events.at(-1)
  assert.equal(cleanup.method, 'DELETE')
  assert.equal(cleanup.path, '/jf/Videos/ActiveEncodings')
  assert.equal(cleanup.searchParams.get('PlaySessionId'), 'play-id')
  assert.ok(cleanup.searchParams.get('DeviceId')?.startsWith('siarr-'))
  assert.match(cleanup.auth, /test-session/)
})

test('playback information exposes source facts and known reasons without signed data', async t => {
  const { client, title } = await fixture(t, {
    direct: false,
    playlist: '/videos/film/master.m3u8?TranscodeReasons=VideoCodecNotSupported,secret&Token=private',
    streams: [{ Type: 'Video', Codec: 'mpeg2video', Width: 720, Height: 576, AverageFrameRate: 25,
      Title: 'private', Path: '/secret' }, { Type: 'Audio', Index: 0, Codec: 'aac', Channels: 2 }]
  })
  const stream = await client.open(title, assert.fail)
  stream.setPlaybackRate(1.25)
  const info = Object.fromEntries(stream.playbackInfo.map(({ label, value }) => [label, value]))
  assert.equal(info['Play method'], 'Transcode · HLS')
  assert.equal(info.Reason, 'Video codec not supported')
  assert.match(info['Source video'], /720 × 576 · 25 fps/)
  assert.equal(info['Audio track'], '#0 · AAC · 2 ch')
  assert.equal(info.Subtitles, 'Off')
  assert.equal(info.Speed, '1.25×')
  assert.doesNotMatch(JSON.stringify(info), /private|secret|test-session|media-id|play-id|master.m3u8/i)
  await stream.stop()
})

test('an oversized static file cannot bypass a lower bitrate preference', async t => {
  const versions = [{ Id: 'film', Container: 'mp4', SupportsDirectPlay: true, Bitrate: 8_000_000 }]
  const { client, title } = await fixture(t, { versions })
  client.setMaxBitrate(3_000_000)
  await assert.rejects(client.open(title, assert.fail), BitrateLimitError)
  Object.assign(versions[0], { SupportsTranscoding: true,
    TranscodingUrl: '/videos/film/master.m3u8?TranscodeReasons=ContainerBitrateExceedsLimit' })
  const limited = await client.open(title, assert.fail)
  assert.equal(limited.hls, true)
  await limited.stop()
  client.setMaxBitrate(8_000_000)
  const direct = await client.open(title, assert.fail)
  assert.equal(direct.hls, false)
  await direct.stop()
})

test('direct playback, audio changes and HLS recovery respect the active profile limit', async t => {
  const { client, title, events } = await fixture(t, {
    streams: [{ Type: 'Audio', Codec: 'aac', Index: 2, Channels: 2 }],
    playlist: '/jf/videos/film/master.m3u8?AudioStreamIndex=2'
  })
  client.setMaxBitrate(750_000)
  for (const [force, tracks] of [[false, {}], [false, { audio: 2 }], [true, { audio: 2 }]]) {
    const stream = await client.open(title, assert.fail, force, 'media-id', tracks)
    const body = events.at(-1).data
    assert.equal(body.MaxStreamingBitrate, 750_000)
    assert.equal(body.DeviceProfile.MaxStreamingBitrate, 750_000)
    assert.equal(body.DeviceProfile.MaxStaticBitrate, 750_000)
    assert.equal(stream.hls, tracks.audio === 2)
    assert.equal(stream.playbackInfo.find(row => row.label === 'Requested limit').value, '750 kbps')
    if (force) assert.match(stream.route, /750 kbps/)
    await stream.stop()
  }
})

test('one-off episode playback respects the bitrate and leaves the saved player unchanged', async t => {
  const { client, title, events } = await fixture(t, { platform: 'android',
    playlist: '/jf/videos/film/master.m3u8?allowVideoStreamCopy=false&VideoCodec=h264',
    streams: [{ Type: 'Video', Codec: 'h264', Width: 1280, Height: 720, Index: 0 },
      { Type: 'Audio', Codec: 'aac', Channels: 2, Index: 1, IsDefault: true }] })
  client.setMaxBitrate(8_000_000)
  client.setTrackPreferences({ preferMpv: true, subtitleMode: 'none' }, true)
  const converted = await client.open({ ...title, playWith: 'transcode' }, assert.fail)
  assert.equal(converted.hls, true)
  assert.equal(events.at(-1).data.MaxStreamingBitrate, 8_000_000)
  assert.equal(events.at(-1).data.AllowVideoStreamCopy, false)
  assert.equal(converted.externalContainer, undefined)
  converted.playing()
  await converted.stop()
  assert.equal(client.picks.serialize(), null)
  const exo = await client.open({ ...title, playWith: 'exo' }, assert.fail)
  assert.equal(exo.mpvContainer, undefined)
  assert.equal(exo.hls, false)
  await exo.stop()
  const normal = await client.open(title, assert.fail)
  assert.equal(normal.mpvContainer, 'mp4')
  await normal.stop()
})

test('forced HLS preserves version, disables video copy and cleans up after a failed stop report', async t => {
  const { client, title, events } = await fixture(t, {
    playlist: '/jf/videos/film/master.m3u8?allowVideoStreamCopy=false', failStop: true
  })
  let failures = 0
  const stream = await client.open(title, () => { failures++ }, true, 'media-id')
  const body = events[2].data
  assert.equal(body.EnableDirectPlay, false)
  assert.equal(body.MediaSourceId, 'media-id')
  assert.equal(body.AllowVideoStreamCopy, false)
  assert.equal(body.MaxStreamingBitrate, 1_000_000)
  assert.equal(new URL(stream.browserUrl).pathname, '/jf/videos/film/master.m3u8')
  stream.playing()
  stream.progress(42, true, true)
  await stream.stop()
  assert.equal(events[3].data.PlayMethod, 'Transcode')
  assert.equal(events[4].data.PositionTicks, 420000000)
  assert.equal(failures, 1)
  assert.equal(events.at(-1).path, '/jf/Videos/ActiveEncodings')
})

test('rejects off-server HLS URLs before attaching authorization', async t => {
  const { client, title } = await fixture(t, { direct: false, playlist: '//elsewhere.invalid/master.m3u8' })
  await assert.rejects(client.open(title, assert.fail), /Invalid Jellyfin playlist/)
})

test('switching tracks uses Jellyfin indices, preserves resume and reports subtitle zero distinctly from Off', async t => {
  const { client, title, events, base } = await fixture(t, {
    configuration: { SubtitleMode: 'None' },
    playlist: '/videos/film/master.m3u8?AudioStreamIndex=7',
    streams: [
      { Type: 'Subtitle', Index: 0, Codec: 'subrip', IsExternal: true, Language: 'fra' },
      { Type: 'Audio', Index: 2, Language: 'eng', IsDefault: true },
      { Type: 'Audio', Index: 7, Language: 'spa' },
      { Type: 'Subtitle', Index: 9, IsTextSubtitleStream: true, IsForced: true },
      { Type: 'Subtitle', Index: 10, IsTextSubtitleStream: false }
    ]
  })
  const first = await client.open(title, assert.fail)
  assert.deepEqual(first.selection, { audio: 2, subtitle: -1 })
  assert.equal(first.subtitleUri, undefined)
  assert.deepEqual(first.subtitleTracks.map(t => t.index), [0, 9])
  assert.match(first.subtitleTracks[1].label, /Forced/)
  first.playing()
  const next = await client.open(title, assert.fail, false, first.sourceId, { audio: 7, subtitle: 0 })
  const body = events.filter(e => e.path.endsWith('/PlaybackInfo')).at(-1).data
  assert.equal(body.MediaSourceId, first.sourceId)
  assert.equal(body.EnableDirectPlay, false)
  assert.equal(body.AllowVideoStreamCopy, true)
  assert.equal(body.AudioStreamIndex, 7)
  assert.equal(body.SubtitleStreamIndex, -1)
  assert.equal(body.StartTimeTicks, 125000000)
  assert.equal(next.subtitleUri, base + 'Videos/film/media-id/Subtitles/0/0/Stream.vtt')
  assert.equal(new URL(next.browserSubtitleUrl).searchParams.get('ApiKey'), 'test-session')
  // The original player can advance or pause while negotiation is pending.
  first.progress(18.75, true, true)
  next.handoff(first)
  assert.equal(next.item.resume, 18.75)
  assert.equal(next.startPaused, true)
  next.setPlaybackRate(1.25)
  next.playing(next.startPaused)
  next.setPlaybackRate(1.5)
  next.progress(21, false, true)
  await next.stop()
  const reports = events.filter(e => e.path.startsWith('/jf/Sessions/')).map(e => e.data)
  assert.equal(reports[2].PositionTicks, 187500000)
  assert.equal(reports[3].PositionTicks, 187500000)
  assert.equal(reports[3].IsPaused, true)
  assert.equal(reports[3].PlaybackRate, 1.25)
  assert.equal(reports[4].PlaybackRate, 1.5)
  assert.equal(reports[4].PositionTicks, 187500000)
  assert.equal(reports[5].PlaybackRate, 1.5)
  for (const event of reports.slice(3, 6)) {
    assert.equal(event.AudioStreamIndex, 7)
    assert.equal(event.SubtitleStreamIndex, 0)
  }
  await assert.rejects(client.open(title, assert.fail, false, first.sourceId, { subtitle: 10 }), /unavailable/)
  await assert.rejects(client.open(title, assert.fail, false, first.sourceId, { audio: 2 }), /confirm/)
})

test('Android prefers authenticated VTT and requires confirmed rendering only for explicit server mode', async t => {
  const streams = [{ Type: 'Subtitle', Index: 0, Codec: 'subrip', IsExternal: true }]
  const { client, title, events } = await fixture(t, {
    platform: 'android', streams, playlist: '/videos/film/master.m3u8?SubtitleStreamIndex=0&SubtitleMethod=Encode'
  })
  const native = await client.open(title, assert.fail, false, 'media-id', { subtitle: 0 })
  assert.equal(native.hls, false)
  assert.equal(events[2].data.SubtitleStreamIndex, -1)
  assert.equal(events[2].data.AllowVideoStreamCopy, true)
  assert.match(native.subtitleUri, /Subtitles\/0\/0\/Stream.vtt$/)
  assert.equal(native.subtitleUri.includes('test-session'), false)
  await native.stop()
  const stream = await client.open(title, assert.fail, false, 'media-id', { subtitle: 0, burn: true })
  assert.equal(stream.hls, true)
  assert.equal(stream.subtitleUri, undefined)
  assert.equal(events[3].data.SubtitleStreamIndex, 0)
  assert.equal(events[3].data.AllowVideoStreamCopy, false)
  await stream.stop()
  const missing = await fixture(t, { platform: 'android', streams, playlist: '/videos/film/master.m3u8' })
  await assert.rejects(missing.client.open(title, assert.fail, false, 'media-id', { subtitle: 0, burn: true }), /confirm subtitle/)
})

test('only advertise a supported HEVC or AV1 stream for its verified source, never for forced conversion', async t => {
  for (const codec of ['hevc', 'av1']) {
    const streams = [{ Type: 'Video', Codec: codec, Width: 1920, Height: 1080, BitDepth: 10,
      AverageFrameRate: 24, Profile: codec === 'hevc' ? 'Main 10' : 'Main', PixelFormat: 'yuv420p10le' }]
    const { client, title, events } = await fixture(t, {
      streams, playlist: '/videos/film/master.m3u8', supports: async video => video.bitDepth === 10 && video.codec === codec
    })
    const stream = await client.open(title, assert.fail)
    assert.equal(events[3].data.MediaSourceId, 'media-id')
    assert.equal(events[3].data.DeviceProfile.DirectPlayProfiles[0].VideoCodec, codec)
    assert.equal(events[3].data.DeviceProfile.TranscodingProfiles[0].Container, 'mp4')
    assert.equal(stream.hls, false)
    await stream.stop()
    const forced = await client.open(title, assert.fail, true, 'media-id')
    assert.equal(events.at(-1).data.DeviceProfile.TranscodingProfiles[0].VideoCodec, 'h264')
    assert.equal(forced.hls, true)
    await forced.stop()
    const unsupported = await fixture(t, { streams, supports: async () => false })
    await assert.rejects(unsupported.client.open(title, assert.fail), /No compatible/)
    const unusual = await fixture(t, {
      streams: [{ ...streams[0], PixelFormat: 'yuv422p10le' }], supports: async () => true
    })
    await assert.rejects(unusual.client.open(title, assert.fail), /No compatible/)
  }
})

test('an MKV remux uses HLS with video copy, reports DirectStream and cleans up', async t => {
  const { client, title, events } = await fixture(t, {
    container: 'mkv', directStreamOnly: true, streams: [{ Type: 'Video', Codec: 'h264' }],
    playlist: '/videos/film/master.m3u8?VideoCodec=h264&TranscodeReasons=ContainerNotSupported'
  })
  const stream = await client.open(title, assert.fail)
  assert.equal(events[2].data.EnableDirectStream, true)
  assert.equal(events[2].data.AllowVideoStreamCopy, true)
  assert.equal(stream.hls, true)
  assert.ok(stream.playbackInfo.some(row => row.value === 'Container not supported'))
  stream.playing()
  await stream.stop()
  assert.equal(events[3].data.PlayMethod, 'DirectStream')
  assert.equal(events.at(-1).method, 'DELETE')
  await assert.rejects(client.open(title, assert.fail, true), /No compatible/)
})

test('chapters follow the selected cut and retain their image indices after invalid entries are dropped', async t => {
  const versions = [{ Id: 'film' }, { Id: 'extended', Container: 'mp4', SupportsDirectPlay: true }]
  const extended = { Id: 'extended', RunTimeTicks: 90e7, Chapters: [
    { StartPositionTicks: 40e7, Name: '  The pass  ', ImageTag: 'snow' },
    { StartPositionTicks: -1 }, { StartPositionTicks: 0 }, { StartPositionTicks: 40e7 },
    { Name: 'No time' }, { StartPositionTicks: 90e7 }
  ] }
  const { client, title, events } = await fixture(t, { versions, extended })
  title.timeline = { chapters: [{ name: 'The wrong cut', start: 0 }], sheets: {
    film: { 320: sheet }, extended: { 160: { ...sheet, Width: 160 } }
  } }
  const choice = await client.versions(title)
  const stream = await client.openVersion(choice, 'extended', assert.fail)
  const calls = events.length
  const nav = await client.navigation(stream.item, stream.sourceId, new AbortController().signal)
  assert.equal(events.length, calls, 'reuse version details')
  assert.deepEqual(nav.chapters.map(c => c.name), ['Chapter 3', 'The pass'])
  assert.equal(nav.chapterAt(39.99), nav.chapters[0])
  assert.equal(nav.chapterAt(40), nav.chapters[1])
  assert.equal(nav.chapterAt(-1), undefined)
  assert.equal(nav.chapterAt(Infinity), undefined)
  const image = new URL(nav.chapters[1].image)
  assert.equal(image.pathname, '/jf/Items/extended/Images/Chapter/0')
  assert.equal(image.searchParams.get('tag'), 'snow')
  assert.equal(image.searchParams.get('quality'), '75')
  assert.equal(image.searchParams.get('format'), 'Webp')
  assert.ok(!image.href.includes('test-session'))
  assert.equal(nav.previewAt(40).width, 160)
  await stream.stop()
})

const sheet = { Width: 320, Height: 180, TileWidth: 3, TileHeight: 2, ThumbnailCount: 11, Interval: 2000 }

test('seek thumbnails use source-specific tiles, cross sheet boundaries and clamp the last partial row', async t => {
  const { client, title, events } = await fixture(t)
  const signal = new AbortController().signal
  const item = { ...title, timeline: { chapters: [], sheets: { a: { 320: sheet, 100: { ...sheet, Interval: 0 } } } } }
  const nav = await client.navigation(item, 'a', signal)
  const before = nav.previewAt(11.999)
  assert.equal(before.column, 2)
  assert.equal(before.row, 1)
  assert.equal(new URL(before.uri).pathname, '/jf/Videos/film/Trickplay/320/0.jpg')
  const after = nav.previewAt(12)
  assert.equal(after.column, 0)
  assert.equal(after.row, 0)
  const url = new URL(after.uri)
  assert.equal(url.pathname, '/jf/Videos/film/Trickplay/320/1.jpg')
  assert.equal(url.searchParams.get('mediaSourceId'), 'a')
  assert.ok(!url.href.includes('test-session'))
  assert.deepEqual(nav.previewAt(1000), { ...after, column: 1, row: 1 })
  assert.equal(nav.previewAt(-1), undefined)
  assert.equal(nav.previewAt(NaN), undefined)
  assert.equal((await client.navigation(item, 'b', signal)).previewAt(1), undefined)
  const uncached = await client.navigation({ ...title, markerId: 'extended' }, 'extended', signal)
  assert.equal(events.at(-1).path, '/jf/Items/extended')
  assert.equal(events.at(-1).searchParams.get('userId'), 'u1')
  assert.deepEqual(uncached.chapters, [])
  assert.equal(uncached.previewAt(1), undefined)
})

test('movie menus keep indices local to a cut and reject stale, unsupported or blocked choices', () => {
  const audio = { Type: 'Audio', Language: 'eng', Index: 0, Channels: 2, Codec: 'aac' }
  const streams = [audio, { Type: 'Audio', Index: 5, Codec: 'dts', Channels: 6 },
    { Type: 'Subtitle', Index: 9, Codec: 'ass', Language: 'ita' },
    { Type: 'Subtitle', Index: 10, Codec: 'pgs', Language: 'spa' },
    { Type: 'Subtitle', Index: 11, Codec: 'unknown' }]
  const raw = [{ Id: 'first', MediaStreams: streams }, { Id: 'second', MediaStreams: [audio] }, {}]
  const sources = movieSources(raw, 'android', true)
  const forPick = pick => moviePlayback(sources, true, pick)
  assert.equal(forPick().start, undefined)
  assert.equal(forPick().menus[0].options.length, 3)
  const first = forPick().choose('Version', 'first')
  assert.deepEqual(forPick(first).menus.map(m => m.options.length), [3, 2, 5])
  const dubbed = forPick(first).choose('Audio', '0')
  const plain = forPick(dubbed).choose('Subtitles', '9:plain')
  assert.deepEqual(forPick(plain).start.tracks, { audio: 0, subtitle: 9, burn: false })
  const off = forPick(plain).choose('Subtitles', '')
  assert.equal(forPick(off).start.tracks.subtitle, -1)
  const second = forPick(plain).choose('Version', 'second')
  assert.equal(forPick(second).start.tracks.audio, undefined)
  assert.equal(forPick(second).start.tracks.subtitle, -1)
  assert.equal(forPick(forPick(second).choose('Version', '')).start, undefined)
  const stale = movieSources([{ Id: 'first', MediaStreams: [{ ...audio, Language: 'fra' }] }], 'android', false)
  assert.equal(moviePlayback(stale, true, plain).start.tracks.audio, undefined)
  assert.equal(moviePlayback(stale, true, second).start, undefined)
  assert.deepEqual(moviePlayback([], false).menus, [])
  const apple = movieSources([{ Id: 'first', MediaStreams: [...streams, { Type: 'Subtitle', Index: 8, Codec: 'srt', Language: 'eng' }] }], 'apple', false)
  assert.deepEqual(apple[0].subtitles.map(o => [o.value, o.burn]), [['8', false], ['9', true], ['9:plain', false], ['10', true]])
})

test('movie details send chosen audio and subtitles through version-specific HLS and Start over', async t => {
  const versions = [
    { Id: 'film', Name: 'Theatrical', Container: 'mp4', SupportsDirectPlay: true },
    { Id: 'extended', Name: 'Extended', Container: 'mkv', SupportsTranscoding: true,
      MediaStreams: [{ Type: 'Audio', Index: 3, Language: 'fra' }, { Type: 'Subtitle', Index: 0, Codec: 'pgs' }],
      TranscodingUrl: '/videos/film/master.m3u8?AudioStreamIndex=3&SubtitleStreamIndex=0&SubtitleMethod=Encode' }
  ]
  const { client, title, events } = await fixture(t, { versions })
  client.setMaxBitrate(5_000_000)
  const plan = moviePlayback(movieSources(versions, 'web', false), true, { sourceId: 'extended' })
  const audio = plan.choose('Audio', '3')
  const withAudio = moviePlayback(movieSources(versions, 'web', false), true, audio)
  const pick = withAudio.choose('Subtitles', '0')
  const { start } = moviePlayback(movieSources(versions, 'web', false), true, pick)
  for (const fromStart of [false, true]) {
    const stream = await client.openMovie({ ...title, fromStart }, start, assert.fail)
    const body = events.at(-1).data
    assert.equal(body.MaxStreamingBitrate, 5_000_000)
    assert.equal(body.StartTimeTicks, fromStart ? 0 : 270000000)
    assert.equal(body.MediaSourceId, 'extended')
    assert.equal(body.AudioStreamIndex, 3)
    assert.equal(body.SubtitleStreamIndex, 0)
    assert.equal(stream.burn, true)
    assert.equal(stream.hls, true)
    await stream.stop()
  }
})

test('single movie preselection uses authenticated text subtitles on direct play and keeps Off on restart', async t => {
  const streams = [{ Type: 'Subtitle', Index: 0, Codec: 'srt', Language: 'spa' }]
  const { client, title } = await fixture(t, { streams })
  const sources = movieSources([{ Id: 'media-id', MediaStreams: streams }], 'web', false)
  const pick = moviePlayback(sources, false).choose('Subtitles', '0')
  const stream = await client.openMovie(title, moviePlayback(sources, false, pick).start, assert.fail)
  assert.equal(stream.hls, false)
  assert.match(stream.subtitleUri, /\/Subtitles\/0\/0\/Stream.vtt/)
  await stream.stop()
  const off = moviePlayback(sources, false, pick).choose('Subtitles', '')
  assert.equal(moviePlayback(sources, false, off).start, undefined)
  const without = await client.open(title, assert.fail)
  assert.equal(without.selection.subtitle, -1)
  await without.stop()
})

test('version selection pins playback, fallback and audio only after the chosen file starts', async t => {
  const audio = { Type: 'Audio', Index: 2, Language: 'spa' }
  const versions = [
    { Id: 'cinema', Name: 'Cinema', Container: 'mp4', SupportsDirectPlay: true, MediaStreams: [audio] },
    { Id: 'extended', Name: 'Extended', Container: 'mkv', SupportsTranscoding: true,
      MediaStreams: [audio], TranscodingUrl: '/videos/film/master.m3u8?AudioStreamIndex=2' }
  ]
  const { client, title, events } = await fixture(t, { versions })
  assert.equal(title.versionCount, 2)
  const choice = await client.versions(title)
  assert.deepEqual(choice.versions.map(v => v.label), ['Cinema · MP4', 'Extended · MKV'])
  await assert.rejects(client.open(title, assert.fail), /Choose a version/)
  await assert.rejects(client.open(title, assert.fail, false, 'gone'), /No compatible/)
  const attempt = await client.open(title, assert.fail, false, 'cinema')
  await attempt.stop()
  assert.equal((await client.versions(title)).lastId, undefined)
  const stream = await client.open(title, assert.fail, true, 'extended', { audio: 2 })
  assert.equal(events.at(-1).data.MediaSourceId, 'extended')
  assert.equal(stream.versionLabel, 'Extended')
  stream.playing()
  stream.progress(27, true, true)
  await stream.stop()
  const reports = events.filter(e => e.path.startsWith('/jf/Sessions/'))
  assert.equal(reports.length, 3)
  for (const report of reports) assert.equal(report.data.MediaSourceId, 'extended')
  const again = await client.versions(title)
  assert.equal(again.lastId, 'extended')
  assert.deepEqual(again.versions.map(v => v.audio), [undefined, 2])
  const restarted = await client.openVersion(again, 'extended', assert.fail)
  assert.equal(restarted.item.resume, 27)
  assert.equal(events.at(-1).data.StartTimeTicks, 270000000)
  assert.equal(events.at(-1).data.AudioStreamIndex, 2)
  assert.equal(events.at(-1).data.MediaSourceId, 'extended')
  assert.deepEqual(await client.markers(restarted.item, new AbortController().signal), [{ type: 'Intro', start: 0, end: 5 }])
  await restarted.stop()
  versions[1].MediaStreams = [{ ...audio, Language: 'eng' }]
  assert.equal((await client.versions(title)).versions[1].audio, undefined)
})

test('relaunch restores explicit tracks only on the same item, source, language and render mode', async t => {
  const streams = [
    { Type: 'Audio', Index: 3, Language: 'fra', DisplayTitle: 'Stereo', Codec: 'aac', Channels: 2 },
    { Type: 'Subtitle', Index: 0, Language: 'spa', Codec: 'ass' }
  ]
  const versions = [{ Id: 'same-file', Container: 'mp4', SupportsDirectPlay: true, SupportsTranscoding: true,
    TranscodingUrl: '/videos/film/master.m3u8?AudioStreamIndex=3', MediaStreams: streams }]
  const first = await fixture(t, { versions })
  const stream = await first.client.open(first.title, assert.fail, false, 'same-file', { audio: 3, subtitle: 0, burn: false })
  assert.equal(first.client.picks.serialize(), null)
  stream.playing()
  await stream.stop()

  const { client, title } = await fixture(t, { versions })
  client.picks.restore(first.client.picks.serialize())
  assert.equal(client.picks.get('another-film'), undefined)
  const again = await client.open(title, assert.fail)
  assert.deepEqual(again.selection, { audio: 3, subtitle: 0, burn: false })
  assert.match(again.selectedSubtitleOption.label, /Plain text/)
  await again.stop()

  // Reused indices and identical display titles do not identify the same track.
  streams[0].Language = 'deu'
  streams[1].Codec = 'pgs'
  const changed = await client.open(title, assert.fail)
  assert.equal(changed.hls, false)
  assert.equal(changed.selection.subtitle, -1)
  assert.deepEqual(changed.intent, {})
  await changed.stop()
  versions[0].Id = 'replacement'
  assert.equal((await client.versions(title)).lastId, undefined)
})

test('clearing tracks and carrying automatic audio across HLS handoffs never pin it for replay', async t => {
  const versions = [{ Id: 'extended', Container: 'mp4', SupportsDirectPlay: true, SupportsTranscoding: true,
    TranscodingUrl: '/videos/film/master.m3u8?AudioStreamIndex=3',
    MediaStreams: [{ Type: 'Audio', Index: 3, Language: 'spa' }, { Type: 'Subtitle', Index: 0, Language: 'fra', Codec: 'srt' }] }]
  const { client, title } = await fixture(t, { versions })
  const previous = await client.open(title, assert.fail, false, 'extended', { audio: 3 })
  previous.playing()
  await previous.stop()
  const reset = await client.openVersion(await client.versions(title), 'extended', assert.fail, false, {})
  assert.equal(reset.hls, false)
  reset.playing()
  await reset.stop()
  assert.equal(client.picks.serialize(), null)
  const subtitles = await client.open(title, assert.fail, false, 'extended', { audio: 3, subtitle: 0 }, { subtitle: 0 })
  subtitles.playing()
  await subtitles.stop()
  assert.equal(client.picks.get(title.id).audio, undefined)
  assert.equal(client.picks.get(title.id).subtitle.value, '0')
})

test('episode preferences remap languages across files without pinning inherited choices or stealing other profiles', async t => {
  const source = { Id: 'original', MediaStreams: [
    { Type: 'Audio', Index: 4, Language: 'fra', Channels: 2 },
    { Type: 'Subtitle', Index: 5, Codec: 'srt', Language: 'spa', IsExternal: true }
  ] }
  const previous = { id: 'prior', type: 'Episode', seriesId: 'show', seasonId: 'season' }
  const streams = [
    { Type: 'Audio', Index: 4, Language: 'deu' },
    { Type: 'Subtitle', Index: 5, Codec: 'srt', Language: 'spa', IsForced: true },
    { Type: 'Audio', Index: 6, Language: 'fra', Title: 'Director commentary' },
    { Type: 'Audio', Index: 7, Language: 'FRA', Channels: 2, Codec: 'aac' },
    { Type: 'Subtitle', Index: 9, Codec: 'srt', Language: 'spa', IsExternal: true }
  ]
  const versions = [{ Id: 'new-file', Container: 'mp4', SupportsDirectPlay: true, SupportsTranscoding: true,
    TranscodingUrl: '/videos/film/master.m3u8?AudioStreamIndex=7', MediaStreams: streams }]
  const a = await fixture(t, { versions })
  const item = { ...a.title, type: 'Episode', seriesId: 'show', seasonId: 'season' }
  const [file] = movieSources([source], 'web', false)
  a.client.picks.save(previous, file.value, { audio: file.audio[0], subtitle: file.subtitles[0] })
  const { client, events } = await fixture(t, { versions })
  assert.equal(client.picks.has(item), false)
  client.picks.restore(a.client.picks.serialize())
  assert.equal(client.picks.has({ ...item, seriesId: 'other' }), false)
  assert.equal(client.picks.has({ ...item, type: 'Movie' }), false)
  const next = await client.open(item, assert.fail)
  assert.equal(next.sourceId, 'new-file')
  assert.equal(events.at(-1).data.AudioStreamIndex, 7)
  assert.deepEqual(next.selection, { audio: 7, subtitle: 9 })
  next.playing()
  await next.stop()
  assert.equal(client.picks.get(item.id), undefined)
  assert.equal((await client.versions(item)).lastId, undefined)
  const restricted = movieSources(versions, 'android', true)[0]
  const pick = client.picks.resolve(item, restricted)
  assert.equal(pick.audio.value, '7')
  streams[3].Codec = 'dts'
  assert.equal(client.picks.resolve(item, movieSources(versions, 'android', true)[0]).audio, undefined)
  streams[4].Language = 'und'
  assert.equal(client.picks.resolve(item, movieSources(versions, 'web', false)[0]).subtitle, undefined)
})

test('episode overrides and season resets take precedence over another season without copying missing tracks', async t => {
  const { client } = await fixture(t)
  const [file] = movieSources([{ Id: 'source', MediaStreams: [
    { Type: 'Audio', Index: 1, Language: 'eng' }, { Type: 'Audio', Index: 4, Language: 'fra' },
    { Type: 'Subtitle', Index: 5, Language: 'spa', Codec: 'ass' },
    { Type: 'Subtitle', Index: 8, Language: 'und', Codec: 'srt' }
  ] }], 'web', false)
  const first = { id: 'one', seriesId: 'series', seasonId: 's1' }
  const second = { ...first, id: 'two' }
  const later = { ...first, id: 'three', seasonId: 's2' }
  const { picks } = client
  picks.save(first, file.value, { audio: file.audio[1], subtitle: file.subtitles[1] })
  assert.equal(picks.resolve(later, file).subtitle.value, '5:plain')
  picks.save(later, file.value, { audio: file.audio[0], subtitle: null })
  assert.equal(picks.resolve(second, file).audio.value, '4')
  assert.equal(picks.resolve(second, file).subtitle.value, '5:plain')
  assert.equal(picks.resolve(second, { ...file, audio: [file.audio[0]] }).audio.value, '1')
  picks.save(second, file.value, { audio: null, subtitle: null })
  picks.save(later, file.value, { audio: file.audio[1], subtitle: file.subtitles[0] })
  const other = picks.resolve({ ...second, id: 'four' }, file)
  assert.equal(other.audio, null)
  assert.equal(other.subtitle, null)
  assert.equal(picks.resolve(first, file).audio.value, '4')
  assert.equal(picks.resolve(first, file).subtitle.value, '5:plain')
  picks.save(second, file.value, { subtitle: file.subtitles[2] })
  assert.equal(picks.resolve({ ...second, id: 'five' }, file).subtitle, null)
  assert.equal(picks.resolve(second, file).subtitle.value, '8')
  picks.clearTracks(second)
  assert.equal(picks.has(second), false)
  assert.equal(picks.has({ ...second, id: 'four' }), false)
  assert.equal(picks.resolve(first, file).audio.value, '4')
  assert.equal(picks.resolve({ ...later, id: 'six' }, file).audio.value, '4')
})

test('single-version playback restores the explicit audio choice without a picker', async t => {
  const versions = [{ Id: 'film', Container: 'mp4', SupportsDirectPlay: true, SupportsTranscoding: true,
    TranscodingUrl: '/videos/film/master.m3u8?AudioStreamIndex=3',
    MediaStreams: [{ Type: 'Audio', Index: 1, Language: 'eng' }, { Type: 'Audio', Index: 3, Language: 'spa' }] }]
  const { client, title, events } = await fixture(t, { versions })
  const first = await client.open(title, assert.fail)
  assert.equal(first.hls, false)
  const spanish = await client.open(title, assert.fail, false, first.sourceId, { audio: 3 })
  spanish.handoff(first)
  spanish.playing()
  await spanish.stop()
  const replay = await client.open(title, assert.fail)
  assert.equal(events.at(-1).data.AudioStreamIndex, 3)
  assert.equal(replay.selection.audio, 3)
  await replay.stop()
})

test('only an explicit plain ASS choice can bypass styled rendering, never PGS', async t => {
  const streams = [
    { Type: 'Subtitle', Index: 0, Codec: 'ASS', IsTextSubtitleStream: true },
    { Type: 'Subtitle', Index: 4, Codec: 'hdmv_pgs_subtitle', IsTextSubtitleStream: false },
    { Type: 'Subtitle', Index: 5, Codec: 'subrip' }
  ]
  const { client, title, events } = await fixture(t, {
    streams, playlist: '/videos/film/master.m3u8?SubtitleStreamIndex=4&SubtitleMethod=Encode'
  })
  const first = await client.open(title, assert.fail)
  assert.deepEqual(first.subtitleTracks.map(t => t.serverOnly), [true, true, false])
  assert.match(first.subtitleTracks[1].label, /Server/)
  await assert.rejects(client.open(title, assert.fail, false, first.sourceId, { subtitle: 0 }), /requires server/)
  await assert.rejects(client.open(title, assert.fail, false, first.sourceId, { subtitle: 0, burn: true }), /confirm subtitle/)
  assert.deepEqual(first.subtitleOptions.map(o => o.value), ['0', '0:plain', '4', '5'])
  const plain = await client.open(title, assert.fail, false, first.sourceId, { subtitle: 0, burn: false })
  assert.equal(plain.selectedSubtitleOption.value, '0:plain')
  assert.match(plain.selectedSubtitleOption.label, /Plain text/)
  assert.equal(plain.selection.burn, false)
  assert.match(plain.subtitleUri, /Subtitles\/0\/0\/Stream.vtt$/)
  assert.equal(events.at(-1).data.SubtitleStreamIndex, -1)
  await assert.rejects(client.open(title, assert.fail, false, first.sourceId, { subtitle: 4, burn: false }), /requires server/)
  const pgs = await client.open(title, assert.fail, false, first.sourceId, { subtitle: 4, burn: true })
  assert.equal(events.at(-1).data.SubtitleStreamIndex, 4)
  assert.equal(events.at(-1).data.AllowVideoStreamCopy, false)
  assert.equal(pgs.browserSubtitleUrl, undefined)
  assert.equal(pgs.hls, true)
  assert.equal(pgs.selection.subtitle, 4)
  await pgs.stop()
})

test('Android MKV selects embedded PGS by bitmap ordinal and retains explicit server rendering', async t => {
  const streams = [
    { Type: 'Subtitle', Index: 2, Codec: 'subrip' },
    { Type: 'Subtitle', Index: 3, Codec: 'pgssub', Language: 'eng' },
    { Type: 'Subtitle', Index: 4, Codec: 'pgs', Language: 'eng', IsExternal: true },
    { Type: 'Subtitle', Index: 7, Codec: 'hdmv_pgs_subtitle', Language: 'eng', IsDefault: true }
  ]
  const { client, title, events } = await fixture(t, { streams, container: 'mkv', platform: 'android',
    configuration: { SubtitleMode: 'Default', SubtitleLanguagePreference: 'eng' },
    playlist: '/videos/film/master.m3u8?SubtitleStreamIndex=7&SubtitleMethod=Encode' })
  const direct = await client.open(title, assert.fail)
  assert.deepEqual(direct.pgs, { ordinal: 1, count: 2 })
  assert.equal(direct.selectedSubtitleOption.value, '7:pgs')
  assert.equal(direct.subtitleUri, undefined)
  assert.equal(direct.hls, false)
  assert.equal(events.at(-1).data.SubtitleStreamIndex, -1)
  assert.deepEqual(direct.subtitleOptions.map(o => o.value), ['2', '3:pgs', '3', '4', '7:pgs', '7'])
  assert.equal(direct.playbackInfo.find(row => row.label === 'Subtitles').value, '#7 · Embedded PGS')
  await direct.stop()
  const switched = await client.open(title, assert.fail, false, 'media-id', { subtitle: 3, burn: false })
  assert.deepEqual(switched.pgs, { ordinal: 0, count: 2 })
  await switched.stop()
  await assert.rejects(client.open(title, assert.fail, false, 'media-id', { subtitle: 4, burn: false }), /requires server/)
  for (const force of [false, true]) {
    const server = await client.open(title, assert.fail, force, 'media-id', { subtitle: 7, burn: !force })
    assert.equal(server.selectedSubtitleOption.value, '7')
    assert.equal(server.pgs, undefined)
    assert.equal(server.hls, true)
    assert.equal(events.at(-1).data.SubtitleStreamIndex, 7)
    await server.stop()
  }
})

test('Android TV only preserves HDR with exact display and decoder confirmation for the selected cut', async t => {
  const main = { Type: 'Video', VideoRange: 'HDR', Codec: 'hevc', Profile: 'Main 10', BitDepth: 10,
    PixelFormat: 'yuv420p10le', Width: 1920, Height: 1080, AverageFrameRate: 24, ColorPrimaries: 'bt2020' }
  const playlist = '/videos/film/master.m3u8?VideoCodec=h264&allowVideoStreamCopy=false'
  for (const range of ['HDR10', 'HLG', 'HDR10Plus']) {
    const codec = range === 'HLG' ? 'av1' : 'hevc'
    const streams = [{ ...main, Codec: codec, Profile: codec === 'av1' ? 'Main' : main.Profile,
      VideoRangeType: range, ColorTransfer: range === 'HLG' ? 'arib-std-b67' : 'smpte2084' }]
    const probes = []
    const { client, title, events } = await fixture(t, { platform: 'android', streams, playlist,
      supports: async video => { probes.push(video); return video.hdr } })
    const original = await client.open(title, assert.fail)
    assert.equal(original.hls, false)
    assert.equal(original.sourceId, 'media-id')
    assert.equal(original.canRetry, true)
    assert.equal(events.at(-1).data.DeviceProfile.DirectPlayProfiles[0].VideoCodec, codec)
    assert.equal(probes[0].hdr, range)
    assert.equal(original.hdrPlayback, true)
    assert.ok(original.playbackInfo.some(row => row.label === 'Source video' && row.value.includes(range.replace('Plus', '+'))))
    await original.stop()
    for (const force of [true, false]) {
      client.setConvertHdr(!force)
      const converted = await client.open(title, assert.fail, force, 'media-id')
      assert.equal(converted.hls, true)
      assert.equal(converted.hdrPlayback, false)
      assert.equal(events.at(-1).data.AllowVideoStreamCopy, false)
      assert.equal(probes.length, 1)
      await converted.stop()
    }
  }
  for (const [metadata, support] of [
    [{}, true], [{}, 'HLG'], [{ DvProfile: 5 }, 'HDR10'], [{ CodecTag: 'dvhe' }, 'HDR10'],
    [{ ColorTransfer: 'arib-std-b67' }, 'HDR10'], [{ ColorPrimaries: 'bt709' }, 'HDR10'],
    [{ VideoRange: 'SDR' }, 'HDR10'], [{ BitDepth: 8, Profile: 'Main', PixelFormat: 'yuv420p' }, 'HDR10']
  ]) {
    const streams = [{ ...main, VideoRangeType: 'HDR10', ...metadata }]
    const { client, title, events } = await fixture(t, { platform: 'android', streams, playlist, supports: async () => support })
    const stream = await client.open(title, assert.fail)
    assert.equal(stream.hls, true)
    assert.equal(events.at(-1).data.AllowVideoStreamCopy, false)
    await stream.stop()
  }
})

test('per-format HDR settings preserve decoder checks and require exact Dolby Vision direct files', async t => {
  const base = { Type: 'Video', Codec: 'hevc', Profile: 'Main 10', BitDepth: 10,
    PixelFormat: 'yuv420p10le', Width: 1920, Height: 1080, AverageFrameRate: 24,
    VideoRange: 'HDR', ColorTransfer: 'smpte2084', ColorPrimaries: 'bt2020', ColorSpace: 'bt2020nc',
    DvLevel: 6, RpuPresentFlag: 1, BlPresentFlag: 1, ElPresentFlag: 0 }
  const playlist = '/videos/film/master.m3u8?VideoCodec=h264&allowVideoStreamCopy=false'
  for (const [format, data] of [
    ['DV5', { DvProfile: 5, VideoRangeType: 'DOVI', DvBlSignalCompatibilityId: 0 }],
    ['DV7', { DvProfile: 7, VideoRangeType: 'DOVIWithEL', DvBlSignalCompatibilityId: 6, ElPresentFlag: 1 }],
    ['DV8', { DvProfile: 8, VideoRangeType: 'DOVIWithHDR10', DvBlSignalCompatibilityId: 1 }]
  ]) {
    const probes = []
    const { client, title, events } = await fixture(t, { platform: 'android', streams: [{ ...base, ...data }],
      supports: async video => { probes.push(video); return video.hdr }, playlist })
    for (const mode of [undefined, 'enable', 'disable']) {
      client.setConvertHdr(false, { HDR10: 'disable', [format]: mode })
      const before = probes.length
      const stream = await client.open(title, assert.fail)
      assert.equal(stream.hls, mode === 'disable')
      if (mode === 'disable') {
        assert.equal(probes.length, before)
        assert.equal(events.at(-1).data.AllowVideoStreamCopy, false)
      } else {
        assert.equal(probes.at(-1).hdr, format)
        assert.equal(probes.at(-1).overrideDisplay, mode === 'enable')
        assert.equal(probes.at(-1).dvLevel, 6)
        assert.equal(stream.canRetry, true)
      }
      await stream.stop()
    }
  }
  const profile = { ...base, DvProfile: 8, VideoRangeType: 'DOVIWithHDR10', DvBlSignalCompatibilityId: 1 }
  for (const [changes, canDecode, direct] of [
    [{ DvLevel: null }, true, true], [{ ElPresentFlag: 1 }, true, true], [{ DvBlSignalCompatibilityId: 4 }, true, true],
    [{ VideoRangeType: 'DOVIInvalid' }, true, true], [{ RpuPresentFlag: 0 }, true, true],
    [{ ColorTransfer: 'arib-std-b67' }, true, true], [{}, false, true], [{}, true, false]
  ]) {
    const { client, title, events } = await fixture(t, { platform: 'android', streams: [{ ...profile, ...changes }], direct,
      supports: async () => canDecode ? 'DV8' : false, playlist })
    client.setConvertHdr(false, { DV8: 'enable' })
    const stream = await client.open(title, assert.fail)
    assert.equal(stream.hls, true)
    assert.equal(events.at(-1).data.AllowVideoStreamCopy, false)
    await stream.stop()
  }
})

test('Dolby Vision compatibility is opt-in, per direct file and subordinate to format and device support', async t => {
  const base = { Type: 'Video', Codec: 'hevc', Profile: 'Main 10', BitDepth: 10, PixelFormat: 'yuv420p10le',
    Width: 1920, Height: 1080, AverageFrameRate: 24, VideoRange: 'HDR', VideoRangeType: 'DOVIWithELHDR10Plus',
    ColorTransfer: 'smpte2084', ColorPrimaries: 'bt2020', ColorSpace: 'bt2020nc',
    DvProfile: 7, DvLevel: 6, RpuPresentFlag: 1, BlPresentFlag: 1, ElPresentFlag: 1, DvBlSignalCompatibilityId: 6 }
  const both = { convertDv7: true, preferDv: true }
  const playlist = '/videos/film/master.m3u8?VideoCodec=h264&allowVideoStreamCopy=false'
  for (const [native7, options, changes, overrides, type] of [
    [true, {}, {}, {}, undefined],
    [true, both, {}, {}, 'siarr-dv-mask'],
    [false, { convertDv7: true }, {}, {}, 'siarr-dv81'],
    [false, both, { VideoRangeType: 'DOVIWithEL' }, {}, 'siarr-dv81'],
    [false, both, {}, {}, 'siarr-dv81-mask'],
    [false, {}, {}, {}, 'm3u8'],
    [false, both, {}, { DV8: 'disable' }, 'm3u8'],
    [true, both, {}, { DV7: 'disable' }, 'm3u8'],
    [true, both, { VideoRangeType: 'DOVIInvalid' }, {}, 'm3u8'],
    [true, { allowInvalidDv: true }, { VideoRangeType: 'DOVIInvalid' }, {}, undefined],
    [true, { allowInvalidDv: true }, { VideoRangeType: 'DOVIInvalid', RpuPresentFlag: 0 }, {}, 'm3u8'],
    [false, { ...both, allowInvalidDv: true }, { VideoRangeType: 'DOVIInvalid' }, {}, 'm3u8']
  ]) {
    const probes = []
    const { client, title } = await fixture(t, { platform: 'android', streams: [{ ...base, ...changes }], playlist,
      supports: async video => {
        probes.push(video)
        return video.hdr === 'DV7' && !native7 ? false : video.hdr
      } })
    client.setConvertHdr(false, overrides, options)
    const stream = await client.open(title, assert.fail)
    assert.equal(stream.nativeSource.type, type)
    assert.equal(stream.hls, type === 'm3u8')
    assert.doesNotMatch(stream.nativeSource.uri, /siarr-dv/)
    if (type?.startsWith('siarr-dv81')) {
      assert.deepEqual(probes.map(p => p.hdr), ['DV7', 'DV8'])
      assert.equal(probes[1].requireDvConverter, true)
      assert.equal(probes[1].dvLevel, 6)
    }
    await stream.stop()
    const forced = await client.open(title, assert.fail, true, 'media-id')
    assert.equal(forced.nativeSource.type, 'm3u8')
    await forced.stop()
  }
})

test('HDR track changes allow verified remuxes and fall back to pinned conversion for video changes', async t => {
  const streams = [{ Type: 'Video', VideoRangeType: 'HDR10', Codec: 'hevc', Profile: 'Main 10', BitDepth: 10,
    PixelFormat: 'yuv420p10le', Width: 640, Height: 360, AverageFrameRate: 24 },
    { Type: 'Audio', Codec: 'aac', Index: 4, Channels: 2 },
    { Type: 'Subtitle', Codec: 'pgs', Index: 5, IsDefault: true }]
  for (const copy of [true, false]) {
    const remux = '/videos/film/master.m3u8?VideoCodec=hevc&AudioStreamIndex=4&TranscodeReasons=' +
      (copy ? 'ContainerNotSupported' : 'VideoCodecNotSupported')
    const fallback = '/videos/film/master.m3u8?VideoCodec=h264&AudioStreamIndex=4&allowVideoStreamCopy=false&SubtitleMethod=Encode&SubtitleStreamIndex=5'
    const { client, title, events } = await fixture(t, { configuration: { SubtitleMode: 'None' }, platform: 'android', streams,
      supports: async video => video.hdr, playlist: request => request.AllowVideoStreamCopy ? remux : fallback })
    const switched = await client.open(title, assert.fail, false, 'media-id', { audio: 4 })
    assert.equal(switched.hls, true)
    assert.equal(events.at(-1).data.AllowVideoStreamCopy, copy)
    assert.equal(switched.hdrPlayback, copy)
    assert.equal(events.at(-1).data.MediaSourceId, 'media-id')
    await switched.stop()
    const burned = await client.open(title, assert.fail, false, 'media-id', { subtitle: 5, burn: true })
    assert.equal(burned.burn, true)
    assert.equal(events.at(-1).data.AllowVideoStreamCopy, false)
    await burned.stop()
  }
})

test('HDR sources require a pinned H.264 conversion even when the decoder accepts Main 10', async t => {
  const main = { Type: 'Video', Codec: 'hevc', Profile: 'Main 10', BitDepth: 10, PixelFormat: 'yuv420p10le',
    Width: 640, Height: 360, AverageFrameRate: 24 }
  for (const signal of [{ VideoRange: 'HDR' }, { VideoRangeType: 'HDR10Plus' }, { DvProfile: 7 },
    { VideoRangeType: 'DOVIWithSDR' }, { ColorTransfer: 'arib-std-b67', Codec: 'h264' }]) {
    const { client, title, events } = await fixture(t, {
      streams: [{ ...main, ...signal }], supports: async () => true,
      playlist: '/videos/film/master.m3u8?VideoCodec=h264&allowVideoStreamCopy=false'
    })
    const stream = await client.open(title, assert.fail)
    const request = events.at(-1).data
    assert.equal(request.MediaSourceId, 'media-id')
    assert.equal(request.EnableDirectPlay, false)
    assert.equal(request.AllowVideoStreamCopy, false)
    assert.equal(request.EnableDirectStream, false)
    assert.equal(stream.hls, true)
    assert.match(stream.route, /HDR/)
    await stream.stop()
  }
  for (const playlist of [undefined, '/videos/film/master.m3u8?VideoCodec=hevc']) {
    const denied = await fixture(t, {
      streams: [{ ...main, VideoRangeType: 'HDR10' }], playlist, supports: async () => true
    })
    await assert.rejects(denied.client.open(denied.title, assert.fail), HdrConversionError)
  }
})

test('request AAC stereo for multichannel audio and reject a misleading remux-only playlist', async t => {
  const streams = [{ Type: 'Video', Codec: 'h264' }, { Type: 'Audio', Index: 1, Codec: 'dts', Channels: 6 }]
  const playlist = '/videos/film/master.m3u8?VideoCodec=h264&AudioCodec=aac&TranscodingMaxAudioChannels=2&TranscodeReasons=AudioCodecNotSupported'
  const { client, title, events } = await fixture(t, { direct: false, streams, playlist })
  const stream = await client.open(title, assert.fail)
  const request = events.at(-1).data
  assert.equal(request.MaxAudioChannels, 2)
  assert.equal(request.DeviceProfile.CodecProfiles[0].Conditions[0].Property, 'AudioChannels')
  assert.equal(request.AllowVideoStreamCopy, true)
  assert.match(stream.route, /AAC stereo requested/)
  await stream.stop()
  const denied = await fixture(t, { direct: false, streams, playlist, policy: { EnableAudioPlaybackTranscoding: false } })
  await assert.rejects(denied.client.open(denied.title, assert.fail), AudioConversionError)
  const rewritten = await fixture(t, {
    direct: false, policy: { EnableAudioPlaybackTranscoding: false },
    streams: [{ Type: 'Audio', Index: 1, Codec: 'aac', Channels: 2, ChannelLayout: '5.1' }],
    playlist: playlist.replace('AudioCodecNotSupported', 'AudioChannelsNotSupported')
  })
  await assert.rejects(rewritten.client.open(rewritten.title, assert.fail), AudioConversionError)
})

test('a remux-only user can start with stereo AAC, but an explicit AC3 pick is never replaced', async t => {
  const streams = [
    { Type: 'Audio', Index: 1, Codec: 'ac3', Channels: 2, ChannelLayout: '5.1', IsDefault: true },
    { Type: 'Audio', Index: 3, Codec: 'aac', Channels: 2, ChannelLayout: 'stereo' }
  ]
  const policy = { EnableAudioPlaybackTranscoding: false }
  const { client, title, events } = await fixture(t, {
    direct: false, policy, streams, playlist: '/videos/film/master.m3u8?AudioStreamIndex=3'
  })
  const stream = await client.open(title, assert.fail)
  assert.equal(stream.selection.audio, 3)
  assert.deepEqual(stream.audioTracks.map(t => t.index), [3])
  assert.equal(events.at(-1).data.AudioStreamIndex, 3)
  assert.equal(events.at(-1).data.MediaSourceId, 'media-id')
  await stream.stop()
  const denied = await fixture(t, {
    direct: false, policy, streams, playlist: '/videos/film/master.m3u8?AudioStreamIndex=1&TranscodeReasons=AudioCodecNotSupported'
  })
  await assert.rejects(denied.client.open(denied.title, assert.fail, false, 'media-id', { audio: 1 }), AudioConversionError)
  assert.equal(denied.events.at(-1).data.AudioStreamIndex, 1)
})

test('autoplay respects the inactivity limit at the exact boundary and can be disabled', () => {
  const now = 12 * 3_600_000
  assert.equal(canAutoPlay(2, now - 7_199_999, now), true)
  assert.equal(canAutoPlay(2, now - 7_200_000, now), false)
  assert.equal(canAutoPlay(1, now - 7_200_000, now), false)
  assert.equal(canAutoPlay(0, 0, now), true)
})

test('segment actions support off, ask, and auto modes with clear labels and non-auto ask credits', () => {
  const next = { id: 'two', name: 'Next', resume: 0 }
  const expectedTitles = { Intro: 'Intro', Recap: 'Recap', Commercial: 'Commercial', Preview: 'Preview', Outro: 'Credits' }
  for (const type of ['Intro', 'Recap', 'Commercial', 'Preview', 'Outro']) {
    const marker = { type, start: 10, end: 40 }
    assert.equal(segmentAction(marker, next, [type], 0, 60, [type]), undefined)
    const ask = segmentAction(marker, undefined, [], 5, 60)
    assert.equal(ask.automatic, false)
    assert.equal(ask.total, 15)
    assert.equal(ask.remaining, 10)
    assert.equal(ask.remainingExact, 10)
    assert.equal(ask.tracksMediaTime, false)
    assert.equal(ask.compactLabel, 'Skip ' + expectedTitles[type] + '?')
    assert.equal(ask.seek, type === 'Outro' ? undefined : 40)
    assert.equal(ask.finish, type === 'Outro')
    const auto = segmentAction(marker, next, [type], 5, 60)
    assert.equal(auto.remaining, 0)
    assert.equal(auto.total, 5)
    assert.equal(auto.automatic, true)
    assert.equal(auto.compactLabel, 'Skipping ' + expectedTitles[type])
    assert.equal(auto.next, type === 'Outro' ? next : undefined)
    assert.equal(auto.seek, type === 'Outro' ? undefined : 40)
  }
  const finalCredits = segmentAction({ type: 'Outro', start: 10, end: 40 }, undefined, ['Outro'], 5, 50)
  assert.equal(finalCredits.finish, true)
  assert.equal(finalCredits.automatic, true)
  assert.equal(finalCredits.compactLabel, 'Skipping Credits')
  assert.equal(finalCredits.seek, undefined)
  const askCredits = segmentAction({ type: 'Outro', start: 30, end: 90 }, next, [], 2.6, 50)
  assert.equal(askCredits.key, 'Outro30')
  assert.equal(askCredits.total, 15)
  assert.equal(askCredits.remaining, 13)
  assert.equal(askCredits.next, next)
  assert.equal(askCredits.finish, false)
  assert.equal(askCredits.automatic, false)
  assert.equal(askCredits.compactLabel, 'Skip Credits?')
  assert.equal(askCredits.label, 'Skip credits?')
  const autoCredits = segmentAction({ type: 'Outro', start: 30, end: 90 }, next, ['Outro'], 1.2, 50)
  assert.equal(autoCredits.key, 'Outro30')
  assert.equal(autoCredits.total, 5)
  assert.equal(autoCredits.remaining, 4)
  assert.equal(autoCredits.next, next)
  assert.equal(autoCredits.automatic, true)
  assert.equal(autoCredits.compactLabel, 'Skipping Credits')
  assert.equal(autoCredits.label, 'Skipping credits in')
  const fallback = segmentAction(undefined, next, ['Outro'], 8, 4.7, ['Outro'])
  assert.equal(fallback.key, 'end')
  assert.equal(fallback.total, 15)
  assert.equal(fallback.remaining, 5)
  assert.equal(fallback.remainingExact, 4.7)
  assert.equal(fallback.tracksMediaTime, true)
  assert.equal(fallback.automatic, true)
  assert.equal(fallback.compactLabel, 'Next Episode')
  assert.equal(fallback.next, next)
})

test('series one-click queues only available unwatched episodes, loading the next page on demand', async t => {
  const row = { Type: 'Episode', SeriesId: 'show', UserData: { Played: false, PlaybackPositionTicks: 120000000 } }
  const watched = { ...row, UserData: { Played: true } }
  const episodes = [{ ...row, Id: 'unknown', UserData: {} }, { ...row, Id: 'other', SeriesId: 'other' },
    { ...row, Id: 'blocked', PlayAccess: 'None' }, { ...row, Id: 'absent', LocationType: 'Virtual' },
    ...Array.from({ length: 95 }, (_, i) => ({ ...watched, Id: String(i) })),
    { ...row, Id: 'one', ParentIndexNumber: 1 }, { ...row, Id: 'one' }, { ...watched, Id: 'two' },
    { ...row, Id: 'three', ParentIndexNumber: 2, SeasonId: 'season-two', MediaSourceCount: 2 }]
  const { client, events } = await fixture(t, { episodes })
  const signal = new AbortController().signal
  const first = await client.firstUnwatched('show', signal)
  assert.equal(first.id, 'one')
  assert.equal(first.resume, 0)
  assert.equal(first.fromStart, true)
  assert.equal(events.at(-1).searchParams.get('startIndex'), '0')
  const { previous, next } = await client.adjacentEpisodes(first, signal)
  assert.equal(previous, undefined)
  assert.equal(next.id, 'three')
  assert.equal(next.versionCount, 2)
  assert.equal(next.seasonId, 'season-two')
  assert.equal(events.at(-1).searchParams.get('startIndex'), '100')
  const end = await client.adjacentEpisodes(next, signal)
  assert.equal(end.previous.id, 'one')
  assert.equal(end.next, undefined)
  episodes.splice(99)
  assert.equal(await client.firstUnwatched('show', signal), undefined)
})

// A private adapter keeps queue tests independent of the HTTP fixture and real services.
function queueClient(reply) {
  const http = axios.create()
  const api = new Api('https://media.invalid/jf', { name: 'Siarr', version: '1' }, { name: 'TV', id: 'a' }, 'fixture', http)
  http.defaults.adapter = async config => {
    const url = new URL(http.getUri(config))
    const data = reply(url.searchParams, url.pathname, config)
    return { config, status: 200, headers: {}, data }
  }
  return buildClient(api, 'viewer', {}, 'android')
}

test('TV queue reuses unwatched entries and keeps the same previous/next cursor', async () => {
  const row = { Type: 'Episode', SeriesId: 'show', UserData: { Played: false } }
  const items = [{ ...row, Id: 'one' }, { ...row, Id: 'played', UserData: { Played: true } },
    { ...row, Id: 'unknown', UserData: {} }, { ...row, Id: 'two' }, { ...row, Id: 'three' }, { ...row, Id: 'four' }]
  let calls = 0
  const client = queueClient(() => { calls++; return { Items: items, TotalRecordCount: 120 } })
  const signal = new AbortController().signal
  const first = await client.firstUnwatched('show', signal)
  const queued = await client.upcomingEpisodes(first, signal)
  assert.deepEqual(queued.map(row => row.item.id), ['two', 'three', 'four'])
  assert.equal(queued[1].item.queue, first.queue)
  const neighbours = await client.adjacentEpisodes(queued[1].item, signal)
  assert.equal(neighbours.previous.id, 'two')
  assert.equal(neighbours.next.id, 'four')
  assert.equal(first.queue.offset, items.length)
  assert.equal(calls, 1)
})

test('TV queue starts after the current episode, filters unavailable rows and preserves cross-season order', async () => {
  const row = { Type: 'Episode', SeriesId: 'show', UserData: { PlaybackPositionTicks: 12_000_000, Played: true } }
  const current = { id: 'now', type: 'Episode', seriesId: 'show', resume: 12 }
  const firstPage = [{ ...row, Id: 'before' }, { ...row, Id: 'now' }, { ...row, Id: 'blocked', PlayAccess: 'None' },
    { ...row, Id: 'unavailable', LocationType: 'Offline' }, { ...row, Id: 'missing', LocationType: 'Virtual' },
    { ...row, Id: 'placeholder', IsPlaceHolder: true }, { ...row, Id: 'other', SeriesId: 'other' },
    { ...row, Id: 'wrong', Type: 'Movie' }, { ...row, Id: 'z', ParentIndexNumber: 0, IndexNumber: 8, Name: 'Special' }]
  const lastPage = [{ ...row, Id: 'z' }, { ...row, Id: 'a', SeasonId: 'second', MediaSourceCount: 2 }]
  const offsets = []
  const client = queueClient((query, path) => {
    assert.equal(path, '/jf/Shows/show/Episodes')
    if (query.has('adjacentTo')) return { Items: [{ ...row, Id: 'now' }, { ...row, Id: 'z' }] }
    assert.equal(query.get('userId'), 'viewer')
    assert.equal(query.get('isMissing'), 'false')
    assert.equal(query.get('startItemId'), 'now')
    assert.equal(query.get('limit'), '100')
    offsets.push(Number(query.get('startIndex')))
    return { Items: offsets.length === 1 ? firstPage : lastPage, TotalRecordCount: 9999 }
  })
  const signal = new AbortController().signal
  const queued = await client.upcomingEpisodes(current, signal)
  assert.deepEqual(offsets, [0, firstPage.length, firstPage.length + lastPage.length])
  assert.deepEqual(queued.map(row => row.item.id), ['z', 'a'])
  assert.equal(queued[0].item.episodeHeading, 'S00E08 Special')
  assert.equal(queued[0].item.resume, 0)
  assert.equal(queued[0].item.fromStart, true)
  assert.equal(queued[1].item.seasonId, 'second')
  assert.equal(queued[1].item.versionCount, 2)
  assert.equal(queued[1].item.queue, undefined)
  assert.equal((await client.adjacentEpisodes(current, signal)).next.resume, 1.2)
})

test('TV queue rejects an unanchored page, bounds repeated pages and ignores cancelled loads', async () => {
  const current = { id: 'now', type: 'Episode', seriesId: 'show' }
  const row = { Type: 'Episode', SeriesId: 'show' }
  const controller = new AbortController()
  const { signal } = controller
  let calls = 0
  let items = [{ ...row, Id: 'wrong' }]
  const client = queueClient(() => { calls++; return { Items: items, TotalRecordCount: 9999 } })
  assert.deepEqual(await client.upcomingEpisodes({ ...current, type: 'Movie' }, signal), [])
  assert.equal(calls, 0)
  await assert.rejects(client.upcomingEpisodes(current, signal), /Current episode missing/)
  items = [{ ...row, Id: 'now' }, { ...row, Id: 'later' }]
  assert.equal((await client.upcomingEpisodes(current, signal)).length, 1)
  assert.equal(calls, 3)
  items = [{ ...row, Id: 'now' }, ...Array.from({ length: 140 }, (_, i) => ({ ...row, Id: String(i) }))]
  assert.equal((await client.upcomingEpisodes(current, signal)).length, 99)
  controller.abort()
  assert.deepEqual(await client.upcomingEpisodes(current, signal), [])
  assert.equal(calls, 4)
})

test('TV queue supports empty, failed and interrupted loads without requesting further pages', async () => {
  const controller = new AbortController()
  const current = { id: 'now', type: 'Episode', seriesId: 'show' }
  const row = { Id: 'now', Type: 'Episode', SeriesId: 'show' }
  let calls = 0
  const client = queueClient((_, __, config) => {
    calls++
    if (calls === 1) throw new Error('unavailable')
    if (calls === 2) return { Items: [row], TotalRecordCount: 1 }
    assert.equal(config.signal, controller.signal)
    controller.abort()
    return { Items: [row, { ...row, Id: 'later' }], TotalRecordCount: 200 }
  })
  await assert.rejects(client.upcomingEpisodes(current, controller.signal), /unavailable/)
  assert.deepEqual(await client.upcomingEpisodes(current, controller.signal), [])
  await assert.rejects(client.upcomingEpisodes(current, controller.signal), error => error.code === 'ERR_CANCELED')
  assert.equal(calls, 3)
})

test('TV queue can open a selection paused at zero without changing the default for subsequent playback', async () => {
  const client = queueClient((_, path, config) => {
    assert.equal(path, '/jf/Items/later/PlaybackInfo')
    assert.equal(JSON.parse(config.data).StartTimeTicks, 0)
    return { PlaySessionId: 'fixture', MediaSources: [{ Id: 'source', Container: 'mp4', SupportsDirectPlay: true }] }
  })
  const item = { id: 'later', name: 'Later', resume: 0, type: 'Episode', seriesId: 'show', fromStart: true }
  const stream = await client.open({ ...item, startPaused: true }, () => {})
  assert.equal(stream.startPaused, true)
  assert.equal(stream.paused, true)
  assert.equal((await client.open(item, () => {})).startPaused, false)
})

test('episode continuation uses the server order and only valid markers for the selected item', async t => {
  const one = { Id: 'one', SeriesId: 'show', Type: 'Episode', ParentIndexNumber: 1 }
  const two = { ...one, Id: 'two', ParentIndexNumber: 2, UserData: { PlaybackPositionTicks: 12_000_000 } }
  const episodes = [one, two]
  const intro = { ItemId: 'one', Type: 'Intro', StartTicks: 10_000_000, EndTicks: 32_500_000 }
  const { client, title, events } = await fixture(t, { episodes, markers: [
    { ...intro, Type: 'Outro', StartTicks: 90_000_000, EndTicks: 150_000_000 },
    intro, { ...intro, ItemId: 'two' }, { ...intro, EndTicks: 1 }, { ...intro, Type: 'Unknown' }
  ] })
  const signal = new AbortController().signal
  const { previous, next } = await client.adjacentEpisodes(title, signal)
  assert.equal(previous, undefined)
  assert.equal(next.id, 'two')
  assert.equal(next.resume, 1.2)
  assert.equal(events.at(-1).searchParams.get('adjacentTo'), 'one')
  assert.equal(events.at(-1).searchParams.get('isMissing'), 'false')
  assert.deepEqual(await client.markers(title, signal), [
    { type: 'Intro', start: 1, end: 3.25 }, { type: 'Outro', start: 9, end: 15 }
  ])
  const end = await client.adjacentEpisodes(next, signal)
  assert.equal(end.previous.id, 'one')
  assert.equal(end.next, undefined)
  episodes.push({ ...two, Id: 'three' })
  const middle = await client.adjacentEpisodes(next, signal)
  assert.equal(middle.previous.id, 'one')
  assert.equal(middle.next.id, 'three')
  episodes[0] = { ...one, SeriesId: 'other' }
  episodes[2].PlayAccess = 'None'
  assert.deepEqual(await client.adjacentEpisodes(next, signal), { previous: undefined, next: undefined })
  episodes.splice(1, 1)
  assert.equal(await client.adjacentEpisodes(next, signal), undefined)
})

test('page exit sends a single authenticated final position and cleans up the HLS encoder', async t => {
  const { client, title, events } = await fixture(t, {
    playlist: '/jf/videos/film/master.m3u8?allowVideoStreamCopy=false'
  })
  const stream = await client.open(title, assert.fail, true, 'media-id')
  stream.playing()
  stream.progress(12.5)
  await Promise.all([stream.stop(true), stream.stop()])
  const stops = events.filter(e => e.path.endsWith('/Stopped'))
  const deletes = events.filter(e => e.method === 'DELETE')
  assert.equal(stops.length, 1)
  assert.equal(stops[0].data.PositionTicks, 125000000)
  assert.match(stops[0].auth, /test-session/)
  assert.equal(deletes.length, 1)
  assert.equal(deletes[0].path, '/jf/Videos/ActiveEncodings')
  assert.equal(deletes[0].searchParams.get('PlaySessionId'), stops[0].data.PlaySessionId)
  assert.match(deletes[0].auth, /test-session/)
})

test('seriesTarget and shuffledEpisodes resolve series playback queues for context actions', async t => {
  const signal = new AbortController().signal
  const ep = (Id, IndexNumber, played, resume = 0) => ({
    Id, SeriesId: 'show', SeriesName: 'Signal', Name: 'Ep ' + IndexNumber, Type: 'Episode',
    ParentIndexNumber: 1, IndexNumber, MediaSourceCount: 1,
    UserData: { Played: played, PlaybackPositionTicks: resume * 10_000_000 }
  })
  const episodes = [ep('e1', 1, true), ep('e2', 2, false), ep('e3', 3, false)]
  const { client: withNext } = await fixture(t, { episodes, nextUp: [ep('e2', 2, false, 45)] })
  const resumed = await withNext.seriesTarget('show', signal)
  assert.equal(resumed.id, 'e2')
  assert.equal(resumed.resume, 45)

  const { client: unwatched } = await fixture(t, { episodes })
  const firstUnwatched = await unwatched.seriesTarget('show', signal)
  assert.equal(firstUnwatched.id, 'e2')
  assert.equal(firstUnwatched.resume, 0)

  const { client: allWatched } = await fixture(t, { episodes: [ep('e1', 1, true), ep('e2', 2, true)] })
  const fallback = await allWatched.seriesTarget('show', signal)
  assert.equal(fallback.id, 'e1')
  assert.equal(fallback.fromStart, true)

  const { client: shuffled, events } = await fixture(t, { episodes: [ep('e3', 3, false), ep('e1', 1, true)] })
  const first = await shuffled.shuffledEpisodes('show', signal)
  assert.equal(first.id, 'e3')
  assert.equal(first.fromStart, true)
  assert.equal(events.at(-1).searchParams.get('sortBy'), 'Random')
  const { next } = await shuffled.adjacentEpisodes(first, signal)
  assert.equal(next.id, 'e1')
  assert.deepEqual((await shuffled.upcomingEpisodes(first, signal)).map(x => x.item.id), ['e1'])
})

test('Android probes VP9, VP8, MPEG-2, MPEG-4, VC-1 and H.264 High 10 / ref-frame limits', async t => {
  for (const [Codec, extra] of [
    ['vp9', { BitDepth: 8, Profile: 'Profile 0', PixelFormat: 'yuv420p', AverageFrameRate: 30 }],
    ['vp8', { AverageFrameRate: 30 }],
    ['mpeg2video', { AverageFrameRate: 25 }],
    ['mpeg4', { AverageFrameRate: 24 }],
    ['vc1', { AverageFrameRate: 24 }]
  ]) {
    const streams = [{ Type: 'Video', Codec, Width: 1920, Height: 1080, ...extra }]
    const probes = []
    const { client, title, events } = await fixture(t, {
      platform: 'android', container: Codec.startsWith('vp') ? 'webm' : 'mkv', streams,
      playlist: '/videos/film/master.m3u8?VideoCodec=h264&allowVideoStreamCopy=false',
      supports: async v => { probes.push(v); return v.codec === Codec }
    })
    const direct = await client.open(title, assert.fail)
    assert.equal(direct.hls, false)
    assert.equal(probes[0].codec, Codec)
    assert.equal(events.at(-1).data.DeviceProfile.DirectPlayProfiles[0].VideoCodec, Codec)
    await direct.stop()

    const unsupported = await fixture(t, {
      platform: 'android', container: 'mkv', streams,
      playlist: '/videos/film/master.m3u8?VideoCodec=h264&allowVideoStreamCopy=false',
      supports: async () => false
    })
    const transcoded = await unsupported.client.open(unsupported.title, assert.fail)
    assert.equal(transcoded.hls, true)
    await transcoded.stop()
  }

  // H.264 High 10 falls back to full-bitrate transcode when device lacks High 10, direct plays when supported
  const hi10 = [{ Type: 'Video', Codec: 'h264', Profile: 'High 10', BitDepth: 10, Width: 1920, Height: 1080, AverageFrameRate: 24 }]
  const noHi10 = await fixture(t, {
    platform: 'android', container: 'mkv', streams: hi10,
    playlist: '/videos/film/master.m3u8?VideoCodec=h264&allowVideoStreamCopy=false',
    supports: async () => false
  })
  const converted = await noHi10.client.open(noHi10.title, assert.fail)
  assert.equal(converted.hls, true)
  assert.equal(noHi10.events.at(-1).data.AllowVideoStreamCopy, false)
  await converted.stop()

  const yesHi10 = await fixture(t, {
    platform: 'android', container: 'mkv', streams: hi10,
    supports: async v => v.codec === 'h264' && v.bitDepth === 10
  })
  const directHi10 = await yesHi10.client.open(yesHi10.title, assert.fail)
  assert.equal(directHi10.hls, false)
  await directHi10.stop()

  // H.264 exceeding ref-frame hardware limit (>4 at >=1900px) triggers clean transcode
  const manyRefs = await fixture(t, {
    platform: 'android', container: 'mkv',
    streams: [{ Type: 'Video', Codec: 'h264', Profile: 'High', BitDepth: 8, Width: 1920, Height: 1080, RefFrames: 8, AverageFrameRate: 24 }],
    playlist: '/videos/film/master.m3u8?VideoCodec=h264&allowVideoStreamCopy=false',
    supports: async () => true
  })
  const refConverted = await manyRefs.client.open(manyRefs.title, assert.fail)
  assert.equal(refConverted.hls, true)
  assert.equal(manyRefs.events.at(-1).data.AllowVideoStreamCopy, false)
  await refConverted.stop()
})

test('Dolby Vision Profile 10 (AV1) and Profile 8 HDR10/HLG base-layer fallback work while respecting disable overrides', async t => {
  const playlist = '/videos/film/master.m3u8?VideoCodec=h264&allowVideoStreamCopy=false'
  const dv8 = {
    Type: 'Video', Codec: 'hevc', Profile: 'Main 10', BitDepth: 10, PixelFormat: 'yuv420p10le',
    Width: 3840, Height: 2160, AverageFrameRate: 24, VideoRange: 'HDR', VideoRangeType: 'DOVIWithHDR10',
    ColorTransfer: 'smpte2084', ColorPrimaries: 'bt2020', ColorSpace: 'bt2020nc',
    DvProfile: 8, DvLevel: 9, RpuPresentFlag: 1, BlPresentFlag: 1, ElPresentFlag: 0, DvBlSignalCompatibilityId: 1
  }
  const probes = []
  const { client, title } = await fixture(t, {
    platform: 'android', container: 'mkv', streams: [dv8], playlist,
    supports: async v => { probes.push(v.hdr); return v.hdr === 'HDR10' ? 'HDR10' : false }
  })
  const baseLayer = await client.open(title, assert.fail)
  assert.equal(baseLayer.hls, false)
  assert.equal(baseLayer.hdrPlayback, true)
  assert.deepEqual(probes, ['DV8', 'HDR10'])
  await baseLayer.stop()

  client.setConvertHdr(false, { DV8: 'disable' })
  const disabled = await client.open(title, assert.fail)
  assert.equal(disabled.hls, true)
  assert.equal(disabled.hdrPlayback, false)
  await disabled.stop()

  // AV1 Dolby Vision Profile 10
  const dv10 = { ...dv8, Codec: 'av1', Profile: 'Main', DvProfile: 10 }
  const av1Dv = await fixture(t, {
    platform: 'android', container: 'mkv', streams: [dv10], playlist,
    supports: async v => v.codec === 'av1' && v.hdr === 'DV10' ? 'DV10' : false
  })
  const directDv10 = await av1Dv.client.open(av1Dv.title, assert.fail)
  assert.equal(directDv10.hls, false)
  assert.equal(directDv10.hdrPlayback, true)
  await directDv10.stop()
})

test('Android supports embedded VobSub, DVBSub, PGS in TS, and TTML/TX3G text subtitles with server burn-in fallback', async t => {
  const streams = [
    { Type: 'Subtitle', Index: 1, Codec: 'dvdsub', Language: 'eng', IsDefault: true },
    { Type: 'Subtitle', Index: 2, Codec: 'dvbsub', Language: 'fra' },
    { Type: 'Subtitle', Index: 3, Codec: 'ttml', Language: 'deu' },
    { Type: 'Subtitle', Index: 4, Codec: 'tx3g', Language: 'spa' },
    { Type: 'Subtitle', Index: 5, Codec: 'pgs', Language: 'jpn' }
  ]
  const { client, title } = await fixture(t, {
    platform: 'android', container: 'mkv', streams,
    configuration: { SubtitleMode: 'Default', SubtitleLanguagePreference: 'eng' },
    playlist: q => '/videos/film/master.m3u8?SubtitleMethod=Encode&SubtitleStreamIndex=' + q.SubtitleStreamIndex
  })
  const vobsub = await client.open(title, assert.fail)
  assert.equal(vobsub.hls, false)
  assert.deepEqual(vobsub.imageSubtitle, { kind: 'vobsub', ordinal: 0, count: 1 })
  assert.equal(vobsub.pgs, undefined)
  assert.equal(vobsub.selectedSubtitleOption.value, '1:vobsub')
  assert.equal(vobsub.playbackInfo.find(r => r.label === 'Subtitles').value, '#1 · Embedded VobSub')
  await vobsub.stop()

  const dvbsub = await client.open(title, assert.fail, false, 'media-id', { subtitle: 2, burn: false })
  assert.equal(dvbsub.hls, false)
  assert.deepEqual(dvbsub.imageSubtitle, { kind: 'dvbsub', ordinal: 0, count: 1 })
  assert.equal(dvbsub.selectedSubtitleOption.value, '2:dvbsub')
  assert.equal(dvbsub.playbackInfo.find(r => r.label === 'Subtitles').value, '#2 · Embedded DVBSub')
  await dvbsub.stop()

  const ttml = await client.open(title, assert.fail, false, 'media-id', { subtitle: 3 })
  assert.equal(ttml.hls, false)
  assert.match(ttml.subtitleUri, /Subtitles\/3\/0\/Stream\.vtt$/)
  await ttml.stop()

  const tx3g = await client.open(title, assert.fail, false, 'media-id', { subtitle: 4 })
  assert.equal(tx3g.hls, false)
  assert.match(tx3g.subtitleUri, /Subtitles\/4\/0\/Stream\.vtt$/)
  await tx3g.stop()

  // PGS and DVBSub also play directly embedded inside MPEG-TS
  const ts = await fixture(t, { platform: 'android', container: 'ts', streams })
  const tsPgs = await ts.client.open(ts.title, assert.fail, false, 'media-id', { subtitle: 5, burn: false })
  assert.equal(tsPgs.hls, false)
  assert.deepEqual(tsPgs.imageSubtitle, { kind: 'pgs', ordinal: 0, count: 1 })
  await tsPgs.stop()
})

test('MPV accepts 7.1 surround, DTS/TrueHD/FLAC audio, and expanded containers', async t => {
  const { client, title } = await fixture(t, {
    platform: 'android', container: 'avi', streams: [
      { Type: 'Video', Codec: 'h264', Width: 1920, Height: 1080, Index: 0 },
      { Type: 'Audio', Codec: 'truehd', Channels: 8, ChannelLayout: '7.1', Index: 1, IsDefault: true }
    ]
  })
  client.setTrackPreferences({ preferMpv: true, subtitleMode: 'none' }, true)
  const stream = await client.open(title, assert.fail)
  assert.equal(stream.hls, false)
  assert.equal(stream.mpvContainer, 'avi')
  assert.deepEqual(stream.mpvAudio, { channels: 8, codec: 'truehd', track: 1, side: false })
  await stream.stop()
})

test('videoSpec exposes concise resolution, codec and range for single and multi-version titles', () => {
  const sdr = { Id: 'v1', Name: 'Main', Container: 'mkv', MediaStreams: [
    { Type: 'Video', Width: 1920, Height: 1080, Codec: 'h264', VideoRange: 'SDR' }
  ] }
  const hdr = { Id: 'v2', Name: 'UHD', Container: 'mkv', MediaStreams: [
    { Type: 'Video', Width: 3840, Height: 2160, Codec: 'hevc', BitDepth: 10, VideoRange: 'HDR', VideoRangeType: 'HDR10', ColorTransfer: 'smpte2084' }
  ] }
  assert.equal(videoSpec(sdr), '1080p H264 SDR')
  assert.equal(videoSpec(hdr), '4K HEVC HDR10')
  const single = moviePlayback(movieSources([sdr], 'android', false), false)
  assert.equal(single.videoSpec, '1080p H264 SDR')
  assert.equal(single.menus.some(m => m.kind === 'Version'), false)
  const picked = moviePlayback(movieSources([sdr, hdr], 'android', false), true, { sourceId: 'v2' })
  assert.equal(picked.videoSpec, '4K HEVC HDR10')
})

test('debugTrackList and transcodeDetails expose structured track and server transcoding diagnostics', () => {
  const source = {
    Id: 'v1', Container: 'mkv', MediaStreams: [
      { Index: 0, Type: 'Video', Codec: 'hevc', Width: 3840, Height: 2160 },
      { Index: 1, Type: 'Audio', Codec: 'ac3', Channels: 6, DisplayTitle: 'English 5.1', Language: 'eng' },
      { Index: 2, Type: 'Subtitle', Codec: 'subrip', DisplayTitle: 'English', Language: 'eng' }
    ]
  }
  const tracks = debugTrackList(source, 1, 2)
  assert.equal(tracks.length, 3)
  assert.deepEqual(tracks.map(t => [t.type, t.selected, t.codec]), [
    ['VIDEO', true, 'HEVC'], ['AUDIO', true, 'AC3'], ['TEXT', true, 'SUBRIP']
  ])
  assert.equal(transcodeDetails(source, 'DirectPlay', [], new URLSearchParams(), false, false, 8_000_000, true), undefined)
  const tc = transcodeDetails(source, 'Transcode', ['VideoCodecNotSupported'],
    new URLSearchParams('VideoCodec=h264&AudioCodec=aac&TranscodingMaxAudioChannels=2'), false, false, 8_000_000, false)
  assert.equal(tc.videoCodec, 'H264')
  assert.equal(tc.videoDirect, false)
  assert.equal(tc.audioCodec, 'AAC')
  assert.equal(tc.audioChannels, 2)
  assert.equal(tc.audioDirect, false)
  assert.equal(tc.reasons, 'Video codec not supported')
})

test('collectionTarget builds static video-only queues with adjacent and upcoming support for play all and shuffle', async t => {
  const signal = new AbortController().signal
  const movies = [
    { Id: 'm1', Name: 'Part 1', Type: 'Movie', MediaSourceCount: 1 },
    { Id: 'm2', Name: 'Part 2', Type: 'Movie', MediaSourceCount: 1 },
    { Id: 'a1', Name: 'Track', Type: 'Audio', MediaSourceCount: 1 }
  ]
  const { client, events } = await fixture(t, { episodes: movies })
  const first = await client.collectionTarget('box1', false, signal, { sort: 'PremiereDate', descending: false, played: 'any' })
  assert.equal(first.id, 'm1')
  assert.equal(first.queue.entries.length, 2)
  assert.deepEqual(events.at(-1).searchParams.getAll('includeItemTypes'), ['Movie', 'Episode', 'Video'])
  assert.deepEqual(events.at(-1).searchParams.getAll('sortBy'), ['PremiereDate', 'SortName'])
  const { previous, next } = await client.adjacentEpisodes(first, signal)
  assert.equal(previous, undefined)
  assert.equal(next.id, 'm2')
  const upcoming = await client.upcomingEpisodes(first, signal)
  assert.deepEqual(upcoming.map(u => u.item.id), ['m2'])
  const shuffled = await client.collectionTarget('box1', true, signal)
  assert.equal(shuffled.id, 'm1')
  assert.equal(events.at(-1).searchParams.get('sortBy'), 'Random')
})

test('sourceMediaInfo formats technical specs without exposing raw file paths', () => {
  const info = sourceMediaInfo({
    Id: 's1',
    Name: 'The.Simpsons.S38E06.1080p.WEB-DL',
    Path: '/mnt/secret/media/file.mkv',
    Container: 'mkv',
    Size: 450 * 1024 * 1024,
    Bitrate: 3_200_000,
    MediaStreams: [
      {
        Type: 'Video', Index: 0, Codec: 'h264', Profile: 'High', Level: 41,
        Width: 1920, Height: 1080, AspectRatio: '16:9', ReferenceFrameRate: 23.976,
        BitDepth: 8, PixelFormat: 'yuv420p', ColorSpace: 'bt709', BitRate: 2_560_000
      },
      {
        Type: 'Audio', Index: 1, Language: 'eng', Codec: 'eac3', ChannelLayout: '5.1',
        Channels: 6, SampleRate: 48000, BitRate: 640_000, IsDefault: true
      },
      {
        Type: 'Subtitle', Index: 2, Language: 'eng', Codec: 'subrip', IsDefault: true, IsHearingImpaired: true
      }
    ]
  }, 0)
  assert.equal(info.title, 'The.Simpsons.S38E06.1080p.WEB-DL')
  const map = Object.fromEntries(info.fields.map(f => [f.label, f.value]))
  assert.equal(map.Container, 'MKV · 450.0 MB · 3.2 Mbps')
  assert.equal(map.Video, 'H264 (High L4.1) · 1920 × 1080 · 16:9 · 23.976 fps')
  assert.equal(map.Color, 'SDR · 8-bit · yuv420p · bt709 · 2.56 Mbps')
  assert.equal(map.Audio, 'ENG · EAC3 · 5.1 · 48 kHz · 640 kbps · Default')
  assert.equal(map['Subtitles (1)'], 'ENG · SRT · Default, SDH')
  assert.ok(!JSON.stringify(info).includes('/mnt/secret'))
})

test('Tizen web capabilities direct-play HEVC 1080p + AAC 5.1 MKV and forced-HLS never throws false BitrateLimitError when maxBitrate exceeds source', async t => {
  const streams = [
    { Type: 'Video', Codec: 'hevc', Profile: 'Main 10', BitDepth: 10, PixelFormat: 'yuv420p10le', Width: 1920, Height: 1080, AverageFrameRate: 24, BitRate: 1_800_000, Index: 0 },
    { Type: 'Audio', Codec: 'aac', Channels: 6, ChannelLayout: '5.1', Language: 'eng', IsDefault: true, Index: 1 }
  ]
  const versions = [{ Id: 'hevc-aac51', Container: 'mkv', Bitrate: 2_100_000, SupportsDirectPlay: true, SupportsTranscoding: false, MediaStreams: streams }]
  const { events, base } = await fixture(t, { versions, container: 'mkv', streams })
  const api = new Api(base.replace(/\/$/, ''), { name: 'Siarr', version: '0.0.1' }, { name: 'Siarr Samsung TV', id: 'tizen-test' }, 'test-session', axios.create({ timeout: 5000 }))
  const tizenClient = buildClient(api, 'u1', { canManageSubtitles: false, audioConversionDenied: false, hidePlayedInLatest: false }, 'web', async v => v.codec === 'hevc' || v.codec === 'av1', undefined, false, {
    containers: ['mp4', 'mkv', 'm4v', 'mov', 'ts', 'mpegts'],
    audio: true,
    extraAudio: ['mp3', 'flac', 'opus', 'vorbis'],
    hdr: true
  })
  tizenClient.setMaxBitrate(200_000_000)
  const title = { id: 'film', name: 'HEVC AAC 5.1', resume: 0, versionCount: 1 }
  const direct = await tizenClient.open(title, assert.fail)
  assert.equal(direct.hls, false)
  const body = events.at(-1).data
  assert.equal(body.DeviceProfile.DirectPlayProfiles[0].VideoCodec, 'hevc')
  assert.match(body.DeviceProfile.DirectPlayProfiles[0].AudioCodec, /\baac\b/)
  assert.equal(body.DeviceProfile.CodecProfiles[0].Conditions[0].Value, '8')
  await direct.stop()
  // Even if forceHls clamps requested bitrate to 1 Mbps on a server without transcoding,
  // a 2.1 Mbps file must not report BitrateLimitError when maxBitrate is 200 Mbps.
  await assert.rejects(
    tizenClient.open(title, assert.fail, true, 'hevc-aac51'),
    err => !(err instanceof BitrateLimitError) && /No compatible playback source/.test(err.message)
  )
})
