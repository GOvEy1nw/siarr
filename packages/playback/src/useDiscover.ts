import { useEffect, useMemo, useRef, useState } from 'react'
import { defaultFilters, type BrowseKind, type DiscoverFilters, type FilterChoice } from './discoverFilters.ts'
import { useDiscoverySearch } from './useDiscoverySearch.ts'
import type { Client } from './index.ts'
import type { Card } from './library.ts'
import { changeOption, optionGroups, requestSummary, supportsOptions, type OptionGroup, type RequestPlan } from './requestOptions.ts'
import { loadDiscoverShelves, type DiscoverShelf, editionItem, allowed, cancellationOptions, type Cancellation, maxRequestSeasons, connectionStatus, DiscoverError, type ConnectionIssue, type Link, type PickItem, type DiscoverPerson, type RelatedRow, type Section } from './seerr.ts'

const sections: { id: Section; label: string }[] = [
  { id: 'trending', label: 'Trending' }, { id: 'movies', label: 'Movies' }, { id: 'tv', label: 'TV Shows' },
  { id: 'movies/upcoming', label: 'Upcoming Movies' }, { id: 'tv/upcoming', label: 'Upcoming TV Shows' },
  { id: 'search', label: 'Search' }, { id: 'requests', label: 'My Requests' }
]

const creditPage = 35
const maxParents = 8
type LibraryPerson = { id: string; name: string; tmdb?: number }
type CreditSubject = Pick<DiscoverPerson, 'id' | 'title' | 'key'>
type Filmography = { person: CreditSubject; titles: PickItem[]; limit: number; focus?: string }
type ParentTitle = {
  stale?: boolean
  plan?: RequestPlan
  detail: PickItem; local?: Card; chosen: number[]; related: RelatedRow[]; focus: string
}

// A failed Discover row must not replace the person's local Jellyfin filmography.
function useLinkedFilmography(api: Client['seerr'] | undefined, link: Link | undefined, person?: LibraryPerson) {
  const scope = useMemo(() => api && link?.personCredits && person?.tmdb
    ? { api, id: person.tmdb, title: person.name, key: 'person:' + person.tmdb } : undefined,
  [api, link, person?.id, person?.tmdb, person?.name])
  const [page, setPage] = useState<{ scope: typeof scope; titles: PickItem[] }>()
  useEffect(() => {
    setPage(undefined)
    if (!scope) return
    const controller = new AbortController()
    void scope.api.filmography(scope, controller.signal).then(titles => {
      if (!controller.signal.aborted) setPage({ scope, titles })
    }).catch(() => undefined)
    return () => controller.abort()
  }, [scope])
  if (!scope || page?.scope !== scope || !page.titles.length) return
  return {
    person: { id: scope.id, key: scope.key, title: scope.title }, titles: page.titles,
    requested(key: string, status: string) {
      setPage(current => current?.scope !== scope ? current : { scope,
        titles: current.titles.map(item => item.key === key ? { ...item, status } : item) })
    }
  }
}

