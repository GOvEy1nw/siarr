import type { UserDto } from '@jellyfin/sdk/lib/generated-client/models/user-dto'
import { Api } from '@jellyfin/sdk'
import { getAuthenticationApi, getSessionApi, getSystemApi, getUserApi } from '@jellyfin/sdk/lib/utils/api/index.js'
import axios from 'axios'

export function userOptions(user?: UserDto | null) {
  return {
    trackProfile: user?.Configuration ? {
      AudioLanguagePreference: user.Configuration.AudioLanguagePreference,
      SubtitleLanguagePreference: user.Configuration.SubtitleLanguagePreference,
      SubtitleMode: user.Configuration.SubtitleMode
    } : undefined,
    canManageSubtitles: user?.Policy?.EnableSubtitleManagement === true,
    audioConversionDenied: user?.Policy?.EnableAudioPlaybackTranscoding === false,
    hidePlayedInLatest: user?.Configuration?.HidePlayedInLatest === true
  }
}
export type UserOptions = ReturnType<typeof userOptions>

export type SavedSession = {
  server: string
  serverId: string
  serverName: string
  imageTag?: string
  userId: string
  username: string
  deviceId: string
  token: string
}

export type SignIn =
  | { server: string; username: string; password: string }
  | { server: string; quick: true }
  | { restore: SavedSession }

type Reason = 'invalid' | 'identity' | 'expired' | 'credentials' | 'unavailable' | 'disabled' | 'timeout'
const messages: Record<Reason, string> = {
  invalid: 'Enter a valid Jellyfin server address and sign-in details.',
  identity: 'The server or account identity has changed. Sign in again.',
  expired: 'Your session has expired. Sign in again.',
  credentials: 'Sign-in was refused. Check your account details or try again.',
  unavailable: 'Jellyfin is unavailable. Check the server address and connection, then retry.',
  disabled: 'This account or sign-in method is disabled.',
  timeout: 'The request timed out. Please try again.'
}

export class SignInError extends Error {
  readonly reason: Reason

  constructor(reason: Reason) {
    super(messages[reason])
    this.name = 'SignInError'
    this.reason = reason
  }
}

const quickLifetime = 5 * 60_000
const pollInterval = 2000

function required(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new SignInError('invalid')
  }
  return value
}

export function isLocalNetworkHost(hostname: string): boolean {
  const host = hostname.trim().replace(/^\[|\]$/g, '').toLowerCase()
  if (!host) return false
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  if (host === '::1' || host === '0:0:0:0:0:0:0:1' || host === '::' || host === '0:0:0:0:0:0:0:0') return true

  // Check IPv4 (or IPv4-mapped IPv6 ::ffff:a.b.c.d)
  const v4Candidate = host.startsWith('::ffff:') ? host.slice(7) : host
  const v4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(v4Candidate)
  if (v4Match) {
    const [a, b, c, d] = v4Match.slice(1).map(Number)
    if ([a, b, c, d].some(n => n > 255)) return false
    if (a === 127 || a === 10 || a === 0) return true
    if (a === 192 && b === 168) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 169 && b === 254) return true
    // RFC 6598 CGNAT / Tailscale VPN range (100.64.0.0/10)
    if (a === 100 && b >= 64 && b <= 127) return true
    return false
  }

  // IPv6 ULA (fc00::/7) and link-local (fe80::/10, optional %zone suffix)
  if (host.includes(':')) {
    const bare = host.split('%')[0]
    if (/^f[cd][0-9a-f]{0,2}:/.test(bare)) return true
    if (/^fe[89ab][0-9a-f]:/.test(bare)) return true
    return false
  }

  // Single-label LAN hostnames (e.g. "jellyfin", "nas") and local mDNS/LAN suffixes
  if (!host.includes('.')) return true
  return /\.(local|lan|home|home\.arpa|internal|intranet|localdomain)$/.test(host)
}

