import type { Client } from '@siarr/playback'
import { sanitizeDiagnosticText } from '@siarr/playback/src/diagnostics'
import { getTvViewportScale, hasAvPlay, tvRuntime } from './tvPlatform'

const DEBUG_KEY = 'siarr.tv.debug.v1'
const MAX_LINES = 80

export type TvLogEntry = {
  time: string
  level: 'info' | 'warn' | 'error'
  message: string
}

const buffer: TvLogEntry[] = []
const listeners = new Set<() => void>()
let debugEnabled = false
let installed = false

try {
  debugEnabled = localStorage.getItem(DEBUG_KEY) === '1'
} catch { /* ignore */ }

function stamp(): string {
  try {
    return new Date().toISOString().slice(11, 23)
  } catch {
    return '00:00:00.000'
  }
}

export { sanitizeDiagnosticText as sanitizeTvLog }

function sanitize(raw: string): string {
  return sanitizeDiagnosticText(raw)
}

function notify() {
  listeners.forEach(fn => { try { fn() } catch { /* ignore */ } })
}

export function tvLog(level: TvLogEntry['level'], message: string) {
  if (level === 'info' && !debugEnabled) return
  buffer.push({ time: stamp(), level, message: sanitize(message) })
  if (buffer.length > MAX_LINES) buffer.shift()
  notify()
}

export function getTvLogs(): readonly TvLogEntry[] {
  return buffer
}

export function clearTvLogs() {
  buffer.length = 0
  notify()
}

export function isTvDebugEnabled(): boolean {
  return debugEnabled
}

export function setTvDebugEnabled(enabled: boolean) {
  debugEnabled = enabled
  try { localStorage.setItem(DEBUG_KEY, enabled ? '1' : '0') } catch { /* ignore */ }
  tvLog('warn', 'Debug logging ' + (enabled ? 'enabled' : 'disabled'))
  notify()
}

export function subscribeTvLogs(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function installTvErrorCapture() {
  if (installed || typeof window === 'undefined') return
  installed = true
  const onError = (event: ErrorEvent) => {
    const loc = event.filename ? ` (${event.filename.split('/').pop()}:${event.lineno}:${event.colno})` : ''
    tvLog('error', `Uncaught: ${event.message || 'Unknown error'}${loc}`)
  }
  const onRejection = (event: PromiseRejectionEvent) => {
    const reason = event.reason instanceof Error
      ? `${event.reason.name}: ${event.reason.message}`
      : String(event.reason ?? 'Promise rejected')
    tvLog('error', `Unhandled rejection: ${reason}`)
  }
  window.addEventListener('error', onError)
  window.addEventListener('unhandledrejection', onRejection)
  tvLog('warn', `Boot ${tvRuntime} ${window.innerWidth}x${window.innerHeight} dpr=${window.devicePixelRatio || 1} scale=${getTvViewportScale().toFixed(2)} avplay=${hasAvPlay()}`)
}

export function buildTvDiagnosticReport(client?: Client): string {
  const w = typeof window !== 'undefined' ? window.innerWidth : 0
  const h = typeof window !== 'undefined' ? window.innerHeight : 0
  const dpr = typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1
  const scale = getTvViewportScale()
  let hdr = 'unknown'
  let uhd = 'unknown'
  try {
    if (window.webapis?.avinfo?.isHdrTvSupport) hdr = String(window.webapis.avinfo.isHdrTvSupport())
    if (window.webapis?.productinfo?.isUdPanelSupported) uhd = String(window.webapis.productinfo.isUdPanelSupported())
  } catch { /* ignore */ }

  const header = [
    `Siarr TV Web (${tvRuntime}) · version 0.1.0`,
    `Viewport: ${w}x${h} · DPR: ${dpr} · Scale: ${scale.toFixed(2)}`,
    `Engine: ${hasAvPlay() ? 'Samsung AVPlay' : 'HTML5 + HLS.js'} · UHD: ${uhd} · HDR: ${hdr}`,
    `UA: ${typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 180) : 'n/a'}`,
    `Debug mode: ${debugEnabled ? 'ON' : 'OFF'}`
  ]

  const sections: string[] = [header.join('\n')]
  if (client) {
    try {
      const coreLines = client.diagnostics.preview(1, 0).body.split('\n').slice(1).join('\n').trim()
      if (coreLines) sections.push('--- Playback / Session Events ---\n' + coreLines)
    } catch { /* ignore */ }
  }
  if (buffer.length) {
    sections.push('--- TV Runtime Log (UTC) ---\n' + buffer.map(e => `${e.time} [${e.level.toUpperCase()}] ${e.message}`).join('\n'))
  } else {
    sections.push('--- TV Runtime Log (UTC) ---\n(No errors or debug entries recorded yet.)')
  }
  return sections.join('\n\n')
}

export async function sendTvDiagnosticReport(
  client: Client,
  signal?: AbortSignal
): Promise<{ status: 'sent'; fileName: string } | { status: 'forbidden' }> {
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const body = buildTvDiagnosticReport(client)
    const result = await client.diagnostics.upload(body, controller.signal)
    if (result.status === 'sent') tvLog('warn', `Diagnostic report uploaded: ${result.fileName}`)
    return result
  } finally {
    signal?.removeEventListener('abort', onAbort)
  }
}
