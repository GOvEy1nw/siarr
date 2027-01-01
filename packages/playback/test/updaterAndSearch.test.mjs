import assert from 'node:assert/strict'
import test from 'node:test'
import http from 'node:http'
import {
  altStoreInstallUrl,
  checkGitHubUpdate,
  extractReleaseNotes,
  isNewerVersion,
  isTrustedGitHubAssetUrl,
  parseReleaseVersion,
  pickReleaseAssets,
  readUpdatePreferences,
  shouldAutoCheckUpdate,
  sideStoreInstallUrl,
  UPDATE_CHECK_INTERVAL_MS
} from '../src/updater.ts'
import { splitSearchRows } from '../src/useProbe.ts'
import { loadChannels, provider } from '../src/iptv.ts'

function cardStub(id, type, discovery = false) {
  return {
    id,
    type,
    title: id,
    name: id,
    overview: '',
    metadata: type,
    genres: [],
    directors: [],
    cast: [],
    studios: [],
    playable: type !== 'Series',
    favorite: false,
    played: false,
    resume: 0,
    duration: 0,
    versionCount: 1,
    ...(discovery ? { discovery: { key: id, id: 1, kind: 'movie', title: id, overview: '', genres: [] } } : {})
  }
}

test('splitSearchRows breaks search results into Movies, Shows, wide Episodes, and Discover', () => {
  const local = [
    cardStub('m1', 'Movie'),
    cardStub('b1', 'BoxSet'),
    cardStub('s1', 'Series'),
    cardStub('e1', 'Episode')
  ]
  const discover = [cardStub('d1', 'Movie', true)]
  const rows = splitSearchRows(local, discover)

  assert.deepEqual(
    rows.map(r => ({ id: r.id, label: r.label, wide: !!r.wide, ids: r.items.map(i => i.id) })),
    [
      { id: 'search-movies', label: 'Movies', wide: false, ids: ['m1', 'b1'] },
      { id: 'search-shows', label: 'Shows', wide: false, ids: ['s1'] },
      { id: 'search-episodes', label: 'Episodes', wide: true, ids: ['e1'] },
      { id: 'search-discover', label: 'Discover', wide: false, ids: ['d1'] }
    ]
  )
})

test('updater parses semver tags, compares pre-releases, validates GitHub asset hosts, and extracts notes', () => {
  assert.deepEqual(parseReleaseVersion('v1.2.3'), { major: 1, minor: 2, patch: 3, prerelease: undefined, raw: '1.2.3' })
  assert.deepEqual(parseReleaseVersion('Siarr 0.2.0-rc.1'), { major: 0, minor: 2, patch: 0, prerelease: 'rc.1', raw: '0.2.0-rc.1' })

  assert.equal(isNewerVersion('0.1.0', '0.1.0'), false)
  assert.equal(isNewerVersion('0.1.0', '0.1.1'), true)
  assert.equal(isNewerVersion('0.2.0-rc.1', '0.2.0'), true)
  assert.equal(isNewerVersion('0.2.0', '0.2.0-rc.2'), false)

  assert.equal(isTrustedGitHubAssetUrl('https://github.com/GOvEy1nw/siarr/releases/download/v0.2.0/Siarr.apk'), true)
  assert.equal(isTrustedGitHubAssetUrl('https://objects.githubusercontent.com/github-production-release-asset/123'), true)
  assert.equal(isTrustedGitHubAssetUrl('http://github.com/GOvEy1nw/siarr/releases/download/v0.2.0/Siarr.apk'), false)
  assert.equal(isTrustedGitHubAssetUrl('https://evil.example.com/github.com/Siarr.apk'), false)

  const assets = pickReleaseAssets([
    { name: 'Siarr-0.2.0.apk', browser_download_url: 'https://github.com/GOvEy1nw/siarr/releases/download/v0.2.0/Siarr-0.2.0.apk', size: 42_000_000 },
    { name: 'Siarr-0.2.0.ipa', browser_download_url: 'https://github.com/GOvEy1nw/siarr/releases/download/v0.2.0/Siarr-0.2.0.ipa' },
    { name: 'Siarr.wgt', browser_download_url: 'https://github.com/GOvEy1nw/siarr/releases/download/v0.2.0/Siarr.wgt' },
    { name: 'evil.apk', browser_download_url: 'https://attacker.invalid/evil.apk' }
  ])
  assert.equal(assets.apkName, 'Siarr-0.2.0.apk')
  assert.equal(assets.ipaName, 'Siarr-0.2.0.ipa')
  assert.equal(assets.wgtName, 'Siarr.wgt')

  assert.equal(
    sideStoreInstallUrl(assets.ipaUrl),
    'sidestore://install?url=https%3A%2F%2Fgithub.com%2FGOvEy1nw%2Fsiarr%2Freleases%2Fdownload%2Fv0.2.0%2FSiarr-0.2.0.ipa'
  )
  assert.equal(
    altStoreInstallUrl(assets.ipaUrl),
    'altstore://install?url=https%3A%2F%2Fgithub.com%2FGOvEy1nw%2Fsiarr%2Freleases%2Fdownload%2Fv0.2.0%2FSiarr-0.2.0.ipa'
  )

  assert.deepEqual(
    extractReleaseNotes('Intro\n<!-- app-note: Faster Tizen Live TV -->\n<!-- app-note: New TV search page -->'),
    ['Faster Tizen Live TV', 'New TV search page']
  )

  const prefs = readUpdatePreferences(JSON.stringify({ lastCheckedAt: 1_000, skippedVersion: '0.1.5' }))
  assert.equal(prefs.skippedVersion, '0.1.5')
  assert.equal(shouldAutoCheckUpdate(prefs, 1_000 + UPDATE_CHECK_INTERVAL_MS - 1), false)
  assert.equal(shouldAutoCheckUpdate(prefs, 1_000 + UPDATE_CHECK_INTERVAL_MS), true)
})

