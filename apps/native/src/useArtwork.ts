import { useEffect, useRef, useState } from 'react'
import { NativeModules, Platform } from 'react-native'
import type { DeviceAudio } from '@siarr/playback/src/movieOptions'
import type { useProbe } from '@siarr/playback/src/useProbe'
import { rollingHubArtwork } from '@siarr/playback/src/rollingLibrary'
import { androidTvPlayerSettings, type PlayerSettings } from '@siarr/playback/src/controls'

type Stats = { checkedAt: number; used: number; remaining: number; bytes: number; rollingBytes: number; images: number; rollingImages: number; metered: boolean; lowSpace: boolean }
type Artwork = {
  configure(scope: string, server: string, megabytes: number, policy: string): Promise<void>
  stats(scope: string): Promise<Stats>
  warm(scope: string, urls: string[], rolling: boolean): Promise<{ saved: number; requested: number; full: boolean }>
  protect(scope: string, urls: string[]): Promise<void>
  reconcile(scope: string, eligible: string[]): Promise<void>
  clear(scope: string): Promise<void>
  remove(scope: string): Promise<void>
  pause(paused: boolean): void
}
const artwork: Artwork | undefined = NativeModules.SiarrArtwork
export const deviceSettings = {
  groupedSaved: Platform.isTV && Platform.OS === 'android',
  episodePlayers: Platform.isTV && Platform.OS === 'android'
    ? async (): Promise<{ id: string; name: string }[]> => NativeModules.SiarrExternalPlayer?.players() ?? []
    : undefined,
  playerDefaults: Platform.isTV && Platform.OS === 'android' ? androidTvPlayerSettings : undefined,
  pin: NativeModules.SiarrPin ? (scope: string, verifier: string | null): Promise<string> =>
    NativeModules.SiarrPin.prompt(scope, verifier) : undefined,
  libass: !!NativeModules.SiarrAss,
  mpv: Platform.isTV && NativeModules.SiarrMpv?.available === true,
  selectFileAudio: Platform.OS === 'android' && typeof NativeModules.SiarrCodecs?.selectFileAudio === 'function',
  audio: async (value: PlayerSettings): Promise<DeviceAudio> => {
    const available = await NativeModules.SiarrCodecs.configureAudio(value.audioOutput, value.centreBoostDb,
      Platform.isTV && value.matchRate, Platform.isTV && value.matchResolution, value.av1Mode, value.audioDecoder)
    if (!available && value.audioOutput !== 'stereo') {
      return {
        canPassAc3: () => NativeModules.SiarrCodecs.canPassAc3(),
        ...(value.audioOutput === 'auto' && NativeModules.SiarrCodecs.canPassEac3
          ? { canPassEac3: () => NativeModules.SiarrCodecs.canPassEac3() } : {})
      }
    }
    return available
  },
  removeArtwork: async (scope: string) => { await artwork?.remove(scope) }
}
export const appleDeviceSettings = {
  removeArtwork: async (scope: string) => {
    await artwork?.remove(scope)
    NativeModules.SiarrPalette?.clearCache?.()
  }
}
const day = 86400000
type Probe = ReturnType<typeof useProbe>
export type ArtworkState = ReturnType<typeof useArtwork>

