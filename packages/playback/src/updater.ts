export const GITHUB_REPO_OWNER = 'GOvEy1nw'
export const GITHUB_REPO_NAME = 'siarr'
export const GITHUB_RELEASES_API = `https://api.github.com/repos/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases/latest`
export const GITHUB_RELEASES_URL = `https://github.com/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases`
export const UPDATE_CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000
export const UPDATE_PREF_KEY = 'siarr.update-state.v1'

export type ParsedVersion = {
  major: number
  minor: number
  patch: number
  prerelease?: string
  raw: string
}

export type ReleaseAssets = {
  apkUrl?: string
  apkName?: string
  apkSize?: number
  ipaUrl?: string
  ipaName?: string
  wgtUrl?: string
  wgtName?: string
  ipkUrl?: string
  ipkName?: string
}

export type ReleaseInfo = {
  version: string
  tagName: string
  name: string
  publishedAt?: string
  htmlUrl: string
  notes: string[]
  assets: ReleaseAssets
}

export type UpdateCheckResult = {
  status: 'update-available' | 'up-to-date' | 'no-releases'
  installedVersion: string
  release: ReleaseInfo | null
}

export type UpdatePreferences = {
  lastCheckedAt: number
  skippedVersion?: string
}

const APP_NOTE_RE = /<!--\s*app-note:\s*(.+?)\s*-->/gi

export function parseReleaseVersion(input?: string | null): ParsedVersion | null {
  if (!input) return null
  const trimmed = input.trim()
  const match = trimmed.match(/v?(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?/)
  if (!match) return null
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = match[3] !== undefined ? Number(match[3]) : 0
  if (!Number.isFinite(major) || !Number.isFinite(minor) || !Number.isFinite(patch)) return null
  return {
    major,
    minor,
    patch,
    prerelease: match[4] || undefined,
    raw: `${major}.${minor}.${patch}${match[4] ? '-' + match[4] : ''}`
  }
}

export function compareReleaseVersions(a: ParsedVersion, b: ParsedVersion): number {
  if (a.major !== b.major) return a.major - b.major
  if (a.minor !== b.minor) return a.minor - b.minor
  if (a.patch !== b.patch) return a.patch - b.patch
  if (!a.prerelease && !b.prerelease) return 0
  if (!a.prerelease) return 1
  if (!b.prerelease) return -1
  return a.prerelease.localeCompare(b.prerelease, undefined, { numeric: true, sensitivity: 'base' })
}

export function isNewerVersion(installed: string, candidate: string): boolean {
  const current = parseReleaseVersion(installed)
  const next = parseReleaseVersion(candidate)
  if (!current || !next) return false
  return compareReleaseVersions(next, current) > 0
}

export function isTrustedGitHubAssetUrl(raw?: string | null): raw is string {
  if (!raw || typeof raw !== 'string') return false
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'https:') return false
    const host = parsed.hostname.toLowerCase()
    return host === 'github.com' || host.endsWith('.github.com') || host.endsWith('.githubusercontent.com')
  } catch {
    return false
  }
}

