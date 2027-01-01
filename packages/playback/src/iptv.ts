import axios from 'axios'
import { isLocalNetworkHost } from './authentication.ts'
import type { Platform } from './index.ts'
import { guideParser, type Programme, type XmltvReader } from './xmltv.ts'
import { readWebXmltv } from './webXmltv.ts'

export const guideOffsetLimit = 180

export type StreamOutputFormat = 'ts' | 'm3u8' | 'fmp4'

export type Provider = {
  serverUrl: string
  username: string
  password: string
  customEpgUrl?: string
  streamFormat: 'AUTO' | 'HLS' | 'TS' | 'FMP4'
  pillGroups?: { id: string; icon: string; label: string; items: { categoryId: string; label?: string }[] }[]
}

export type Channel = { id: string; name: string; category: string; epg: string; logo?: string; brand: string }
export type AccountInfo = { status?: string; expiresAt?: number; maxConnections?: number; activeConnections?: number }
type Row = Record<string, unknown>
const object = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v)
const text = (v: unknown) => typeof v === 'string' || typeof v === 'number' ? String(v).trim() : ''

function httpUrl(value: string) {
  const url = new URL(value)
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.hash) throw new Error('Invalid IPTV address')
  return url
}

export function provider(input: Provider): Provider {
  const url = httpUrl(input.serverUrl.trim())
  url.search = ''
  const serverUrl = url.href.replace(/\/+$/, '').replace(/\/(?:player_api|xmltv)\.php$/i, '')
  const username = input.username.trim()
  if (!username || !input.password || [username, input.password].some(s => s === '.' || s === '..')) {
    throw new Error('Invalid provider credentials')
  }
  const customEpgUrl = input.customEpgUrl?.trim()
  if (customEpgUrl) httpUrl(customEpgUrl)
  return { ...input, username, serverUrl, customEpgUrl }
}

function isRemoteHost(serverOrigin?: string): boolean {
  if (!serverOrigin) return false
  try {
    return !isLocalNetworkHost(new URL(serverOrigin).hostname)
  } catch {
    return false
  }
}

// Undefined means no authoritative response. Only an explicit false revokes managed settings.
export function managedProvider(data: unknown, serverOrigin?: string): Provider | null | undefined {
  if (!object(data)) return undefined
  if (data.enabled === false) return null
  if (data.enabled !== true || typeof data.serverUrl !== 'string' ||
      typeof data.username !== 'string' || typeof data.password !== 'string') return undefined
  const format = text(data.streamFormat).toUpperCase()
  const pillGroups = Array.isArray(data.pillGroups) ? data.pillGroups.filter(object).map(group => ({
    id: text(group.id), label: text(group.label), icon: text(group.icon).toLowerCase(),
    items: Array.isArray(group.items) ? group.items.filter(object).map(item => ({
      categoryId: text(item.categoryId), label: text(item.label)
    })) : []
  })) : []
  const parsed = provider({ serverUrl: data.serverUrl, username: data.username, password: data.password,
    customEpgUrl: text(data.customEpgUrl), streamFormat: format === 'HLS' || format === 'TS' || format === 'FMP4' ? format : 'AUTO', pillGroups })
  // Prevent a remote public Jellyfin server from pushing local/RFC1918 IPTV or EPG targets (LAN SSRF).
  if (isRemoteHost(serverOrigin)) {
    if (isLocalNetworkHost(new URL(parsed.serverUrl).hostname)) return undefined
    if (parsed.customEpgUrl && isLocalNetworkHost(new URL(parsed.customEpgUrl).hostname)) return undefined
  }
  return parsed
}

export function liveUrl(account: Provider, id: string, format: StreamOutputFormat) {
  if (!/^\d+$/.test(id)) throw new Error('Invalid channel')
  return account.serverUrl + '/live/' + encodeURIComponent(account.username) + '/' +
    encodeURIComponent(account.password) + '/' + id + '.' + format
}

export function parseGuide(xml: string, ids: Set<string>, now = Date.now(), margin = 0) {
  const parser = guideParser(ids, now, margin)
  parser.write(xml)
  return parser.finish()
}

export function onAir(entries: Programme[] | undefined, now: number) {
  const current = entries?.find(p => p.start <= now && now < p.stop)
  return { now: current?.title, next: entries?.find(p => p.start > now)?.title }
}

// Separate transport: the Jellyfin SDK and its authorization header never reach the provider or EPG,
// and redirects are refused so provider credentials cannot be redirected cross-origin.
const http = axios.create({
  timeout: 15_000,
  adapter: 'fetch',
  withCredentials: false,
  maxRedirects: 0,
  maxContentLength: 8_000_000,
  fetchOptions: { redirect: 'error', referrerPolicy: 'no-referrer' }
})

// Use the supplied brand colour where available, otherwise keep a stable rich dark-mode tint across refreshes.
const tints = ['#b91c2e', '#0f766e', '#1d4e89', '#2d5a27', '#6b2d5c', '#9a3412', '#3730a3', '#155e75']
function branding(row: Row, id: string) {
  let logo: string | undefined
  const icon = text(row.stream_icon)
  if (icon) {
    try { logo = httpUrl(icon).href } catch { /* Some providers use placeholders. */ }
  }
  const color = text(row.brand_color)
  const brand = /^#[0-9a-f]{6}$/i.test(color) ? color : tints[Number(id.slice(-6)) % tints.length]
  return { logo, brand }
}

