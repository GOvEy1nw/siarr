import { useEffect, useMemo, useState } from 'react'
import type { Client } from './index.ts'
import { castGroups, type Card } from './library.ts'

type Library = Client['library']
type Metadata = Partial<Pick<Card, 'credits' | 'sources' | 'versionCount' | 'remoteTrailers' | 'hasTrailer' | 'overview' | 'genres'>>

function useMetadata(api: Library | undefined, cache: Map<string, Metadata>, type: 'Series' | 'Episode' | 'Movie' | 'Video', id?: string, delay = 0) {
  const [response, setResponse] = useState<{ cache: typeof cache; id: string; data: Metadata }>()
  const current = id && response?.id === id && response.cache === cache ? response.data : undefined
  useEffect(() => {
    if (!api || !id || cache.has(id)) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        // One detail lookup supplies guest credits, trailers and track menus.
        const { credits, sources, versionCount, remoteTrailers, hasTrailer, overview, genres } = await api.detail(id, controller.signal, type)
        if (controller.signal.aborted) return
        const data = { credits, sources, versionCount, remoteTrailers, hasTrailer, overview, genres }
        if (cache.size >= 25) cache.delete(cache.keys().next().value!)
        cache.set(id, data)
        setResponse({ cache, id, data })
      } catch {
        if (!controller.signal.aborted) setResponse({ cache, id, data: {} })
      }
    }, delay)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [api, cache, type, id, delay])
  return (id && api ? cache.get(id) ?? current : undefined) ?? ({} as Metadata)
}

export function useSeriesPeople(api: Library | undefined, detail: Card | undefined, focusedEpisode: Card | undefined, version: number,
  heldId?: string, heldType: 'Movie' | 'Episode' | 'Video' = 'Episode') {
  const cache = useMemo(() => new Map<string, Metadata>(), [api, version])
  const standalone = detail?.type === 'Episode'
  const parent = standalone || detail?.type === 'Season' ? detail.seriesId : undefined
  const series = useMetadata(api, cache, 'Series', parent)
  const episode = useMetadata(api, cache, 'Episode', standalone ? undefined : focusedEpisode?.id, 250)
  const matchCurrent = heldId === focusedEpisode?.id || heldId === detail?.id
  const held = useMetadata(api, cache, heldType, matchCurrent ? undefined : heldId)
  const regulars = detail?.type === 'Series' ? detail.credits : series?.credits?.length ? series.credits :
    detail?.type === 'Season' ? detail.credits : undefined
  return {
    people: castGroups(regulars ?? [], (standalone ? detail.credits : episode?.credits) ?? [], focusedEpisode?.episode),
    peopleLoading: !series || !episode,
    episode, held: heldId === focusedEpisode?.id ? episode : heldId === detail?.id ? detail : held
  }
}
