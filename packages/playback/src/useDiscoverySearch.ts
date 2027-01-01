import { useEffect, useMemo, useRef, useState } from 'react'
import type { Client } from './index.ts'
import { DiscoverError, type ConnectionIssue, type Link, type PickItem } from './seerr.ts'

// Keep this request separate from Discover details and Jellyfin pagination.
export function useDiscoverySearch(api: Client['seerr'] | undefined, user: Link | undefined,
  query: string, disconnect: (issue: ConnectionIssue) => void) {
  const term = query.trim()
  const scope = useMemo(() => api && user && term ? { api, user, term } : undefined, [api, user, term])
  const [page, setPage] = useState<{ scope: typeof scope; items: PickItem[]; next?: number; error?: string }>()
  const [loading, setLoading] = useState(false)
  const active = useRef<AbortController | undefined>(undefined)
  const result = scope && page?.scope === scope ? page : undefined

  async function fetchPage(number: number) {
    if (!scope || active.current) return
    const controller = new AbortController()
    active.current = controller
    setLoading(true)
    try {
      const response = await scope.api.feed('search', scope.term, number, controller.signal)
      if (controller.signal.aborted) return
      setPage(previous => {
        const entries = previous?.scope === scope ? previous.items : []
        const unique = new Map(entries.map(item => [item.key, item]))
        for (const item of response.items) if (!unique.has(item.key)) unique.set(item.key, item)
        return { scope, items: [...unique.values()], next: response.more ? number + 1 : undefined }
      })
    } catch (error) {
      if (controller.signal.aborted) return
      if (error instanceof DiscoverError && error.issue) return disconnect(error.issue)
      setPage(previous => ({
        scope, items: previous?.scope === scope ? previous.items : [], next: number,
        error: 'Discover results could not be loaded.'
      }))
    } finally {
      if (active.current === controller) {
        active.current = undefined
        setLoading(false)
      }
    }
  }

  useEffect(() => {
    setPage(undefined)
    setLoading(!!scope)
    if (!scope) return
    const timer = setTimeout(() => void fetchPage(1), 350)
    return () => {
      clearTimeout(timer)
      active.current?.abort()
      active.current = undefined
    }
  }, [scope])

  return {
    items: result?.items, loading: !!scope && (!result || loading),
    more: !!result?.next && !result.error, error: result?.error ?? '',
    loadMore() { if (result?.next) void fetchPage(result.next) },
    requested(key: string, status = 'Requested') {
      setPage(previous => previous && { ...previous, items: previous.items.map(item =>
        item.key === key ? { ...item, status } : item) })
    }
  }
}
