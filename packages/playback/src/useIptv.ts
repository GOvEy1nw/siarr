import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Client } from './index.ts'
import { guideOffsetLimit, liveFormat, liveUrl, loadChannels, loadGuide, managedProvider, onAir, provider, type Provider } from './iptv.ts'

import { dayLength, guideCellAtTime, guideCells, guideCellsInWindow, guideTimeline, guideWindow, halfHour, lastPage, pageLength, type GuideCell } from './guideGrid.ts'
import { decodeGuideWindow, guideOwner, syncGuide, type GuideStore, type PublishedGuide } from './guideStore.ts'
import type { XmltvReader } from './xmltv.ts'
import { guideGroups, refreshDue, orderedCategories, parsePreferences, preferenceScope, readManualProvider,
  type GuidePreferences, type IptvStorage } from './iptvPreferences.ts'
import { createIptvCache, initialIptvGroup, iptvCacheKey } from './iptvCache.ts'

type Catalogue = Awaited<ReturnType<typeof loadChannels>>
type Schedule = Awaited<ReturnType<typeof loadGuide>>
type Station = { id: string; key: number; format: Catalogue['format'] }

type LiveTrack = { index: number; title?: string; language?: string; selected?: boolean }
type Tracks = { audio: LiveTrack[]; captions: LiveTrack[] }
const emptyTracks: Tracks = { audio: [], captions: [] }

function trackName(track: LiveTrack) {
  return track.title?.trim() || track.language?.trim() || 'Track ' + (track.index + 1)
}

const aspects = [
  { label: 'Fit', resizeMode: 'contain', objectFit: 'contain' },
  { label: 'Zoom', resizeMode: 'cover', objectFit: 'cover' },
  { label: 'Fill', resizeMode: 'stretch', objectFit: 'fill' }
] as const