function serverAddress(value: unknown): string {
  const address = required(value).trim()
  if (/[?#\\]/.test(address)) throw new SignInError('invalid')
  let url: URL
  try { url = new URL(address) } catch { throw new SignInError('invalid') }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || !url.hostname) {
    throw new SignInError('invalid')
  }
  return url.href.replace(/\/+$/, '')
}

function savedRecord(value: SavedSession): SavedSession {
  if (!value || typeof value !== 'object') throw new SignInError('invalid')
  for (const key of ['server', 'serverId', 'serverName', 'userId', 'username', 'deviceId', 'token'] as const) {
    required(value[key])
  }
  return value
}

function createApi(server: string, device: string, deviceId: string): Api {
  return new Api(server, { name: 'Siarr', version: '0.1.0' }, { name: required(device), id: deviceId }, '',
    axios.create({
      timeout: 15_000,
      adapter: 'fetch',
      withCredentials: false,
      maxRedirects: 0,
      fetchOptions: { redirect: 'error' }
    }))
}

function cancelled(): Error {
  const error = new Error('Sign-in was cancelled.')
  error.name = 'AbortError'
  return error
}

function sanitized(error: unknown, unauthorized: Reason): SignInError {
  if (error instanceof SignInError) return error
  if (axios.isAxiosError(error)) {
    if (error.response?.status === 401 || error.response?.status === 403) return new SignInError(unauthorized)
    if (error.code === 'ETIMEDOUT' || error.code === 'ECONNABORTED') return new SignInError('timeout')
  }
  return new SignInError('unavailable')
}

function pause(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const finish = () => {
      signal.removeEventListener('abort', abort)
      resolve()
    }
    const timer = setTimeout(finish, pollInterval)
    const abort = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      reject(cancelled())
    }
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
  })
}

export type ProbedServer = {
  server: string
  serverId: string
  serverName: string
  quickConnect: boolean
}

export async function probeServer(
  inputServer: string,
  device: string,
  signal: AbortSignal
): Promise<ProbedServer> {
  const check = () => {
    if (signal.aborted) throw cancelled()
  }
  try {
    check()
    const server = serverAddress(inputServer)
    const api = createApi(server, device, 'siarr-check-' + Date.now() + '-' + Math.random().toString(36).slice(2))
    const options = { signal }
    const { data: info } = await getSystemApi(api).getPublicSystemInfo(options)
    check()
    const serverId = required(info?.Id)
    const serverName = required(info?.ServerName)
    let quickConnect = false
    try {
      const { data: enabled } = await getAuthenticationApi(api).getQuickConnectEnabled({ signal, timeout: 8000 })
      check()
      quickConnect = enabled === true
    } catch (error) {
      check()
      quickConnect = false
    }
    return { server, serverId, serverName, quickConnect }
  } catch (error) {
    check()
    throw sanitized(error, 'unavailable')
  }
}

