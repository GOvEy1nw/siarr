// Bounded, low-concurrency artwork prefetcher & hot decoded-bitmap LRU ring for TV-Web.
// Pre-decodes surrounding wide thumbnails via img.decode() and retains a small LRU ring of
// live HTMLImageElement references so Tizen/WebOS Chromium never evicts or re-decodes neighbor
// cards mid-transition while leaving HTTP/1.1 slots free for API and active requests.

import { tvRuntime } from './tvPlatform'

const MAX_TRACKED = 1200
// Keep pinned decoded bitmaps bounded on memory-constrained Tizen TVs (1.5 GB RAM / Mali GPU)
// so prefetched off-screen cards never evict visible viewport raster tiles.
const MAX_DECODED_PINNED = tvRuntime === 'tizen' ? 28 : 64
const MAX_CONCURRENT = 3
const MAX_QUEUE = 24

const loaded = new Set<string>()
const decodedPin = new Map<string, HTMLImageElement>()
const queued = new Set<string>()
const pending: string[] = []
let activeCount = 0

function remember(set: Set<string>, url: string) {
  if (set.has(url)) {
    set.delete(url)
    set.add(url)
    return
  }
  set.add(url)
  if (set.size > MAX_TRACKED) {
    const oldest = set.values().next().value
    if (oldest !== undefined) set.delete(oldest)
  }
}

function pinDecoded(url: string, img: HTMLImageElement) {
  if (decodedPin.has(url)) {
    decodedPin.delete(url)
  }
  decodedPin.set(url, img)
  if (decodedPin.size > MAX_DECODED_PINNED) {
    const oldest = decodedPin.keys().next().value
    if (oldest !== undefined) decodedPin.delete(oldest)
  }
}

export function isArtLoaded(url?: string): boolean {
  return !!url && loaded.has(url)
}

export function markArtLoaded(url?: string) {
  if (!url) return
  remember(loaded, url)
}

export function clearTrackedArt() {
  loaded.clear()
  decodedPin.clear()
  queued.clear()
  pending.length = 0
}

function pump() {
  if (typeof Image === 'undefined') return
  while (activeCount < MAX_CONCURRENT && pending.length > 0) {
    const url = pending.shift()!
    if (loaded.has(url) && decodedPin.has(url)) {
      queued.delete(url)
      continue
    }
    activeCount++
    const img = new Image()
    img.decoding = 'async'
    let settled = false
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      activeCount = Math.max(0, activeCount - 1)
      queued.delete(url)
      if (ok) {
        remember(loaded, url)
        pinDecoded(url, img)
      }
      img.onload = null
      img.onerror = null
      pump()
    }
    img.onload = () => {
      if (typeof img.decode === 'function') {
        img.decode().then(() => finish(true), () => finish(true))
      } else {
        finish(true)
      }
    }
    img.onerror = () => finish(false)
    img.src = url
  }
}

/** Queue upcoming artwork URLs in priority order for immediate background fetch & GPU decode. */
export function prefetchArt(urls: (string | undefined)[]) {
  if (typeof Image === 'undefined') return
  pending.length = 0
  queued.clear()
  for (const url of urls) {
    if (!url || (loaded.has(url) && decodedPin.has(url)) || queued.has(url)) continue
    queued.add(url)
    pending.push(url)
    if (pending.length >= MAX_QUEUE) break
  }
  pump()
}
