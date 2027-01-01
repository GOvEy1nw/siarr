import { useCallback, useEffect, useRef, useState } from 'react'
import type { Shelf } from '@siarr/playback/src/library'
import type { PlayerSettings } from '@siarr/playback/src/controls'
import { rollingHubArtwork } from '@siarr/playback/src/rollingLibrary'
import type { useProbe } from '@siarr/playback/src/useProbe'
import { clearTrackedArt, markArtLoaded } from './artPrefetch'

type MediaCache = NonNullable<ReturnType<typeof useProbe>['mediaCache']>

// Lightweight HTTP-cache artwork warmer for Samsung Tizen & LG webOS.
// Deliberately avoids IndexedDB Blob storage (which crashes Tizen file:// WebViews via OOM/IPC)
// and instead warms Chromium's native HTTP disk cache sequentially with 1 worker while keeping
// only a tiny metadata ledger in localStorage.

const LEGACY_IDB_NAME = 'siarr-tv-artwork-v1'
const LEGACY_META_PREFIX = 'siarr.tv.artMeta.v2.'
const META_PREFIX = 'siarr.tv.artMeta.v3.'
const CHECK_PREFIX = 'siarr.tv.artCheckedAt.'
const MB = 1024 * 1024
const DAY_MS = 86_400_000
const IDLE_DELAY_MS = 12_000
// Compact tuple metadata lets localStorage track up to 3,500 images (~250 KB) safely within Tizen's 5 MB quota,
// bounded by the user's Device storage limit (imageCacheMB). Actual image files live in Chromium's HTTP disk cache.
const MAX_ENTRIES = 3500

let legacyCleaned = false
function cleanupLegacyIndexedDb() {
  if (legacyCleaned || typeof indexedDB === 'undefined') return
  legacyCleaned = true
  try {
    indexedDB.deleteDatabase(LEGACY_IDB_NAME)
  } catch { /* ignore */ }
}

type MetaEntry = {
  url: string
  size: number
  rolling: boolean
  touchedAt: number
}

type CompactEntry = [string, number, number, number]

function compactKey(url: string): string {
  // Strip repeated server origin prefix so thousands of entries stay compact inside localStorage.
  const idx = url.indexOf('/Items/')
  return idx >= 0 ? url.slice(idx) : url
}

function readMeta(scope: string): MetaEntry[] {
  try {
    try { window.localStorage.removeItem(LEGACY_META_PREFIX + scope) } catch { /* ignore */ }
    const raw = window.localStorage.getItem(META_PREFIX + scope)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap(e => {
      if (Array.isArray(e) && typeof e[0] === 'string' && typeof e[1] === 'number') {
        return [{ url: e[0], size: e[1], rolling: !!e[2], touchedAt: typeof e[3] === 'number' ? e[3] : 0 }]
      }
      if (e && typeof e.url === 'string' && typeof e.size === 'number') {
        return [{ url: compactKey(e.url), size: e.size, rolling: !!e.rolling, touchedAt: e.touchedAt || 0 }]
      }
      return []
    })
  } catch { return [] }
}

function writeMeta(scope: string, entries: MetaEntry[]) {
  try {
    if (!entries.length) {
      window.localStorage.removeItem(META_PREFIX + scope)
    } else {
      const compact: CompactEntry[] = entries.slice(-MAX_ENTRIES).map(e => [e.url, e.size, e.rolling ? 1 : 0, e.touchedAt])
      window.localStorage.setItem(META_PREFIX + scope, JSON.stringify(compact))
    }
  } catch { /* ignore storage quota errors */ }
}

function readCheckedAt(scope: string): number {
  try {
    const raw = window.localStorage.getItem(CHECK_PREFIX + scope)
    const n = raw ? Number(raw) : 0
    return Number.isFinite(n) && n > 0 ? n : 0
  } catch { return 0 }
}

function writeCheckedAt(scope: string, ts: number) {
  try {
    if (ts > 0) window.localStorage.setItem(CHECK_PREFIX + scope, String(ts))
    else window.localStorage.removeItem(CHECK_PREFIX + scope)
  } catch { /* ignore storage quota errors */ }
}

function trimEntries(entries: MetaEntry[], limitMB: number): MetaEntry[] {
  const limitBytes = Math.max(25, limitMB) * MB
  let total = entries.reduce((sum, r) => sum + r.size, 0)
  if (total <= limitBytes && entries.length <= MAX_ENTRIES) return entries
  const sorted = [...entries].sort((a, b) => Number(a.rolling) - Number(b.rolling) || a.touchedAt - b.touchedAt)
  let drop = 0
  while (drop < sorted.length && (total > limitBytes || sorted.length - drop > MAX_ENTRIES)) {
    total -= sorted[drop].size
    drop++
  }
  return sorted.slice(drop)
}

