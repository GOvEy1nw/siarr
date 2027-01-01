import type { Api } from '@jellyfin/sdk'

// Strip tokens, headers, userinfo, and query secrets before storing or uploading any diagnostic log text.
export function sanitizeDiagnosticText(raw: string): string {
  return raw
    .replace(/Token="[^"]*"/gi, 'Token="***"')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/-]+=*/gi, '$1 ***')
    .replace(/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/gi, '$1***:***@')
    .replace(/\/(live|movie|series)\/[^/\s]+\/[^/\s]+\//gi, '/$1/***/***/')
    .replace(/([?&])(api_?key|x[-_]?emby[-_]?token|x[-_]?mediabrowser[-_]?token|access_?token|refresh_?token|token|username|user|password|passwd|pass|secret|auth|sig|signature|key)=([^&\s"'#]*)/gi, '$1$2=***')
    .replace(/\b(api_?key|x[-_]?emby[-_]?token|x[-_]?mediabrowser[-_]?token|access_?token|token|username|password|passwd|pass|secret)=([^&\s"'#]+)/gi, '$1=***')
    .slice(0, 320)
}

// Report only known events. Never append exception messages, URLs, titles or native logs.
const events = {
  session: 'Session ready', playback: 'Playback requested', ended: 'Player closed',
  failure: 'Player error', live: 'Live TV opened', discover: 'Discover opened',
  foreground: 'App resumed', background: 'App paused', guide: 'Playlist ready', guideFailed: 'Guide sync failed', guideStarted: 'Guide sync started',
  loaded: 'Video loaded', tuning: 'Channel selected', hub: 'Hub ready',
  direct: 'Direct play', hls: 'HLS playback', external: 'External player', mpv: 'MPV', media3: 'Media3'
}

const reasons = {
  crash: 'Application crash', native: 'Native crash', anr: 'App stopped responding', memory: 'Out of memory'
}

export type NavigationPress = {
  id: number; start: number; key: string; repeat: boolean; time: number
  js?: number; focus?: number; queued?: number; action?: 'item' | 'row' | 'episode' | 'open' | 'activate' | 'back' | 'edge' | 'replaced'
  accepted?: number; animation?: number; draw?: number; frame?: number; end?: number
}

const keys = ['left', 'right', 'up', 'down', 'select', 'back']
const actions = ['item', 'row', 'episode', 'open', 'activate', 'back', 'edge', 'replaced']
function formatNavigation(press: NavigationPress, utc: string) {
  const label = press.action && actions.includes(press.action) ? press.action : press.focus != null ? 'focus' : 'input'
  const fields = { app: press.time, js: press.js, focus: press.focus, queued: press.queued,
    action: press.accepted, animation: press.animation, draw: press.draw, frame: press.frame, end: press.end }
  const times = Object.entries(fields).flatMap(([name, value]) =>
    value != null && Number.isFinite(value) && value >= press.start ? [name + '=' + Math.round(value - press.start)] : [])
  return utc + '  ' + press.key + (press.repeat ? ' repeat' : '') + ' ' + label + '  ' + times.join(' ')
}

export type CrashReason = keyof typeof reasons
export function diagnostics(api: Api) {
  let active = false
  let debug = false
  const lines: string[] = []
  const navigation = new Map<number, { press: NavigationPress; utc: string }>()
  function record(event: keyof typeof events) {
    if (event === 'session') active = true
    if (!active || !Object.prototype.hasOwnProperty.call(events, event)) return
    if (!debug && event !== 'session' && event !== 'failure' && event !== 'playback' && event !== 'ended') return
    if (lines.length >= 24) lines.shift()
    lines.push(new Date().toISOString().slice(11, 19) + '  ' + events[event])
  }
  return {
    record,
    guide(stats: import('./guideStore.ts').GuideStats) {
      if (!active || !debug) return
      const values: string[] = []
      for (const key of ['restore', 'playlist', 'connect', 'read', 'parse', 'insert', 'publish', 'total', 'window'] as const) {
        const ms = stats[key]
        if (ms != null && Number.isFinite(ms) && ms >= 0) values.push(key + '=' + Math.round(ms))
      }
      if (!values.length) return
      if (lines.length >= 24) lines.shift()
      lines.push(new Date().toISOString().slice(11, 19) + '  Live TV ms  ' + values.join(' '))
    },
    press(input: NavigationPress) {
      if (!active || !debug || !keys.includes(input.key) || !Number.isSafeInteger(input.id) ||
          !Number.isFinite(input.time) || !Number.isFinite(input.start) || input.time < input.start) return
      if (navigation.size >= 80) navigation.delete(navigation.keys().next().value!)
      const press: NavigationPress = { id: input.id, key: input.key, repeat: input.repeat, time: input.time, start: input.start, js: input.js }
      const utc = new Date(Date.now() - ((input.js ?? input.time) - input.start)).toISOString().slice(11, 23)
      navigation.set(input.id, { press, utc })
      return press
    },
    mark(id: number, stage: string, time: number) {
      const press = navigation.get(id)?.press
      if (press && (stage === 'focus' || stage === 'draw' || stage === 'frame')) press[stage] = time
    },
    stop() { active = false; debug = false; lines.length = 0; navigation.clear() },
    setDebug(enabled: boolean) {
      if (debug && !enabled) { lines.length = 0; navigation.clear() }
      debug = enabled
    },
    async upload(body: string, signal: AbortSignal): Promise<{ status: 'sent'; fileName: string } | { status: 'forbidden' }> {
      const response = await api.axiosInstance.post(api.getUri('ClientLog/Document'), body, {
        headers: { Authorization: api.authorizationHeader, 'Content-Type': 'text/plain' },
        timeout: 12000, signal, maxRedirects: 0,
        validateStatus: status => status === 200 || status === 403
      })
      if (response.status === 403) return { status: 'forbidden' }
      const fileName = response.data?.FileName || response.data?.fileName
      if (!fileName) throw new Error('Upload was not confirmed')
      return { status: 'sent', fileName: String(fileName) }
    },
    preview(build: number, sdk: number, crash?: CrashReason) {
      const header = 'Siarr Android TV · build ' + Number(build) + ' · API ' + Number(sdk)
      const body = [header, ...(crash && Object.prototype.hasOwnProperty.call(reasons, crash)
        ? ['Previous session · ' + reasons[crash]]
        : ['App log · UTC', ...lines, ...(debug && navigation.size ? [
          'Navigation · elapsed ms from Android key event',
          ...Array.from(navigation.values(), ({ press, utc }) => formatNavigation(press, utc))
        ] : [])])].join('\n')
      return {
        body,
        async send(signal: AbortSignal) {
          const response = await api.axiosInstance.post(api.getUri('ClientLog/Document'), body, {
            headers: { Authorization: api.authorizationHeader, 'Content-Type': 'text/plain' },
            timeout: 10000, signal, maxRedirects: 0,
            validateStatus: status => status === 200 || status === 403
          })
          if (response.status === 403) return 'forbidden'
          if (!response.data?.FileName && !response.data?.fileName) throw new Error('Upload was not confirmed')
          return 'sent'
        }
      }
    }
  }
}
