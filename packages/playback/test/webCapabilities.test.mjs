import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { Api } from '@jellyfin/sdk'
import axios from 'axios'
import { buildClient } from '../src/index.ts'

async function tvFixture(t, { container = 'mkv', streams, supports, webCapabilities, playlist = '/videos/film/master.m3u8?AudioCodec=aac&TranscodingMaxAudioChannels=2&VideoCodec=h264&AllowVideoStreamCopy=false' }) {
  const requests = []
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost')
    let body = ''
    for await (const chunk of req) body += chunk
    requests.push({ path: pathname, data: body ? JSON.parse(body) : undefined })
    if (pathname === '/jf/Items/film/PlaybackInfo') {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({
        PlaySessionId: 'tv-play-1',
        MediaSources: [{
          Id: 'src-1',
          Container: container,
          SupportsDirectPlay: true,
          SupportsDirectStream: true,
          SupportsTranscoding: true,
          TranscodingUrl: playlist,
          TranscodingSubProtocol: 'hls',
          MediaStreams: streams
        }]
      }))
      return
    }
    res.writeHead(pathname.startsWith('/jf/Sessions/') || pathname === '/jf/Videos/ActiveEncodings' ? 204 : 404).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())

  const base = 'http://127.0.0.1:' + server.address().port + '/jf'
  const api = new Api(base, { name: 'Siarr', version: '0.1.0' }, { name: 'Siarr TV', id: 'tv-test-1' }, 'tok-1', axios.create())
  const client = buildClient(api, 'u1', {}, 'web', supports, undefined, false, webCapabilities)
  const title = { id: 'film', name: 'TV Probe', resume: 0, type: 'Movie', duration: 5400 }
  return { client, title, requests }
}

test('Tizen/WebOS webCapabilities enables MKV + HEVC HDR10 + EAC3 5.1 direct play on web platform', async t => {
  const streams = [
    { Type: 'Video', Codec: 'hevc', Width: 3840, Height: 2160, BitDepth: 10, AverageFrameRate: 24, BitRate: 18_000_000, VideoRange: 'HDR', VideoRangeType: 'HDR10', Index: 0 },
    { Type: 'Audio', Codec: 'eac3', Channels: 6, Index: 1, IsDefault: true, Language: 'eng' }
  ]
  const tvCaps = {
    containers: ['mp4', 'mkv', 'm4v', 'mov', 'ts', 'mpegts'],
    audio: 'dolby',
    extraAudio: ['mp3', 'flac', 'opus', 'dts'],
    hdr: true
  }
  const supports = async ({ codec, hdr }) => {
    if (codec === 'hevc' && hdr === 'HDR10') return 'HDR10'
    return codec === 'hevc' || codec === 'h264'
  }
  const { client, title, requests } = await tvFixture(t, { container: 'mkv', streams, supports, webCapabilities: tvCaps })
  const opened = await client.open(title, () => {})
  t.after(() => opened.stop())

  assert.equal(opened.hls, false, 'Expected direct play MKV on Smart TV')
  const profile = requests.find(r => r.path === '/jf/Items/film/PlaybackInfo')?.data?.DeviceProfile
  assert.ok(profile, 'DeviceProfile sent to PlaybackInfo')
  const allContainers = profile.DirectPlayProfiles.map(p => p.Container).join(',')
  const allCodecs = profile.DirectPlayProfiles.map(p => p.AudioCodec).join(',')
  assert.ok(allContainers.includes('mkv'), 'MKV included in TV DirectPlayProfile')
  assert.ok(allCodecs.includes('eac3'), 'EAC3 surround included in TV DirectPlayProfile')
  assert.ok(allCodecs.includes('dts'), 'Extra TV audio codecs included in DirectPlayProfile')
})

test('Default browser web without webCapabilities stays conservative (MP4/stereo/SDR transcodes MKV HDR EAC3)', async t => {
  const streams = [
    { Type: 'Video', Codec: 'hevc', Width: 3840, Height: 2160, BitDepth: 10, AverageFrameRate: 24, BitRate: 18_000_000, VideoRange: 'HDR', VideoRangeType: 'HDR10', Index: 0 },
    { Type: 'Audio', Codec: 'eac3', Channels: 6, Index: 1, IsDefault: true, Language: 'eng' }
  ]
  const supports = async ({ hdr }) => !hdr
  const { client, title, requests } = await tvFixture(t, { container: 'mkv', streams, supports, webCapabilities: undefined })
  const opened = await client.open(title, () => {})
  t.after(() => opened.stop())

  assert.equal(opened.hls, true, 'Default web must transcode MKV + HDR10 + EAC3')
  const profile = requests.find(r => r.path === '/jf/Items/film/PlaybackInfo')?.data?.DeviceProfile
  const directPlay = profile.DirectPlayProfiles[0]
  assert.equal(directPlay.Container, 'mp4', 'Default web only direct-plays mp4')
  assert.equal(directPlay.AudioCodec, 'aac', 'Default web only direct-plays aac')
})