export function extractReleaseNotes(body?: string | null): string[] {
  if (!body) return []
  const explicit: string[] = []
  let m: RegExpExecArray | null
  APP_NOTE_RE.lastIndex = 0
  while ((m = APP_NOTE_RE.exec(body)) !== null) {
    const note = m[1]?.trim()
    if (note) explicit.push(note)
  }
  if (explicit.length > 0) return explicit.slice(0, 8)

  return body
    .replace(/<!--[\s\S]*?-->/g, '')
    .split(/\r?\n/)
    .map(line => line.replace(/^#+\s*/, '').replace(/^[-*]\s+/, '• ').replace(/`([^`]+)`/g, '$1').trim())
    .filter(line => line.length > 0 && !/^full changelog/i.test(line))
    .slice(0, 8)
}

type RawAsset = {
  name?: unknown
  browser_download_url?: unknown
  size?: unknown
}

export function pickReleaseAssets(rawAssets: unknown): ReleaseAssets {
  const list = Array.isArray(rawAssets) ? (rawAssets as RawAsset[]) : []
  const valid = list
    .map(a => ({
      name: typeof a?.name === 'string' ? a.name.trim() : '',
      url: typeof a?.browser_download_url === 'string' ? a.browser_download_url.trim() : '',
      size: typeof a?.size === 'number' && Number.isFinite(a.size) && a.size > 0 ? a.size : undefined
    }))
    .filter(a => a.name && isTrustedGitHubAssetUrl(a.url))

  const pickByExt = (ext: string) => {
    const matches = valid.filter(a => a.name.toLowerCase().endsWith(ext))
    return matches.find(a => /siarr/i.test(a.name) && !/debug/i.test(a.name))
      ?? matches.find(a => !/debug/i.test(a.name))
      ?? matches[0]
  }

  const apk = pickByExt('.apk')
  const ipa = pickByExt('.ipa')
  const wgt = pickByExt('.wgt')
  const ipk = pickByExt('.ipk')

  return {
    ...(apk ? { apkUrl: apk.url, apkName: apk.name, apkSize: apk.size } : {}),
    ...(ipa ? { ipaUrl: ipa.url, ipaName: ipa.name } : {}),
    ...(wgt ? { wgtUrl: wgt.url, wgtName: wgt.name } : {}),
    ...(ipk ? { ipkUrl: ipk.url, ipkName: ipk.name } : {})
  }
}

export function sideStoreInstallUrl(ipaUrl: string): string {
  return 'sidestore://install?url=' + encodeURIComponent(ipaUrl)
}

export function altStoreInstallUrl(ipaUrl: string): string {
  return 'altstore://install?url=' + encodeURIComponent(ipaUrl)
}

export function readUpdatePreferences(raw: string | null | undefined): UpdatePreferences {
  if (!raw) return { lastCheckedAt: 0 }
  try {
    const parsed = JSON.parse(raw) as Partial<UpdatePreferences>
    return {
      lastCheckedAt: typeof parsed.lastCheckedAt === 'number' && Number.isFinite(parsed.lastCheckedAt) ? parsed.lastCheckedAt : 0,
      skippedVersion: typeof parsed.skippedVersion === 'string' && parsed.skippedVersion.trim() ? parsed.skippedVersion.trim() : undefined
    }
  } catch {
    return { lastCheckedAt: 0 }
  }
}

export function shouldAutoCheckUpdate(prefs: UpdatePreferences, now = Date.now()): boolean {
  return now - prefs.lastCheckedAt >= UPDATE_CHECK_INTERVAL_MS
}

export async function checkGitHubUpdate(
  installedVersion: string,
  signal?: AbortSignal,
  apiUrl = GITHUB_RELEASES_API
): Promise<UpdateCheckResult> {
  const res = await fetch(apiUrl, {
    method: 'GET',
    headers: { Accept: 'application/vnd.github+json' },
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    signal
  })

  if (res.status === 404) {
    return { status: 'no-releases', installedVersion, release: null }
  }
  if (!res.ok) {
    throw new Error(`Update check failed (${res.status})`)
  }

  const data = (await res.json()) as Record<string, unknown>
  if (data.draft === true) {
    return { status: 'no-releases', installedVersion, release: null }
  }
  const tagName = typeof data.tag_name === 'string' ? data.tag_name.trim() : ''
  const rawName = typeof data.name === 'string' ? data.name.trim() : ''
  const parsed = parseReleaseVersion(tagName) ?? parseReleaseVersion(rawName)
  if (!parsed) {
    return { status: 'no-releases', installedVersion, release: null }
  }

  const htmlUrlRaw = typeof data.html_url === 'string' ? data.html_url.trim() : ''
  const htmlUrl = isTrustedGitHubAssetUrl(htmlUrlRaw) ? htmlUrlRaw : GITHUB_RELEASES_URL
  const publishedAt = typeof data.published_at === 'string' ? data.published_at : undefined
  const body = typeof data.body === 'string' ? data.body : ''

  const release: ReleaseInfo = {
    version: parsed.raw,
    tagName: tagName || 'v' + parsed.raw,
    name: rawName || tagName || 'Siarr ' + parsed.raw,
    publishedAt,
    htmlUrl,
    notes: extractReleaseNotes(body),
    assets: pickReleaseAssets(data.assets)
  }

  return {
    status: isNewerVersion(installedVersion, release.version) ? 'update-available' : 'up-to-date',
    installedVersion,
    release
  }
}