export type TvArtworkStats = {
  used: number
  remaining: number
  bytes: number
  rollingBytes: number
  images: number
  rollingImages: number
  limitBytes: number
}

export type TvArtworkCache = {
  available: boolean
  warming: boolean
  clearing: boolean
  message: string
  stats?: TvArtworkStats
  warm: () => void
  clear: () => Promise<void>
  refresh: () => Promise<void>
}

function computeStats(scope: string, limitMB: number): TvArtworkStats {
  const rows = readMeta(scope)
  const limitBytes = Math.max(25, limitMB) * MB
  let bytes = 0
  let rollingBytes = 0
  let rollingImages = 0
  for (const r of rows) {
    bytes += r.size
    if (r.rolling) {
      rollingBytes += r.size
      rollingImages += 1
    }
  }
  return {
    used: bytes,
    remaining: Math.max(0, limitBytes - bytes),
    bytes,
    rollingBytes,
    images: rows.length,
    rollingImages,
    limitBytes
  }
}

export async function removeScopeArtwork(scope: string): Promise<void> {
  cleanupLegacyIndexedDb()
  writeCheckedAt(scope, 0)
  writeMeta(scope, [])
  clearTrackedArt()
}

export function formatCacheBytes(bytes: number): string {
  if (bytes < MB) return Math.max(0, Math.ceil(bytes / 1024)) + ' KB'
  return (bytes / MB).toFixed(1) + ' MB'
}