export async function signIn(
  input: SignIn,
  device: string,
  signal: AbortSignal,
  onServer: (name: string) => void,
  onCode: (code: string) => void
): Promise<{ api: Api; session: SavedSession } & UserOptions> {
  const operation = new AbortController()
  const relay = () => operation.abort()
  signal.addEventListener('abort', relay, { once: true })
  if (signal.aborted) relay()
  const quick = !!input && typeof input === 'object' && 'quick' in input && input.quick === true
  const deadline = quick ? Date.now() + quickLifetime : Infinity
  let timedOut = false
  const timer = quick ? setTimeout(() => { timedOut = true; operation.abort() }, quickLifetime) : undefined
  let unauthorized: Reason = 'unavailable'
  const check = () => {
    if (signal.aborted) throw cancelled()
    if (timedOut || Date.now() >= deadline) throw new SignInError('timeout')
  }

  try {
    check()
    if (!input || typeof input !== 'object') throw new SignInError('invalid')
    const saved = 'restore' in input ? savedRecord(input.restore) : undefined
    const server = serverAddress(saved ? saved.server : 'server' in input ? input.server : undefined)
    const deviceId = saved?.deviceId ?? 'siarr-' + Date.now() + '-' + Math.random().toString(36).slice(2)
    const api = createApi(server, device, deviceId)
    const options = { signal: operation.signal }

    // Public discovery uses SDK client/device headers, never the saved access token.
    const { data: info } = await getSystemApi(api).getPublicSystemInfo(options)
    check()
    const serverId = required(info?.Id)
    const serverName = required(info?.ServerName)
    if (saved && serverId !== saved.serverId) throw new SignInError('identity')
    onServer(serverName)
    check()

    let expectedUserId: string
    if (saved) {
      expectedUserId = saved.userId
      api.update({ accessToken: saved.token })
    } else {
      const authentication = getAuthenticationApi(api)
      unauthorized = quick ? 'disabled' : 'credentials'
      let result
      if (quick) {
        const { data: enabled } = await authentication.getQuickConnectEnabled(options)
        check()
        if (enabled !== true) throw new SignInError('disabled')
        const { data: initiated } = await authentication.initiateQuickConnect(options)
        check()
        const secret = required(initiated?.Secret)
        onCode(required(initiated?.Code))
        check()
        unauthorized = 'credentials'
        for (;;) {
          const { data: state } = await authentication.getQuickConnectState({ secret }, options)
          check()
          if (state?.Secret !== undefined && state.Secret !== secret) throw new SignInError('identity')
          if (state?.Authenticated === true) break
          if (state?.Authenticated !== false) throw new SignInError('invalid')
          await pause(operation.signal)
          check()
        }
        result = (await authentication.authenticateWithQuickConnect({ quickConnectDto: { Secret: secret } }, options)).data
      } else {
        if (!('username' in input) || typeof input.password !== 'string') throw new SignInError('credentials')
        const username = required(input.username).trim()
        result = (await authentication.authenticateUserByName({
          authenticateUserByName: { Username: username, Pw: input.password }
        }, options)).data
      }
      check()
      if (result?.ServerId != null && result.ServerId !== serverId) throw new SignInError('identity')
      expectedUserId = required(result?.User?.Id)
      required(api.accessToken)
    }

    unauthorized = 'expired'
    const { data: user } = await getUserApi(api).getCurrentUser(options)
    check()
    const userId = required(user?.Id)
    if (userId !== expectedUserId) throw new SignInError('identity')
    if (user.Policy?.IsDisabled === true || user.Policy?.EnableMediaPlayback === false) {
      throw new SignInError('disabled')
    }
    const session: SavedSession = {
      server, serverId, serverName, userId, username: required(user.Name), deviceId, token: required(api.accessToken),
      ...(user.PrimaryImageTag ? { imageTag: user.PrimaryImageTag } : {})
    }
    return { api, session, ...userOptions(user) }
  } catch (error) {
    check()
    throw sanitized(error, unauthorized)
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', relay)
  }
}

// Signed-in approval is independent of the receiving device's sign-in flow.
// Keep SDK errors local. Their request URLs can contain the approval code.
export function quickConnectApproval(api: Api, userId: string) {
  const auth = getAuthenticationApi(api)
  return {
    async check(signal: AbortSignal) {
      try {
        const { data } = await auth.getQuickConnectEnabled({ signal, timeout: 8000 })
        return data === true ? 'ready' : data === false ? 'disabled' : 'unavailable'
      } catch {
        return 'unavailable'
      }
    },
    async approve(code: string, signal: AbortSignal) {
      if (!/^[0-9]{6}$/.test(code)) return 'invalid'
      if (signal.aborted || !api.accessToken || !userId) return 'denied'
      try {
        const { data } = await auth.authorizeQuickConnect({ code, userId }, { signal, timeout: 10000 })
        return data === true ? 'approved' : data === false ? 'invalid' : 'unknown'
      } catch (error) {
        const status = axios.isAxiosError(error) ? error.response?.status : undefined
        if (status === 401 || status === 403) return 'denied'
        if (status === 400 || status === 404) return 'invalid'
        // Never automatically retry a request the server may already have handled.
        return 'unknown'
      }
    }
  } as const
}

export async function revokeSession(session: SavedSession, device: string): Promise<void> {
  let unauthorized: Reason = 'unavailable'
  try {
    const saved = savedRecord(session)
    const api = createApi(serverAddress(saved.server), device, saved.deviceId)
    const { data: info } = await getSystemApi(api).getPublicSystemInfo()
    if (required(info?.Id) !== saved.serverId) throw new SignInError('identity')
    required(info?.ServerName)
    api.update({ accessToken: saved.token })
    unauthorized = 'expired'
    await getSessionApi(api).reportSessionEnded()
  } catch (error) {
    throw sanitized(error, unauthorized)
  }
}
