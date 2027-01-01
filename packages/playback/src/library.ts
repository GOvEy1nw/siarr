import type { UserOptions } from './authentication.ts'
import type { Api } from '@jellyfin/sdk'
import { randomWall, wallFilters, type WallChoices, type WallFacet, type WallOptions, type WallShuffle } from './wall.ts'
import { movieTrailers, type RemoteTrailer } from './trailers.ts'
import { providerKey, tmdbId, type PickItem } from './seerr.ts'
import { dismissalsFor } from './dismissals.ts'
import { timelineFor } from './timeline.ts'
import { layoutReader, libraryHub, rowItems, rowLimit, type Layout, type LayoutStore, type ManagedRow } from './layout.ts'
import { getFilterApi, getStudioApi, getGenreApi, getImageApi, getLibraryApi, getShowApi, getUserDataApi, getUserViewApi } from '@jellyfin/sdk/lib/utils/api/index.js'
import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto'
import { defaultPlayerSettings, durationLabel, type PlayerSettings, type OneClickMode } from './controls.ts'
import type { Platform, Title } from './index.ts'
import { movieSources, type LocalAudio, type MovieSource } from './movieOptions.ts'

export type Credit = { kind: 'Genre' | 'Director' | 'Cast' | 'Studio'; name: string; id?: string; role?: string; portrait?: string }
export type SearchType = 'Movie' | 'Series' | 'Episode'
export type Card = Title & {
  discovery?: PickItem; providerKey?: string
  continuation?: boolean; lastPlayed?: string
  artworkDate?: number; premiere?: string; seasonCount?: number; remaining?: string; episodeCode?: string; episodeHeading?: string; criticRating?: number
  sources?: MovieSource[]
  remoteTrailers?: RemoteTrailer[]
  credits?: Credit[]; genreCredits?: Credit[]; hasExtras?: boolean; hasTrailer?: boolean
  explore?: Explore
  type: string; overview: string; metadata: string; poster?: string; backdrop?: string
  itemName?: string; seasonNumber?: number; unplayed?: number
  title: string; sortName?: string; runtime?: string; episode?: string; genres: string[]; year?: number; rating?: number; certificate?: string
  posterHash?: string; thumbHash?: string; backdropHash?: string; wide?: string; seriesThumb?: string; logo?: string; tagline?: string; directors: string[]; cast: string[]; studios: string[]
  favorite: boolean; played: boolean; playable: boolean
}
// Local saved rows share paging and View more with Manager rows, but are never
// supplied by the Manager layout or restricted to the pinned navigation tabs.
export type LibraryRow = ManagedRow | (Omit<ManagedRow, 'kind'> & {
  kind: 'Saved'; parentId: string; searchTerm?: string
})

// A saved order can only rank the current account's accessible libraries.
// New libraries follow the ranked ones in Jellyfin order.
export function orderedLibraries(views: Tab[], order: readonly string[] = []): Tab[] {
  const remaining = new Map(views.map(view => [view.id, view]))
  const ordered: Tab[] = []
  for (const id of order) {
    const view = remaining.get(id)
    if (view) {
      ordered.push(view)
      remaining.delete(id)
    }
  }
  return [...ordered, ...remaining.values()]
}

export function visibleTab(tab: Tab, settings: Pick<PlayerSettings, 'libraryVisibility'>) {
  return !tab.id.startsWith('library:') || (settings.libraryVisibility[tab.id] ?? !/\bkids\b/i.test(tab.label))
}

export function savedLibraries(tabs: Tab[], limit: number, searchTerm = ''): LibraryRow[] {
  const seen = new Set<string>()
  return tabs.flatMap(tab => {
    if (!tab.id.startsWith('library:')) return []
    const parentId = tab.id.slice(8)
    if (!parentId || seen.has(parentId)) return []
    seen.add(parentId)
    return [{ id: 'saved:' + parentId, label: tab.label, kind: 'Saved', parentId,
      limit: rowItems(limit), recursive: true, wide: false, showViewMore: true, searchTerm: searchTerm.trim() || undefined }]
  })
}

export type Explore = { row: LibraryRow; genre?: string; label: string; picks?: Card[] }
export type Shelf = { wide?: boolean; id: string; label: string; items: Card[] }
export type SeasonGuide = { seasons: Card[]; season?: Card; nextUp?: Card; scopeId?: string }
export type Tab = { id: string; label: string }

// An unscoped RecentlyAdded uses Jellyfin's mixed DateLastContentAdded order for
// both Home and View more. Library hubs keep their own parent-scoped queries.
export const unmanagedHome: (ManagedRow | Tab)[] = [
  { id: 'resume', label: 'Continue watching', kind: 'NativeContinuation', limit: 25, defaultLimit: true, recursive: true, wide: false, showViewMore: true },
  { id: 'recent', label: 'Recently added', kind: 'RecentlyAdded', limit: 25, defaultLimit: true, recursive: true, wide: false, showViewMore: true },
  { id: 'saved', label: 'Saved' }
]

// These variants match Siarr Manager's scheduled artwork task.
const webp = { quality: 75, format: 'Webp' } as const
export const videoArt = {
  poster: { maxWidth: 280, maxHeight: 420, ...webp },
  still: { maxWidth: 747, maxHeight: 420, ...webp },
  backdrop: { maxWidth: 1344, maxHeight: 756, ...webp }
} as const

export const pageSize = 36
export const wallPageSize = 100
export type CollectionSort = 'PremiereDate' | 'SortName' | 'CommunityRating' | 'DateCreated'
export type CollectionOptions = {
  sort: CollectionSort
  descending: boolean
  played: 'any' | 'unwatched' | 'watched'
  grouped: boolean
}
export const defaultCollectionOptions: CollectionOptions = {
  sort: 'PremiereDate',
  descending: false,
  played: 'any',
  grouped: false
}
const fields: ('Overview' | 'MediaSourceCount' | 'Genres' | 'ChildCount' | 'DateCreated')[] = ['Overview', 'MediaSourceCount', 'Genres', 'ChildCount', 'DateCreated']
const videoTypes: ('Movie' | 'Series' | 'Video' | 'BoxSet')[] = ['Movie', 'Series', 'Video', 'BoxSet']

function releaseLabel(item: BaseItemDto) {
  // Keep the server calendar day, even when the local timezone crosses midnight.
  const date = item.PremiereDate?.match(/^(\d{4})-(\d{2})-(\d{2})/)
  const year = item.ProductionYear?.toString() || date?.[1]
  if (item.Type === 'Series' && year) {
    const end = item.EndDate?.match(/^\d{4}/)?.[0]
    return end && end !== year ? year + ' – ' + end : year
  }
  return item.Type === 'Movie' || !date ? year : [date[3], date[2], date[1]].join('-')
}

