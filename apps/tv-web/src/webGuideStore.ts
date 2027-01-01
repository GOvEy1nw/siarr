import type { GuideStore } from '@siarr/playback/src/guideStore'
import { guideParser, type Programme } from '@siarr/playback/src/xmltv'
import { readWebXmltv } from '@siarr/playback/src/webXmltv'
import { sha256Hex } from './sha256'

export { readWebXmltv }

type StoredGuide = {
  owner: string
  sourceHash: string
  batch: string
  time: number
  count: number
  catalogue: string
}

type StoredSchedule = {
  owner: string
  batch: string
  programmes: [string, Programme[]][]
}

const DB_NAME = 'siarr-iptv-guide'
// Version 2 hashes owner and source so raw iptvCacheKey (IPTV credentials) is never stored on disk,
// and purges any v1 unhashed records on upgrade.
const DB_VERSION = 2

async function hashOwner(owner: string): Promise<string> {
  return 'o2.' + await sha256Hex('siarr.guide.owner.v2:' + owner)
}

async function hashSource(source: string): Promise<string> {
  return 's2.' + await sha256Hex('siarr.guide.source.v2:' + source)
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB unavailable'))
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = event => {
      const db = req.result
      if (event.oldVersion > 0 && event.oldVersion < 2) {
        if (db.objectStoreNames.contains('guides')) db.deleteObjectStore('guides')
        if (db.objectStoreNames.contains('schedules')) db.deleteObjectStore('schedules')
      }
      if (!db.objectStoreNames.contains('guides')) db.createObjectStore('guides', { keyPath: 'owner' })
      if (!db.objectStoreNames.contains('schedules')) db.createObjectStore('schedules', { keyPath: 'owner' })
    }
    req.onerror = req.onblocked = () => reject(new Error('Guide cache unavailable'))
    req.onsuccess = () => resolve(req.result)
  })
}

async function idbGet<T>(storeName: string, key: string): Promise<T | undefined> {
  const db = await openDb()
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly')
      const req = tx.objectStore(storeName).get(key)
      tx.oncomplete = () => resolve(req.result as T | undefined)
      tx.onerror = tx.onabort = () => reject(tx.error)
    })
  } finally { db.close() }
}

async function idbPutBatch(guide: StoredGuide, schedule: StoredSchedule): Promise<void> {
  const db = await openDb()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['guides', 'schedules'], 'readwrite')
      tx.objectStore('guides').put(guide)
      tx.objectStore('schedules').put(schedule)
      tx.oncomplete = () => resolve()
      tx.onerror = tx.onabort = () => reject(tx.error)
    })
  } finally { db.close() }
}

async function idbDeleteOwner(ownerKey: string): Promise<void> {
  const db = await openDb()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['guides', 'schedules'], 'readwrite')
      tx.objectStore('guides').delete(ownerKey)
      tx.objectStore('schedules').delete(ownerKey)
      tx.oncomplete = () => resolve()
      tx.onerror = tx.onabort = () => reject(tx.error)
    })
  } finally { db.close() }
}

// Persistent IndexedDB GuideStore for Tizen & WebOS so EPG + channels load
// immediately on cold start without re-downloading XMLTV on every launch.
export function createWebGuideStore(): GuideStore {
  const controllers = new Map<string, AbortController>()
  const memory = new Map<string, { batch: string; map: Map<string, Programme[]> }>()

  async function ensureSchedule(ownerKey: string, batch: string): Promise<Map<string, Programme[]>> {
    const cached = memory.get(ownerKey)
    if (cached && cached.batch === batch) return cached.map
    try {
      const stored = await idbGet<StoredSchedule>('schedules', ownerKey)
      if (stored && stored.batch === batch) {
        const map = new Map<string, Programme[]>(stored.programmes)
        memory.set(ownerKey, { batch, map })
        return map
      }
    } catch { /* ignore */ }
    return new Map()
  }

  return {
    async restore(owner, source) {
      const t0 = Date.now()
      try {
        const [ownerKey, sourceHash] = await Promise.all([hashOwner(owner), hashSource(source)])
        const saved = await idbGet<StoredGuide>('guides', ownerKey)
        if (!saved || saved.sourceHash !== sourceHash) return null
        return {
          batch: saved.batch,
          time: saved.time,
          count: saved.count,
          catalogue: saved.catalogue,
          restore: Date.now() - t0
        }
      } catch {
        return null
      }
    },

    async sync(id, owner, source, catalogue, url) {
      const t0 = Date.now()
      const controller = new AbortController()
      controllers.set(id, controller)
      try {
        const [ownerKey, sourceHash] = await Promise.all([hashOwner(owner), hashSource(source)])
        const parsed = JSON.parse(catalogue) as { channels?: { epg?: string; epgId?: string }[] }
        const ids = new Set<string>()
        for (const ch of parsed.channels ?? []) {
          const chId = (ch.epg || ch.epgId || '').trim().toLowerCase()
          if (chId) ids.add(chId)
        }
        const now = Date.now()
        const margin = 3 * 3_600_000
        let schedule = new Map<string, Programme[]>()
        let readMs = 0
        let parseMs = 0
        if (url && ids.size > 0) {
          const parser = guideParser(ids, now, margin)
          const tRead = Date.now()
          try {
            await readWebXmltv(url, controller.signal, chunk => {
              const tp = Date.now()
              parser.write(chunk)
              parseMs += Date.now() - tp
            })
            if (controller.signal.aborted) throw new Error('Cancelled')
            schedule = parser.finish()
          } catch (error) {
            if (controller.signal.aborted) throw error
            // Keep channels usable even if XMLTV is unavailable/compressed on older TVs.
            schedule = new Map()
          }
          readMs = Date.now() - tRead
        }
        if (controller.signal.aborted) throw new Error('Cancelled')
        let count = 0
        for (const list of schedule.values()) count += list.length
        const batch = 'b-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8)
        const time = Date.now()
        memory.set(ownerKey, { batch, map: schedule })
        const tPublish = Date.now()
        try {
          await idbPutBatch(
            { owner: ownerKey, sourceHash, batch, time, count, catalogue },
            { owner: ownerKey, batch, programmes: Array.from(schedule.entries()) }
          )
        } catch {
          // If TV IndexedDB quota is tight, in-memory cache still serves the session.
        }
        const publishMs = Date.now() - tPublish
        return { batch, time, count, read: readMs, parse: parseMs, publish: publishMs, total: Date.now() - t0 }
      } finally {
        controllers.delete(id)
      }
    },

    cancel(id) {
      const controller = controllers.get(id)
      if (controller) {
        controllers.delete(id)
        controller.abort()
      }
    },

    async forget(owner) {
      const ownerKey = await hashOwner(owner)
      memory.delete(ownerKey)
      try { await idbDeleteOwner(ownerKey) } catch { /* ignore */ }
    },

    async window(owner, batch, channels, start, stop) {
      const ownerKey = await hashOwner(owner)
      const map = await ensureSchedule(ownerKey, batch)
      const rows: [string, number, number, string, string, string][] = []
      for (const id of channels) {
        const key = id.trim().toLowerCase()
        const entries = map.get(key)
        if (!entries) continue
        for (const p of entries) {
          if (p.stop > start && p.start < stop) {
            rows.push([key, p.start, p.stop, p.title, p.description ?? '', p.subtitle ?? ''])
          }
        }
      }
      return JSON.stringify(rows)
    }
  }
}

export const webGuideStore = createWebGuideStore()
