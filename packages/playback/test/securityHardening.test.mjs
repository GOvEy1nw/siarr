import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isLocalNetworkHost } from '../src/authentication.ts'
import { sanitizeDiagnosticText } from '../src/diagnostics.ts'
import { managedProvider } from '../src/iptv.ts'
import { sha256HexSync } from '../src/sha256.ts'

test('isLocalNetworkHost classifies LAN, loopback, Tailscale CGNAT, and local mDNS vs public WAN hosts', () => {
  // Local / LAN / Tailscale hosts
  for (const host of [
    'localhost', 'sub.localhost', '127.0.0.1', '127.255.0.1',
    '10.0.0.5', '172.16.0.1', '172.31.255.254', '192.168.1.50', '169.254.10.20',
    '100.64.0.1', '100.100.100.100', '100.127.255.254',
    '::1', '[::1]', '[::ffff:192.168.1.10]', 'fd12:3456:789a::1', 'fe80::1%eth0',
    'jellyfin', 'nas.local', 'media.lan', 'box.home.arpa', 'server.internal'
  ]) {
    assert.equal(isLocalNetworkHost(host), true, `expected local: ${host}`)
  }

  // Public WAN hosts
  for (const host of [
    '', '8.8.8.8', '1.1.1.1', '172.15.255.255', '172.32.0.1', '192.169.1.1',
    '100.63.255.255', '100.128.0.1', '2606:4700:4700::1111',
    'jellyfin.example.com', 'iptv.provider.net', 'my-local.com'
  ]) {
    assert.equal(isLocalNetworkHost(host), false, `expected remote: ${host}`)
  }
})

test('managedProvider blocks remote-to-LAN SSRF while allowing remote HTTP/HTTPS IPTV and LAN-to-LAN setups', () => {
  const lanPayload = {
    enabled: true,
    serverUrl: 'http://192.168.1.1:8080',
    username: 'viewer',
    password: 'secret'
  }
  const loopbackEpgPayload = {
    enabled: true,
    serverUrl: 'https://iptv.provider.test',
    customEpgUrl: 'http://127.0.0.1:9000/epg.xml',
    username: 'viewer',
    password: 'secret'
  }
  const remoteHttpPayload = {
    enabled: true,
    serverUrl: 'http://line.iptv-provider.test:8080',
    customEpgUrl: 'http://epg.iptv-provider.test/xmltv.php?key=abc',
    username: 'viewer',
    password: 'secret'
  }

  // Remote public Jellyfin server cannot push private/loopback IPTV or EPG targets
  assert.equal(managedProvider(lanPayload, 'https://media.example.com'), undefined)
  assert.equal(managedProvider(loopbackEpgPayload, 'https://media.example.com'), undefined)

  // Remote public Jellyfin server CAN push legitimate remote HTTP or HTTPS IPTV providers
  assert.equal(managedProvider(remoteHttpPayload, 'https://media.example.com')?.serverUrl, 'http://line.iptv-provider.test:8080')

  // Local LAN / Tailscale Jellyfin server CAN push local LAN IPTV proxies (e.g. Threadfin/Dispatcharr)
  assert.equal(managedProvider(lanPayload, 'http://192.168.1.50:8096')?.serverUrl, 'http://192.168.1.1:8080')
  assert.equal(managedProvider(lanPayload, 'https://100.90.10.20:8920')?.serverUrl, 'http://192.168.1.1:8080')
})

test('sha256HexSync matches official FIPS 180-4 SHA-256 test vectors', () => {
  assert.equal(
    sha256HexSync(''),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
  )
  assert.equal(
    sha256HexSync('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  )
  assert.equal(
    sha256HexSync('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'),
    '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'
  )
})

test('sanitizeDiagnosticText scrubs Jellyfin ApiKey, MediaBrowser Token, URL userinfo, and Xtream credentials', () => {
  const dirty = [
    'GET https://jf.example.com/Videos/1/master.m3u8?MediaSourceId=1&ApiKey=LIVE_JF_SECRET_99&SegmentContainer=mp4',
    'Authorization: MediaBrowser Client="Siarr", Token="HEADER_SECRET_42"',
    'http://myuser:mypass@iptv.example.net:8080/movie/iptvUser/iptvPass/104.mkv?x-emby-token=EMBY_1&auth=SIG_2'
  ].join(' | ')
  const clean = sanitizeDiagnosticText(dirty + ' '.repeat(10))
  for (const secret of ['LIVE_JF_SECRET_99', 'HEADER_SECRET_42', 'myuser', 'mypass', 'iptvUser', 'iptvPass', 'EMBY_1', 'SIG_2']) {
    assert.equal(clean.includes(secret), false, `leaked ${secret} in: ${clean}`)
  }
})