function peopleCredits(item: BaseItemDto): Credit[] {
  const result: Credit[] = []
  const ids = new Set<string>()
  for (const person of item.People ?? []) {
    const name = person.Name?.trim()
    if (!name) continue
    const id = person.Id?.trim() || undefined
    const key = id || 'name:' + name
    if (ids.has(key)) continue
    ids.add(key)
    const kind = person.Type === 'Director' ? 'Director' : 'Cast'
    const job = person.Type === 'GuestStar' ? 'Guest star' : person.Type === 'Actor' ? undefined : person.Type
    result.push({ kind, id, name, role: person.Role?.trim() || job || undefined })
  }
  return result
}

export function castGroups(series: Credit[], episode: Credit[], code?: string) {
  const rows: { label: string; credits: Credit[] }[] = []
  const regulars = series.slice(0, 8)
  const guests = episode.filter(person => !regulars.some(other =>
    person.id && other.id ? person.id === other.id : person.name === other.name)).slice(0, 8)
  if (regulars.length) rows.push({ label: 'Series cast & crew', credits: regulars })
  if (guests.length) rows.push({ label: (code || 'Episode') + ' cast & crew', credits: guests })
  return rows
}

function genreCredits(item: BaseItemDto): Credit[] {
  const credits: Credit[] = []
  for (const genre of [...(item.GenreItems ?? []), ...(item.Genres ?? []).map(Name => ({ Name, Id: undefined }))]) {
    const name = genre.Name?.trim()
    const id = genre.Id?.trim() || undefined
    if (!name || credits.length >= 8 || credits.some(c => id && c.id ? id === c.id : c.name === name)) continue
    credits.push({ kind: 'Genre', name, id })
  }
  return credits
}

function movieCredits(item: BaseItemDto): Credit[] {
  const credits = genreCredits(item)
  function add(kind: Credit['kind'], name?: string | null, id?: string | null) {
    const label = name?.trim()
    if (!label) return
    const group = credits.filter(c => kind === 'Cast' || kind === 'Director'
      ? c.kind === 'Cast' || c.kind === 'Director' : c.kind === kind)
    if (group.length >= 8 || group.some(c => id && c.id ? id === c.id : c.name === label)) return
    credits.push({ kind, name: label, id: id || undefined })
  }
  for (const person of item.People ?? []) if (person.Type === 'Director') add('Director', person.Name, person.Id)
  for (const person of item.People ?? []) if (person.Type === 'Actor') add('Cast', person.Name, person.Id)
  for (const studio of item.Studios ?? []) add('Studio', studio.Name, studio.Id)
  return credits
}