export function liveFormat(choice: Provider['streamFormat'], automatic: StreamOutputFormat): StreamOutputFormat {
  return choice === 'AUTO' ? automatic : choice === 'HLS' ? 'm3u8' : choice === 'FMP4' ? 'fmp4' : 'ts'
}

export async function loadChannels(account: Provider, signal: AbortSignal, platform: Platform, nativeTs = platform !== 'web') {
  const { serverUrl, username, password, streamFormat } = account
  const call = async (action?: string) => (await http.get(serverUrl + '/player_api.php',
    { params: { username, password, action }, signal })).data
  const info = (await call())?.user_info
  if (!['1', 'true'].includes(String(info?.auth).toLowerCase()) ||
      /^(disabled|expired|banned)$/i.test(text(info.status))) throw new Error('IPTV login refused')
  const expSec = Number(text(info.exp_date))
  const maxCons = Number(text(info.max_connections))
  const activeCons = Number(text(info.active_cons))
  const accountInfo: AccountInfo = {
    status: text(info.status) || undefined,
    expiresAt: Number.isFinite(expSec) && expSec > 0 ? expSec * 1000 : undefined,
    maxConnections: Number.isFinite(maxCons) && maxCons > 0 ? maxCons : undefined,
    activeConnections: Number.isFinite(activeCons) && activeCons >= 0 ? activeCons : undefined
  }
  const formats: unknown[] = Array.isArray(info.allowed_output_formats) ? info.allowed_output_formats : []
  const supported = formats.map(v => text(v).toLowerCase()).filter(v => /^(m3u8|hls|fmp4|ts|mpegts)$/.test(v))
  const isHls = (format: string) => /^(m3u8|hls)$/.test(format)
  const isFmp4 = (format: string) => format === 'fmp4'
  const hasTs = supported.some(v => /^(ts|mpegts)$/.test(v))
  const hasHls = supported.some(isHls)
  const hasFmp4 = supported.some(isFmp4)
  const preferHls = !nativeTs ? (!supported.length || hasHls || hasFmp4) : (isHls(supported[0]) || isFmp4(supported[0]))
  const automatic: StreamOutputFormat = preferHls
    ? (hasHls || !hasFmp4 ? 'm3u8' : 'fmp4')
    : 'ts'
  const alternateFormat: StreamOutputFormat | undefined =
    automatic === 'ts' ? (hasFmp4 ? 'fmp4' : hasHls ? 'm3u8' : undefined)
    : automatic === 'm3u8' ? (hasTs ? 'ts' : hasFmp4 ? 'fmp4' : undefined)
    : (hasTs ? 'ts' : hasHls ? 'm3u8' : undefined)
  const [categories, streams] = await Promise.all([call('get_live_categories'), call('get_live_streams')])
  if (!Array.isArray(streams)) throw new Error('Invalid IPTV catalogue')
  const names = new Map<string, string>()
  if (Array.isArray(categories)) for (const cat of categories.filter(object)) {
    const id = text(cat.category_id)
    if (id) names.set(id, text(cat.category_name) || id)
  }
  const channels: Channel[] = []
  const seen = new Set<string>()
  const counts = new Map<string, number>()
  for (const row of streams.filter(object)) {
    const id = text(row.stream_id)
    if (!/^\d+$/.test(id) || seen.has(id) || (row.stream_type && row.stream_type !== 'live')) continue
    const category = text(row.category_id)
    channels.push({ id, category, ...branding(row, id), name: text(row.name) || 'Channel ' + id, epg: text(row.epg_channel_id).toLowerCase() })
    seen.add(id)
    counts.set(category, (counts.get(category) ?? 0) + 1)
    if (category && !names.has(category)) names.set(category, category)
  }
  const groups = new Map<string, string>()
  for (const group of account.pillGroups ?? []) for (const item of group.items) {
    if (item.categoryId && counts.has(item.categoryId) && !groups.has(item.categoryId)) groups.set(item.categoryId, item.label || names.get(item.categoryId)!)
  }
  for (const [id, label] of names) if (counts.has(id) && !groups.has(id)) groups.set(id, label)
  return { channels, groups: [...groups].map(([id, label]) => ({ id: 'category:' + id, label, channelCount: counts.get(id)! })),
    automatic, alternateFormat, format: liveFormat(streamFormat, automatic), accountInfo }
}

export function guideUrl(account: Provider) {
  return account.customEpgUrl || account.serverUrl + '/xmltv.php?username=' +
    encodeURIComponent(account.username) + '&password=' + encodeURIComponent(account.password)
}

export async function loadGuide(account: Provider, channels: Channel[], signal: AbortSignal, read: XmltvReader = readWebXmltv) {
  const ids = new Set(channels.map(c => c.epg).filter(Boolean))
  if (!ids.size) return new Map<string, Programme[]>()
  const url = guideUrl(account)
  const parser = guideParser(ids, Date.now(), guideOffsetLimit * 60_000)
  const controller = new AbortController()
  const abort = () => controller.abort()
  if (signal.aborted) throw new Error('Guide cancelled')
  signal.addEventListener('abort', abort)
  const timeout = setTimeout(abort, 180_000)
  try {
    await read(url, controller.signal, parser.write)
    if (controller.signal.aborted) throw new Error('Guide cancelled')
    return parser.finish()
  } finally {
    signal.removeEventListener('abort', abort)
    clearTimeout(timeout)
  }
}
