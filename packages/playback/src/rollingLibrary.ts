import type { Api } from '@jellyfin/sdk'
import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto'
import { getImageApi, getLibraryApi, getShowApi } from '@jellyfin/sdk/lib/utils/api/index.js'
import { nextUpParams, videoArt, type NextUpSettings, type Shelf } from './library.ts'

const pageSize = 150

export function artworkWindow(now: Date) {
  const from = new Date(now)
  from.setUTCFullYear(now.getUTCFullYear() - 1)
  if (from.getUTCMonth() !== now.getUTCMonth()) from.setUTCDate(0)
  return from
}

// Episode and season rows contribute only the parent series. Never promote their own stills.
export function keyArtwork(item: BaseItemDto) {
  const parent = item.Type === 'Episode' || item.Type === 'Season'
  if (!parent && item.Type !== 'Movie' && item.Type !== 'Series') return
  const id = parent ? item.SeriesId : item.Id
  if (!id) return
  return { id, poster: parent ? item.SeriesPrimaryImageTag : item.ImageTags?.Primary,
    thumb: parent ? item.SeriesThumbImageTag : item.ImageTags?.Thumb }
}

// A hub refresh can change eligibility between scans. Keep the exact URLs the UI already uses.
export function rollingHubArtwork(rows: Shelf[], now = new Date()) {
  const from = artworkWindow(now).getTime()
  const urls = new Set<string>()
  for (const row of rows) for (const item of row.items) {
    if (!item.favorite && !item.continuation && !(item.resume > 0 && !item.played) &&
      !(item.artworkDate && item.artworkDate >= from && item.artworkDate <= now.getTime())) continue
    const id = item.type === 'Episode' ? item.seriesId
      : item.type === 'Movie' || item.type === 'Series' ? item.id : undefined
    if (!id) continue
    for (const url of [item.poster, item.wide]) {
      const match = url?.match(/\/Items\/([\w-]+)\/Images\/(?:Primary|Thumb)\?[^#]*$/i)
      if (url && match?.[1] === id && /[?&]tag=[^&]+/i.test(url)) urls.add(url)
    }
  }
  return [...urls]
}

export function rollingLibrary(api: Api, userId: string) {
  const library = getLibraryApi(api)
  const images = getImageApi(api)
  const shows = getShowApi(api)
  return async function* eligible(signal: AbortSignal, preferences: NextUpSettings, now = new Date()) {
    const from = artworkWindow(now)
    const next = nextUpParams(preferences, now.getTime())
    const options = { signal, timeout: 12000 }
    const seen = new Set<string>()
    const missing = new Set<string>()
    function urls(items: BaseItemDto[]) {
      const fresh: string[] = []
      for (const item of items) {
        const key = keyArtwork(item)
        if (!key || seen.has(key.id)) continue
        if ((item.Type === 'Episode' || item.Type === 'Season') && (!key.poster || !key.thumb)) {
          missing.add(key.id)
          continue
        }
        seen.add(key.id)
        missing.delete(key.id)
        if (key.poster) fresh.push(images.getItemImageUrlById(key.id, 'Primary', { tag: key.poster, ...videoArt.poster }))
        if (key.thumb) fresh.push(images.getItemImageUrlById(key.id, 'Thumb', { tag: key.thumb, ...videoArt.still }))
      }
      return fresh
    }
    for (const source of ['resume', 'next', 'favourites', 'added', 'released'] as const) {
      let first: string | undefined
      for (let startIndex = 0; !signal.aborted;) {
        const args = {
          userId, startIndex, limit: pageSize, imageTypeLimit: 1,
          enableImageTypes: ['Primary', 'Thumb'] as ('Primary' | 'Thumb')[],
          enableUserData: false, enableTotalRecordCount: false
        }
        const result = source === 'resume'
          ? await library.getResumeItems({ ...args, mediaTypes: ['Video'] }, options)
          : source === 'next' ? await shows.getNextUp({ ...args, ...next }, options)
          : await library.getItems({ ...args, recursive: true, isMissing: false,
              includeItemTypes: source === 'favourites' ? ['Movie', 'Series', 'Episode'] : ['Movie', 'Series'],
              fields: ['DateCreated'],
              isFavorite: source === 'favourites' ? true : undefined,
              minPremiereDate: source === 'released' ? from.toISOString() : undefined,
              maxPremiereDate: source === 'released' ? now.toISOString() : undefined,
              sortBy: [source === 'released' ? 'PremiereDate' : 'DateCreated', 'SortName'], sortOrder: ['Descending']
            }, options)
        if (signal.aborted) return
        const items = result.data.Items ?? []
        if (!items.length) break
        if (first && first === items[0].Id) throw new Error('Server ignored artwork paging')
        first = items[0].Id
        const recent = items.filter(item => {
          if (source !== 'added' && source !== 'released') return true
          const time = Date.parse((source === 'added' ? item.DateCreated : item.PremiereDate) ?? '')
          return time >= from.getTime() && time <= now.getTime()
        })
        yield urls(recent)
        startIndex += items.length
        if (source === 'added' && items.some(item => Date.parse(item.DateCreated ?? '') < from.getTime())) break
        if (result.data.TotalRecordCount ? startIndex >= result.data.TotalRecordCount : items.length < pageSize) break
      }
      // Some servers omit SeriesThumbImageTag on episode DTOs.
      for (const ids = [...missing]; ids.length && !signal.aborted;) {
        const batch = ids.splice(0, 60)
        const response = await library.getItems({ userId, ids: batch, includeItemTypes: ['Series'], enableUserData: false }, options)
        if (signal.aborted) return
        yield urls(response.data.Items ?? [])
        for (const id of batch) missing.delete(id)
      }
    }
  }
}