// A show already in progress should not also offer a different episode in Next up.
export function homeShelves(rows: Shelf[]): Shelf[] {
  const resume = rows.find(row => row.id === 'resume')?.items ?? []
  const next = rows.find(row => row.id === 'next')?.items ?? []
  const seen = new Set(resume.map(item => item.seriesId || item.id))
  const upcoming = next.filter(item => {
    const key = item.seriesId || item.id
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  const rest = rows.filter(row => row.id !== 'resume' && row.id !== 'next' && row.items.length)
  return resume.length || upcoming.length
    ? [{ id: 'resume', label: 'Continue watching', items: [...resume, ...upcoming] }, ...rest] : rest
}

export function canClearResume(item: Card) {
  return !!item.continuation && !item.played && item.resume > 0 &&
    (item.type === 'Movie' || item.type === 'Episode' || item.type === 'Video')
}

export function mergeSearch(local: Card[], remote: PickItem[]) {
  const seen = new Set(local.map(item => item.providerKey))
  const items = local.slice()
  for (const discovery of remote) {
    if (seen.has(discovery.key)) continue
    seen.add(discovery.key)
    const type = discovery.kind === 'movie' ? 'Movie' : 'Series'
    const year = Number(discovery.year) || undefined
    items.push({
      id: 'discover:' + discovery.key, discovery, type, year, name: discovery.title, title: discovery.title,
      overview: discovery.overview, poster: discovery.poster, backdrop: discovery.backdrop,
      genres: discovery.genres, directors: [], cast: [], studios: [], rating: discovery.rating,
      metadata: [type, year, 'Discover', discovery.status].filter(Boolean).join('  ·  '),
      favorite: false, played: false, playable: false, resume: 0, duration: 0, versionCount: 0
    })
  }
  return items
}

export function cardAction(item: Card, mode: OneClickMode) {
  if (mode === 'disabled' || item.explore || item.discovery) return 'info'
  if (mode === 'all' && item.type === 'Series') return 'unwatched'
  if (!item.playable || (item.type !== 'Movie' && item.type !== 'Episode')) return 'info'
  const movie = item.type === 'Movie'
  if ((movie && (mode === 'movies' || mode === 'moviesContinue' || mode === 'all')) ||
      (item.continuation && (mode === 'continue' || mode === 'moviesContinue' || mode === 'all'))) return 'resume'
  return mode === 'all' ? 'start' : 'info'
}

export type NextUpSettings = Pick<PlayerSettings, 'rewatchNextUp' | 'nextUpDays'> & { itemsPerRow?: number }

export function nextUpParams({ rewatchNextUp, nextUpDays }: NextUpSettings, now = Date.now()) {
  return {
    enableResumable: false, enableRewatching: rewatchNextUp,
    nextUpDateCutoff: nextUpDays > 0 ? new Date(now - nextUpDays * 86_400_000).toISOString() : undefined
  }
}

export function libraryFor(api: Api, userId: string, layoutStore?: LayoutStore, platform: Platform = 'web',
  options: Partial<UserOptions> & { localAudio?: () => Promise<LocalAudio>; directAudio?: () => string[]; libass?: boolean } = {}) {
  const { audioConversionDenied: restricted = false, localAudio, directAudio, libass } = options
  const seriesFacts = new Map<string, Pick<Card, 'genres' | 'certificate'>>()
  const libraryTypes = new Map<string, string>()
  const libraryKey = (id: string) => id.replace(/-/g, '').toLowerCase()
  const libraryType = (id: string) => libraryTypes.get(libraryKey(id))
  function hubTypes(parentId: string, genreScope = false): ('Movie' | 'Series' | 'Video' | 'BoxSet')[] {
    switch (libraryType(parentId)) {
      case 'movies': return ['Movie']
      case 'tvshows': return ['Series']
      case 'homevideos': return genreScope ? ['Video'] : videoTypes
      case 'mixed':
      case 'unknown': return ['Movie', 'Series']
      default: return videoTypes
    }
  }
  const library = getLibraryApi(api)
  const shows = getShowApi(api)
  const images = getImageApi(api)
  const data = getUserDataApi(api)
  const dismissals = dismissalsFor(api, userId)
  const common = {
    userId, fields, enableUserData: true, imageTypeLimit: 1,
    enableImageTypes: ['Primary', 'Thumb', 'Backdrop', 'Logo'] as ('Primary' | 'Thumb' | 'Backdrop' | 'Logo')[],
    isMissing: false
  }
  function cards(items: BaseItemDto[] | null | undefined, origin?: string | unknown[]): Card[] {
    return (items ?? []).flatMap((item, index) => {
      // Manager sourceTypes uses raw DTO positions, before unavailable cards are filtered.
      const kind = Array.isArray(origin) ? origin[index] : origin
      const id = item.Id
      if (!id || item.LocationType === 'Virtual') return []
      const type = item.Type ?? 'Video'
      const duration = (item.RunTimeTicks ?? 0) / 10_000_000
      const minutes = Math.floor(duration / 60)
      const runtime = minutes > 0 ? durationLabel(minutes) : undefined
      const resume = Math.max(0, item.UserData?.PlaybackPositionTicks ?? 0) / 10_000_000
      const numbering = type === 'Episode' ? [
        item.ParentIndexNumber != null && 'S' + item.ParentIndexNumber,
        item.IndexNumber != null && 'E' + item.IndexNumber
      ].filter(Boolean).join(' ') : ''
      const episodeCode = numbering.split(' ').map(part => part.length === 2 ? part[0] + '0' + part[1] : part).join('')
      const now = Date.now()
      const artworkDate = Math.max(...[item.DateCreated, item.PremiereDate].map(raw => {
        const time = Date.parse(raw ?? '')
        return time <= now ? time : 0
      })) || undefined
      const seriesPoster = item.SeriesId && item.SeriesPrimaryImageTag
      const posterTag = seriesPoster || item.ImageTags?.Primary
      const poster = posterTag ? images.getItemImageUrlById(seriesPoster ? item.SeriesId! : id, 'Primary', {
        tag: posterTag, ...(type === 'Episode' && !seriesPoster ? videoArt.still : videoArt.poster)
      }) : undefined
      const image = item.BackdropImageTags?.[0] ? id : item.ParentBackdropItemId
      const tag = item.BackdropImageTags?.[0] ?? item.ParentBackdropImageTags?.[0]
      const backdrop = image && tag
        ? images.getItemImageUrlById(image, 'Backdrop', { tag, ...videoArt.backdrop }) : undefined
      const logoTag = item.ImageTags?.Logo || item.ParentLogoImageTag
      const logoId = item.ImageTags?.Logo ? id : item.ParentLogoItemId
      const hubEpisode = type === 'Episode' && kind !== 'EpisodeRow'
      const seasonThumb = hubEpisode && item.ParentThumbImageTag && item.ParentThumbItemId &&
        item.ParentThumbItemId !== item.SeriesId && (!item.SeasonId || item.ParentThumbItemId === item.SeasonId)
      const ownThumb = !hubEpisode && item.ImageTags?.Thumb
      const seriesThumb = item.SeriesId && item.SeriesThumbImageTag
      const thumbTag = seasonThumb ? item.ParentThumbImageTag : ownThumb || seriesThumb || item.ParentThumbImageTag
      const thumbId = seasonThumb ? item.ParentThumbItemId : ownThumb ? id : seriesThumb ? item.SeriesId : item.ParentThumbItemId
      const still = type === 'Episode' && kind === 'EpisodeRow' && item.ImageTags?.Primary
      const wide = still ? images.getItemImageUrlById(id, 'Primary', { tag: still, ...videoArt.still })
        : thumbId && thumbTag ? images.getItemImageUrlById(thumbId, 'Thumb', { tag: thumbTag, ...videoArt.still })
          : hubEpisode && !seriesPoster ? backdrop || poster : poster || backdrop
      const people = (role: string) => item.People?.flatMap(p => p.Type === role && p.Name ? [p.Name] : []) ?? []
      return [{
        seriesThumb: seasonThumb && seriesThumb ? images.getItemImageUrlById(item.SeriesId!, 'Thumb', {
          tag: seriesThumb, ...videoArt.still
        }) : undefined,
        id, type, poster, backdrop, wide, runtime, resume, artworkDate, providerKey: providerKey(item.Type, item.ProviderIds),
        lastPlayed: item.UserData?.LastPlayedDate ?? undefined,
        continuation: kind === 'ContinueWatching' || kind === 'NextUp' || kind === 'ContinueWatchingCombined' || kind === 'NativeContinuation',
        premiere: releaseLabel(item), criticRating: item.CriticRating ?? undefined,
        remaining: resume > 0 && duration > resume ? durationLabel(Math.ceil((duration - resume) / 60)) : undefined,
        seasonCount: type === 'Series' && item.ChildCount ? item.ChildCount : undefined,
        episodeCode: kind === 'EpisodeRow' ? episodeCode || undefined : undefined,
        episodeHeading: type === 'Episode' ? [episodeCode, item.Name].filter(Boolean).join(' ') : undefined,
        posterHash: posterTag ? item.ImageBlurHashes?.Primary?.[posterTag] ?? undefined : undefined,
        thumbHash: still
          ? (item.ImageBlurHashes?.Primary?.[still] ?? undefined)
          : (thumbTag ? item.ImageBlurHashes?.Thumb?.[thumbTag] : undefined)
            ?? Object.values(item.ImageBlurHashes?.Thumb ?? {})[0]
            ?? undefined,
        backdropHash: image && tag ? item.ImageBlurHashes?.Backdrop?.[tag] ?? undefined : undefined,
        logo: logoId && logoTag ? images.getItemImageUrlById(logoId, 'Logo', { tag: logoTag, maxWidth: 440, ...webp }) : undefined,
        itemName: item.Name ?? undefined, seasonId: item.SeasonId ?? (item.Type === 'Episode' ? item.ParentId ?? undefined : undefined),
        seasonNumber: (type === 'Season' ? item.IndexNumber : item.ParentIndexNumber) ?? undefined,
        unplayed: item.UserData?.UnplayedItemCount ?? undefined,
        hasExtras: item.SpecialFeatureCount == null ? undefined : item.SpecialFeatureCount > 0,
        title: item.SeriesName || item.Name || 'Untitled', sortName: item.SortName || undefined, episode: numbering || undefined,
        genres: item.Genres?.length ? item.Genres : item.GenreItems?.flatMap(g => g.Name ? [g.Name] : []) ?? [],
        year: item.ProductionYear ?? undefined, rating: item.CommunityRating ?? undefined,
        certificate: item.OfficialRating ?? undefined, tagline: item.Taglines?.[0],
        directors: people('Director'), cast: people('Actor').slice(0, 10),
        studios: item.Studios?.flatMap(studio => studio.Name ? [studio.Name] : []) ?? [],
        name: [item.SeriesName, item.Name].filter(Boolean).join(' · ') || 'Untitled',
        overview: item.Overview ?? '',
        metadata: [numbering || type, item.ProductionYear, item.OfficialRating,
          runtime,
          item.CommunityRating && '★ ' + item.CommunityRating.toFixed(1)].filter(Boolean).join('  ·  '),
        seriesId: item.SeriesId ?? undefined, versionCount: item.MediaSourceCount ?? item.MediaSources?.length ?? 1,
        favorite: item.UserData?.IsFavorite === true, played: item.UserData?.Played === true,
        duration,
        playable: !item.IsPlaceHolder && item.PlayAccess !== 'None' && (type === 'Movie' || type === 'Episode' || type === 'Video')
      }]
    })
  }

  function page(result: { Items?: BaseItemDto[] | null; TotalRecordCount?: number }, start: number, limit?: number, origin?: string) {
    const size = result.Items?.length ?? 0
    const next = start + size
    const more = result.TotalRecordCount == null ? size === limit : next < result.TotalRecordCount
    return { items: cards(result.Items, origin), next: size && more ? next : undefined }
  }

  // Match the personal client's mix of recent interests, additions and discovery.
  async function suggestions(row: ManagedRow, signal: AbortSignal) {
    const { parentId, limit } = row
    const scope = { ...common, parentId, recursive: true, enableTotalRecordCount: false }
    const history = await library.getItems({
      ...scope, includeItemTypes: ['Movie', 'Episode', 'Video'], isPlayed: true,
      sortBy: ['DatePlayed'], sortOrder: ['Descending'], limit: 20
    }, { signal }).catch(() => undefined)
    const seeds = new Set<string>()
    const genres = new Set<string>()
    for (const item of history?.data.Items ?? []) {
      const id = item.SeriesId || item.Id
      if (!id || seeds.has(id)) continue
      seeds.add(id)
      for (const genre of item.GenreItems ?? []) if (genre.Id) genres.add(genre.Id)
      if (seeds.size === 3) break
    }
    const pick = async (sort: 'Random' | 'DateCreated', count: number, genreIds?: string[]) =>
      cards((await library.getItems({
        ...scope, includeItemTypes: ['Movie', 'Series', 'Video'], isPlayed: false,
        excludeItemIds: [...seeds], genreIds, limit: count, sortBy: [sort], sortOrder: ['Descending']
      }, { signal })).data.Items)
    const [context, fresh, random] = await Promise.all([
      genres.size ? pick('Random', Math.ceil(limit * 0.4), [...genres]).catch(() => undefined) : undefined,
      pick('DateCreated', Math.ceil(limit * 0.3)).catch(() => undefined),
      pick('Random', limit).catch(() => undefined)
    ])
    if (!context && !fresh && !random) throw new Error('Suggestions unavailable')
    const items: Card[] = []
    for (const item of [...(context ?? []), ...(fresh ?? []), ...(random ?? [])]) {
      const id = item.seriesId || item.id
      if (seeds.has(id) || item.played) continue
      seeds.add(id)
      items.push(item)
      if (items.length === limit) break
    }
    return items
  }

  async function continuationPage(feed: 'resume' | 'next', origin: string, signal: AbortSignal, start: number,
    limit: number, preferences: NextUpSettings, parentId?: string) {
    let offset = start
    const items: Card[] = []
    while (!signal.aborted) {
      const args = { ...common, parentId, startIndex: offset, limit: limit - items.length, enableTotalRecordCount: true }
      const result = feed === 'resume'
        ? await library.getResumeItems({ ...args, mediaTypes: ['Video'] }, { signal })
        : await shows.getNextUp({ ...args, ...nextUpParams(preferences) }, { signal })
      const batch = page(result.data, offset, args.limit, origin)
      const kept = await dismissals.visible(batch.items, signal)
      items.push(...kept)
      if (!batch.next || items.length >= limit || kept.length === batch.items.length) return { items, next: batch.next }
      offset = batch.next
    }
    throw new Error('Cancelled')
  }

  async function managedPage(row: LibraryRow, signal: AbortSignal, start: number, limit: number,
    preferences: NextUpSettings, genre?: string, picks?: Card[]) {
    const { parentId, kind } = row
    const hidePlayedInLatest = options.hidePlayedInLatest === true
    const args = { ...common, parentId, limit, startIndex: start, enableTotalRecordCount: true }
    if (row.kind === 'Saved') {
      const type = libraryType(row.parentId)
      const result = await library.getItems({
        ...args, recursive: true, isFavorite: true, searchTerm: row.searchTerm,
        includeItemTypes: type === 'movies' ? ['Movie'] : type === 'tvshows' ? ['Series', 'Episode'] :
          type === 'boxsets' ? ['BoxSet'] : type === 'homevideos' ? ['Video'] : [...videoTypes, 'Episode'],
        sortBy: ['SortName'], sortOrder: ['Ascending']
      }, { signal })
      return page(result.data, start, limit)
    }
    if (row.compositeId) {
      const response = await api.axiosInstance.get(api.getUri('SiarrLayout/v1/rows/' + encodeURIComponent(row.compositeId) + '/items'), {
        headers: { Authorization: api.authorizationHeader }, params: { limit, hidePlayed: hidePlayedInLatest, enableRewatching: preferences.rewatchNextUp, nextUpMaxDays: Math.max(0, preferences.nextUpDays) }, signal
      })
      const items = response.data?.Items ?? response.data?.items
      if (!Array.isArray(items)) throw new Error('Invalid composite feed')
      const types = response.data?.sourceTypes ?? response.data?.SourceTypes
      const result = cards(items, Array.isArray(types) && types.length === items.length ? types : undefined)
      return { items: await dismissals.visible(result, signal), next: undefined }
    }
    if (kind === 'NativeContinuation') {
      // Jellyfin ranks movies and episodes together before DTO hydration. A sparse
      // response still consumes the entire requested window, including omitted DTOs.
      let offset = start
      let remaining = limit
      const items: Card[] = []
      while (items.length < limit) {
        const size = Math.min(remaining, limit - items.length)
        const result = await api.axiosInstance.get(api.getUri('Items/Continuation'), {
          headers: { Authorization: api.authorizationHeader }, signal,
          params: { ...args, fields: fields.join(','), enableImages: true, enableRewatching: preferences.rewatchNextUp,
            startIndex: offset, limit: size },
          validateStatus: status => status === 200 || status === 404 || status === 405 || status === 501
        })
        if (result.status !== 200) break
        if (!Array.isArray(result.data?.Items)) throw new Error('Invalid continuation feed')
        items.push(...await dismissals.visible(cards(result.data.Items, kind), signal))
        offset += size
        remaining = result.data.TotalRecordCount == null
          ? (result.data.Items.length === size ? limit : 0) : result.data.TotalRecordCount - offset
        if (remaining <= 0 || items.length >= limit) return { items, next: remaining > 0 ? offset : undefined }
      }
    }
    if (kind === 'ContinueWatching' || kind === 'NextUp') {
      return continuationPage(kind === 'NextUp' ? 'next' : 'resume', kind, signal, start, limit, preferences, parentId)
    }
    if (kind === 'ContinueWatchingCombined' || kind === 'NativeContinuation') {
      // ponytail: legacy mixed pages refetch the prefix to deduplicate shows -> use native continuation when available.
      const end = start + limit
      const [ra, rb] = await Promise.allSettled([
        continuationPage('resume', kind, signal, 0, end, preferences, parentId),
        continuationPage('next', kind, signal, 0, end, preferences, parentId)
      ])
      if (ra.status === 'rejected' && rb.status === 'rejected') throw ra.reason
      const a = ra.status === 'fulfilled' ? ra.value : { items: [], next: undefined }
      const b = rb.status === 'fulfilled' ? rb.value : { items: [], next: undefined }
      const merged = homeShelves([{ id: 'resume', label: '', items: a.items }, { id: 'next', label: '', items: b.items }])[0]?.items ?? []
      return { items: merged.slice(start, end), next: merged.length > end || a.next || b.next ? end : undefined }
    }
    if (kind === 'Genres' && !genre) {
      const result = page((await getGenreApi(api).getGenres(args, { signal })).data, start, limit)
      return { ...result, items: result.items.map(item => ({ ...item, explore: { row, genre: item.id, label: item.name } })) }
    }
    const recent = kind === 'RecentlyAdded'
    const movieLibrary = parentId && libraryType(parentId) === 'movies'
    const suggested = kind === 'Suggestions'
    const result = await library.getItems({
      ...args, recursive: kind === 'ByParent' ? row.recursive : true,
      includeItemTypes: kind === 'Collections' ? ['BoxSet'] : kind === 'ByParent' ? undefined : ['Movie', 'Series', 'Video'],
      genreIds: genre ? [genre] : undefined,
      isPlayed: kind === 'TopUnwatched' || suggested || (recent && hidePlayedInLatest) ? false : undefined,
      excludeItemIds: picks?.map(item => item.id),
      sortBy: [kind === 'RecentlyReleased' ? 'PremiereDate' : suggested ? 'DateCreated'
        : recent ? (movieLibrary ? 'DateCreated' : 'DateLastContentAdded')
        : kind === 'TopUnwatched' ? 'CommunityRating' : 'SortName'],
      sortOrder: [recent || suggested || kind === 'RecentlyReleased' || kind === 'TopUnwatched' ? 'Descending' : 'Ascending']
    }, { signal })
    const batch = page(result.data, start, limit)
    if (recent && !parentId) {
      // Keep the first occurrence and advance by raw results, including unavailable titles.
      const seen = new Set<string>()
      batch.items = batch.items.filter(item => !seen.has(item.id) && seen.add(item.id))
    }
    // Keep the shelf picks first, then page deterministically instead of reshuffling every page.
    if (picks && !start) batch.items = [...picks, ...batch.items]
    return batch
  }

  function explorePage({ row, genre, picks }: Explore, start: number, signal: AbortSignal, retained = 0,
    preferences: NextUpSettings = defaultPlayerSettings) {
    return managedPage(row, signal, start, Math.max(100, retained - (picks?.length ?? 0)), preferences, genre, picks)
  }

  const FACET_CACHE_TTL_MS = 3_600_000
  const FACET_CACHE_MAX = 32
  const facetCache = new Map<string, { value: WallChoices; expiresAt: number }>()

  return {
    layout: layoutReader(api, userId, layoutStore),
    cacheBase: api.basePath,
    // Keep the small fallback separate from hub snapshots and scoped to this signed-in client.
    spotlight: {
      cached: (id: string) => seriesFacts.get(id),
      async load(id: string, signal: AbortSignal) {
        if (seriesFacts.has(id)) return
        const { data } = await library.getItem({ userId, itemId: id }, { signal, timeout: 5000 })
        if (signal.aborted || data.Id !== id || data.Type !== 'Series') return
        const genres = data.GenreItems?.map(g => g.Name?.trim()).filter((g): g is string => !!g) ?? []
        if (seriesFacts.size >= 128) seriesFacts.delete(seriesFacts.keys().next().value!)
        seriesFacts.set(id, {
          genres: genres.length ? genres : data.Genres?.filter(g => g.trim()) ?? [],
          certificate: data.OfficialRating?.trim() || undefined
        })
      }
    },
    get hidePlayedInLatest() { return options.hidePlayedInLatest === true },
    dismiss: dismissals.dismiss,
    async managed(row: LibraryRow, signal: AbortSignal, preferences: NextUpSettings = defaultPlayerSettings) {
      if (row.kind !== 'Saved') row = rowLimit(row, preferences.itemsPerRow)
      const batch = row.kind === 'Suggestions' ? undefined : await managedPage(row, signal, 0, row.limit, preferences)
      const items: Card[] = row.kind === 'Suggestions' ? await suggestions(row, signal) : batch!.items.slice(0, row.limit)
      const moreRecent = row.kind === 'RecentlyAdded' && !row.parentId && batch?.next !== undefined
      if (row.showViewMore && (row.kind === 'Saved' ? batch?.next !== undefined : items.length === row.limit || moreRecent)) {
        const picks = row.kind === 'Suggestions' ? items.slice() : undefined
        items.push({
          id: 'more:' + row.id, type: 'Browse', title: 'View more', name: 'View more', overview: '', metadata: row.label,
          explore: { row, label: row.label, picks }, genres: [], directors: [], cast: [], studios: [],
          favorite: false, played: false, playable: false, resume: 0, duration: 0, versionCount: 0
        })
      }
      return items
    },
    explorePage,
    async explore(target: Explore, signal: AbortSignal) {
      return (await explorePage(target, 0, signal)).items
    },
    hub(tab: string, layout?: Layout) {
      return libraryHub(layout, tab, libraryType(tab.slice(8)))
    },
    async wallChoices(parentId: string, field: WallFacet, signal: AbortSignal): Promise<WallChoices> {
      const cacheKey = field === 'genre' || field === 'studio' ? parentId + ':' + field : parentId + ':legacy'
      const now = Date.now()
      const hit = facetCache.get(cacheKey)
      if (hit && hit.expiresAt > now) {
        facetCache.delete(cacheKey)
        facetCache.set(cacheKey, hit)
        return hit.value
      }
      const scope = { userId, parentId, includeItemTypes: hubTypes(parentId) }
      const request = { signal, timeout: 6000 }
      let result: WallChoices
      if (field === 'genre' || field === 'studio') {
        const query = { ...scope, enableImages: false }
        const { data } = field === 'genre' ? await getGenreApi(api).getGenres(query, request)
          : await getStudioApi(api).getStudios(query, request)
        const choices = new Map<string, string>()
        for (const item of data.Items ?? []) {
          if (item.Id && item.Name?.trim()) choices.set(item.Id, item.Name.trim())
        }
        result = { [field]: [...choices].map(([id, label]) => ({ id, label })) }
      } else {
        const { data } = await getFilterApi(api).getQueryFiltersLegacy(scope, request)
        const years = [...new Set(data.Years ?? [])].filter(year => Number.isInteger(year) && year >= 1000 && year < 10000)
          .sort((a, b) => b - a)
        const decades = [...new Set(years.map(year => Math.floor(year / 10) * 10))]
        result = {
          year: years.map(year => ({ id: String(year), label: String(year) })),
          decade: decades.map(year => ({ id: String(year), label: year + 's' })),
          age: [...new Set(data.OfficialRatings ?? [])].filter(id => id?.trim()).map(id => ({ id, label: id }))
        }
      }
      if (!signal.aborted) {
        facetCache.delete(cacheKey)
        if (facetCache.size >= FACET_CACHE_MAX) {
          const oldest = facetCache.keys().next().value
          if (oldest !== undefined) facetCache.delete(oldest)
        }
        facetCache.set(cacheKey, { value: result, expiresAt: Date.now() + FACET_CACHE_TTL_MS })
      }
      return result
    },
    async wallLetterOffset(tab: string, letter: string, total: number, signal: AbortSignal, genre?: string, options?: WallOptions): Promise<number> {
      const parentId = tab.startsWith('library:') ? tab.slice(8) : undefined
      const wall = parentId ? options : undefined
      if (wall?.sort !== 'SortName' || !/^[#A-Z]$/.test(letter) || !(total > 0)) throw new Error('Invalid title jump')
      const bound = !wall.descending ? (letter === '#' ? '' : letter) :
        letter === '#' ? 'A' : letter === 'Z' ? '' : String.fromCharCode(letter.charCodeAt(0) + 1)
      if (!bound) return 0
      const { data } = await library.getItems({
        ...common, recursive: true, parentId, ...wallFilters(wall, parentId ? genre : undefined),
        includeItemTypes: parentId ? hubTypes(parentId, !!genre) : [...videoTypes, 'Episode'],
        sortBy: ['SortName'], sortOrder: [wall.descending ? 'Descending' : 'Ascending'],
        isPlayed: wall.played === 'any' ? undefined : wall.played === 'watched',
        isFavorite: wall.favorites || undefined, minCommunityRating: wall.rating || undefined,
        startIndex: 0, limit: 0, enableTotalRecordCount: true,
        nameLessThan: bound, fields: undefined, enableImages: false, enableUserData: false
      }, { signal })
      const before = data.TotalRecordCount
      if (before == null || !Number.isSafeInteger(before) || before < 0) throw new Error('Missing title count')
      return Math.min(total - 1, Math.max(0, wall.descending ? total - before : before))
    },
    async hubGenres(parentId: string, limit: number | undefined, signal: AbortSignal): Promise<Tab[]> {
      const { data } = await getGenreApi(api).getGenres({
        userId, parentId, includeItemTypes: hubTypes(parentId, true), limit, enableImages: false
      }, { signal })
      const seen = new Set<string>()
      return (data.Items ?? []).flatMap(item => {
        const id = item.Id?.trim()
        const label = item.Name?.trim()
        if (!id || !label || seen.has(id)) return []
        seen.add(id)
        return [{ id: 'genre:' + id, label }]
      })
    },
    async views(signal: AbortSignal): Promise<Tab[]> {
      const result = await getUserViewApi(api).getUserViews({ userId, includeHidden: false }, { signal })
      if (!signal.aborted) {
        libraryTypes.clear()
        for (const view of result.data.Items ?? []) {
          if (view.Id) libraryTypes.set(libraryKey(view.Id), view.CollectionType || 'unknown')
        }
      }
      return (result.data.Items ?? []).flatMap(view => view.Id && view.Name &&
        (!view.CollectionType || ['movies', 'tvshows', 'mixed', 'homevideos', 'boxsets'].includes(view.CollectionType))
        ? [{ id: 'library:' + view.Id, label: view.Name }] : [])
    },
    async shelf(id: string, signal: AbortSignal, preferences: NextUpSettings = defaultPlayerSettings) {
      const args = { ...common, limit: rowItems(preferences.itemsPerRow) }
      if (id === 'resume' || id === 'next') {
        return (await continuationPage(id, id === 'resume' ? 'ContinueWatching' : 'NextUp', signal, 0, args.limit, preferences)).items
      }
      const saved = id === 'saved'
      return cards((await library.getItems({ ...args, recursive: true,
        parentId: id.startsWith('library:') ? id.slice(8) : undefined,
        isPlayed: !saved && options.hidePlayedInLatest === true ? false : undefined,
        isFavorite: saved || undefined, includeItemTypes: saved ? [...videoTypes, 'Episode'] : ['Movie', 'Episode', 'Video'],
        sortBy: [saved ? 'SortName' : 'DateCreated'], sortOrder: [saved ? 'Ascending' : 'Descending']
      }, { signal })).data.Items)
    },
    async browse(tab: string, query: string, start: number | { letter: string; total: number }, signal: AbortSignal, retained = 0, genre?: string,
      options?: WallOptions, shuffle?: WallShuffle, searchType?: SearchType, pageLimit = pageSize, searchParents?: string[]) {
      const parentId = tab.startsWith('library:') ? tab.slice(8) : undefined
      const wall = parentId ? options : undefined
      const random = wall?.sort === 'Random'
      const fetchPage = async (startIndex: number, limit = pageLimit, nameLessThan?: string, scopeParent = parentId) => (await library.getItems({
        ...common, recursive: true, fields: tab === 'search' ? [...fields, 'ProviderIds'] : wall?.sort === 'SortName' ? [...fields, 'SortName'] : fields,
        sortBy: tab === 'search' ? undefined : [wall && wall.sort !== 'Random' ? wall.sort : 'SortName'],
        sortOrder: wall && !random ? [wall.descending ? 'Descending' : 'Ascending'] : undefined,
        parentId: scopeParent, ...wallFilters(wall, parentId ? genre : undefined),
        includeItemTypes: tab === 'search' ? (searchType ? [searchType] : [...videoTypes, 'Episode'])
          : scopeParent ? hubTypes(scopeParent, !!genre) : [...videoTypes, 'Episode'],
        isPlayed: !wall || wall.played === 'any' ? undefined : wall.played === 'watched',
        isFavorite: tab === 'saved' || wall?.favorites || undefined, minCommunityRating: wall?.rating || undefined,
        searchTerm: tab === 'search' ? query : undefined, startIndex, limit,
        enableTotalRecordCount: tab === 'search' || nameLessThan !== undefined || startIndex === 0,
        ...(nameLessThan && { nameLessThan, fields: undefined, enableImages: false, enableUserData: false })
      }, { signal })).data
      if (tab === 'search' && typeof start === 'number' && searchParents !== undefined) {
        if (!searchParents.length) return { items: [], next: undefined }
        const offset = start
        const limit = Math.max(pageLimit, retained)
        if (searchParents.length === 1) {
          const result = await fetchPage(offset, limit, undefined, searchParents[0])
          return { ...page(result, offset, limit), position: { start: offset, total: result.TotalRecordCount ?? 0 } }
        }
        const results = await Promise.all(searchParents.map(id => fetchPage(offset, limit, undefined, id)))
        const lists = results.map(result => cards(result.Items))
        const seen = new Set<string>()
        const merged: Card[] = []
        const maxLen = Math.max(0, ...lists.map(list => list.length))
        for (let i = 0; i < maxLen; i++) {
          for (const list of lists) {
            const card = list[i]
            if (!card || seen.has(card.id)) continue
            seen.add(card.id)
            merged.push(card)
          }
        }
        const anyMore = results.some(result => {
          const rawCount = result.Items?.length ?? 0
          return rawCount > 0 && offset + rawCount < (result.TotalRecordCount ?? 0)
        })
        return { items: merged, next: anyMore ? offset + limit : undefined }
      }
      const jumped = typeof start !== 'number'
      if (typeof start !== 'number') {
        const { letter, total } = start
        if (wall?.sort !== 'SortName' || !/^[#A-Z]$/.test(letter) || !(total > 0)) throw new Error('Invalid title jump')
        // In reverse order, count titles *after* the requested initial using the next letter.
        const bound = !wall.descending ? letter === '#' ? '' : letter :
          letter === '#' ? 'A' : letter === 'Z' ? '' : String.fromCharCode(letter.charCodeAt(0) + 1)
        start = 0
        if (bound) {
          const before = (await fetchPage(0, 0, bound)).TotalRecordCount
          if (before == null || !Number.isSafeInteger(before) || before < 0) throw new Error('Missing title count')
          start = Math.min(total - 1, Math.max(0, wall.descending ? total - before : before))
        }
      }
      if (random && shuffle) {
        const result = await randomWall(shuffle, start, retained, pageLimit, fetchPage)
        return { items: cards(result.items), next: result.next }
      }
      const limit = Math.max(pageLimit, retained)
      const countTotal = tab === 'search' || start === 0 || jumped
      const result = await (countTotal
        ? library.getItems({
            ...common, recursive: true, fields: tab === 'search' ? [...fields, 'ProviderIds'] : wall?.sort === 'SortName' ? [...fields, 'SortName'] : fields,
            sortBy: tab === 'search' ? undefined : [wall && wall.sort !== 'Random' ? wall.sort : 'SortName'],
            sortOrder: wall && !random ? [wall.descending ? 'Descending' : 'Ascending'] : undefined,
            parentId, ...wallFilters(wall, parentId ? genre : undefined),
            includeItemTypes: tab === 'search' ? (searchType ? [searchType] : [...videoTypes, 'Episode'])
              : parentId ? hubTypes(parentId, !!genre) : [...videoTypes, 'Episode'],
            isPlayed: !wall || wall.played === 'any' ? undefined : wall.played === 'watched',
            isFavorite: tab === 'saved' || wall?.favorites || undefined, minCommunityRating: wall?.rating || undefined,
            searchTerm: tab === 'search' ? query : undefined, startIndex: start, limit, enableTotalRecordCount: true
          }, { signal }).then(r => r.data)
        : fetchPage(start, limit))
      return {
        ...page(countTotal ? result : { Items: result.Items }, start, limit),
        ...(countTotal ? { position: { start, total: result.TotalRecordCount ?? 0 } } : undefined)
      }
    },
    async detail(id: string, signal: AbortSignal, expected?: 'Series' | 'Episode' | 'Movie' | 'Video') {
      const result = await library.getItem({ userId, itemId: id }, { signal, ...(expected && { timeout: 15000 }) })
      const item = cards([result.data])[0]
      if (!item || item.id !== id || (expected && item.type !== expected)) throw new Error('Item unavailable')
      if (item.playable) item.timeline = timelineFor(api, result.data)
      if (item.type !== 'Movie' && result.data.GenreItems?.some(genre => genre.Id?.trim())) {
        item.genreCredits = genreCredits(result.data)
      }
      if (result.data.People?.length && (item.type === 'Series' || item.type === 'Season' || item.type === 'Episode')) {
        item.credits = peopleCredits(result.data)
      }
      if (item.playable && (item.type === 'Movie' || item.type === 'Episode') && result.data.MediaSources?.length) {
        item.sources = movieSources(result.data.MediaSources, platform, restricted, await localAudio?.(), libass, directAudio?.())
        item.versionCount = Math.max(item.versionCount ?? 1, item.sources.length)
      }
      if (item.type === 'Movie') {
        item.credits = movieCredits(result.data)
        item.hasExtras = (result.data.SpecialFeatureCount ?? 0) > 0
        item.hasTrailer = (result.data.LocalTrailerCount ?? 0) > 0
        if (Array.isArray(result.data.RemoteTrailers)) item.remoteTrailers = movieTrailers(result.data.RemoteTrailers)
      }
      for (const credit of item.credits ?? []) {
        if (!credit.id || (credit.kind !== 'Director' && credit.kind !== 'Cast')) continue
        const tag = result.data.People?.find(person => person.Id === credit.id)?.PrimaryImageTag
        if (tag) credit.portrait = images.getItemImageUrlById(credit.id, 'Primary', { tag, ...videoArt.poster })
      }
      return item
    },
    async person(id: string, signal: AbortSignal) {
      const { data } = await library.getItem({ userId, itemId: id }, { signal })
      const person = cards([data])[0]
      if (person?.id !== id || person.type !== 'Person') throw new Error('Person unavailable')
      const birth = releaseLabel({ PremiereDate: data.PremiereDate })
      const death = releaseLabel({ PremiereDate: data.EndDate })
      const place = data.ProductionLocations?.find(location => location.trim())?.trim()
      const facts = []
      if (birth) facts.push('Born ' + birth)
      if (place) facts.push(place)
      if (death) facts.push('Died ' + death)
      return { person, tmdb: tmdbId(data.ProviderIds), facts, favorite: data.UserData?.IsFavorite ?? undefined }
    },
    async filmography(id: string, type: 'Movie' | 'Series' | 'Episode', start: number, signal: AbortSignal, retained = 0) {
      const limit = Math.max(15, retained)
      const { data } = await library.getItems({ ...common, recursive: true, personIds: [id], includeItemTypes: [type],
        sortBy: ['PremiereDate', 'ProductionYear', 'SortName'], sortOrder: ['Descending', 'Descending', 'Ascending'],
        startIndex: start, limit, enableTotalRecordCount: true }, { signal })
      const result = page(data, start, limit)
      return { next: result.next, consumed: start + (data.Items?.length ?? 0),
        items: result.items.filter(item => item.type === type) }
    },
    async creditTitles(credit: Credit, itemId: string, start: number, signal: AbortSignal, retained = 0) {
      if (!credit.id) throw new Error('Missing credit identifier')
      const filter = credit.kind === 'Genre' ? { genreIds: [credit.id] } :
        credit.kind === 'Studio' ? { studioIds: [credit.id] } : { personIds: [credit.id] }
      const limit = Math.max(pageSize, retained)
      const result = await library.getItems({ ...common, ...filter, recursive: true, includeItemTypes: ['Movie', 'Series'],
        sortBy: ['ProductionYear', 'SortName'], sortOrder: ['Descending', 'Ascending'], excludeItemIds: [itemId],
        startIndex: start, limit, enableTotalRecordCount: true }, { signal })
      const found = page(result.data, start, limit)
      return { ...found, items: found.items.filter(i => i.id !== itemId && (i.type === 'Movie' || i.type === 'Series')) }
    },
    async supplements(item: Card, signal: AbortSignal) {
      const target = { userId, itemId: item.id }
      const [features, trailers] = await Promise.all([
        (item.type === 'Season' ? item.hasExtras !== false : item.hasExtras) ? library.getSpecialFeatures(target, { signal }).catch(() => undefined) : undefined,
        item.type === 'Movie' && item.hasTrailer ? library.getLocalTrailers(target, { signal }).catch(() => undefined) : undefined
      ])
      const playable = (raw: BaseItemDto[] | undefined) => cards(raw?.filter(i => i.Type === 'Trailer' || i.Type === 'Video' || i.Type === 'Movie')
        .map(i => i.Type === 'Trailer' ? { ...i, Type: 'Video' } : i)).filter(i => i.id !== item.id && i.playable)
      const local = new Map(playable(trailers?.data).map(card => [card.id, card]))
      const localTrailers = [...local.values()]
      return { extras: playable(features?.data).filter(i => !local.has(i.id)), localTrailers, trailer: localTrailers[0] }
    },
    async collections(itemId: string, signal: AbortSignal) {
      const result = await library.getItemCollections({ userId, itemId, fields, limit: 16 }, { signal })
      return cards(result.data.Items).filter(card => card.type === 'BoxSet' && card.id !== itemId)
    },
    async similar(id: string, signal: AbortSignal, type: 'Movie' | 'Series' = 'Movie') {
      const result = await library.getSimilarItems({ itemId: id, userId, fields, limit: 16 }, { signal })
      return cards(result.data.Items).filter(item => item.id !== id && item.type === type)
    },
    async seasonGuide(item: Card, signal: AbortSignal, selected?: string): Promise<SeasonGuide> {
      const seriesId = item.type === 'Series' ? item.id : item.seriesId
      if (!seriesId) return { seasons: [] }
      // Next Up is optional. A server without it must still offer season browsing.
      const [seasons, upcoming] = await Promise.all([
        item.type === 'Season' ? [] : shows.getSeasons({ ...common, seriesId }, { signal }).then(result =>
          cards(result.data.Items).filter(s => s.type === 'Season' && (!s.seriesId || s.seriesId === seriesId))
            .map(s => ({ ...s, seriesId }))),
        shows.getNextUp({ ...common, seriesId, limit: 1, enableResumable: true }, { signal, timeout: 2500 })
          .then(result => cards(result.data.Items).find(e => e.type === 'Episode' && e.playable && e.seriesId === seriesId))
          .catch(() => undefined)
      ])
      const matching = (item.type === 'Season' ? [item] : seasons).find(s => upcoming?.seasonId
        ? s.id === upcoming.seasonId : upcoming?.seasonNumber != null && s.seasonNumber === upcoming.seasonNumber)
      const requested = seasons.find(s => s.id === selected) ??
        (item.seasonNumber != null ? seasons.find(s => s.seasonNumber === item.seasonNumber) : undefined)
      const season = item.type === 'Season' ? item : requested ?? matching ??
        seasons.find(s => (s.unplayed ?? 0) > 0) ?? seasons[0]
      const all = item.type === 'Series' && selected != null && !requested
      return { seasons, season: all ? undefined : season, scopeId: all ? 'all' : season?.id,
        nextUp: matching && upcoming ? { ...upcoming, seasonId: matching.id } : all ? upcoming : undefined }
    },
    async children(item: Card, start: number, signal: AbortSignal, retained = 0, nextUp?: Card, collection?: CollectionOptions): Promise<{ items: Card[]; next?: number; consumed?: number; playTarget?: Card }> {
      const args = { ...common, limit: Math.max(pageSize, retained), startIndex: start, enableTotalRecordCount: true }
      if (item.type === 'Series' || item.type === 'Season' && item.seriesId) {
        const seriesId = item.type === 'Series' ? item.id : item.seriesId!
        const seasonId = item.type === 'Season' ? item.id : undefined
        const result = await shows.getEpisodes({ ...args, seriesId, seasonId }, { signal })
        const episodes = { ...page(result.data, start, args.limit, 'EpisodeRow'), consumed: start + (result.data.Items?.length ?? 0) }
        const belongs = (e: Card) => e.type === 'Episode' && e.playable && (!e.seriesId || e.seriesId === seriesId) &&
          (!seasonId || (e.seasonId ? e.seasonId === seasonId :
            e.seasonNumber == null || item.seasonNumber == null || e.seasonNumber === item.seasonNumber))
        const scoped = (episode: Card) => ({ ...episode, seriesId, seasonId: seasonId ?? episode.seasonId })
        episodes.items = episodes.items.filter(belongs).map(scoped)
        if (start) return episodes
        const next = nextUp && belongs(nextUp) && (!seasonId || nextUp.seasonId === seasonId) ? nextUp : undefined
        const first = episodes.items[0]
        // A filtered record on this page must never be resurrected by a stale Next Up response.
        const onPage = (e: Card) => result.data.Items?.some(raw => raw.Id === e.id)
        let target = next && (episodes.items.find(e => e.id === next.id) ?? (episodes.next && !onPage(next) ? next : undefined))
        target ??= episodes.items.find(e => !e.played)
        // Avoid replaying the pilot just because the first page is fully watched.
        if (!target && episodes.next && !signal.aborted) {
          const later = await library.getItems({ ...common, parentId: item.id, recursive: true,
            includeItemTypes: ['Episode'], isPlayed: false,
            sortBy: seasonId ? ['SortName'] : ['ParentIndexNumber', 'IndexNumber', 'SortName'], limit: 1 }, { signal, timeout: 2500 }).catch(() => undefined)
          target = cards(later?.data.Items).find(e => belongs(e) && !e.played && !onPage(e))
        }
        return { ...episodes, playTarget: target ? scoped(target) : first }
      }
      if (item.type === 'BoxSet') {
        const sort = collection?.sort ?? defaultCollectionOptions.sort
        return page((await library.getItems({
          ...args, parentId: item.id, includeItemTypes: ['Movie', 'Series', 'Episode', 'Video'],
          sortBy: [sort, 'SortName'],
          sortOrder: [collection?.descending ? 'Descending' : 'Ascending'],
          isPlayed: collection?.played === 'watched' ? true : collection?.played === 'unwatched' ? false : undefined
        }, { signal })).data, start)
      }
      return { items: [], next: undefined }
    },
    async change(item: Card, kind: 'favorite' | 'played' | 'markPlayed' | 'markUnplayed' | 'clearResume', signal: AbortSignal) {
      const target = { itemId: item.id, userId }
      if (kind === 'clearResume') {
        if (!canClearResume(item)) throw new Error('No resumable progress on this card')
        await data.markUnplayedItem(target, { signal, timeout: 8000 })
      } else if (kind === 'favorite') {
        if (item.favorite) await data.unmarkFavoriteItem(target, { signal })
        else await data.markFavoriteItem(target, { signal })
      } else if (kind === 'markPlayed') {
        await data.markPlayedItem(target, { signal })
      } else if (kind === 'markUnplayed') {
        await data.markUnplayedItem(target, { signal })
      } else {
        if (item.played) await data.markUnplayedItem(target, { signal })
        else await data.markPlayedItem(target, { signal })
      }
    }
  }
}