export function useTvArtworkCache(
  mediaCache: MediaCache | undefined,
  rows: Shelf[],
  settings: PlayerSettings,
  idle = false
): TvArtworkCache {
  const [stats, setStats] = useState<TvArtworkStats | undefined>(undefined)
  const [warming, setWarming] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [message, setMessage] = useState('')
  const [userIdle, setUserIdle] = useState(false)
  const abortRef = useRef<AbortController | undefined>(undefined)
  const activeModeRef = useRef<'manual' | 'auto' | null>(null)
  const rowsRef = useRef(rows)
  rowsRef.current = rows
  const scope = mediaCache?.scope
  const limitMB = settings.imageCacheMB

  useEffect(() => {
    cleanupLegacyIndexedDb()
  }, [])

  // Track genuine user inactivity (12s without remote/pointer input) so automatic background
  // pre-caching never competes with scrolling, focus transitions, or playback.
  useEffect(() => {
    if (!idle) {
      setUserIdle(false)
      if (activeModeRef.current === 'auto') {
        abortRef.current?.abort()
        abortRef.current = undefined
        activeModeRef.current = null
        setWarming(false)
      }
      return
    }
    let timer = window.setTimeout(() => setUserIdle(true), IDLE_DELAY_MS)
    const onActivity = () => {
      setUserIdle(false)
      if (activeModeRef.current === 'auto') {
        abortRef.current?.abort()
        abortRef.current = undefined
        activeModeRef.current = null
        setWarming(false)
      }
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setUserIdle(true), IDLE_DELAY_MS)
    }
    window.addEventListener('keydown', onActivity, true)
    window.addEventListener('pointerdown', onActivity, true)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('keydown', onActivity, true)
      window.removeEventListener('pointerdown', onActivity, true)
    }
  }, [idle])

  const refresh = useCallback(async () => {
    if (!scope) {
      setStats(undefined)
      return
    }
    setStats(computeStats(scope, limitMB))
  }, [scope, limitMB])

  useEffect(() => {
    abortRef.current?.abort()
    abortRef.current = undefined
    activeModeRef.current = null
    setWarming(false)
    setMessage('')
    if (!scope) {
      setStats(undefined)
      return
    }
    const trimmed = trimEntries(readMeta(scope), limitMB)
    writeMeta(scope, trimmed)
    setStats(computeStats(scope, limitMB))
    return () => { abortRef.current?.abort() }
  }, [scope, limitMB])

  const runWarm = useCallback((immediate: boolean) => {
    if (!mediaCache || clearing) return
    if (warming && (!immediate || activeModeRef.current === 'manual')) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    activeModeRef.current = immediate ? 'manual' : 'auto'
    setWarming(true)
    if (immediate) setMessage('Pre-caching key artwork…')

    void (async () => {
      const targetScope = mediaCache.scope
      const entries = readMeta(targetScope)
      const existing = new Set(entries.map(r => r.url))
      let dirty = false
      let done = 0
      try {
        const urls = new Set<string>(rollingHubArtwork(rowsRef.current))
        for await (const batch of mediaCache.library(controller.signal, {
          rewatchNextUp: settings.rewatchNextUp,
          nextUpDays: settings.nextUpDays
        })) {
          if (controller.signal.aborted) return
          for (const url of batch) urls.add(url)
          if (urls.size >= MAX_ENTRIES) break
        }
        if (controller.signal.aborted) return

        const todo = [...urls].filter(u => !existing.has(compactKey(u)))
        const limitBytes = Math.max(25, limitMB) * MB
        let storedBytes = entries.reduce((sum, r) => sum + r.size, 0)

        if (!todo.length) {
          writeCheckedAt(targetScope, Date.now())
          if (immediate) setMessage('Key artwork is already up to date.')
          setStats(computeStats(targetScope, limitMB))
          return
        }

        // Single sequential worker: drains response into Chromium HTTP disk cache then immediately drops buffer
        // so Tizen WebView memory stays flat and navigation stays smooth.
        const pauseMs = immediate ? 35 : 420
        for (let i = 0; i < todo.length; i++) {
          if (controller.signal.aborted || storedBytes >= limitBytes) break
          const url = todo[i]
          const key = compactKey(url)
          try {
            const res = await fetch(url, {
              signal: controller.signal,
              credentials: 'omit',
              redirect: 'error',
              referrerPolicy: 'no-referrer',
              cache: 'force-cache'
            })
            if (!res.ok) continue
            const contentType = (res.headers.get('content-type') || '').toLowerCase()
            if (contentType && !contentType.startsWith('image/')) continue
            const declared = Number(res.headers.get('content-length') || 0)
            if (declared > 4 * MB) continue
            const buf = await res.arrayBuffer()
            if (controller.signal.aborted) break
            const size = buf.byteLength
            if (!size || size > 4 * MB) continue
            storedBytes += size
            existing.add(key)
            entries.push({ url: key, size, rolling: true, touchedAt: Date.now() })
            markArtLoaded(url)
            dirty = true
            done++
            if (done % 15 === 0) {
              writeMeta(targetScope, trimEntries(entries, limitMB))
              dirty = false
              if (immediate) setMessage(`Pre-caching · ${done} of ${todo.length} images…`)
            }
          } catch { /* skip transient fetch errors */ }
          if (controller.signal.aborted) break
          await new Promise(r => window.setTimeout(r, pauseMs))
        }

        const trimmed = trimEntries(entries, limitMB)
        if (dirty || done > 0) writeMeta(targetScope, trimmed)
        if (controller.signal.aborted) {
          setStats(computeStats(targetScope, limitMB))
          return
        }
        writeCheckedAt(targetScope, Date.now())
        setStats(computeStats(targetScope, limitMB))
        if (immediate) {
          setMessage(done > 0
            ? `Pre-cache complete · ${done} image${done === 1 ? '' : 's'} cached.`
            : 'Key artwork is already up to date.')
        }
      } catch {
        if (dirty) writeMeta(targetScope, trimEntries(entries, limitMB))
        if (!controller.signal.aborted && immediate) setMessage('Artwork pre-cache interrupted.')
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = undefined
          activeModeRef.current = null
          setWarming(false)
        }
      }
    })()
  }, [mediaCache, warming, clearing, settings.rewatchNextUp, settings.nextUpDays, limitMB])

  // Gentle automatic background pre-caching by default once user has been idle for 12s
  useEffect(() => {
    if (!mediaCache || !scope || !idle || !userIdle || warming || clearing) return
    const age = Date.now() - readCheckedAt(scope)
    if (age >= 0 && age < DAY_MS) return
    runWarm(false)
  }, [mediaCache, scope, idle, userIdle, warming, clearing, runWarm])

  const clear = useCallback(async () => {
    if (!scope) return
    abortRef.current?.abort()
    abortRef.current = undefined
    activeModeRef.current = null
    setWarming(false)
    setClearing(true)
    setMessage('Clearing cached artwork…')
    try {
      await removeScopeArtwork(scope)
      setStats(computeStats(scope, limitMB))
      setMessage('Image cache cleared.')
    } catch {
      setMessage('Could not clear image cache.')
    } finally {
      setClearing(false)
    }
  }, [scope, limitMB])

  const warm = useCallback(() => runWarm(true), [runWarm])

  return {
    available: !!mediaCache,
    warming,
    clearing,
    message,
    stats,
    warm,
    clear,
    refresh
  }
}
