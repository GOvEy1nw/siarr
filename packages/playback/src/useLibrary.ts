import { useSeriesPeople } from './useSeriesPeople.ts'
import { usePerson } from './usePerson.ts'
import { useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react'
import { defaultWallOptions, effectiveWallOptions, facetCount, type WallFacet, type WallOptions, type WallSettings, type WallShuffle } from './wall.ts'
import { dismissalKey } from './dismissals.ts'
import { durationLabel, type PlayerSettings } from './controls.ts'
import type { Client, Title } from './index.ts'
import { moviePlayback, type MenuKind, type MovieStart } from './movieOptions.ts'
import type { MediaInfoSection } from './playbackInformation.ts'
import { canClearResume, defaultCollectionOptions, pageSize, wallPageSize, orderedLibraries, savedLibraries, visibleTab, unmanagedHome, type CollectionOptions, type SearchType, type Card, type Credit, type Explore, type SeasonGuide, type Shelf, type Tab } from './library.ts'
import { layoutStatus, surface, rowItems, rowLimit, type LayoutResult } from './layout.ts'
import { applyPlaybackToShelves, hubAccessDenied, hubCacheFor, hubScope, isPlaybackCompleted, loadHubRows, preloadHubs, retainHubFocus, type HubCache, type HubRow } from './hubCache.ts'
import { collectionScopeKey, createDetailCache } from './detailCache.ts'
import { createWallPager } from './wallPager.ts'

const noSubscription = () => () => {}
const mainTabs = [{ id: 'home', label: 'Home' }, { id: 'saved', label: 'Saved' }, { id: 'search', label: 'Search' }]

type Grid = Explore & { retained?: number }

function append(items: Card[], page: Card[]) {
  const known = new Set(items.map(item => item.id))
  return [...items, ...page.filter(item => !known.has(item.id))]
}

export function useLibrary(client: Client | undefined, play: (item: Title, start?: MovieStart) => void, revision: number, foreground: boolean,
  walls: WallSettings, saveWalls: (next: WallSettings) => void,
  { rewatchNextUp, nextUpDays, itemsPerRow = 25, libraryVisibility, libraryOrder }: PlayerSettings & { itemsPerRow?: number }, cache?: HubCache, groupedSaved = false,
  episodePlayers?: () => Promise<{ id: string; name: string }[]>) {
  const nextUp = useMemo(() => ({ rewatchNextUp, nextUpDays, itemsPerRow: rowItems(itemsPerRow) }), [rewatchNextUp, nextUpDays, itemsPerRow])
  const api = client?.library
  const hidePlayedInLatest = api?.hidePlayedInLatest
  const active = foreground && (cache?.active ?? true)
  const activeNow = useRef(active)
  activeNow.current = active
  const snapshots = useMemo(() => hubCacheFor(cache, api?.cacheBase ?? ''), [api, cache?.read, cache?.write])
  const detailCache = useMemo(() => createDetailCache(), [api])
  const preloaded = useRef(new Set<string>())
  const lastNavigation = useRef(0)
  const cacheRevision = useRef({ api, revision })
  const [tab, setTab] = useState('home')
  const [query, setQuery] = useState('')
  const [savedQuery, setSavedQuery] = useState('')
  const [savedTerm, setSavedTerm] = useState('')
  const savedHub = groupedSaved && tab === 'saved'
  const [searchType, setSearchType] = useState<SearchType>()
  const [excludedSearchLibraries, setExcludedSearchLibraries] = useState<string[]>([])
  const [serverLibraries, setServerLibraries] = useState<Tab[]>([])
  const orderedUserLibraries = useMemo(() => orderedLibraries(serverLibraries, libraryOrder), [serverLibraries, libraryOrder])
  const searchLibraries = useMemo(() => orderedUserLibraries.map(lib => ({
    id: lib.id, label: lib.label, enabled: !excludedSearchLibraries.includes(lib.id)
  })), [orderedUserLibraries, excludedSearchLibraries])
  const activeSearchParents = useMemo(() => {
    if (!searchLibraries.length || searchLibraries.every(lib => lib.enabled)) return undefined
    return searchLibraries.filter(lib => lib.enabled).map(lib => lib.id.slice(8)).filter(Boolean)
  }, [searchLibraries])
  const searchParentsKey = activeSearchParents === undefined ? 'all' : activeSearchParents.join(',')
  const tabs = useMemo(() => [...mainTabs, ...orderedUserLibraries], [orderedUserLibraries])
  const [settings, setSettings] = useState<{ owner: Client['library']; result?: LayoutResult; version: number; viewsFailed: boolean }>()
  // Source and refresh time can change without invalidating the loaded rows.
  const [reported, setReported] = useState<LayoutResult>()
  const result = settings && settings.owner === api ? reported : undefined
  const layout = settings?.owner === api ? settings?.result?.layout : undefined
  const lastCheck = useRef(0)
  const [expanded, setExpanded] = useState<{ origin?: { id: string; row: string }; path: Grid[]; shuffle: WallShuffle }>()
  const explore = expanded?.path[expanded.path.length - 1]
  const hub = useMemo(() => settings && settings.owner === api && api && tab.startsWith('library:')
    ? api.hub(tab, settings.result?.layout) : undefined, [api, settings, tab])
  const [, bumpGenres] = useReducer((n: number) => n + 1, 0)
  const [genreFailedKey, setGenreFailedKey] = useState<string>()
  const fetchedGenres = useRef(new Set<string>())
  const hubGenreKey = hub?.genres ? `${hub.parentId}:${hub.genreLimit ?? ''}` : undefined
  const cachedHubGenres = hubGenreKey ? snapshots.peekGenres(hubGenreKey) : undefined
  const managed = hub ? hub.media : surface(layout, tab)
  const libraryName = tabs.find(view => view.id === tab)?.label
  const hubSelection = expanded?.origin?.row === 'hub-selector' ? expanded.origin.id : 'hub'
  const hubOptions = hub && libraryName && !explore ? [
    { id: 'hub', label: libraryName }, { id: 'all', label: 'All' }, ...(cachedHubGenres ?? [])
  ] : []
  const hubGenre = hubSelection.startsWith('genre:') ? hubSelection.slice(6) : undefined
  const wallKey = hub && expanded && !explore ? `library:${hub.parentId}:${hubSelection}` as const : undefined
  const preference = wallKey && walls[wallKey]
  const wall = wallKey && hub
    ? preference && hub.sorts.includes(preference.sort) ? preference : defaultWallOptions
    : undefined
  const [wallWindow, setWallWindow] = useState<{ grid: typeof expanded; start: number; total: number; jump: number }>()
  const wallPosition = wall?.sort === 'SortName' && wallWindow && wallWindow.grid === expanded ? wallWindow : undefined
  const isSparseWall = !!wall && !explore && wall.sort !== 'Random'
  const wallPager = useRef(createWallPager(wallPageSize))
  const wallPagerOwner = useRef<{ api: typeof api; grid: typeof expanded; version: number; revision: number } | undefined>(undefined)
  const wallInflight = useRef(new Map<number, AbortController>())
  const wallJumpController = useRef<AbortController | undefined>(undefined)
  const [wallTick, bumpWall] = useReducer((n: number) => n + 1, 0)
  const [wallJump, setWallJump] = useState<{ index: number; key: number }>()
  function abortSparseWall() {
    for (const c of wallInflight.current.values()) c.abort()
    wallInflight.current.clear()
    wallJumpController.current?.abort()
    wallJumpController.current = undefined
  }
  function resetSparseWall() {
    abortSparseWall()
    wallPager.current.reset()
    wallPagerOwner.current = undefined
    setWallJump(undefined)
    bumpWall()
  }
  const shelves = !expanded && (tab === 'home' || savedHub || !!managed)
  const loadedHome = useRef<{ settings: typeof settings; nextUp: typeof nextUp; tab: string; revision: number; time: number } | undefined>(undefined)
  const [home, setHome] = useState<Shelf[]>([])
  const [homePreview, setHomePreview] = useState<Shelf[]>([])
  useEffect(() => {
    if (tab === 'home' && home.length) setHomePreview(home)
  }, [tab, home])
  const [fetchingRows, setFetchingRows] = useState(false)
  const homeOwner = useRef<{ api: typeof api; scope: string } | undefined>(undefined)
  const [items, setItems] = useState<Card[]>([])
  const [stack, setStack] = useState<(Card & { filter?: Credit; episodeId?: string })[]>([])
  const [extras, setExtras] = useState<Card[]>([])
  const [localTrailers, setLocalTrailers] = useState<Card[]>([])
  const [collections, setCollections] = useState<Card[]>([])
  const [position, setPosition] = useState<{ item: string; source: string; resume: number }>()
  const [similar, setSimilar] = useState<Card[]>([])
  const [guide, setGuide] = useState<SeasonGuide & { id: string; target?: Card; consumed?: number; revision: number; version: number }>()
  const seasonPath = useRef<string[]>([])
  const scopePositions = useRef<Record<string, { id?: string; consumed: number }>[]>([])
  const [children, setChildren] = useState<Card[]>([])
  const [next, setNext] = useState<number>()
  const [childNext, setChildNext] = useState<number>()
  const [collectionState, setCollectionState] = useState<{ id: string; options: CollectionOptions }>()
  const [version, setVersion] = useState(0)
  // Refresh the displayed defaults without reloading Manager and every detail page.
  // Only hubs with a changed filter scope and expanded rows need new content.
  const [, profileChanged] = useReducer((n: number) => n + 1, 0)
  const backgroundClient = useRef<Client | undefined>(undefined)
  useEffect(() => {
    if (!foreground) {
      backgroundClient.current = client
      return
    }
    // Sign-in already fetched this profile. Only recheck the same client on resume.
    const previous = backgroundClient.current
    backgroundClient.current = undefined
    if (!client || previous !== client) return
    const controller = new AbortController()
    void client.refreshProfile(controller.signal).then(changed => {
      if (changed && !controller.signal.aborted) profileChanged()
    }).catch(() => { /* Keep the last verified preferences while offline. */ })
    return () => controller.abort()
  }, [client, foreground])
  const [loading, setLoading] = useState(false)
  const [relatedLoading, setRelatedLoading] = useState(false)
  const [updating, setUpdating] = useState(false)
  const [menu, setMenu] = useState<{ item: Card; row: string; scope?: string; owner: Client['library']; error: string;
    panel?: MenuKind | 'Media info' | 'Play with' | 'Clear track choices'; confirmRemoval?: 'dismiss' | 'clearResume'; partial?: boolean }>()
  const [error, setError] = useState('')
  const [homeError, setHomeError] = useState('')
  const selection = useRef<{ id: string; row: string; automatic?: boolean } | undefined>(undefined)
  const origins = useRef<{ id: string; row: string }[]>([])
  const pageLengths = useRef<number[]>([])
  const request = useRef<AbortController | undefined>(undefined)
  const mutation = useRef<AbortController | undefined>(undefined)
  const detail = stack.length ? stack[stack.length - 1] : undefined
  const collectionOptions = detail?.type === 'BoxSet' && collectionState?.id === detail.id
    ? collectionState.options : defaultCollectionOptions
  function setCollectionOptions(next: Partial<CollectionOptions>) {
    if (detail?.type !== 'BoxSet') return
    setCollectionState({ id: detail.id, options: { ...collectionOptions, ...next } })
  }
  const credit = detail?.filter
  const personCredit = credit?.kind === 'Cast' || credit?.kind === 'Director' ? credit : undefined
  const person = usePerson(api, personCredit, version, revision)
  const show = detail && guide?.id === detail.id ? guide : undefined
  const resumeTarget = show?.revision === revision && show.version === version ? show.target : undefined
  const episodic = detail?.type === 'Series' || detail?.type === 'Season'
  const focusedEpisode = detail?.type === 'Episode' ? detail : episodic && !credit
    ? children.find(item => item.id === detail.episodeId) ?? resumeTarget ?? children[0] : undefined
  const heldType = menu && menu.owner === api && menu.item.playable &&
    (menu.item.type === 'Movie' || menu.item.type === 'Episode' || menu.item.type === 'Video')
    ? menu.item.type : undefined
  const heldId = heldType ? menu?.item.id : undefined
  const { episode, held, ...cast } = useSeriesPeople(api, personCredit ? undefined : detail,
    personCredit ? undefined : focusedEpisode, version, heldId, heldType)
  const [heldLocalTrailers, setHeldLocalTrailers] = useState<Card[]>([])
  useEffect(() => {
    setHeldLocalTrailers([])
    if (!api || menu?.owner !== api || menu.item.type !== 'Movie' || menu.item.id === detail?.id || !(menu.item.hasTrailer || held?.hasTrailer)) return
    const controller = new AbortController()
    void api.supplements({ ...menu.item, hasTrailer: true }, controller.signal).then(result => {
      if (!controller.signal.aborted) setHeldLocalTrailers(result.localTrailers)
    }).catch(() => {})
    return () => controller.abort()
  }, [api, menu?.owner, menu?.item.id, menu?.item.type, menu?.item.hasTrailer, detail?.id, held?.hasTrailer])
  const [players, setPlayers] = useState<{ id: string; name: string }[]>([])
  useEffect(() => {
    if (!episodePlayers || menu?.owner !== api || menu?.panel !== 'Play with') return
    let active = true
    episodePlayers().then(apps => { if (active) setPlayers(apps) }).catch(() => {})
    return () => { active = false; setPlayers([]) }
  }, [api, menu?.owner, menu?.panel, episodePlayers])
  const media = episodic ? focusedEpisode : detail?.playable ? detail : undefined
  useSyncExternalStore(client?.picks.subscribe ?? noSubscription, client?.picks.snapshot ?? (() => 0))
  function playbackFor(item?: Card, info?: Pick<Card, 'versionCount' | 'sources'>) {
    const versionCount = Math.max(item?.versionCount ?? 1, info?.versionCount ?? 1)
    const sources = info?.sources ?? item?.sources ?? []
    const pick = item && client?.picks.get(item.id)
    const file = versionCount > 1 ? sources.find(s => s.value === pick?.sourceId) : sources[0]
    const playback = moviePlayback(sources, versionCount > 1, item && client?.picks.resolve(item, file), client?.trackLanguages.preview)
    function choosePlayback(kind: MenuKind, value: string) {
      if (!item?.playable || updating) return
      const choice = playback.choose(kind, value)
      if (kind === 'Version') {
        if (choice?.sourceId !== pick?.sourceId) client?.picks.set(item.id, choice)
      } else if (choice) {
        client?.picks.save({ ...item, versionCount }, choice.sourceId, kind === 'Audio'
          ? { audio: choice.audio ?? null } : { subtitle: choice.subtitle })
      }
    }
    return { versionCount, sources, file, playback, choosePlayback }
  }
  const currentPlayback = playbackFor(media, episode)
  const { versionCount, playback } = currentPlayback
  const source = versionCount > 1 ? playback.start?.sourceId : undefined
  // Never show the primary cut's position for a different version.
  const selected = media && { ...media, versionCount, resume: source && source !== media.id
    ? position?.item === media.id && position.source === source ? position.resume : 0 : media.resume }
  const playTarget = episodic && selected?.id !== resumeTarget?.id ? resumeTarget : selected
  const episodePlayTarget = episodic ? selected : undefined
  const refreshing = !result || settings?.version !== version
  const status = useMemo(() => layoutStatus(result, refreshing), [result, refreshing])
  const refresh = () => {
    snapshots.invalidate()
    detailCache.clear()
    preloaded.current.clear()
    loadedHome.current = undefined
    setVersion(v => v + 1)
  }

  useEffect(() => {
    snapshots.setActive(active)
    return () => snapshots.setActive(false)
  }, [snapshots, active])
  useEffect(() => {
    if (cacheRevision.current.api === api && cacheRevision.current.revision !== revision) snapshots.invalidate()
    cacheRevision.current = { api, revision }
    preloaded.current.clear()
  }, [snapshots, api, revision, nextUp, version])

  useEffect(() => {
    pageLengths.current = []
    seasonPath.current = []
    scopePositions.current = []
    setGuide(undefined)
    origins.current = []
    loadedHome.current = undefined
    setSettings(undefined)
    setReported(undefined)
    setMenu(undefined)
    lastCheck.current = 0
    setExpanded(undefined)
    setServerLibraries([])
    setTab('home')
    setHome([])
    setHomePreview([])
    setItems([])
    setQuery('')
    setSavedQuery('')
    setSavedTerm('')
    setSearchType(undefined)
    setExcludedSearchLibraries([])
    setStack([])
    setChildren([])
    setNext(undefined)
    setChildNext(undefined)
    setError('')
    setHomeError('')
    setUpdating(false)
    setLoading(false)
    setRelatedLoading(false)
    detailCache.clear()
    resetSparseWall()
    selection.current = undefined
    return () => {
      abortSparseWall()
      request.current?.abort()
      mutation.current?.abort()
      mutation.current = undefined
    }
  }, [api])

  useEffect(() => {
    if (!api || !active || detail || !shelves || !lastCheck.current || settings?.owner !== api || settings.version !== version) return
    // Refresh quietly without invalidating the last usable shelves on a network error.
    const delay = Math.max(0, 15 * 60_000 - Math.max(0, Date.now() - lastCheck.current))
    const timer = setTimeout(() => setVersion(v => v + 1), delay)
    return () => clearTimeout(timer)
  }, [api, active, detail, shelves, settings, version])

  useEffect(() => {
    if (!api || !active) return
    if (settings?.owner === api && settings.version === version && !settings.viewsFailed && lastCheck.current && Date.now() - lastCheck.current < 15 * 60_000) return
    const controller = new AbortController()
    const signal = controller.signal
    const initial = settings?.owner !== api
    if (initial) setLoading(true)
    let displayed = layout
    let settled = false
    const fetchViewsWithRetry = async () => {
      try {
        return await api.views(signal)
      } catch (error) {
        if (signal.aborted || hubAccessDenied(error)) throw error
        await new Promise<void>(resolve => {
          const onAbort = () => { clearTimeout(t); resolve() }
          const t = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve() }, 450)
          signal.addEventListener('abort', onAbort, { once: true })
        })
        if (signal.aborted) throw error
        return await api.views(signal)
      }
    }
    const views = fetchViewsWithRetry().catch(error => {
      if (!signal.aborted && hubAccessDenied(error)) {
        snapshots.clear()
        selection.current = undefined
        setSettings(undefined)
        setServerLibraries([])
        setHome([])
        setHomeError('Library access denied. Check your account.')
        setLoading(false)
        controller.abort()
      }
      return undefined
    })
    const display = async (result: LayoutResult | undefined, cached: boolean) => {
      const libraries = await views
      if (signal.aborted || (cached && settled)) return
      if (!cached) lastCheck.current = Date.now()
      setReported(result)
      const profile = result?.layout
      const changed = profile?.revision !== displayed?.revision || profile?.id !== displayed?.id
      if (initial && displayed && !changed) return
      displayed = profile
      if (libraries) setServerLibraries(libraries)
      const savedRemoved = explore?.row.kind === 'Saved' && libraries &&
        !libraries.some(view => view.id === 'library:' + explore.row.parentId)
      if (changed || savedRemoved) {
        setHome([])
        if (expanded) {
          setItems([])
          setNext(undefined)
        }
        setExpanded(undefined)
        selection.current = undefined
      }
      setSettings({ owner: api, result, version, viewsFailed: !libraries })
    }
    void api.layout(signal, initial ? cached => { void display(cached, true) } : undefined).then(result => {
      settled = true
      return display(result, false)
    })
    return () => controller.abort()
  }, [api, version, active])

  useEffect(() => {
    fetchedGenres.current.clear()
    setGenreFailedKey(undefined)
  }, [api, version])

  const needsGenres = active && !detail && !!hub?.genres && !!hubGenreKey && !fetchedGenres.current.has(hubGenreKey)
  useEffect(() => {
    if (!api || !hub?.genres || !hubGenreKey || !needsGenres) return
    const controller = new AbortController()
    const { signal } = controller
    const key = hubGenreKey
    if (!snapshots.peekGenres(key)) {
      void snapshots.getGenres(key).then(saved => {
        if (!signal.aborted && saved?.length) {
          setGenreFailedKey(prev => prev === key ? undefined : prev)
          bumpGenres()
        }
      })
    }
    void api.hubGenres(hub.parentId, hub.genreLimit, signal).then(options => {
      if (signal.aborted) return
      fetchedGenres.current.add(key)
      setGenreFailedKey(prev => prev === key ? undefined : prev)
      if (snapshots.putGenres(key, options)) bumpGenres()
    }).catch(() => {
      if (!signal.aborted && !snapshots.peekGenres(key)) setGenreFailedKey(key)
    })
    return () => controller.abort()
  }, [api, hub, hubGenreKey, needsGenres, snapshots])

  useEffect(() => {
    const term = savedHub ? savedQuery.trim() : ''
    if (term === savedTerm) return
    const apply = () => {
      selection.current = undefined
      setSavedTerm(term)
    }
    if (!term) return apply()
    const timer = setTimeout(apply, 750)
    return () => clearTimeout(timer)
  }, [savedHub, savedQuery, savedTerm])

  function hubPlan(target: string) {
    if (groupedSaved && target === 'saved') {
      const order = savedLibraries(tabs, nextUp.itemsPerRow, savedHub ? savedTerm : '')
      return { order, scope: hubScope(target, order, layout, nextUp) }
    }
    const configured = target === 'home' ? surface(layout, target) : api?.hub(target, layout)?.media
    if (target !== 'home' && !configured) return
    const order: HubRow[] = (configured ?? unmanagedHome).map(row => 'kind' in row ? rowLimit(row, nextUp.itemsPerRow) : row)
    return { order, scope: hubScope(target, order, layout, nextUp, hidePlayedInLatest) }
  }
  const plan = hubPlan(tab)
  const visibleLibraries = tabs.filter(view => view.id.startsWith('library:') && visibleTab(view, { libraryVisibility })).map(view => view.id).join('|')

  useEffect(() => {
    if (!api || !active || !shelves || detail || !plan || settings?.owner !== api || settings.version !== version) return
    const controller = new AbortController()
    const signal = controller.signal
    const current = () => !signal.aborted && activeNow.current
    const { order, scope } = plan
    const same = homeOwner.current?.api === api && homeOwner.current.scope === scope
    const filtered = savedHub && !!savedTerm
    const memory = filtered ? undefined : snapshots.peek(scope, order)
    let displayed = memory?.rows ?? (same ? home : [])
    let settled = false
    const fetched = new Set<string>()
    let failed = false
    const found = new Map(displayed.map(row => [row.id, row]))
    function publish() {
      if (!current()) return
      const next = order.flatMap(row => {
        const shelf = found.get(row.id)
        return shelf?.items.length ? [shelf] : []
      })
      displayed = savedHub ? next : retainHubFocus(displayed, next, selection.current)
      if (!displayed.length && selection.current?.automatic) selection.current = undefined
      homeOwner.current = { api, scope }
      if (!filtered && !failed && fetched.size && displayed.length) snapshots.remember(scope, displayed)
      setHome(displayed)
      if (displayed.length) setLoading(false)
    }
    function unavailable(error?: unknown, row?: HubRow) {
      failed = true
      if (current() && row && hubAccessDenied(error)) {
        // An explicit denial invalidates the prior row, even if a cached poster has focus.
        fetched.add(row.id)
        found.delete(row.id)
        if (selection.current?.row === row.id) selection.current = undefined
        snapshots.clear()
        loadedHome.current = undefined
      }
      if (current()) setHomeError('Some rows could not be loaded. Try Refresh.')
    }
    const fetchRow = (row: HubRow) => 'kind' in row ? api!.managed(row, signal, nextUp) : api!.shelf(row.id, signal, nextUp)
    async function preload() {
      // Leave the first paint and remote input ahead of speculative library requests.
      // Wait between background batches only. Opening a tab always uses the foreground path.
      let resumeAt = performance.now() + 1200
      async function yieldToNavigation() {
        while (current()) {
          const remaining = Math.max(resumeAt, lastNavigation.current + 700) - performance.now()
          if (remaining <= 0) break
          await new Promise<void>(resolve => setTimeout(resolve, remaining))
        }
      }
      const candidates = visibleLibraries.split('|').filter(id => id && id !== tab)
      if (groupedSaved && tab === 'home' && !settings?.viewsFailed) candidates.push('saved')
      await preloadHubs(candidates, signal, current, async target => {
        if (target.startsWith('library:')) {
          const targetHub = api!.hub(target, layout)
          const gKey = targetHub?.genres ? `${targetHub.parentId}:${targetHub.genreLimit ?? ''}` : undefined
          if (targetHub?.genres && gKey && !fetchedGenres.current.has(gKey)) {
            await yieldToNavigation()
            if (!current()) return
            try {
              const gOptions = await api!.hubGenres(targetHub.parentId, targetHub.genreLimit, signal)
              if (current()) {
                fetchedGenres.current.add(gKey)
                snapshots.putGenres(gKey, gOptions)
              }
            } catch { /* Genre preloading is opportunistic. */ }
          }
        }
        const next = hubPlan(target)
        if (!next || snapshots.fresh(next.scope) || preloaded.current.has(next.scope)) return
        preloaded.current.add(next.scope)
        const rows = new Map<string, Shelf>()
        try {
          const complete = await loadHubRows(next.order, signal, current, fetchRow,
            (row, items) => { rows.set(row.id, { ...row, items }) }, undefined,
            error => { if (current() && hubAccessDenied(error)) snapshots.clear() }, yieldToNavigation)
          if (complete && current()) {
            await yieldToNavigation()
            if (!current()) return
            snapshots.put(next.scope, next.order.flatMap(row => rows.has(row.id) ? [rows.get(row.id)!] : []))
            resumeAt = performance.now() + 200
          } else preloaded.current.delete(next.scope)
        } catch { /* Preloading cannot replace the current hub or report a browsing error. */ }
        finally { if (!current()) preloaded.current.delete(next.scope) }
      })
    }
    setHomeError('')
    publish()
    const prior = loadedHome.current
    if (memory && snapshots.fresh(scope) && !settings.viewsFailed) {
      setLoading(false)
      void preload()
      return () => controller.abort()
    }
    if (prior && same && prior.settings === settings && prior.nextUp === nextUp && prior.tab === tab && prior.revision === revision &&
        Date.now() - prior.time < 60_000) {
      setLoading(false)
      void preload()
      return () => controller.abort()
    }
    loadedHome.current = undefined
    setFetchingRows(true)
    setLoading(!displayed.length)
    const recoverViews = settings.viewsFailed
      ? api.views(signal).then(libraries => {
          if (!current()) return
          setServerLibraries(libraries)
          setSettings(prev => prev && prev.owner === api && prev.version === version ? { ...prev, viewsFailed: false } : prev)
        }).catch(() => {
          if (current()) unavailable()
        })
      : Promise.resolve()
    const restoring = !filtered && !memory && !displayed.length ? snapshots.get(scope, order).then(saved => {
      if (!saved || !current() || settled) return
      for (const row of saved.rows) if (!fetched.has(row.id)) found.set(row.id, row)
      publish()
    }) : Promise.resolve()
    void (async () => {
      // Keep row failures independent and refresh in Manager order without replacing native focus.
      await Promise.all([
        recoverViews,
        loadHubRows(order, signal, current, fetchRow, (row, items) => {
          fetched.add(row.id)
          found.set(row.id, { ...row, items })
        }, publish, unavailable)
      ])
      if (failed) await restoring
      settled = true
      if (!current()) return
      setLoading(false)
      setFetchingRows(false)
      if (!failed) {
        const rows = order.flatMap(row => found.has(row.id) ? [found.get(row.id)!] : [])
        if (!filtered) snapshots.put(scope, rows)
        loadedHome.current = { settings, nextUp, tab, revision, time: Date.now() }
        await preload()
      }
    })().catch(error => {
      if (!current()) return
      unavailable(error)
      setFetchingRows(false)
      setLoading(false)
    })
    return () => {
      controller.abort()
      setFetchingRows(false)
    }
  }, [api, active, tab, shelves, detail?.id, version, revision, settings, nextUp, plan?.scope, snapshots, visibleLibraries])

  function scopeKeyFor(item: Card, scopeId?: string, boxSetOptions = defaultCollectionOptions) {
    if (item.type === 'Series') return scopeId
    if (item.type === 'Season') return item.id
    if (item.type === 'BoxSet') return collectionScopeKey(boxSetOptions)
    return 'default'
  }

  function hydrateDetail(target: Card & { episodeId?: string; filter?: Credit }, requestedScope?: string, boxSetOptions = defaultCollectionOptions): Card & { episodeId?: string; filter?: Credit } {
    const cached = !target.filter ? detailCache.get(target.id) : undefined
    const episodicTarget = target.type === 'Series' || target.type === 'Season'
    const scopeId = target.type === 'Season' ? target.id
      : target.type === 'Series' ? (requestedScope ?? cached?.defaultScopeId ?? cached?.guide?.scopeId)
      : undefined
    const key = scopeKeyFor(target, scopeId, boxSetOptions)
    const scopeData = key ? cached?.scopes[key] : undefined
    const wantedMissing = !!(target.episodeId && scopeData && !scopeData.items.some(c => c.id === target.episodeId))
    const warm = !!(cached && scopeData && !wantedMissing && (!episodicTarget || cached.guide))
    if (episodicTarget && cached?.guide) {
      const season = scopeId === 'all' ? undefined : cached.guide.seasons.find(s => s.id === scopeId) ?? cached.guide.season
      setGuide({ ...cached.guide, season, scopeId, consumed: scopeData?.consumed, target: scopeData?.target })
    } else {
      setGuide(undefined)
    }
    if (warm && scopeData) {
      setChildren(scopeData.items)
      setChildNext(scopeData.next)
      setLoading(false)
    } else {
      setChildren([])
      setChildNext(undefined)
      setLoading(true)
    }
    const relatedId = target.type === 'Movie' || target.type === 'Series' ? target.id
      : target.type === 'Season' ? (cached?.item?.seriesId ?? target.seriesId) : undefined
    const related = !target.filter && relatedId ? detailCache.get(relatedId) : undefined
    setSimilar(related?.similar ?? [])
    setCollections([])
    setRelatedLoading(!!relatedId && !target.filter && related?.similar === undefined)
    const supId = target.type === 'Movie' ? target.id : episodicTarget ? (scopeId && scopeId !== 'all' ? scopeId : cached?.guide?.season?.id) : undefined
    const sup = supId ? cached?.supplements[supId] : undefined
    setExtras(sup?.extras ?? [])
    setLocalTrailers(sup?.localTrailers ?? [])
    return cached?.item ? { ...cached.item, filter: target.filter, episodeId: target.episodeId } : target
  }

  function load(start = 0, switchTo?: Card, jump?: number | { letter: string; total: number }) {
    if (!api || (settings && settings.owner !== api)) return
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    const signal = controller.signal
    setError('')
    if (personCredit) {
      setLoading(false)
      return
    }
    if (!detail && (shelves || (tab === 'search' && !query.trim()))) {
      if (!shelves) setLoading(false)
      return
    }
    const cached = !start && detail && !credit ? detailCache.get(detail.id) : undefined
    const isEpisodic = !!detail && !credit && (detail.type === 'Series' || detail.type === 'Season')
    const targetScopeId = isEpisodic
      ? (switchTo ? (switchTo.type === 'Series' ? 'all' : switchTo.id)
        : (detail.type === 'Season' ? detail.id : seasonPath.current[stack.length] ?? cached?.defaultScopeId ?? cached?.guide?.scopeId))
      : undefined
    const cacheKey = detail && !credit ? scopeKeyFor(detail, targetScopeId, detail.type === 'BoxSet' ? collectionOptions : defaultCollectionOptions) : undefined
    const cachedScope = cacheKey ? cached?.scopes[cacheKey] : undefined
    const wantedMissing = !!(detail?.episodeId && !switchTo && cachedScope && !cachedScope.items.some(card => card.id === detail.episodeId))
    const warm = !!(cached && cachedScope && !wantedMissing && (!isEpisodic || cached.guide))
    if (warm && cachedScope) {
      setLoading(false)
      if (isEpisodic && switchTo && cached?.guide) {
        const season = switchTo.type === 'Series' ? undefined : switchTo
        setGuide({ ...cached.guide, season, scopeId: targetScopeId, consumed: cachedScope.consumed, target: cachedScope.target })
        setChildren(cachedScope.items)
        setChildNext(cachedScope.next)
      }
    } else {
      setLoading(true)
    }
    const run = async () => {
      try {
        if (detail) {
          let item = detail
          let scope = credit ? undefined : show
          const selected = seasonPath.current[stack.length]
          if (!start && !credit && (detail.type === 'Series' || detail.type === 'Season')) {
            const pending = switchTo && show ? { ...show, season: switchTo.type === 'Series' ? undefined : switchTo,
              scopeId: switchTo.type === 'Series' ? 'all' : switchTo.id } : show
            if (!warm) {
              // Clear the entire previous episode page, including its cursor, even if refresh fails.
              setChildren([])
              setChildNext(undefined)
              setGuide(pending && { ...pending, target: undefined })
            }
            const [fresh, info] = switchTo && pending ? [detail, pending] as const :
              await Promise.all([api.detail(detail.id, signal, detail.type === 'Series' ? 'Series' : undefined), api.seasonGuide(detail, signal, selected)])
            if (signal.aborted) return
            item = fresh
            const resolved = item.type === 'Season' && !detail.seriesId && item.seriesId
              ? await api.seasonGuide(item, signal, selected) : info
            if (signal.aborted) return
            scope = { ...resolved, season: item.type === 'Season' ? item : resolved.season,
              id: item.id, target: warm ? cachedScope?.target : undefined, version, revision }
            if (!warm) setGuide(scope)
          } else if (!start) {
            item = await api.detail(detail.id, signal)
            if (signal.aborted) return
          }
          if (!start && !switchTo) setStack(previous => [...previous.slice(0, -1),
            { ...item, filter: credit, episodeId: previous[previous.length - 1]?.episodeId }])
          const retained = start ? 0 : pageLengths.current[stack.length]
          const result: Awaited<ReturnType<typeof api.children>> = credit ? await api.creditTitles(credit, item.id, start, signal, retained)
            : await api.children(scope?.season ?? item, start, signal, retained, scope?.nextUp,
                item.type === 'BoxSet' ? collectionOptions : undefined)
          if (signal.aborted) return
          let finalGuide = scope
          if (scope) {
            // Touch and TV both need the requested episode in the initial rail, even past the first page.
            const wanted = !start && !switchTo && detail.episodeId
            while (wanted && result.next && !result.items.some(card => card.id === wanted)) {
              const cursor = result.next
              const page = await api.children(scope.season ?? item, cursor, signal)
              if (signal.aborted) return
              const merged = append(result.items, page.items)
              result.next = page.next
              result.consumed = page.consumed
              if (page.items.length && merged.length === result.items.length) break
              result.items = merged
            }
            if (scope.scopeId) seasonPath.current[stack.length] = scope.scopeId
            finalGuide = { ...scope, consumed: result.consumed, target: start ? scope.target : result.playTarget }
            setGuide(finalGuide)
          }
          const finalScopeKey = !credit ? scopeKeyFor(item, finalGuide?.scopeId, item.type === 'BoxSet' ? collectionOptions : defaultCollectionOptions) : undefined
          setChildren(previous => {
            const nextItems = start ? append(previous, result.items) : result.items
            if (!credit && finalScopeKey) {
              detailCache.put(item.id, {
                item: !start && !switchTo ? item : undefined,
                guide: finalGuide,
                defaultScopeId: !start && !switchTo && !selected && finalGuide?.scopeId ? finalGuide.scopeId : undefined,
                scope: {
                  key: finalScopeKey,
                  snapshot: { items: nextItems, next: result.next, consumed: result.consumed, target: finalGuide?.target ?? result.playTarget }
                }
              })
            }
            return nextItems
          })
          setChildNext(result.next)
        } else {
          if (isSparseWall && start === 0 && jump === undefined) {
            const owner = wallPagerOwner.current
            if (owner && owner.api === api && owner.grid === expanded && owner.version === version && owner.revision === revision && wallPager.current.total > 0) {
              setLoading(false)
              return
            }
            resetSparseWall()
          }
          const result: { items: Card[]; next?: number; position?: { start: number; total: number } } =
            explore ? await api.explorePage(explore, start, signal, start ? 0 : Math.max(items.length, explore.retained ?? 0), nextUp)
            : await api.browse(tab, query.trim(), jump ?? (start || wallPosition?.start || 0), signal,
              start || jump !== undefined || isSparseWall ? 0 : items.length, hubGenre, wall && effectiveWallOptions(wall, walls.hideWatched), expanded?.shuffle, searchType, wall ? wallPageSize : pageSize,
              tab === 'search' ? activeSearchParents : undefined)
          if (signal.aborted) return
          if (isSparseWall && start === 0 && jump === undefined) {
            const total = result.position?.total ?? result.items.length
            wallPager.current.putPage(0, result.items, total, 0)
            wallPagerOwner.current = { api, grid: expanded, version, revision }
            bumpWall()
          }
          if (result.position) {
            if (wall?.sort === 'SortName') {
              if (jump !== undefined) {
                if (!result.items.length) throw new Error('No matching titles')
                selection.current = { id: result.items[0].id, row: tab }
              }
              setWallWindow({ grid: expanded, start: start ? wallPosition?.start ?? 0 : result.position.start,
                total: result.position.total, jump: (wallPosition?.jump ?? 0) + Number(jump !== undefined) })
            } else if (wall && start === 0) {
              setWallWindow({ grid: expanded, start: 0, total: result.position.total, jump: wallPosition?.jump ?? 0 })
            }
          }
          setItems(previous => start ? append(previous, result.items) : result.items)
          setNext(result.next)
        }
      } catch {
        if (!signal.aborted && !warm) setError('Could not load this selection. Try Refresh.')
      } finally {
        if (!signal.aborted) setLoading(false)
      }
    }
    if (tab === 'search' && !detail && !start) {
      const timer = setTimeout(run, 300)
      signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
    } else void run()
  }

  useEffect(() => {
    load()
    return () => request.current?.abort()
  }, [api, tab, query, searchType, searchParentsKey, shelves, expanded, detail?.id, credit, version, revision, nextUp, explore && hidePlayedInLatest,
      collectionOptions.sort, collectionOptions.descending, collectionOptions.played])

  useEffect(() => {
    setPosition(undefined)
    if (!api || personCredit || !source || !media || source === media.id) return
    const controller = new AbortController()
    void api.detail(source, controller.signal).then(item => {
      if (!controller.signal.aborted) setPosition({ item: media.id, source, resume: item.resume })
    }).catch(() => {})
    return () => controller.abort()
  }, [api, media?.id, source, version, revision, personCredit])

  useEffect(() => {
    const id = detail?.type === 'Movie' || detail?.type === 'Series' ? detail.id : detail?.type === 'Season' ? detail.seriesId : undefined
    if (!api || credit || (settings && settings.owner !== api) || !id) {
      setCollections([])
      setSimilar([])
      setRelatedLoading(false)
      return
    }
    const cached = detailCache.get(id)
    setCollections([])
    setSimilar(cached?.similar ?? [])
    setRelatedLoading(cached?.similar === undefined)
    const controller = new AbortController()
    // Recommendations must never delay Play or prevent details loading.
    void api.similar(id, controller.signal, detail?.type === 'Movie' ? 'Movie' : 'Series').then(items => {
      if (controller.signal.aborted) return
      detailCache.put(id, { similar: items })
      setSimilar(items)
    }).catch(() => {}).finally(() => {
      if (!controller.signal.aborted) setRelatedLoading(false)
    })
    return () => controller.abort()
  }, [api, detail?.id, detail?.type, detail?.seriesId, version, credit])

  const supplement = !credit ? (detail?.type === 'Movie' ? detail : episodic ? show?.season : undefined) : undefined
  useEffect(() => {
    const ownerId = detail?.id
    const cachedSup = ownerId && supplement ? detailCache.get(ownerId)?.supplements[supplement.id] : undefined
    setExtras(cachedSup?.extras ?? [])
    setLocalTrailers(cachedSup?.localTrailers ?? [])
    if (!api || !ownerId || (settings && settings.owner !== api) || !supplement ||
        (supplement.type === 'Season' ? supplement.hasExtras === false : !supplement.hasExtras && !supplement.hasTrailer)) return
    const controller = new AbortController()
    void api.supplements(supplement, controller.signal).then(result => {
      if (controller.signal.aborted) return
      detailCache.put(ownerId, { supplement: { id: supplement.id, extras: result.extras, localTrailers: result.localTrailers } })
      setExtras(result.extras)
      setLocalTrailers(result.localTrailers)
    }).catch(() => {})
    return () => controller.abort()
  }, [api, detail?.id, supplement?.id, supplement?.hasExtras, supplement?.hasTrailer, version])

  async function change(kind: 'favorite' | 'played' | 'markPlayed' | 'markUnplayed' | 'dismiss' | 'clearResume', target = detail) {
    if (!target || !api || mutation.current) return
    const controller = new AbortController()
    mutation.current = controller
    setUpdating(true)
    setError('')
    try {
      if (kind === 'dismiss') {
        const cleared = await api.dismiss(target, controller.signal)
        if (controller.signal.aborted) return
        const key = dismissalKey(target)
        const keep = (item: Card) => dismissalKey(item) !== key
        setHome(current => current.map(row => ({ ...row, items: row.items.filter(keep) })).filter(row => row.items.length))
        setItems(current => current.filter(keep))
        if (wallPager.current.remove(keep)) bumpWall()
        selection.current = undefined
        if (cleared) setMenu(undefined)
        else setMenu(current => current && { ...current, partial: true, error:
          'Removed from Next Up. Jellyfin could not confirm the episode reset. Check its progress in the library.' })
        snapshots.clear()
        refresh()
        return
      }
      await api.change(target, kind, controller.signal)
      if (controller.signal.aborted) return
      const markedPlayed = kind === 'markPlayed' || (kind === 'played' && !target.played)
      const update = (item: Card) => {
        if (item.id !== target.id) return item
        if (kind === 'clearResume') return { ...item, resume: 0, remaining: undefined, lastPlayed: undefined, played: false }
        if (markedPlayed) return { ...item, played: true, resume: 0, remaining: undefined }
        if (kind === 'markUnplayed' || kind === 'played') return { ...item, played: false, resume: 0, remaining: undefined }
        return { ...item, [kind]: !target[kind] }
      }
      const patch = (list: Card[], saved: boolean) => list
        .filter(item => !((kind === 'clearResume' || markedPlayed) && item.continuation && item.id === target.id))
        .map(update).filter(item => !saved || item.favorite || item.type === 'Browse')
      setStack(current => current.map(update))
      setItems(current => patch(current, tab === 'saved'))
      setChildren(current => patch(current, false))
      setSimilar(current => current.map(update))
      setCollections(current => current.map(update))
      if (wallPager.current.patch(update)) bumpWall()
      detailCache.patchCard(update)
      setHome(current => current.map(row => ({ ...row, items: patch(row.items, row.id === 'saved' || savedHub) }))
        .filter(row => savedHub ? row.items.some(item => item.type !== 'Browse') : row.items.length))
      if (kind === 'clearResume' || (markedPlayed && selection.current?.id === target.id)) selection.current = undefined
      setMenu(undefined)
      snapshots.clear()
      preloaded.current.clear()
      loadedHome.current = undefined
      setVersion(v => v + 1)
    } catch {
      if (controller.signal.aborted) return
      const error = 'Jellyfin could not update this item.'
      if (menu) setMenu(current => current && { ...current, error })
      else setError(error)
    } finally {
      if (mutation.current === controller) {
        mutation.current = undefined
        setUpdating(false)
      }
    }
  }

  async function launchMenuTarget(resolve: (signal: AbortSignal) => Promise<Title | undefined>, emptyMessage: string) {
    if (!api || mutation.current) return
    const controller = new AbortController()
    mutation.current = controller
    setUpdating(true)
    setMenu(current => current && { ...current, error: '' })
    try {
      const target = await resolve(controller.signal)
      if (controller.signal.aborted) return
      if (!target) {
        setMenu(current => current && { ...current, error: emptyMessage })
        return
      }
      setMenu(undefined)
      play(target)
    } catch {
      if (!controller.signal.aborted) {
        setMenu(current => current && { ...current, error: emptyMessage })
      }
    } finally {
      if (mutation.current === controller) {
        mutation.current = undefined
        setUpdating(false)
      }
    }
  }

  async function playCollection(boxSetId: string, shuffle: boolean) {
    if (!client || mutation.current || updating) return
    const opts = detail?.type === 'BoxSet' && detail.id === boxSetId ? collectionOptions : defaultCollectionOptions
    if (menu) {
      void launchMenuTarget(signal => client.collectionTarget(boxSetId, shuffle, signal, opts),
        'No playable items in this collection.')
      return
    }
    const controller = new AbortController()
    mutation.current = controller
    setUpdating(true)
    setError('')
    try {
      const target = await client.collectionTarget(boxSetId, shuffle, controller.signal, opts)
      if (controller.signal.aborted) return
      if (!target) { setError('No playable items in this collection.'); return }
      play(target)
    } catch {
      if (!controller.signal.aborted) setError('Could not play this collection.')
    } finally {
      if (mutation.current === controller) { mutation.current = undefined; setUpdating(false) }
    }
  }

  function quickOpen(item: Card, row: string) {
    if (!api || !foreground || menu || mutation.current) return
    if (item.explore || !['Movie', 'Episode', 'Series', 'Season', 'Video', 'BoxSet'].includes(item.type)) {
      open(item, row)
      return
    }
    focus(item, row)
    setMenu({ item, row, owner: api, error: '' })
  }

  function quickMenu() {
    if (!menu || menu.owner !== api) return
    const { item, row, error } = menu
    const close = () => { if (!mutation.current) setMenu(undefined) }
    type Section = 'top' | 'mark' | 'select' | 'bottom'
    type Role = 'play' | 'restart' | 'shuffle' | 'trailer' | 'save' | 'details' | 'info' | 'seen' | 'unseen' | 'watched' | 'player' | MenuKind
    const actions: { label: string; compactLabel?: string; section?: Section; run: () => void; role?: Role; selected?: boolean }[] = []
    function add(label: string, run: () => void, opts?: { role?: Role; section?: Section; compactLabel?: string; selected?: boolean }) {
      actions.push({ label, ...opts, run: () => {
        if (!foreground || mutation.current) return
        run()
      } })
    }
    type QuickTrailer = { key: string; name: string; source: 'Jellyfin' | 'YouTube'; open?: () => void; url?: string }
    const panel = { item, actions, busy: updating, error, close, hint: '', compact: false as boolean,
      trailers: undefined as QuickTrailer[] | undefined, mediaInfo: undefined as MediaInfoSection[] | undefined }
    if (menu.partial) return { ...panel, warning: '', cancelLabel: 'Close' }
    if (menu.confirmRemoval === 'clearResume') {
      add('Clear progress', () => void change('clearResume', item))
      return { ...panel, cancelLabel: 'Cancel', warning:
        'Remove this title from Continue Watching? Jellyfin will clear its progress, play count and last-played date. It can still appear in Next Up.' }
    }
    if (menu.confirmRemoval === 'dismiss') {
      const episode = item.type === 'Episode'
      add(episode ? 'Remove and reset episode' : 'Remove movie', () => void change('dismiss', item))
      return { ...panel, cancelLabel: 'Cancel', warning: episode
        ? 'Hide this series until you watch it again? This marks the selected episode unwatched and clears its progress, play count and last-played date.'
        : 'Hide this movie from Next Up until you watch it again? Your progress will be kept.' }
    }
    if (row === 'seasons') {
      const all = item.type === 'Series'
      const scope = menu.scope ?? (all ? 'all' : item.id)
      const activeScope = scope === (show?.scopeId ?? show?.season?.id)
      const loadedTarget = activeScope ? playTarget : undefined
      const title = { ...item, name: all ? 'All' : item.itemName || item.name }
      add('Play', () => {
        if (loadedTarget?.playable) {
          close()
          play(loadedTarget, loadedTarget.id === selected?.id ? playback.start : undefined)
          return
        }
        void launchMenuTarget(async signal => {
          const result = await api.children(item, 0, signal, 0, all ? show?.nextUp : undefined)
          return result.playTarget?.playable ? result.playTarget : undefined
        }, 'No episode available to play.')
      }, { role: 'play', section: 'top', compactLabel: 'Play' })
      add(item.favorite ? 'Remove from Saved' : 'Save', () => void change('favorite', item),
        { role: 'save', section: 'top', compactLabel: item.favorite ? 'Unsave' : 'Save' })
      add('Mark watched', () => void change('markPlayed', item),
        { role: 'seen', section: 'mark', compactLabel: 'Seen', selected: item.played })
      add('Mark unwatched', () => void change('markUnplayed', item),
        { role: 'unseen', section: 'mark', compactLabel: 'Unseen', selected: !item.played })
      return { ...panel, item: title, compact: true, warning: '', cancelLabel: 'Cancel' }
    }
    const mediaOptions = heldId && item.playable
      ? item.id === media?.id ? currentPlayback : playbackFor(item, held)
      : undefined
    const currentTitle = row === 'title-actions' && item.id === detail?.id
    const target = mediaOptions
      ? selected?.id === item.id ? selected : { ...item, versionCount: mediaOptions.versionCount }
      : currentTitle ? playTarget : item.playable ? item : undefined
    const start = mediaOptions ? mediaOptions.playback.start
      : currentTitle && target?.id === selected?.id ? playback.start : undefined
    const page = menu.panel
    const back = () => setMenu({ ...menu, panel: undefined })
    if (page === 'Play with' && item.type === 'Series' && client) {
      const child = { ...panel, item: { ...item, name: page }, cancelLabel: 'Back', close: back, warning: '' }
      const launch = (playWith: Title['playWith']) => void launchMenuTarget(async signal => {
        const next = await client.seriesTarget(item.id, signal)
        return next && { ...next, playWith }
      }, 'No episode available to play.')
      add('ExoPlayer', () => launch('exo'))
      add('Transcoding', () => launch('transcode'))
      for (const app of players) add(app.name, () => launch({ external: app.id }))
      return { ...child, hint: 'For this playback only' }
    }
    if (page && mediaOptions && target) {
      const child = { ...panel, item: { ...item, name: page }, cancelLabel: 'Back', close: back, warning: '' }
      if (page === 'Clear track choices') {
        add('Clear choices', () => { client?.picks.clearTracks(item); back() })
        return { ...child, warning: item.type === 'Episode'
          ? 'Clear this episode’s version and tracks, plus the audio and subtitle preferences shared by this season and series?'
          : 'Clear this title’s saved version, audio and subtitle choices?' }
      }
      if (page === 'Play with') {
        const launch = (playWith: Title['playWith']) => { close(); play({ ...target, playWith }, start) }
        add('ExoPlayer', () => launch('exo'))
        add('Transcoding', () => launch('transcode'))
        if (start?.tracks.audio === undefined && start?.tracks.subtitle === undefined && !start?.tracks.onlyForced) {
          for (const app of players) add(app.name, () => launch({ external: app.id }))
        }
        return { ...child, hint: 'For this playback only' }
      }
      if (page === 'Media info') {
        const mediaInfo = mediaOptions.sources.map(file => ({ ...file.mediaInfo, selected: file === mediaOptions.file }))
        return { ...child, hint: '', mediaInfo }
      }
      const choices = mediaOptions.playback.menus.find(m => m.kind === page)
      for (const option of choices?.options ?? []) {
        add(option.label, () => { mediaOptions.choosePlayback(page, option.value); back() }, { selected: option.selected })
      }
      return { ...child, hint: mediaOptions.file?.label ?? 'Choose a version' }
    }
    const localMenuTrailers = item.type === 'Movie' ? (currentTitle ? localTrailers : heldLocalTrailers) : []
    const remoteMenuTrailers = item.type === 'Movie' ? (currentTitle ? detail?.remoteTrailers : held?.remoteTrailers ?? item.remoteTrailers) ?? [] : []
    const menuTrailers: QuickTrailer[] = [
      ...localMenuTrailers.map(card => ({ key: card.id, name: card.name, source: 'Jellyfin' as const, open: () => { close(); play(card) } })),
      ...remoteMenuTrailers.map(({ name, url }) => ({ key: url, name, source: 'YouTube' as const, url }))
    ]

    if (item.type === 'BoxSet' && client) {
      add('Play all', () => { void playCollection(item.id, false) },
        { role: 'play', section: 'top', compactLabel: 'Play' })
      add('Shuffle', () => { void playCollection(item.id, true) },
        { role: 'shuffle', section: 'top', compactLabel: 'Shuffle' })
    } else if (item.type === 'Series' && client) {
      add('Play', () => void launchMenuTarget(signal => client.seriesTarget(item.id, signal), 'No episode available to play.'),
        { role: 'play', section: 'top', compactLabel: 'Play' })
      add('Shuffle', () => void launchMenuTarget(signal => client.shuffledEpisodes(item.id, signal), 'No episode available to play.'),
        { role: 'shuffle', section: 'top', compactLabel: 'Shuffle' })
    } else if (target?.playable) {
      add(target.resume ? 'Resume' : 'Play', () => { close(); play(target, start) },
        { role: 'play', section: 'top', compactLabel: target.resume ? 'Resume' : 'Play' })
      if (target.resume) add('Start over', () => { close(); play({ ...target, resume: 0, fromStart: true }, start) },
        { role: 'restart', section: 'top', compactLabel: 'Restart' })
    }
    if (menuTrailers.length) {
      add('Trailer', () => {
        if (menuTrailers.length === 1 && menuTrailers[0].open) menuTrailers[0].open()
      }, { role: 'trailer', section: 'top', compactLabel: 'Trailer' })
    }
    add(item.favorite ? 'Remove from Saved' : 'Save', () => void change('favorite', item),
      { role: 'save', section: 'top', compactLabel: item.favorite ? 'Unsave' : 'Save' })
    if (!currentTitle) add('Details', () => { close(); open(item, row) },
      { role: 'details', section: 'top', compactLabel: 'Details' })
    if ((currentTitle || row === 'children') && mediaOptions?.sources.length) {
      add('Media info', () => setMenu({ ...menu, panel: 'Media info' }),
        { role: 'info', section: 'top', compactLabel: 'Info' })
    }
    if (item.playable || item.type === 'Series' || item.type === 'Season' || item.type === 'BoxSet') {
      add('Mark watched', () => void change('markPlayed', item),
        { role: 'seen', section: 'mark', compactLabel: 'Seen', selected: item.played })
      add('Mark unwatched', () => void change('markUnplayed', item),
        { role: 'unseen', section: 'mark', compactLabel: 'Unseen', selected: !item.played })
    }
    const showPanel = (nextPanel: NonNullable<typeof menu.panel>) => () => setMenu({ ...menu, panel: nextPanel })
    if (mediaOptions) {
      const versionMenu = mediaOptions.playback.menus.find(entry => entry.kind === 'Version')
      const subtitleMenu = mediaOptions.playback.menus.find(entry => entry.kind === 'Subtitles')
      const audioMenu = mediaOptions.playback.menus.find(entry => entry.kind === 'Audio' && entry.options.length > 2)
      if (versionMenu) add('Version', showPanel('Version'), { role: 'Version', section: 'select', compactLabel: 'Version' })
      if (subtitleMenu) add('Subtitles', showPanel('Subtitles'), { role: 'Subtitles', section: 'select', compactLabel: 'Subs' })
      if (audioMenu) add('Audio', showPanel('Audio'), { role: 'Audio', section: 'select', compactLabel: 'Audio' })
    }
    if (episodePlayers && (mediaOptions || item.type === 'Series')) {
      add('Play with', showPanel('Play with'), { role: 'player', section: 'select', compactLabel: 'Player' })
    }
    if (mediaOptions && client?.picks.has(item)) {
      add('Clear track choices', showPanel('Clear track choices'), { section: 'bottom', compactLabel: 'Clear tracks' })
    }
    if (canClearResume(item)) {
      add('Remove from Continue Watching', () => setMenu({ ...menu, confirmRemoval: 'clearResume', error: '' }),
        { section: 'bottom' })
    }
    if (dismissalKey(item)) {
      add('Remove from Next Up', () => setMenu({ ...menu, confirmRemoval: 'dismiss', error: '' }),
        { section: 'bottom' })
    }
    return { ...panel, compact: true, trailers: menuTrailers.length ? menuTrailers : undefined, warning: '', cancelLabel: 'Cancel' }
  }

  function rememberScope(id = detail?.episodeId) {
    const scopeId = show?.scopeId ?? show?.season?.id
    if (!episodic || credit || !scopeId) return
    seasonPath.current[stack.length] = scopeId
    if (loading) return
    const positions = scopePositions.current[stack.length] ??= {}
    positions[scopeId] = { id, consumed: show?.consumed ?? children.length }
  }
  function selectEpisodeScope(id: string) {
    if (!episodic || credit || !show || updating || id === (show.scopeId ?? show.season?.id)) return
    const target = id === 'all' && detail.type === 'Series' ? detail : show.seasons.find(season => season.id === id)
    if (!target) return
    rememberScope()
    const position = scopePositions.current[stack.length]?.[id]
    seasonPath.current[stack.length] = id
    pageLengths.current[stack.length] = position?.consumed ?? 0
    selection.current = undefined
    setStack(previous => [...previous.slice(0, -1), { ...previous[previous.length - 1], episodeId: position?.id }])
    load(0, target)
  }
  function focus(item: Card, row: string, automatic = false) {
    if (!automatic) lastNavigation.current = performance.now()
    selection.current = { id: item.id, row, automatic }
    if (episodic && row === 'children' && item.type === 'Episode' && item.id !== detail.episodeId) {
      rememberScope(item.id)
      setStack(previous => [...previous.slice(0, -1), { ...previous[previous.length - 1], episodeId: item.id }])
    }
  }
  function navigate(id: string) {
    if (id === tab && !detail && !expanded) return
    setExpanded(undefined)
    if (id !== tab) {
      if (savedHub) { setSavedQuery(''); setSavedTerm('') }
      loadedHome.current = undefined
      const target = hubPlan(id)
      const saved = target && snapshots.peek(target.scope, target.order)
      if (saved && target) { homeOwner.current = { api, scope: target.scope }; setHome(saved.rows) }
      else setHome([])
    }
    selection.current = undefined
    pageLengths.current = []
    origins.current = []
    seasonPath.current = []
    scopePositions.current = []
    setGuide(undefined)
    setTab(id)
    setItems([])
    setNext(undefined)
    setStack([])
    setChildren([])
    setChildNext(undefined)
  }
  function grid(path: Grid[], origin = expanded?.origin) {
    selection.current = undefined
    setExpanded({ path, origin, shuffle: { positions: new Map() } })
    setItems([])
    setNext(undefined)
    setLoading(true)
  }
  function selectHub(id: string) {
    if (!hubOptions.some(option => option.id === id) || detail || updating) return
    if (id === 'hub') {
      if (expanded) back()
      return
    }
    if (id !== hubSelection) grid([], { id, row: 'hub-selector' })
  }
  function open(item: Card, row = tab, originId = item.id) {
    if (item.explore) {
      const path = expanded?.path.slice() ?? []
      // Returning from a genre must restore the page containing its card.
      if (explore) path[path.length - 1] = { ...explore, retained: next ?? items.length }
      grid([...path, item.explore], expanded?.origin ?? { id: item.id, row })
      return
    }
    if (item.type === 'Episode' && !item.seriesId) {
      if (!api) return
      request.current?.abort()
      const controller = new AbortController()
      request.current = controller
      setLoading(true)
      void api.detail(item.id, controller.signal, 'Episode').then(episode => {
        if (controller.signal.aborted) return
        if (!episode.seriesId) throw new Error('Missing parent series')
        open(episode, row, originId)
      }).catch(() => {
        if (controller.signal.aborted) return
        setLoading(false)
        setError('Could not find the series for this episode.')
      })
      return
    }
    if (item.id === detail?.id && !personCredit) return
    if (item.type === 'Episode' && item.seriesId === detail?.id && !credit && children.some(e => e.id === item.id)) {
      focus(item, 'children')
      return
    }
    origins.current[stack.length] = { row, id: originId }
    seasonPath.current.length = stack.length + 1
    rememberScope()
    scopePositions.current.length = stack.length + 1
    pageLengths.current.length = stack.length
    pageLengths.current[stack.length] = !credit && show ? show.consumed ?? children.length : childNext ?? children.length
    if (item.type === 'Episode' && item.seriesId) {
      // Keep the hub origin for Back, but enter the series on the requested episode, even beyond page one.
      selection.current = { id: item.id, row: 'children' }
      const requestedScope = item.seasonId ?? 'all'
      seasonPath.current[stack.length + 1] = requestedScope
      const series = hydrateDetail({
        id: item.seriesId, type: 'Series', title: item.title, name: item.title, episodeId: item.id,
        seasonNumber: item.seasonNumber, overview: '', metadata: 'Series', genres: [], directors: [], cast: [], studios: [],
        playable: false, favorite: false, played: false, resume: 0, duration: 0, versionCount: 0
      }, requestedScope)
      setStack(previous => [...previous, series])
    } else {
      focus(item, row)
      const hydrated = hydrateDetail(item, undefined, item.type === 'BoxSet' && collectionState?.id === item.id ? collectionState.options : defaultCollectionOptions)
      setStack(previous => [...previous, hydrated])
    }
  }
  function openSeries(seriesId: string, episodeId?: string) {
    if (!api || !seriesId) return
    if (detail?.id === seriesId && !credit) {
      if (episodeId && detail.episodeId !== episodeId) {
        setStack(previous => [...previous.slice(0, -1), { ...previous[previous.length - 1], episodeId }])
      }
      return
    }
    origins.current[stack.length] = selection.current ?? { row: tab, id: seriesId }
    seasonPath.current.length = stack.length + 1
    rememberScope()
    scopePositions.current.length = stack.length + 1
    pageLengths.current.length = stack.length
    pageLengths.current[stack.length] = !credit && show ? show.consumed ?? children.length : childNext ?? children.length
    selection.current = episodeId ? { id: episodeId, row: 'children' } : undefined
    seasonPath.current[stack.length + 1] = 'all'
    const stub = hydrateDetail({
      id: seriesId, type: 'Series', title: '', name: '', episodeId,
      overview: '', metadata: 'Series', genres: [], directors: [], cast: [], studios: [],
      playable: false, favorite: false, played: false, resume: 0, duration: 0, versionCount: 0
    }, 'all')
    setStack(previous => [...previous, stub])
  }
  function browseCredit(filter?: Credit) {
    if (!detail || filter === credit || (filter && !filter.id)) return
    if (detail.type !== 'Movie') {
      if (!episodic && detail.type !== 'Episode') return
      if (filter && filter.kind !== 'Director' && filter.kind !== 'Cast' && filter.kind !== 'Genre') return
      rememberScope()
      pageLengths.current[stack.length] = filter ? 0 :
        scopePositions.current[stack.length]?.[seasonPath.current[stack.length]]?.consumed ?? 0
    } else pageLengths.current[stack.length] = 0
    request.current?.abort()
    selection.current = undefined
    if (filter) {
      setChildren([])
      setChildNext(undefined)
      setLoading(true)
      setStack(previous => [...previous.slice(0, -1), { ...detail, filter }])
    } else {
      const hydrated = hydrateDetail({ ...detail, filter: undefined }, seasonPath.current[stack.length],
        detail.type === 'BoxSet' ? collectionOptions : defaultCollectionOptions)
      setStack(previous => [...previous.slice(0, -1), hydrated])
    }
  }
  function back() {
    if (credit) {
      browseCredit()
      selection.current = { row: 'credit-link', id: credit.kind + ':' + credit.id }
      return
    }
    if (!detail) {
      if (expanded && expanded.path.length > 1) {
        grid(expanded.path.slice(0, -1))
        if (explore?.genre) selection.current = { id: explore.genre, row: tab }
      } else {
        selection.current = expanded?.origin
        setExpanded(undefined)
        setItems([])
        setNext(undefined)
      }
      return
    }
    pageLengths.current.length = stack.length
    scopePositions.current.length = stack.length
    seasonPath.current.length = stack.length
    selection.current = origins.current[stack.length - 1]
    origins.current.length = stack.length - 1
    const parent = stack.length > 1 ? stack[stack.length - 2] : undefined
    if (parent) {
      const parentOpts = parent.type === 'BoxSet' && collectionState?.id === parent.id ? collectionState.options : defaultCollectionOptions
      const hydrated = hydrateDetail(parent, seasonPath.current[stack.length - 1], parentOpts)
      setStack(previous => [...previous.slice(0, -2), hydrated])
    } else {
      setGuide(undefined)
      setSimilar([])
      setCollections([])
      setExtras([])
      setLocalTrailers([])
      setChildren([])
      setChildNext(undefined)
      setRelatedLoading(false)
      setLoading(false)
      setStack([])
    }
  }
  function applyPlayback(item: Title, position: number, ended: boolean) {
    const duration = item.duration ?? 0
    const pos = Math.max(0, Number.isFinite(position) ? position : 0)
    const completed = isPlaybackCompleted(pos, duration, ended)
    const resumable = !completed && pos >= 30 && (duration <= 0 || pos < duration * 0.9)
    if (!completed && !resumable) return

    const remaining = resumable && duration > pos
      ? durationLabel(Math.max(1, Math.ceil((duration - pos) / 60)))
      : undefined
    const updateCard = (card: Card): Card => {
      if (card.id !== item.id) return card
      if (completed) return { ...card, played: true, resume: 0, remaining: undefined }
      return { ...card, resume: Math.floor(pos), remaining: remaining ?? card.remaining }
    }

    // Resolve the cached next episode (with full artwork) if an episode just finished,
    // so Continue Watching & Series detail can replace the finished episode on frame 1.
    let replacement: Card | undefined
    if (completed && item.type === 'Episode') {
      const fromChildren = children.findIndex(card => card.id === item.id)
      if (fromChildren >= 0) {
        const candidate = children.slice(fromChildren + 1).find(card => card.type === 'Episode' && !card.played)
          ?? children[fromChildren + 1]
        if (candidate?.type === 'Episode') replacement = candidate
      }
      if (!replacement && item.seriesId) {
        const cachedSeries = detailCache.get(item.seriesId)
        if (cachedSeries) {
          for (const scope of Object.values(cachedSeries.scopes)) {
            const idx = scope.items.findIndex(card => card.id === item.id)
            if (idx >= 0 && scope.items[idx + 1]?.type === 'Episode') {
              replacement = scope.items[idx + 1]
              break
            }
          }
        }
      }
    }

    detailCache.patchCard(updateCard)
    setStack(current => current.map(entry => {
      const updated = updateCard(entry)
      if (completed && replacement && (entry.id === item.seriesId || entry.id === item.seasonId) && entry.episodeId === item.id) {
        return { ...updated, episodeId: replacement.id }
      }
      return updated
    }))
    setChildren(current => current.map(updateCard))
    setSimilar(current => current.map(updateCard))
    setCollections(current => current.map(updateCard))
    setItems(current => current.map(updateCard))
    if (wallPager.current.patch(updateCard)) bumpWall()
    if (completed && item.type === 'Episode') {
      setGuide(current => {
        if (!current || (current.id !== item.seriesId && current.id !== item.seasonId)) return current
        const nextTarget = replacement ?? (current.target?.id === item.id ? undefined : current.target)
        return { ...current, target: nextTarget, nextUp: replacement ?? (current.nextUp?.id === item.id ? undefined : current.nextUp) }
      })
    }

    const patchRows = (rows: Shelf[]) => applyPlaybackToShelves(rows, item.id, updateCard, completed, replacement)
    setHome(current => patchRows(current))
    snapshots.patchRows(patchRows)
    snapshots.invalidate()
    loadedHome.current = undefined

    if (completed) {
      if (selection.current?.id === item.id) {
        selection.current = replacement ? { ...selection.current, id: replacement.id } : undefined
      }
      for (let i = 0; i < origins.current.length; i++) {
        if (origins.current[i]?.id === item.id) {
          origins.current[i] = replacement ? { ...origins.current[i], id: replacement.id } : { row: tab, id: '' }
        }
      }
    }
  }

  const loadSparsePage = (pageIndex: number, pinPage = pageIndex) => {
    if (!api || !isSparseWall || !wall) return
    const owner = wallPagerOwner.current
    if (!owner || owner.api !== api || owner.grid !== expanded) return
    if (!wallPager.current.markPending(pageIndex)) return
    const controller = new AbortController()
    wallInflight.current.set(pageIndex, controller)
    void api.browse(tab, '', pageIndex * wallPageSize, controller.signal, 0, hubGenre,
      effectiveWallOptions(wall, walls.hideWatched), expanded?.shuffle, searchType, wallPageSize
    ).then(result => {
      if (controller.signal.aborted || wallPagerOwner.current !== owner) return
      wallInflight.current.delete(pageIndex)
      wallPager.current.putPage(pageIndex, result.items, undefined, pinPage)
      bumpWall()
    }).catch(() => {
      wallInflight.current.delete(pageIndex)
      if (wallPagerOwner.current === owner) wallPager.current.clearPending(pageIndex)
    })
  }

  const ensureSparseIndex = (index: number) => {
    if (!isSparseWall || wallPager.current.total <= 0) return
    const pin = Math.floor(Math.max(0, Math.min(wallPager.current.total - 1, index)) / wallPageSize)
    for (const pageIndex of wallPager.current.missingPagesAround(index)) {
      loadSparsePage(pageIndex, pin)
    }
  }

  const jumpSparseLetter = (letter: string) => {
    if (!api || !isSparseWall || !wall || wall.sort !== 'SortName' || wallPager.current.total <= 0) return
    const owner = wallPagerOwner.current
    if (!owner || owner.api !== api || owner.grid !== expanded) return
    wallJumpController.current?.abort()
    const controller = new AbortController()
    wallJumpController.current = controller
    const total = wallPager.current.total
    void api.wallLetterOffset(tab, letter, total, controller.signal, hubGenre, effectiveWallOptions(wall, walls.hideWatched))
      .then(targetIndex => {
        if (controller.signal.aborted || wallPagerOwner.current !== owner) return
        setWallJump(prev => ({ index: targetIndex, key: (prev?.key ?? 0) + 1 }))
        ensureSparseIndex(targetIndex)
      })
      .catch(() => {})
  }

  const sparseActive = isSparseWall && wallPagerOwner.current?.api === api && wallPagerOwner.current?.grid === expanded && wallPager.current.total > 0
  const filterCount = wall ? Number(!walls.hideWatched && wall.played !== 'any') + Number(wall.favorites) + Number(wall.rating > 0) + facetCount(wall) : 0
  const offset = detail ? childNext : sparseActive ? undefined : next
  return {
    tab, tabs, serverLibraries, navigate, detail, children, similar, query, focus, open, openSeries, applyPlayback, back, refresh, loading, relatedLoading, updating,
    savedSearch: savedHub && shelves && !detail ? { query: savedQuery, change: setSavedQuery } : undefined,
    quickOpen, quick: quickMenu(), layoutStatus: status,
    hubRefreshing: active && shelves && !detail && home.length > 0 && (fetchingRows || settings?.version !== version),
    wallOptions: wall && wallKey && hub && api && !detail ? {
      value: wall, sorts: hub.sorts, inGenre: !!hubGenre,
      hideWatched: !!walls.hideWatched,
      toggleHideWatched() {
        saveWalls({ ...walls, hideWatched: !walls.hideWatched })
        grid([], expanded?.origin)
        selection.current = { row: 'wall-controls', id: 'hide-watched' }
      },
      sparse: sparseActive ? {
        total: wallPager.current.total,
        pageSize: wallPager.current.pageSize,
        version: wallTick,
        itemAt: (index: number) => wallPager.current.itemAt(index),
        indexOf: (id: string) => wallPager.current.indexOf(id),
        ensureIndex: ensureSparseIndex,
        jumpTarget: wallJump
      } : undefined,
      alphabet: wall.sort === 'SortName' && (sparseActive || (wallPosition && wallPosition.total > 0)) ? {
        key: sparseActive ? (wallJump?.key ?? 0) : wallPosition!.jump,
        choose(letter: string) {
          if (sparseActive) jumpSparseLetter(letter)
          else if (!loading && wallPosition) load(0, undefined, { letter, total: wallPosition.total })
        },
        previous: !sparseActive && wallPosition && wallPosition.start > 0 ? () => {
          if (!loading) load(0, undefined, Math.max(0, wallPosition.start - pageSize))
        } : undefined
      } : undefined,
      total: sparseActive ? wallPager.current.total : wallPosition?.total,
      loadChoices: (field: WallFacet, signal: AbortSignal) => api.wallChoices(hub.parentId, field, signal),
      label: filterCount ? 'Sort & filter (' + filterCount + ')' : 'Sort & filter',
      apply(value: WallOptions, quick = false) {
        if (!hub.sorts.includes(value.sort)) return
        saveWalls({ ...walls, [wallKey]: value })
        grid([], expanded?.origin)
        if (quick) selection.current = { row: 'wall-controls', id: value.sort }
      }
    } : undefined,
    trackLanguages: client?.trackLanguages, spotlight: api?.spotlight,
    shelves, expanded: !!expanded, profile: layout && (layout.name + (result?.source === 'cache' ? ' · Last known layout' : '')),
    hubOptions, hubSelection, selectHub,
    error: error || (shelves && !detail ? homeError || (hub && hubGenreKey && !cachedHubGenres && genreFailedKey === hubGenreKey ? 'Genres unavailable. Try Refresh.' : '') : ''),
    rows: shelves ? !!api && settings?.owner === api && homeOwner.current?.api === api && homeOwner.current?.scope === plan?.scope ? home : []
      : items.length ? [{ id: tab, label: explore?.label || (hubGenre && hubOptions.find(option => option.id === hubSelection)?.label) || libraryName || 'Results', items }] : [],
    homePreview,
    selectedId: selection.current?.id, selectedRow: selection.current?.row,
    searchType,
    searchLibraries,
    toggleSearchLibrary(id: string) {
      setExcludedSearchLibraries(previous => previous.includes(id) ? previous.filter(entry => entry !== id) : [...previous, id])
      setItems([])
      setNext(undefined)
      selection.current = undefined
    },
    search(text: string, type: SearchType | 'all' = searchType ?? 'all') {
      setQuery(text)
      setSearchType(type === 'all' ? undefined : type)
      setItems([])
      setNext(undefined)
      selection.current = undefined
    },
    more: offset !== undefined,
    loadMore() { if (!loading && offset !== undefined) load(offset) },
    ...cast, genreCredits: detail?.genreCredits ?? [], focusedEpisode, episodePlayTarget, person, credit, browseCredit, extras, localTrailers, trailer: localTrailers[0], collections, playbackMenus: playback.menus, videoSpec: playback.videoSpec, sourceLabel: playback.sourceLabel,
    collectionOptions, setCollectionOptions, playCollection,
    choosePlayback(kind: MenuKind, value: string) {
      if (!personCredit) currentPlayback.choosePlayback(kind, value)
    },
    playExtra(item: Card) {
      if (!updating && item.playable && (localTrailers.includes(item) || extras.includes(item))) play(item)
    },
    seasons: show?.seasons ?? [], season: show?.season, playTarget,
    episodeScopes: show ? [...(detail?.type === 'Series' ? [{ id: 'all', label: 'All' }] : []),
      ...(show.seasons.length ? show.seasons : show.season ? [show.season] : []).map(season =>
        ({ id: season.id, label: season.itemName || season.name }))] : [],
    episodeScope: show?.scopeId ?? show?.season?.id,
    selectEpisodeScope,
    quickScope(id: string) {
      if (!api || !foreground || menu || mutation.current || !show || credit || detail?.type !== 'Series') return
      const item = id === 'all' ? detail : show.seasons.find(season => season.id === id)
      if (!item) return
      selection.current = { id, row: 'seasons' }
      setMenu({ item, row: 'seasons', scope: id, owner: api, error: '' })
    },
    selectSeason: selectEpisodeScope,
    play(fromStart = false, focused = false) {
      const target = focused ? episodePlayTarget : playTarget
      if (!target?.playable || updating || personCredit) return
      play(fromStart ? { ...target, resume: 0, fromStart } : target, target.id === selected?.id ? playback.start : undefined)
    },
    toggleSaved: () => change('favorite'),
    togglePlayed: () => change('played')
  }
}
export type LibraryState = ReturnType<typeof useLibrary> & {
  searchRows?: Shelf[]
  searchDiscovery?: {
    enabled: boolean; saving: boolean; toggle: () => void
    loading: boolean; error: string; retry: () => void
  }
  selectCard: (item: Card, row?: string, remotePlay?: boolean) => void
  opensPlayer: (item: Card) => boolean
  playerSettings: PlayerSettings
  playerDefaults: PlayerSettings
  savePlayerSettings: (value: PlayerSettings) => Promise<boolean>
}