export function useArtwork(p: Probe, live: boolean) {
  const cache = p.mediaCache
  const { imageCacheMB: limit, rewatchNextUp, nextUpDays } = p.library.playerSettings
  const scanPolicy = rewatchNextUp + '/' + nextUpDays
  const active = !!cache && p.cacheActive && !live && !p.discover.visible && !p.library.loading && !p.library.detail
  const idle = active && !p.library.hubRefreshing && !p.library.expanded
  const [message, setMessage] = useState('')
  const [stats, setStats] = useState<Stats>()
  const [generation, restart] = useState(0)
  const [clearing, setClearing] = useState(false)
  const [updating, setUpdating] = useState(false)
  const [ready, setReady] = useState<typeof cache>()
  const [configured, setConfigured] = useState<typeof cache>()
  const manual = useRef(false)
  const retryStorageAt = useRef(0)
  const retryImagesAt = useRef(0)
  const owner = useRef(cache)
  owner.current = cache

  useEffect(() => {
    if (!artwork) return
    let valid = true
    manual.current = false
    retryImagesAt.current = 0
    setReady(undefined)
    setStats(undefined)
    setUpdating(false)
    setMessage('')
    artwork.pause(true)
    void artwork.configure(cache?.scope ?? '', cache?.server ?? '', limit, scanPolicy).then(() => {
      if (valid) { setConfigured(cache); setReady(cache) }
    }).catch(() => { if (valid) { setConfigured(cache); setMessage('Device storage unavailable') } })
    return () => { valid = false }
  }, [cache, limit, scanPolicy])

  useEffect(() => {
    if (!artwork || !cache || ready !== cache || clearing || !active) return
    const store = artwork
    // Collapse progressive row updates. This operation never starts a download.
    const timer = setTimeout(() => {
      void store.protect(cache.scope, rollingHubArtwork(p.library.rows)).catch(() => {})
    }, 250)
    return () => clearTimeout(timer)
  }, [cache, ready, clearing, active, p.library.rows])

  const refresh = async () => {
    if (!cache || !artwork) return
    const info = await artwork.stats(cache.scope)
    if (cache === owner.current) setStats(info)
    return info
  }

  useEffect(() => {
    if (!artwork || !cache || ready !== cache || !idle || clearing) return
    const store = artwork
    const profile = cache
    const controller = new AbortController()
    const signal = controller.signal
    let timer: ReturnType<typeof setTimeout>
    const later = (delay: number) => {
      if (!signal.aborted) timer = setTimeout(() => restart(n => n + 1), delay)
    }
    async function scan(store: Artwork, current: NonNullable<typeof cache>) {
      const info = await refresh()
      if (signal.aborted) return
      const immediate = manual.current
      if (info?.lowSpace) {
        setMessage('Waiting for free space on this device')
        later(60000)
        return
      }
      const wait = retryStorageAt.current - Date.now()
      if (wait > 0 && !manual.current) {
        setMessage('Could not save artwork. Retrying later.')
        later(wait)
        return
      }
      if (!info || info.metered) {
        setMessage('Waiting for an unmetered connection')
        later(60000)
        return
      }
      const timestamp = info.checkedAt
      const age = Date.now() - timestamp
      const retry = retryImagesAt.current
      if (!immediate && retry > Date.now()) {
        later(retry - Date.now())
        return
      }
      if (!immediate && !retry && timestamp > 0 && age >= 0 && age < day) {
        setMessage(info.images ? 'Up to date' : 'Next automatic update within 24 hours')
        later(day - age)
        return
      }
      store.pause(false)
      setUpdating(true)
      setMessage(immediate ? 'Pre-caching key artwork…' : 'Updating rolling cache…')
      const eligible = new Set<string>()
      let complete = true
      let full = false
      // Finish the eligibility list even when the device cannot protect any more files.
      for await (const page of current.library(signal, { rewatchNextUp, nextUpDays })) {
        if (signal.aborted) return
        const fresh = page.filter(url => !eligible.has(url))
        fresh.forEach(url => eligible.add(url))
        const chunkSize = immediate ? 8 : 4
        for (let i = 0; !full && i < fresh.length && !signal.aborted; i += chunkSize) {
          const chunk = fresh.slice(i, i + chunkSize)
          const result = await store.warm(current.scope, chunk, true)
          if (signal.aborted) return
          full = result.full
          if (!full && result.saved < chunk.length) {
            complete = false
            if ((await refresh())?.metered) throw new Error('Connection changed')
          }
          if (immediate) {
            setMessage('Pre-caching · ' + (eligible.size - fresh.length + i + chunk.length) + ' images checked')
          } else if (!full && result.requested) {
            // Pace automatic background pre-caching gently so browsing stays responsive.
            await new Promise<void>(resolve => setTimeout(resolve, result.requested * 250))
          }
        }
      }
      if (signal.aborted) return
      await store.reconcile(current.scope, [...eligible])
      if (signal.aborted) return
      retryStorageAt.current = 0
      await refresh()
      if (signal.aborted) return
      manual.current = false
      retryImagesAt.current = complete ? 0 : Date.now() + 3600000
      setMessage(!complete ? 'Some images will retry later' : full ? 'Rolling cache at capacity' : immediate
        ? 'Pre-cache complete · ' + eligible.size + ' images checked' : 'Rolling cache up to date')
      later(complete ? day : 3600000)
    }
    timer = setTimeout(() => {
      void scan(store, profile).catch(error => {
        if (signal.aborted) return
        if (error?.code === 'E_ARTWORK_STORAGE') {
          manual.current = false
          retryStorageAt.current = Date.now() + 900000
          setMessage('Could not save artwork. Retrying later.')
        } else setMessage('Update interrupted. Retrying later.')
        later(900000)
      }).finally(() => { if (!signal.aborted) setUpdating(false) })
    }, manual.current ? 0 : 12000)
    return () => {
      controller.abort()
      setUpdating(false)
      clearTimeout(timer)
      artwork.pause(true)
    }
  }, [idle, ready, cache, generation, clearing, rewatchNextUp, nextUpDays, scanPolicy])

  async function clear() {
    if (!cache || !artwork || clearing) return
    setClearing(true)
    artwork.pause(true)
    manual.current = false
    try {
      await artwork.clear(cache.scope)
      retryStorageAt.current = 0
      await refresh()
      retryImagesAt.current = 0
      setMessage('Cleared')
    } catch { setMessage('Could not clear the image cache') }
    finally { setClearing(false) }
  }
  return {
    pending: !!artwork && !!cache && configured !== cache,
    available: !!artwork && !!cache && ready === cache, stats, clearing, updating,
    message: !idle && /^(Updating rolling|Pre-caching)/.test(message) ? 'Paused' : message,
    refresh: () => { void refresh().catch(() => setMessage('Could not read cache size')) },
    clear, warm: () => {
      manual.current = true
      setMessage(idle ? 'Starting…' : 'Queued for when you return to browsing')
      restart(n => n + 1)
    }
  }
}