test('checkGitHubUpdate handles 404 before first release and detects newer releases', async () => {
  let mode = '404'
  const server = http.createServer((req, res) => {
    if (mode === '404') {
      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ message: 'Not Found' }))
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({
      tag_name: 'v0.2.0',
      name: 'Siarr 0.2.0',
      html_url: 'https://github.com/GOvEy1nw/siarr/releases/tag/v0.2.0',
      body: '- Improved Tizen hub animations\n- Added self-updater',
      assets: [
        {
          name: 'Siarr.apk',
          browser_download_url: 'https://github.com/GOvEy1nw/siarr/releases/download/v0.2.0/Siarr.apk',
          size: 55_000_000
        }
      ]
    }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const url = `http://127.0.0.1:${port}/releases/latest`

  try {
    const empty = await checkGitHubUpdate('0.1.0', undefined, url)
    assert.equal(empty.status, 'no-releases')

    mode = '200'
    const avail = await checkGitHubUpdate('0.1.0', undefined, url)
    assert.equal(avail.status, 'update-available')
    assert.equal(avail.release?.version, '0.2.0')
    assert.equal(avail.release?.assets.apkName, 'Siarr.apk')

    const current = await checkGitHubUpdate('0.2.0', undefined, url)
    assert.equal(current.status, 'up-to-date')
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})

test('loadChannels respects nativeTs on Tizen while preserving HLS default for plain web', async () => {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1')
    const action = u.searchParams.get('action')
    res.writeHead(200, { 'Content-Type': 'application/json' })
    if (action === 'get_live_categories') {
      res.end(JSON.stringify([{ category_id: '1', category_name: 'UK' }]))
    } else if (action === 'get_live_streams') {
      res.end(JSON.stringify([{ stream_id: '101', name: 'BBC One', category_id: '1', stream_type: 'live' }]))
    } else {
      res.end(JSON.stringify({ user_info: { auth: '1', status: 'Active', allowed_output_formats: ['ts', 'm3u8'] } }))
    }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  const acc = provider({ serverUrl: base, username: 'u', password: 'p', streamFormat: 'AUTO' })

  try {
    const plainWeb = await loadChannels(acc, new AbortController().signal, 'web', false)
    assert.equal(plainWeb.format, 'm3u8')
    assert.equal(plainWeb.alternateFormat, 'ts')

    const tizenAvPlay = await loadChannels(acc, new AbortController().signal, 'web', true)
    assert.equal(tizenAvPlay.format, 'ts')
    assert.equal(tizenAvPlay.alternateFormat, 'm3u8')
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})