export function useDiscover(client: Client | undefined, openLibrary: (item: Card, searchKey?: string) => void,
  libraryQuery: string, libraryPerson?: LibraryPerson) {
  const api = client?.seerr
  const [connection, setConnection] = useState<Link | ConnectionIssue | 'checking'>('checking')
  const link = typeof connection === 'object' ? connection : undefined
  const linkedCredits = useLinkedFilmography(api, link, libraryPerson)
  const fromSearch = useRef(false)
  const matches = useDiscoverySearch(api, link, libraryQuery, issue => {
    clearResults()
    setConnection(issue)
    if (fromSearch.current) setVisible(false)
  })
  const [visible, setVisible] = useState(false)
  const [section, setSection] = useState<Section>('trending')
  const [items, setItems] = useState<PickItem[]>([])
  const [shelves, setShelves] = useState<DiscoverShelf[]>()
  const [browsing, setBrowsing] = useState(false)
  const [filters, setFilters] = useState<DiscoverFilters>()
  const [locked, setLocked] = useState<FilterChoice>()
  const [genres, setGenres] = useState<Partial<Record<BrowseKind, FilterChoice[]>>>({})
  const [providers, setProviders] = useState<Partial<Record<BrowseKind, FilterChoice[]>>>({})
  const [retryChoices, setRetryChoices] = useState(0)
  const [query, setQuery] = useState('')
  const [detail, setDetail] = useState<PickItem>()
  const [related, setRelated] = useState<RelatedRow[]>([])
  const [relatedFocus, setRelatedFocus] = useState<string>()
  const parents = useRef<(ParentTitle | Filmography)[]>([])
  const [credits, setCredits] = useState<Filmography>()
  const feedChanged = useRef(false)
  const [selected, setSelected] = useState<string>()
  const [chosen, setChosen] = useState<number[]>([])
  const [confirm, setConfirm] = useState(false)
  const [local, setLocal] = useState<Card>()
  const [submitted, setSubmitted] = useState(false)
  const [cancelling, setCancelling] = useState<Cancellation>()
  const [cancelled, setCancelled] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [next, setNext] = useState<number>()
  const request = useRef<AbortController | undefined>(undefined)
  const writing = useRef(false)
  const [plan, setPlan] = useState<RequestPlan>()
  const [optionsLoading, setOptionsLoading] = useState(false)
  const [optionsError, setOptionsError] = useState('')
  const optionsRequest = useRef<AbortController | undefined>(undefined)
  const is4k = !!plan?.is4k
  const displayed = detail && editionItem(detail, is4k)
  const cancellations = !optionsLoading && link && detail && !busy && !message && !submitted && !confirm && !cancelled
    ? cancellationOptions(link, detail) : []
  const canRequest = !!link && !!detail && !submitted && !cancelled && !cancelling && !optionsLoading && allowed(link, detail, is4k) && !(local && !is4k && detail.kind === 'movie')

  const selectable = canRequest && !busy && !confirm && !message && displayed?.kind === 'tv'
    ? displayed.seasons.filter(season => !season.disabled).map(season => season.number) : []
  const bulk = selectable.length > 1 && selectable.length <= maxRequestSeasons
  const allSelected = bulk && selectable.length === chosen.length

  function cancel() {
    request.current?.abort()
    request.current = undefined
    setBusy(false)
  }
  async function run(action: (signal: AbortSignal) => Promise<void>, write = false) {
    if (!api || writing.current) return
    cancel()
    const controller = new AbortController()
    request.current = controller
    writing.current = write
    setMessage('')
    setBusy(true)
    try {
      await action(controller.signal)
    } catch (error) {
      if (controller.signal.aborted) return
      if (error instanceof DiscoverError && error.issue) {
        clearResults()
        setConnection(error.issue)
      }
      setMessage(error instanceof DiscoverError ? error.message : 'Cannot reach Seerr. Try again later.')
    } finally {
      if (request.current === controller) {
        // Keep the read signal until the next action so optional shelves can finish or be cancelled.
        if (write) request.current = undefined
        writing.current = false
        setBusy(false)
      }
    }
  }

  function resetOptions() {
    optionsRequest.current?.abort()
    optionsRequest.current = undefined
    setOptionsLoading(false)
    setOptionsError('')
    setPlan(undefined)
  }

  async function loadOptions() {
    if (!api || !link || !detail || busy || optionsRequest.current || writing.current || confirm || cancelling) return
    const controller = new AbortController()
    optionsRequest.current = controller
    setOptionsLoading(true)
    setOptionsError('')
    try {
      const result = await api.requestOptions(link, detail.kind, controller.signal)
      if (!controller.signal.aborted) setPlan(result)
    } catch (error) {
      if (controller.signal.aborted) return
      if (error instanceof DiscoverError && error.issue) {
        cancel()
        clearResults()
        setConnection(error.issue)
        setMessage(error.message)
      } else setOptionsError('Could not load request options. Try again.')
    } finally {
      if (optionsRequest.current === controller) {
        optionsRequest.current = undefined
        setOptionsLoading(false)
      }
    }
  }

  function clearTrail() {
    resetOptions()
    parents.current = []
    setCredits(undefined)
    feedChanged.current = false
    setRelated([])
    setRelatedFocus(undefined)
  }

  function resetFilters() {
    setFilters(undefined)
    setLocked(undefined)
  }

  function clearResults() {
    resetFilters()
    setGenres({})
    setProviders({})
    clearTrail()
    setShelves(undefined)
    setBrowsing(false)
    setSelected(undefined)
    setItems([])
    setDetail(undefined)
    setLocal(undefined)
    setChosen([])
    setNext(undefined)
    setConfirm(false)
    setSubmitted(false)
    setCancelling(undefined)
    setCancelled(false)
  }

  function checkConnection() {
    if (!api || writing.current) return
    clearResults()
    setQuery('')
    setConnection('checking')
    void run(async signal => {
      const user = await api.link(signal)
      if (!signal.aborted) setConnection(user)
    })
  }

  useEffect(() => {
    fromSearch.current = false
    setVisible(false)
    setSection('trending')
    writing.current = false
    if (api) checkConnection()
    else {
      clearResults()
      setConnection('checking')
      setQuery('')
      setMessage('')
      setBusy(false)
    }
    return () => {
      optionsRequest.current?.abort()
      request.current?.abort()
      request.current = undefined
    }
  }, [api])

  const canFilter = visible && shelves && link?.discoverFilters
  const wall = canFilter && !browsing && !detail && !credits && (section === 'movies' || section === 'tv') ? section : undefined
  useEffect(() => {
    if (!api || !canFilter || detail || credits) return
    const controller = new AbortController()
    const { signal } = controller
    async function lookup(kind: BrowseKind, group: 'genres' | 'providers') {
      if (!api) return
      let results: FilterChoice[]
      try {
        results = await api.discoverChoices(kind, group, signal)
      } catch (error) {
        if (signal.aborted) return
        if (error instanceof DiscoverError && error.issue) {
          controller.abort()
          cancel()
          clearResults()
          setConnection(error.issue)
          setMessage(error.message)
          return
        }
        // A missing option list leaves the other filters usable.
        results = []
      }
      if (signal.aborted) return
      if (group === 'genres') setGenres(previous => ({ ...previous, [kind]: results }))
      else setProviders(previous => ({ ...previous, [kind]: results }))
    }
    if (wall) {
      if (!genres[wall]?.length) void lookup(wall, 'genres')
      if (!providers[wall]?.length) void lookup(wall, 'providers')
    } else if (browsing) {
      if (!genres.movies?.length) void lookup('movies', 'genres')
      if (!genres.tv?.length) void lookup('tv', 'genres')
    }
    return () => controller.abort()
  }, [api, canFilter, browsing, wall, retryChoices, !!detail, !!credits])

  function feed(target: Section, term = '', page = 1, reconnect = false, applied?: DiscoverFilters) {
    if (!api || writing.current) return
    if (page === 1) {
      setSelected(undefined)
      setNext(undefined)
      setItems([])
    }
    if (target === 'search' && !term.trim()) return
    void run(async signal => {
      if (!link || reconnect || (target === 'requests' && page === 1)) {
        const user = await api.link(signal)
        if (signal.aborted) return
        if (link && user.id !== link.id) {
          clearResults()
          applied = undefined
        } else if (!user.discoverFilters) {
          resetFilters()
          applied = undefined
        }
        setConnection(user)
      }
      const result = await api.feed(target, term.trim(), page, signal, applied)
      if (signal.aborted) return
      if (page === 1 && applied) setSelected(result.items[0]?.key)
      setItems(previous => {
        const base = page === 1 ? [] : previous
        const keys = new Set(base.map(item => item.key))
        return [...base, ...result.items.filter(item => !keys.has(item.key))]
      })
      setNext(result.more ? page + 1 : undefined)
    })
  }
  useEffect(() => {
    if (!visible || section !== 'search' || !query.trim()) return
    const timer = setTimeout(() => feed('search', query), 350)
    return () => clearTimeout(timer)
  }, [visible, section, query])

  function browse(cached: DiscoverShelf[] = [], retry?: DiscoverShelf) {
    if (!api || !link || writing.current) return
    fromSearch.current = false
    setVisible(true)
    resetFilters()
    setBrowsing(true)
    setSection('trending')
    setQuery('')
    setSelected(undefined)
    setItems([])
    setNext(undefined)
    setShelves(cached)
    void run(async signal => {
      let activeLink = link
      if (!cached.length && (!activeLink.upcoming || !activeLink.discoverFilters)) {
        const fresh = await api.link(signal)
        if (signal.aborted) return
        activeLink = fresh
        setConnection(fresh)
      }
      await loadDiscoverShelves(api.feed, activeLink, signal, cached.filter(row => row !== retry), rows => {
        setShelves(rows)
        if (rows.some(row => row.items.length)) setBusy(false)
      })
    })
  }

  function navigate(target: Section, focusFirst = false, genre?: FilterChoice) {
    if (writing.current) return
    cancel()
    setBrowsing(false)
    setDetail(undefined)
    setConfirm(false)
    setQuery('')
    setMessage('')
    setSection(target)
    const initial = genre && defaultFilters(genre)
    setLocked(genre)
    setFilters(initial)
    const cached = !genre && shelves?.find(row => row.id === target && !row.failed && row.items.length)
    if (cached) {
      setSelected(focusFirst ? cached.items[0].key : undefined)
      setItems(cached.items)
      setNext(cached.more ? 2 : undefined)
    } else feed(target, '', 1, false, initial)
  }

  const people = link?.personCredits && !message && !cancelled && !submitted && parents.current.length < maxParents
    ? detail?.people ?? [] : []

  function filmography(person: CreditSubject) {
    if (!api || !link?.personCredits || writing.current) return
    resetOptions()
    const page = { person, limit: creditPage, titles: [] }
    setCredits(page)
    setDetail(undefined)
    setLocal(undefined)
    setChosen([])
    setRelated([])
    setRelatedFocus(undefined)
    void run(async signal => {
      const titles = await api.filmography(person, signal)
      if (!signal.aborted) setCredits({ ...page, titles })
    })
  }

  function open(item: PickItem) {
    if (!client || !api || writing.current) return
    if (credits) {
      if (!credits.titles.includes(item)) return
      parents.current.push({ ...credits, focus: item.key })
      setCredits(undefined)
    } else if (!parents.current.length && !detail) setSelected(item.key)
    resetOptions()
    setRelated([])
    setRelatedFocus(undefined)
    setDetail(api.cachedDetail(item) ?? item)
    setLocal(undefined)
    setSubmitted(false)
    setCancelling(undefined)
    setCancelled(false)
    setChosen([])
    setConfirm(false)
    void run(async signal => {
      const full = await api.detail(item, signal)
      if (signal.aborted) return
      const id = await api.local(full, signal).catch(() => undefined)
      const match = id && !signal.aborted ? await client.library.detail(id, signal).catch(() => undefined) : undefined
      if (signal.aborted) return
      setLocal(match)
      setDetail(full)
      // ponytail: keep at most eight parent screens on TVs; deeper browsing would need eviction.
      if (!link?.relatedTitles || parents.current.length >= maxParents) return
      void api.related(full, signal).then(rows => {
        if (signal.aborted) return
        const ancestors = new Set(parents.current.flatMap(parent => 'detail' in parent ? [parent.detail.key] : []))
        setRelated(rows.map(row => ({ ...row, items: row.items.filter(title => !ancestors.has(title.key)) }))
          .filter(row => row.items.length))
      }).catch(error => {
        if (signal.aborted || !(error instanceof DiscoverError) || !error.issue) return
        clearResults()
        setConnection(error.issue)
        if (fromSearch.current) setVisible(false)
        else setMessage(error.message)
      })
    })
  }

  function requestChanged(key: string, status: string) {
    feedChanged.current = true
    if (fromSearch.current) {
      matches.requested(key, status)
      linkedCredits?.requested(key, status)
    }
    const update = (item: PickItem) => item.key === key ? { ...item, status } : item
    setShelves(previous => previous?.map(row => ({ ...row, items: row.items.map(update) })))
    for (const parent of parents.current) {
      if ('person' in parent) parent.titles = parent.titles.map(update)
      else {
        if (parent.detail.key === key) parent.stale = true
        parent.related = parent.related.map(row => ({ ...row, items: row.items.map(update) }))
      }
    }
  }

  function back() {
    if (writing.current) return
    if (cancelling) return setCancelling(undefined)
    if (confirm) return setConfirm(false)
    cancel()
    setMessage('')
    resetOptions()
    const parent = parents.current.pop()
    if (parent) {
      if ('person' in parent) {
        setCredits(parent)
        setDetail(undefined)
        setLocal(undefined)
        setChosen([])
        setRelated([])
        setRelatedFocus(undefined)
        setSubmitted(false)
        setCancelled(false)
        return
      }
      setCredits(undefined)
      setDetail(parent.detail)
      setLocal(parent.local)
      setPlan(parent.stale ? undefined : parent.plan)
      setChosen(parent.stale ? [] : parent.chosen)
      if (parent.stale && api) {
        // Opening the same title via its cast can change its request permissions or status.
        setRelated([])
        void run(async signal => {
          const fresh = await api.detail(parent.detail, signal)
          if (signal.aborted) return
          setDetail(fresh)
          setRelated(parent.related)
        })
      } else setRelated(parent.related)
      setRelatedFocus(parent.focus)
      setSubmitted(false)
      setCancelled(false)
      return
    }
    if (fromSearch.current) {
      fromSearch.current = false
      clearResults()
      setVisible(false)
      return
    }
    if (detail) {
      setDetail(undefined)
      if (browsing) browse(shelves)
      else if (feedChanged.current) feed(section, query, 1, false, filters)
      clearTrail()
      setCancelled(false)
    } else if (shelves && !browsing) browse(shelves)
    else {
      setShelves(undefined)
      setBrowsing(false)
      setVisible(false)
    }
  }

  return {
    issueLink: link,
    genres: canFilter ? genres : undefined,
    openGenre(kind: BrowseKind, choice: FilterChoice) {
      if (canFilter && browsing && genres[kind]?.includes(choice)) navigate(kind, true, choice)
    },
    openDetailGenre(kind: BrowseKind, choice: FilterChoice) {
      if (!link?.discoverFilters || writing.current) return
      clearTrail()
      navigate(kind, true, choice)
    },
    wall: wall ? {
      kind: wall, locked, filters: filters ?? defaultFilters(), genres: genres[wall], providers: providers[wall],
      retryChoices: () => setRetryChoices(n => n + 1),
      apply(nextFilters: DiscoverFilters) {
        if (writing.current || (locked && !nextFilters.genre.includes(locked.id))) return
        setFilters(nextFilters)
        feed(wall, '', 1, false, nextFilters)
      }
    } : undefined,
    shelves: browsing && link ? shelves : undefined,
    showBrowse() { browse() },
    resumeBrowse() { browse(shelves) },
    expandShelf(row: DiscoverShelf) {
      if (!browsing || !shelves?.includes(row)) return
      if (row.failed) browse(shelves, row)
      else navigate(row.id, true)
    },
    connection: {
      ...connectionStatus(connection),
      features: link
        ? (link.upcoming && link.discoverFilters ? 'Full (Genres, Upcoming & Filters)' : 'Basic — update Siarr Manager to 0.5.2+ for Genres, Upcoming & Filters')
        : undefined,
      checking: connection === 'checking',
      check: checkConnection
    },
    visible, linked: !!link, busy, message, section, query, detail: displayed, chosen,
    requestSummary: requestSummary(plan),
    options: link && detail && !message && !submitted && !cancelled && detail.status !== 'Blocked' && supportsOptions(link, detail.kind) ? {
      loading: optionsLoading, error: optionsError, ready: !!plan, load: loadOptions,
      groups: plan ? optionGroups(plan) : [],
      choose(group: OptionGroup, id: number) {
        if (!plan || busy || writing.current || confirm || cancelling) return
        const choice = changeOption(plan, group, id)
        if (choice.is4k !== plan.is4k) setChosen([])
        setPlan(choice)
      }
    } : undefined,
    person: credits?.person, people,
    items: credits ? credits.titles.slice(0, credits.limit) : items,
    selected: credits ? credits.focus : selected,
    openPerson(person: DiscoverPerson) {
      if (!detail || busy || writing.current || confirm || cancelling || !people.includes(person)) return
      parents.current.push({ detail, local, plan, chosen, related, focus: 'people:' + person.key })
      filmography(person)
    },
    sections: link?.upcoming ? sections : sections.filter(tab => !tab.id.endsWith('/upcoming')),
    more: credits ? credits.limit < credits.titles.length : !!next, canRequest: canRequest && !busy && !message, confirm, submitted, local,
    matches,
    linkedTitles: linkedCredits?.titles,
    showLinkedTitles(start: number) {
      if (!linkedCredits || writing.current) return
      const { person, titles } = linkedCredits
      fromSearch.current = true
      clearResults()
      setQuery('')
      setMessage('')
      setSection('trending')
      setVisible(true)
      setSelected(titles[start - 1]?.key)
      setCredits({ person, titles, limit: Math.max(creditPage, start + 1), focus: titles[start]?.key })
    },
    openSearch(item: PickItem) {
      if (!api || !link || writing.current) return
      fromSearch.current = true
      clearResults()
      setQuery('')
      setSection('trending')
      setVisible(true)
      open(item)
    },
    show() {
      if (!api) return
      fromSearch.current = false
      setVisible(true)
      navigate('trending')
    },
    close() {
      if (writing.current) return false
      cancel()
      fromSearch.current = false
      clearResults()
      setVisible(false)
      return true
    },
    open, back, navigate,
    related: cancelled || submitted || message ? [] : related, relatedFocus,
    openRelated(id: RelatedRow['id'], item: PickItem) {
      if (!detail || busy || writing.current || confirm || cancelling || submitted || cancelled || message ||
          !related.some(row => row.id === id && row.items.includes(item))) return
      parents.current.push({ detail, local, plan, chosen, related, focus: id + ':' + item.key })
      open(item)
    },
    openLocal() {
      if (!local || busy) return
      cancel()
      clearTrail()
      setDetail(undefined)
      setVisible(false)
      openLibrary(local, fromSearch.current ? selected : undefined)
      fromSearch.current = false
    },
    search(value: string) {
      cancel()
      setItems([])
      setMessage('')
      setNext(undefined)
      setQuery(value)
    },
    loadMore() {
      if (busy) return
      if (credits) setCredits({ ...credits, limit: credits.limit + creditPage })
      else if (next) feed(section, query, next, false, filters)
    },
    cancellations, cancelling, cancelled,
    reviewCancellation(id: number) {
      if (!writing.current && !cancelling) setCancelling(cancellations.find(request => request.id === id))
    },
    cancelRequest() {
      if (!api || !link || !detail || busy || !cancelling || !cancellations.includes(cancelling)) return
      void run(async signal => {
        try {
          await api.cancelRequest(link, detail, cancelling.id, signal)
          if (signal.aborted) return
          requestChanged(detail.key, '')
          resetOptions()
          setCancelled(true)
          setChosen([])
          setDetail({ ...detail, status: '', seasons: [], pendingRequests: [] })
        } finally {
          if (!signal.aborted) setCancelling(undefined)
        }
      }, true)
    },
    bulkLabel: bulk ? (allSelected ? 'Clear selection' : 'Select all available seasons') : undefined,
    toggleAll() {
      if (bulk) setChosen(allSelected ? [] : selectable)
    },
    toggleSeason(number: number) {
      if (!selectable.includes(number) || (chosen.length >= maxRequestSeasons && !chosen.includes(number))) return
      setChosen(current => current.includes(number) ? current.filter(n => n !== number) : [...current, number])
    },
    review() {
      if (canRequest && !busy && !message && (detail?.kind === 'movie' || chosen.length)) setConfirm(true)
    },
    submit() {
      if (!api || !link || !detail || !confirm || !canRequest || busy) return
      setConfirm(false)
      void run(async signal => {
        await api.submit(link, detail, chosen, signal, plan)
        if (!signal.aborted) {
          requestChanged(detail.key, is4k ? detail.status || '4K requested' : 'Requested')
          setSubmitted(true)
        }
      }, true)
    },
    retry() {
      if (credits) filmography(credits.person)
      else if (detail) open(detail)
      else if (browsing && link) browse()
      else feed(section, query, 1, true, filters)
    }
  }
}

export type DiscoverState = ReturnType<typeof useDiscover>
