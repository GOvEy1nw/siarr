import { useEffect, useMemo, useRef, useState } from 'react'
import type { Client } from './index.ts'
import type { Card, Credit } from './library.ts'

type Library = Client['library']
type Profile = Awaited<ReturnType<Library['person']>>
type Scope = { api: Library; id: string; credit: Credit }
type Kind = 'Movie' | 'Series' | 'Episode'
type Page = { scope: Scope; items: Card[]; next?: number; error?: string; loading: boolean }

function useFilmography(scope: Scope | undefined, kind: Kind, label: string) {
  // The credit stays on the movie stack while a title is open. Retain page depth, not cards.
  const lengths = useRef(new WeakMap<Credit, number>())
  const active = useRef<AbortController | undefined>(undefined)
  const [page, setPage] = useState<Page>()
  const current = page?.scope === scope ? page : undefined

  async function load(start = 0) {
    if (!scope || active.current) return
    const controller = new AbortController()
    active.current = controller
    const items = start && current ? current.items : []
    setPage({ scope, items, loading: true, next: current ? start : undefined })
    try {
      const result = await scope.api.filmography(scope.id, kind, start, controller.signal,
        start ? 0 : lengths.current.get(scope.credit))
      if (controller.signal.aborted) return
      const combined = new Map(items.map(item => [item.id, item]))
      for (const item of result.items) combined.set(item.id, item)
      lengths.current.set(scope.credit, result.consumed)
      setPage({ scope, items: [...combined.values()], next: result.next, loading: false })
    } catch {
      if (!controller.signal.aborted) setPage({ scope, items, next: start, error: 'Could not load ' + label.toLowerCase() + '.', loading: false })
    } finally {
      if (active.current === controller) active.current = undefined
    }
  }

  useEffect(() => {
    if (scope) void load()
    else setPage(undefined)
    return () => {
      active.current?.abort()
      active.current = undefined
    }
  }, [scope])

  return { id: 'person-' + kind, label, items: current?.items ?? [], loading: current?.loading ?? true,
    more: current?.next !== undefined && !current.error, error: current?.error ?? '',
    loadMore() { if (current?.next !== undefined) void load(current.next) } }
}

export function usePerson(api: Library | undefined, credit: Credit | undefined, version: number, revision: number) {
  const scope = useMemo(() => api && credit?.id ? { api, credit, id: credit.id } : undefined,
    [api, credit, version, revision])
  const rows = [useFilmography(scope, 'Movie', 'Movies'), useFilmography(scope, 'Series', 'Series'),
    useFilmography(scope, 'Episode', 'Episodes')]
  const [header, setHeader] = useState<{ scope: Scope; profile?: Profile; error?: string; saving?: boolean }>()
  const request = useRef<AbortController | undefined>(undefined)

  useEffect(() => {
    if (!scope) { setHeader(undefined); return }
    const controller = new AbortController()
    request.current = controller
    void scope.api.person(scope.id, controller.signal).then(profile => {
      if (!controller.signal.aborted) setHeader({ scope, profile })
    }).catch(() => {
      if (!controller.signal.aborted) setHeader({ scope, error: 'Person details unavailable.' })
    })
    return () => controller.abort()
  }, [scope])

  if (!scope) return
  const current = header?.scope === scope ? header : undefined
  const profile = current?.profile
  return {
    id: scope.id, tmdb: profile?.tmdb, name: profile?.person.itemName?.trim() || scope.credit.name, portrait: profile?.person.poster,
    biography: profile?.person.overview, facts: profile?.facts ?? [], favorite: profile?.favorite, rows,
    loading: !current, error: current?.error ?? '', saving: !!current?.saving,
    async toggleFavorite() {
      const signal = request.current?.signal
      if (!signal || signal.aborted || current?.saving || profile?.favorite === undefined) return
      setHeader({ scope, profile, saving: true })
      try {
        await scope.api.change(profile.person, 'favorite', signal)
        const favorite = !profile.favorite
        if (!signal.aborted) setHeader({ scope, profile: { ...profile, favorite, person: { ...profile.person, favorite } } })
      } catch {
        if (!signal.aborted) setHeader({ scope, profile, error: 'Could not update this favourite.' })
      }
    }
  }
}