export function useIptv(client: Client | undefined, storage?: IptvStorage, vault?: IptvStorage, readXmltv?: XmltvReader | null, checkAvailability = false,
  store?: GuideStore, foreground = true, continuous = false, nativeTs?: boolean) {
  const loginKey = client && JSON.stringify(['manual-v1', client.iptvProfile])
  const [availability, setAvailability] = useState<{ client: Client; manual: boolean; managed: boolean }>()
  const [availabilityVersion, setAvailabilityVersion] = useState(0)
  const availabilityRequest = useRef<AbortController | undefined>(undefined)
  const availabilityClient = useRef(client)
  availabilityClient.current = client
  const cached = useMemo(createIptvCache, [])
  const warmCancelled = useRef(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const pendingSettings = useRef(false)
  const [savedLogin, setSavedLogin] = useState(false)
  const [storageNotice, setStorageNotice] = useState('')
  const scope = useRef<string | undefined>(undefined)
  const [preferences, setPreferences] = useState(() => parsePreferences(null))
  const favorites = useMemo(() => new Set(preferences.favorites), [preferences.favorites])
  const hidden = useMemo(() => new Set(preferences.hidden), [preferences.hidden])
  const [visible, show] = useState(false)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [local, setLocal] = useState<Provider>()
  const [managed, setManaged] = useState<Provider>()
  const [catalogue, setCatalogue] = useState<Catalogue>()
  const [playlistTime, setPlaylistTime] = useState(0)
  const [schedule, setSchedule] = useState<Schedule>()
  const [published, setPublished] = useState<PublishedGuide>()
  const [viewport, setViewport] = useState(0)
  const firstPage = useRef<string | undefined>(undefined)
  const syncing = useRef(false)
  function forget(managed: boolean) {
    if (client && store) void store.forget(guideOwner(client.iptvProfile, managed)).catch(() => {
      if (availabilityClient.current === client) setStorageNotice('Could not clear saved guide.')
    })
  }
  const [selectedGroup, setGroup] = useState('all')
  const [choice, setChoice] = useState('')
  const [loadingGuide, setLoadingGuide] = useState(false)
  const lastAttempt = useRef(0)
  function selectGroup(id: string) {
    setGroup(id)
    setChoice('')
    setViewport(0)
  }
  const [search, setSearch] = useState('')
  const [now, setNow] = useState(Date.now)
  const [miniGuide, showMiniGuide] = useState(false)
  const [aspectIndex, setAspectIndex] = useState(0)
  const [fullscreen, setFullscreen] = useState(false)
  const [page, setPage] = useState(0)
  const [focus, setFocus] = useState<{ id: string; time: number }>()
  const [actions, setActions] = useState(false)
  const [station, setStation] = useState<Station>()
  const [tracks, setTracks] = useState(emptyTracks)
  const [audioIndex, setAudioIndex] = useState<number>()
  const [captionIndex, setCaptionIndex] = useState(-1)
  const [problem, setProblem] = useState('')
  const [retrying, setRetrying] = useState(false)
  const request = useRef<AbortController | undefined>(undefined)
  const suspended = useRef<{ id: string; fullscreen: boolean } | undefined>(undefined)
  const key = useRef(0)
  const attempts = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const account = managed ?? local

  function updateAvailability(change: { manual?: boolean; managed?: boolean }) {
    if (!client || availabilityClient.current !== client) return
    setAvailability(previous => {
      const current = previous?.client === client ? previous : undefined
      const manual = change.manual ?? current?.manual ?? false
      const managed = change.managed ?? current?.managed ?? false
      return current && current.manual === manual && current.managed === managed
        ? current : { client, manual, managed }
    })
  }

  function clearTracks() {
    setTracks(emptyTracks)
    setAudioIndex(undefined)
    setCaptionIndex(-1)
  }
  function guide() {
    setFullscreen(false)
    setActions(false)
    clearTracks()
    showMiniGuide(false)
    clearTimeout(timer.current)
    key.current++
    attempts.current = 0
    setStation(undefined)
    setProblem('')
    setRetrying(false)
  }
  function close() {
    // Finish a confirmed provider's guide while browsing other hubs. Manual connects stay cancellable.
    suspended.current = undefined
    const continuing = (checkAvailability && loadingGuide && !!catalogue) || (!!store && syncing.current)
    warmCancelled.current = !continuing
    if (!continuing) request.current?.abort()
    guide()
    setAspectIndex(0)
    pendingSettings.current = false
    setSettingsOpen(false)
    show(false)
    setBusy(false)
    if (!continuing) setLoadingGuide(false)
  }
  function resetList() {
    suspended.current = undefined
    setLoadingGuide(false)
    setSettingsOpen(false)
    setPage(0)
    setFocus(undefined)
    setActions(false)
    setCatalogue(undefined)
    setPlaylistTime(0)
    setPublished(undefined)
    setViewport(0)
    setSchedule(undefined)
    scope.current = undefined
    setPreferences(parsePreferences(null))
    selectGroup('all')
    setSearch('')
  }
  function disconnect() {
    if (managed) return
    suspended.current = undefined
    forget(false)
    warmCancelled.current = true
    cached.clear()
    availabilityRequest.current?.abort()
    updateAvailability({ manual: false })
    setStorageNotice('')
    request.current?.abort()
    guide()
    setBusy(false)
    resetList()
    setLocal(undefined)
    setStatus('')
    request.current = new AbortController()
    const signal = request.current.signal
    void saveLogin(null, signal).then(() => {
      if (!signal.aborted) setAvailabilityVersion(value => value + 1)
    })
  }
  useEffect(() => {
    cached.clear()
    close()
    warmCancelled.current = false
    setSavedLogin(false)
    setStorageNotice('')
    setLocal(undefined)
    setManaged(undefined)
    setAvailability(undefined)
    resetList()
    return () => {
      cached.clear()
      request.current?.abort()
      clearTimeout(timer.current)
      key.current++
    }
  }, [client])
  useEffect(() => {
    if (!client || !checkAvailability) {
      if (!visible && !store) request.current?.abort()
      return
    }
    const controller = new AbortController()
    availabilityRequest.current = controller
    const { signal } = controller
    // Resolve navigation availability first; enabled foreground TV may then prewarm parsed data.
    async function checkManual() {
      if (local && availability?.client === client) { updateAvailability({ manual: true }); return local }
      if (!vault || !loginKey) { updateAvailability({ manual: false }); return }
      let value: string | null
      try {
        value = await vault.read(loginKey)
      } catch {
        return // An unavailable vault does not revoke a previously known account.
      }
      if (signal.aborted) return
      let saved: Provider | undefined
      try { if (value) saved = readManualProvider(value) } catch { /* Invalid saved configuration. */ }
      updateAvailability({ manual: !!saved })
      return saved
    }
    async function checkManaged() {
      try {
        const next = managedProvider(await client!.iptvSettings(signal), client!.server)
        if (!signal.aborted && next !== undefined) updateAvailability({ managed: !!next })
        if (!signal.aborted && next === null) forget(true)
        if (!signal.aborted && next === null && managed) {
          cached.invalidate()
          request.current?.abort()
          guide()
          resetList()
          setManaged(undefined)
          setBusy(false)
        }
        return { next }
      } catch { /* Missing/temporarily unavailable Manager leaves the last known state intact. */ }
    }
    let warming: ReturnType<typeof cached.run> | undefined
    void Promise.all([checkManual(), checkManaged()]).then(([manual, resolved]) => {
      if (signal.aborted || warmCancelled.current || visible || station || settingsOpen) return
      const target = resolved?.next ?? manual
      if (!target) return
      const job = startSync(undefined, false, true, { managed: resolved?.next, manual })
      warming = job
      void job.promise.catch(() => {})
    })
    return () => {
      controller.abort()
      // Opening TV takes ownership of the same job before its active-TV flag changes.
      if (!store) cached.cancelWarm(warming)
    }
  }, [client, vault, checkAvailability, availabilityVersion])
  useEffect(() => {
    if (!visible) return
    setNow(Date.now())
    const clock = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(clock)
  }, [visible])

  async function saveLogin(input: Provider | null, signal: AbortSignal) {
    if (!vault || !loginKey) return
    try {
      await vault.write(loginKey, input ? JSON.stringify(input) : null)
      if (!signal.aborted) setSavedLogin(!!input)
    } catch {
      if (!signal.aborted) setStorageNotice(input
        ? 'Could not remember the provider on this device.'
        : 'Could not remove the saved provider. Try again.')
    }
  }

  type Resolution = { managed: Provider | null | undefined; manual?: Provider }
  function startSync(input?: Provider, remember = false, reuse = false, resolved?: Resolution) {
    const previous = request.current
    const job = cached.run(reuse && !input, signal => sync(input, remember, reuse, signal, resolved), !resolved)
    request.current = job.controller
    if (store && !input) {
      syncing.current = true
      const done = () => { if (request.current === job.controller) syncing.current = false }
      void job.promise.then(done, done)
    } else syncing.current = false
    if (previous !== job.controller) {
      const aborted = () => {
        if (request.current === job.controller && availabilityClient.current === client) {
          setBusy(false)
          setLoadingGuide(false)
        }
      }
      job.controller.signal.addEventListener('abort', aborted, { once: true })
      const cleanup = () => job.controller.signal.removeEventListener('abort', aborted)
      void job.promise.then(cleanup, cleanup)
    }
    return job
  }
  async function sync(input: Provider | undefined, remember: boolean, reuse: boolean, signal: AbortSignal, resolved?: Resolution) {
    if (!client || (input && managed)) return false
    if (!resolved) availabilityRequest.current?.abort()
    if (signal.aborted || availabilityClient.current !== client) return false
    guide()
    lastAttempt.current = Date.now()
    setLoadingGuide(false)
    setBusy(!store || !catalogue || !!input)
    if (input || !catalogue) setStorageNotice('')
    setStatus('')
    try {
      let next = account
      let fromManager = !!managed
      if (input) next = provider(input)
      else {
        let settings
        try {
          settings = resolved ? resolved.managed : managedProvider(await client.iptvSettings(signal), client.server)
        } catch {
          if (signal.aborted) return false
          setStatus('Manager unavailable. Using the settings from this sign-in.')
        }
        if (signal.aborted) return false
        if (settings !== undefined) {
          updateAvailability({ managed: !!settings })
          if (!settings && !resolved) forget(true)
          fromManager = !!settings
          next = settings ?? local
          if (!next || !account || iptvCacheKey(client.iptvProfile, next, !!settings) !==
              iptvCacheKey(client.iptvProfile, account, !!managed)) {
            cached.invalidate()
            resetList()
          }
          setManaged(settings ?? undefined)
          if (settings) {
            updateAvailability({ manual: false })
            setLocal(undefined)
            // Unsolicited warm-up must never erase a user's remembered manual provider.
            if (!resolved && (!managed || savedLogin)) await saveLogin(null, signal)
            if (signal.aborted) return false
          }
        }
      }
      if (!input && !next && resolved?.manual) {
        next = resolved.manual
        setSavedLogin(true)
      }
      if (!input && !next && !managed && vault && loginKey) {
        try {
          const saved = await vault.read(loginKey)
          if (signal.aborted) return false
          if (saved) {
            setSavedLogin(true)
            next = readManualProvider(saved)
            updateAvailability({ manual: true })
          } else {
            updateAvailability({ manual: false })
          }
        } catch {
          if (signal.aborted) return false
          setSavedLogin(true)
          setStorageNotice('Could not read the saved provider. Forget it or connect again.')
        }
      }
      if (!next || signal.aborted) return false
      const providerForSync = next
      const fetchPlaylist = async () => {
        const start = Date.now()
        client.diagnostics.record('guideStarted')
        const result = await loadChannels(providerForSync, signal, client.platform, nativeTs ?? (client.platform !== 'web'))
        if (signal.aborted || !result.channels.length) throw new Error('Playlist unavailable')
        client.diagnostics.guide({ playlist: Date.now() - start })
        return result
      }
      // Validate provider edits before touching the working view, encrypted login or snapshot.
      const verified = input && store ? await fetchPlaylist() : undefined
      if (signal.aborted) return false
      if (input && next.customEpgUrl !== account?.customEpgUrl) setSchedule(undefined)
      const nextScope = preferenceScope(client.iptvProfile, next, fromManager)
      let prefs = preferences
      const changedScope = scope.current !== nextScope
      if (scope.current !== nextScope) {
        resetList()
        prefs = parsePreferences(null, !checkAvailability, store ? 12 : 0)
        try {
          if (!storage) throw new Error('No guide storage')
          const value = await storage.read(nextScope)
          if (signal.aborted) return false
          prefs = parsePreferences(value, !checkAvailability, store ? 12 : 0)
        } catch {
          if (signal.aborted) return false
          setStorageNotice('Guide settings are unavailable on this device.')
        }
        setPreferences(prefs)
        scope.current = nextScope
      }
      const source = iptvCacheKey(client.iptvProfile, next, fromManager)
      if (store) {
        const owner = guideOwner(client.iptvProfile, fromManager)
        let hasChannels = !!catalogue && published?.source === source
        // Reopening a warm guide must not postpone its next scheduled refresh.
        if (reuse && published?.source === source) lastAttempt.current = published.time
        if (published && published.source !== source) {
          setPublished(undefined)
          setCatalogue(undefined)
          setSchedule(undefined)
        }
        const accept = (result: Catalogue) => {
          if (!hasChannels) {
            const hidden = new Set(prefs.hidden)
            const favorites = new Set(prefs.favorites)
            selectGroup(initialIptvGroup(guideGroups(
              orderedCategories(result.groups, prefs.order).filter(group => !hidden.has(group.id)), providerForSync.pillGroups,
              result.channels.some(channel => favorites.has(channel.id) && !hidden.has('category:' + channel.category)), prefs.groupOrder)))
          }
          if (!fromManager) {
            setLocal(next)
            updateAvailability({ manual: true })
          }
          hasChannels = true
          setCatalogue(result)
          setBusy(false)
        }
        setLoadingGuide(true)
        try {
          await syncGuide(store, owner, source, next, signal, prefs.refreshHours, !reuse || !!input, published,
            async () => {
              if (!verified) return fetchPlaylist()
              await saveLogin(remember ? providerForSync : null, signal)
              return verified
            }, accept, snapshot => {
              if (signal.aborted || availabilityClient.current !== client) return
              accept(snapshot.catalogue)
              setPlaylistTime(snapshot.time)
              setPublished(snapshot)
              lastAttempt.current = snapshot.time
            }, stats => client.diagnostics.guide(stats))
        } catch {
          if (signal.aborted) return false
          lastAttempt.current = Date.now()
          client.diagnostics.record('guideFailed')
          if (!hasChannels) throw new Error('Playlist unavailable')
          setStatus('Guide update failed. Existing channels remain available.')
        }
        return !signal.aborted
      }
      const saved = reuse && !input ? cached.peek(source, prefs.refreshHours) : undefined
      const result = saved?.catalogue ?? await loadChannels(next, signal, client.platform)
      if (signal.aborted || availabilityClient.current !== client) return false
      lastAttempt.current = saved?.time ?? Date.now()
      if (input) {
        await saveLogin(remember ? next : null, signal)
        if (signal.aborted) return false
      }
      if (!fromManager) {
        setLocal(next)
        updateAvailability({ manual: true })
        if (input) setAvailabilityVersion(value => value + 1)
      }
      if (changedScope) {
        const hidden = new Set(prefs.hidden)
        const favorites = new Set(prefs.favorites)
        const groups = guideGroups(orderedCategories(result.groups, prefs.order).filter(group => !hidden.has(group.id)),
          next.pillGroups, result.channels.some(channel => favorites.has(channel.id) && !hidden.has('category:' + channel.category)), prefs.groupOrder)
        selectGroup(initialIptvGroup(groups))
      }
      setCatalogue(result)
      setBusy(false)
      if (saved) setSchedule(saved.schedule)
      else if (changedScope) setSchedule(undefined)
      const snapshot = { catalogue: result, schedule: saved?.schedule, time: saved?.time ?? Date.now(),
        guideAttempt: saved?.guideAttempt ?? 0 }
      setPlaylistTime(snapshot.time)
      if (!saved) cached.put(source, snapshot)
      if (!result.channels.length) setStatus('No live channels were returned.')
      // Undefined selects the browser reader. Null means this host has no streaming XMLTV transport.
      if (readXmltv === null) {
        if (result.channels.length) setStatus('Programme listings are unavailable in this build. Select a channel to watch.')
        return true
      }
      if (saved?.schedule) return true
      // A failed guide must not restart a multi-minute XMLTV request on every open/foreground event.
      if (saved?.guideAttempt && Date.now() - saved.guideAttempt < 60_000) {
        setStatus('Guide unavailable. You can still watch live channels.')
        return true
      }
      try {
        setLoadingGuide(true)
        const guideAttempt = Date.now()
        const listings = await loadGuide(next, result.channels, signal, readXmltv)
        if (!signal.aborted && availabilityClient.current === client) {
          setSchedule(listings)
          cached.put(source, { ...snapshot, schedule: listings, guideAttempt })
        }
      } catch {
        if (!signal.aborted) {
          cached.put(source, { ...snapshot, guideAttempt: Date.now() })
          setStatus('Guide unavailable. You can still watch live channels.')
        }
      }
      return !signal.aborted
    } catch {
      if (!signal.aborted) setStatus('Cannot load channels. Check the provider, login and network access.')
      return false
    } finally {
      if (!signal.aborted) {
        setLoadingGuide(false)
        setBusy(false)
      }
    }
  }

  // The guide belongs to the signed-in app, independent of the Settings and Live TV screens.
  // No polling or hub rerenders while idle. A resumed session catches up on overdue work.
  const refreshGuide = useRef(() => {})
  refreshGuide.current = () => {
    if (!syncing.current && refreshDue(lastAttempt.current, preferences.refreshHours, Date.now()))
      void startSync().promise
  }
  useEffect(() => {
    if (!(store ? foreground : visible) || !catalogue || busy || loadingGuide || station ||
        settingsOpen || actions || !preferences.refreshHours) return
    const due = lastAttempt.current + preferences.refreshHours * 3_600_000
    // Recheck the due time if a platform timer wakes early or the wall clock moves backwards.
    let timer: ReturnType<typeof setTimeout>
    function wake() {
      const delay = due - Date.now()
      if (delay <= 0) refreshGuide.current()
      else timer = setTimeout(wake, Math.min(delay, 86_400_000))
    }
    timer = setTimeout(wake, Math.min(86_400_000, Math.max(0, due - Date.now())))
    return () => clearTimeout(timer)
  }, [visible, foreground, store, catalogue, busy, loadingGuide, station, settingsOpen, actions, preferences.refreshHours, playlistTime])

  useEffect(() => {
    if (visible && catalogue && pendingSettings.current) {
      pendingSettings.current = false
      setSettingsOpen(true)
    }
  }, [visible, catalogue])

  const categories = useMemo(() => orderedCategories(catalogue?.groups ?? [], preferences.order),
    [catalogue, preferences.order])
  const programmeCount = useMemo(() => {
    if (store) return published?.count
    if (!schedule) return
    let count = 0
    for (const entries of schedule.values()) count += entries.length
    return count
  }, [schedule, published, store])
  const groups = useMemo(() => guideGroups(categories.filter(c => !hidden.has(c.id)), account?.pillGroups,
    !!catalogue?.channels.some(c => favorites.has(c.id) && !hidden.has('category:' + c.category)), preferences.groupOrder),
    [categories, account, catalogue, favorites, hidden, preferences.groupOrder])
  // Keep hidden groups in the editor so hiding their last category cannot discard their position.
  const channelGroups = useMemo(() => account?.pillGroups?.length
    ? guideGroups(categories, account.pillGroups, false, preferences.groupOrder).filter(group => group.id.startsWith('pill:'))
    : [], [categories, account, preferences.groupOrder])
  const activeGroup = groups.find(g => g.id === selectedGroup) ?? groups.find(g => g.id === 'all')!
  const group = activeGroup.id
  const activeItem = activeGroup.items.find(item => item.id === choice) ?? activeGroup.items[0]
  const filter = activeItem?.id ?? group
  // Keep Android's channel list stable when only a viewport's listings change.
  const wholeGuide = store ? undefined : schedule
  const airTime = store ? 0 : now - preferences.offset * 60_000
  const all = useMemo(() => (catalogue?.channels ?? []).map(channel => ({
    ...channel, favorite: favorites.has(channel.id), ...onAir(wholeGuide?.get(channel.epg), airTime)
  })), [catalogue, favorites, wholeGuide, airTime])
  const query = search.trim().toLowerCase()
  const channels = useMemo(() => all.filter(c =>
    !hidden.has('category:' + c.category) &&
    (filter === 'all' || (filter === 'favorites' ? c.favorite : filter === 'category:' + c.category)) &&
    (!query || c.name.toLowerCase().includes(query))), [all, filter, query, hidden])
  const current = station && all.find(c => c.id === station.id)
  const window = useMemo(() => continuous ? guideTimeline(now, 24) : guideWindow(now, page), [continuous, now, page])
  const windowDuration = continuous ? dayLength : pageLength
  const index = focus ? channels.findIndex(c => c.id === focus.id) : 0
  const block = Math.floor(Math.max(0, index) / 16)
  const playingId = current?.epg
  const pageStart = window.start - preferences.offset * 60_000
  const liveStart = continuous ? pageStart : pageStart - page * pageLength
  const scheduleBucket = useRef('')
  useEffect(() => {
    if (!store || !published || (!visible && !checkAvailability)) return
    let stale = false
    const bucketKey = published.batch + ':' + pageStart + ':' + windowDuration
    const ids = new Set<string>()
    for (const point of [block, viewport]) {
      for (const c of channels.slice(Math.max(0, (point - 1) * 16), (point + 2) * 16)) if (c.epg) ids.add(c.epg)
    }
    if (playingId) ids.add(playingId)
    if (!ids.size) return
    const began = Date.now()
    const read = async () => {
      const values = [...ids]
      const rows = decodeGuideWindow(await store.window(published.owner, published.batch, values.slice(0, 96),
        pageStart, pageStart + windowDuration))
      if (stale) return
      if (playingId && (pageStart !== liveStart || values.length > 96)) {
        const live = decodeGuideWindow(await store.window(published.owner, published.batch, [playingId], liveStart, liveStart + pageLength))
        if (stale) return
        rows.set(playingId, [...(live.get(playingId) ?? []), ...(rows.get(playingId) ?? [])])
      }
      setSchedule(previous => {
        if (scheduleBucket.current !== bucketKey || !previous) {
          scheduleBucket.current = bucketKey
          return rows
        }
        const merged = new Map(previous)
        for (const [k, v] of rows) merged.set(k, v)
        while (merged.size > 512) {
          const oldest = merged.keys().next().value
          if (oldest === undefined) break
          merged.delete(oldest)
        }
        return merged
      })
      if (firstPage.current !== published.batch) {
        firstPage.current = published.batch
        client?.diagnostics.guide({ window: Date.now() - began })
      }
    }
    void read().catch(() => { if (!stale) setStatus('Programme listings could not be read.') })
    return () => { stale = true }
  }, [store, published, visible, checkAvailability, channels, block, viewport, pageStart, windowDuration, liveStart, playingId, client])
  function nowNext(epg: string) {
    return onAir(schedule?.get(epg), now - preferences.offset * 60_000)
  }
  const nextFormat = managed && preferences.managedFormat && catalogue
    ? liveFormat(preferences.managedFormat, catalogue.automatic) : catalogue?.format
  const playing = useMemo(() => {
    if (!current || !account || !catalogue || !station) return
    // Use the live instant even when the guide is browsing a future page.
    const slot = guideCells(schedule?.get(current.epg), now, now, preferences.offset)[0]
    const programme = slot && !slot.missing
      ? { time: slot.time, progress: 100 * (now - slot.start) / (slot.stop - slot.start) } : undefined
    return { ...current, ...nowNext(current.epg), key: station.key, format: station.format, uri: liveUrl(account, current.id, station.format), programme }
  }, [current, account, catalogue, station, schedule, now, preferences.offset])

  function start(id: string) {
    if (!nextFormat) return
    clearTracks()
    clearTimeout(timer.current)
    const token = ++key.current
    setProblem('')
    setRetrying(false)
    // Keep an active preview and automatic retries on the same transport until the next tune.
    setStation({ id, key: token, format: nextFormat })
    const canPlayTs = nativeTs ?? (client?.platform !== 'web')
    if (canPlayTs || nextFormat !== 'ts') {
      timer.current = setTimeout(() => failed(token), 20_000)
    }
  }
  function failed(token: number) {
    if (token !== key.current) return
    clearTimeout(timer.current)
    clearTracks()
    const pending = ++key.current
    if (attempts.current >= 3) {
      setRetrying(false)
      setProblem('Channel unavailable. Retry or choose another channel.')
      return
    }
    const delay = 1000 * 2 ** attempts.current++
    setRetrying(true)
    setProblem('Reconnecting ' + attempts.current + ' of 3…')
    const isAutoFormat = managed
      ? (!preferences.managedFormat || preferences.managedFormat === 'AUTO')
      : account?.streamFormat === 'AUTO'
    const primaryFormat = catalogue?.format
    const alternateFormat = catalogue?.alternateFormat
    const canFlipFormat = isAutoFormat && !!primaryFormat && !!alternateFormat && (nativeTs ?? (client?.platform !== 'web'))
    timer.current = setTimeout(() => {
      if (pending !== key.current) return
      setStation(previous => previous && {
        ...previous,
        key: pending,
        format: canFlipFormat
          ? (previous.format === primaryFormat ? alternateFormat : primaryFormat)
          : previous.format
      })
      setRetrying(false)
      setProblem('')
      timer.current = setTimeout(() => failed(pending), 20_000)
    }, delay)
  }
  function ready(token: number) {
    if (token !== key.current) return
    clearTimeout(timer.current)
    setProblem('')
  }
  function tune(id: string) {
    if (busy || !all.some(c => c.id === id)) return
    suspended.current = undefined
    if (miniGuide) {
      showMiniGuide(false)
      if (station?.id === id && !problem) return
    }
    attempts.current = 0
    start(id)
  }
  function step(delta: number) {
    if (!channels.length) return
    const index = channels.findIndex(c => c.id === station?.id)
    const next = index < 0 ? (delta > 0 ? 0 : channels.length - 1) : (index + delta + channels.length) % channels.length
    tune(channels[next].id)
  }
  function updatePreferences(changes: Partial<GuidePreferences>) {
    const id = scope.current
    if (!id) return
    const next = { ...preferences, ...changes }
    setPreferences(next)
    void storage?.write(id, JSON.stringify(next)).catch(() => {
      if (scope.current === id) setStorageNotice('Could not save guide settings. Changes apply to this session.')
    })
  }
  function toggleFavorite(id: string) {
    const next = new Set(favorites)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    updatePreferences({ favorites: [...next] })
  }
  function toggleCategory(id: string) {
    const next = new Set(hidden)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    if (filter === id) selectGroup('all')
    updatePreferences({ hidden: [...next] })
  }
  function move(index: number, delta: number, key: 'order' | 'groupOrder') {
    const order = (key === 'order' ? categories : channelGroups).map(category => category.id)
    const target = index + delta
    if (!order[index] || !order[target]) return
    order.splice(target, 0, ...order.splice(index, 1))
    updatePreferences({ [key]: order })
  }
  const cells = useCallback((channel: typeof channels[number]) => continuous
    ? guideCellsInWindow(schedule?.get(channel.epg), window.start, windowDuration, now, preferences.offset, 2 * halfHour)
    : guideCells(schedule?.get(channel.epg), window.start, now, preferences.offset),
    [continuous, schedule, window.start, windowDuration, now, preferences.offset])
  const focused = channels.find(channel => channel.id === focus?.id) ?? channels[0]
  const row = focused && cells(focused)
  const anchor = focus?.id === focused?.id && focus ? focus.time : now
  const details = focused ? {
    channel: focused, cell: guideCellAtTime(row, anchor)!
  } : undefined

  function focusCell(id: string, cell: GuideCell, retainedTime?: number) {
    const preferred = retainedTime ?? (cell.start <= now && now < cell.stop ? now : cell.start)
    const time = Math.max(window.start, cell.start, Math.min(cell.stop - 1, window.start + windowDuration - 1, preferred))
    if (focus?.id !== id || focus.time !== time) setFocus({ id, time })
  }
  function watch(id: string, full: boolean) {
    if (busy) return
    suspended.current = undefined
    setActions(false)
    if (station?.id !== id || problem) tune(id)
    setFullscreen(full)
  }
  function suspend() {
    if (!station) return
    suspended.current = { id: station.id, fullscreen }
    guide()
  }
  function resume() {
    const saved = suspended.current
    if (!saved || !visible || !catalogue || busy) return
    suspended.current = undefined
    watch(saved.id, saved.fullscreen)
  }
  function shift(delta: number) {
    setPage(value => Math.max(0, Math.min(lastPage, value + delta)))
    setActions(false)
    setFocus(undefined)
  }
  const grid = {
    continuous, duration: windowDuration, ticks: window.ticks,
    playhead: now >= window.start && now < window.start + windowDuration ? (now - window.start) / windowDuration * 100 : undefined,
    cells, details, nowNext, viewport(index: number) { if (store) setViewport(Math.floor(Math.max(0, index) / 16)) },
    labels: window.labels, date: window.date, start: window.start, currentTime: now,
    shift, canPrevious: page > 0, canNext: page < lastPage, now() { shift(-lastPage) },
    focus(id: string, cell: GuideCell, retainedTime?: number) { if (!actions) focusCell(id, cell, retainedTime) },
    select(id: string, cell: GuideCell) {
      focusCell(id, cell)
      if (cell.future || cell.stop <= now) setActions(true)
      else watch(id, station?.id === id && !problem)
    },
    menu(id: string, cell: GuideCell) {
      focusCell(id, cell)
      setActions(true)
    },
    actions: actions && !!details,
    dismiss() { setActions(false) },
    watch() { if (focused) watch(focused.id, false) },
    watchFull() { if (focused) watch(focused.id, true) }
  }

  const audio = tracks.audio.find(t => t.index === audioIndex) ?? tracks.audio.find(t => t.selected) ?? tracks.audio[0]
  const caption = tracks.captions.find(t => t.index === captionIndex)
  return {
    grid, fullscreen: fullscreen && !!playing,
    backToPreview() { showMiniGuide(false); setFullscreen(false) },
    expand() { if (playing) setFullscreen(true) },
    visible, busy, configured: availability?.client === client && !!(availability?.manual || availability?.managed),
    managed: !!managed, connected: !!catalogue, message: playing ? problem : status,
    settingsOpen, setSettingsOpen, categories, hidden, toggleCategory, channelGroups, storageNotice, savedLogin, canRemember: !!vault,
    managedFormat: preferences.managedFormat,
    manualFormat: !managed ? local?.streamFormat : undefined,
    nextFormat,
    setManagedFormat(managedFormat?: Provider['streamFormat']) {
      if (managed && !busy) updatePreferences({ managedFormat })
    },
    setManualFormat(streamFormat: Provider['streamFormat']) {
      if (managed || !local || busy) return
      const updated: Provider = { ...local, streamFormat }
      setLocal(updated)
      setCatalogue(prev => prev ? { ...prev, format: liveFormat(streamFormat, prev.automatic) } : prev)
      if (savedLogin && vault && loginKey) {
        void vault.write(loginKey, JSON.stringify(updated)).catch(() => {
          if (availabilityClient.current === client) setStorageNotice('Could not save stream format to device storage.')
        })
      }
    },
    offset: preferences.offset, guideOffsetLimit,
    adjustOffset(delta: number) { updatePreferences({ offset: Math.max(-guideOffsetLimit, Math.min(guideOffsetLimit, preferences.offset + delta)) }) },
    setOffset(offset: number) { updatePreferences({ offset: Math.max(-guideOffsetLimit, Math.min(guideOffsetLimit, offset)) }) },
    showCategories(show: boolean) {
      if (!show) selectGroup('all')
      updatePreferences({ hidden: show ? [] : categories.map(category => category.id) })
    },
    moveCategory(index: number, delta: number) { move(index, delta, 'order') },
    moveGroup(index: number, delta: number) { move(index, delta, 'groupOrder') },
    resetGroups() { updatePreferences({ groupOrder: [] }) },
    resetGuide() { updatePreferences({ order: [], groupOrder: [], hidden: [], offset: 0 }) },
    playlistTime, channelCount: catalogue?.channels.length ?? 0, programmeCount, accountInfo: catalogue?.accountInfo,
    loadingGuide, activeGroup, activeItem, setChoice(id: string) { setChoice(id); setViewport(0) },
    nextChoice() {
      const items = activeGroup.items
      if (items.length) setChoice(items[(items.indexOf(activeItem) + 1) % items.length].id)
    },
    refreshHours: preferences.refreshHours,
    setRefreshHours(refreshHours: number) {
      if ([0, 6, 12, 24].includes(refreshHours)) updatePreferences({ refreshHours })
    },
    cycleRefresh() {
      const intervals = [0, 6, 12, 24]
      updatePreferences({ refreshHours: intervals[(intervals.indexOf(preferences.refreshHours) + 1) % intervals.length] })
    },
    showNames: preferences.showNames, showLogos: preferences.showLogos, showColours: preferences.showColours,
    toggleNames() { updatePreferences({ showNames: !preferences.showNames }) },
    toggleLogos() { updatePreferences({ showLogos: !preferences.showLogos }) },
    toggleColours() { updatePreferences({ showColours: !preferences.showColours }) },
    groups, group, selectGroup, search, setSearch, channels, toggleFavorite, playing, retrying, mediaActive: !!playing && !problem,
    open(openSettings = false) {
      warmCancelled.current = false
      show(true)
      pendingSettings.current = openSettings
      if (openSettings && catalogue) {
        pendingSettings.current = false
        setSettingsOpen(true)
      }
      const warmAndFresh = !!catalogue && (!store || !!published)
        && !refreshDue(lastAttempt.current, preferences.refreshHours, Date.now())
      if (!warmAndFresh) void startSync(undefined, false, true).promise
    },
    loadForSettings() {
      if (!catalogue && !busy) {
        warmCancelled.current = false
        void startSync(undefined, false, true).promise
      }
    }, close, guide, suspend, resume, disconnect,
    refresh() { void startSync().promise }, login(input: Provider, remember = false) {
      warmCancelled.current = false
      void startSync(input, remember).promise
    },
    providerDraft() { return !managed && local ? { ...local } : undefined },
    async saveProvider(input: Provider, remember: boolean) {
      if (managed || !local || busy) return false
      return startSync(input, remember).promise
    },
    updateTracks(token: number, changes: Partial<Tracks>) {
      if (token === key.current) setTracks(previous => ({ ...previous, ...changes }))
    },
    audioIndex: audioIndex === audio?.index ? audioIndex : undefined,
    captionIndex: caption?.index ?? -1,
    audioLabel: tracks.audio.length > 1 ? trackName(audio) : '',
    captionLabel: tracks.captions.length ? (caption ? trackName(caption) : 'Off') : '',
    audioOptions: tracks.audio.map(track => ({ index: track.index, label: trackName(track), selected: track === audio })),
    captionOptions: tracks.captions.length ? [
      { index: -1, label: 'Off', selected: !caption },
      ...tracks.captions.map(track => ({ index: track.index, label: trackName(track), selected: track === caption }))
    ] : [],
    selectAudio(index: number) {
      if (tracks.audio.some(track => track.index === index)) setAudioIndex(index)
    },
    selectCaptions(index: number) {
      if (index === -1 || tracks.captions.some(track => track.index === index)) setCaptionIndex(index)
    },
    cycleAudio() {
      if (tracks.audio.length) setAudioIndex(tracks.audio[(tracks.audio.indexOf(audio) + 1) % tracks.audio.length].index)
    },
    cycleCaptions() {
      const next = caption ? tracks.captions.indexOf(caption) + 1 : 0
      setCaptionIndex(tracks.captions[next]?.index ?? -1)
    },
    miniGuide, showMiniGuide, aspect: aspects[aspectIndex],
    cycleAspect() { setAspectIndex(index => (index + 1) % aspects.length) },
    tune, step, failed, ready, retry() { if (current) tune(current.id) }
  }
}

export type IptvState = ReturnType<typeof useIptv>
