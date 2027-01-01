import { discoverParams, type BrowseKind, type DiscoverFilters, type FilterChoice } from './discoverFilters.ts'
import { requestFields, requestPermission, requestPlan, supportsOptions, type RequestPlan } from './requestOptions.ts'
import { remoteTrailers, type RemoteTrailer } from './trailers.ts'
import { durationLabel } from './controls.ts'
import type { Api } from '@jellyfin/sdk'
import { getLibraryApi } from '@jellyfin/sdk/lib/utils/api/index.js'

// The Manager bridge accepts up to 500 seasons per request.
export const maxRequestSeasons = 500

export type Section = 'trending' | 'movies' | 'tv' | 'movies/upcoming' | 'tv/upcoming' | 'search' | 'requests'
type Kind = 'movie' | 'tv'
export type DiscoverPerson = { id: number; key: string; title: string; initials: string; role: string; poster?: string }
export type PickItem = {
  people?: DiscoverPerson[]
  trailers?: RemoteTrailer[]
  fourK?: Pick<PickItem, 'status' | 'seasons'>
  requestId?: number; pendingRequests?: Cancellation[]
  key: string; id: number; kind: Kind; title: string; year?: string; overview: string; poster?: string
  premiere?: string; yearRange?: string; runtime?: string; tagline?: string
  backdrop?: string; rating?: number; status: string; genres: string[]
  genreItems?: { id: number; name: string }[]
  seasons: { number: number; label: string; episodes?: string; disabled: boolean; status: string }[]
}
export type Link = { id: number; permissions: number; issueReporting?: boolean; requestCancellation?: boolean; upcoming?: boolean; discoverFilters?: boolean; relatedTitles?: boolean; personCredits?: boolean; requestOptions?: boolean }
export type RelatedRow = { id: 'similar' | 'recommendations'; label: string; items: PickItem[] }

export const issueLabels = {
  video: 'Video glitch', audio: 'Audio glitch', sync: 'Out of sync', freezing: 'Freezing or buffering',
  subtitles: 'Missing or incorrect subtitles', wrong: 'Wrong movie or episode'
}
export type IssueProblem = keyof typeof issueLabels
export type IssueTarget = {
  title: string; itemId: string; mediaType: Kind; tmdbId: number; mediaId: number
  problemSeason?: number; problemEpisode?: number
}

export function canReport(link?: Link) {
  // Admin, Manage Issues or Create Issues. A previous Manager version has no issue route.
  return link?.issueReporting === true && !!(link.permissions & (2 | 1048576 | 4194304))
}

export function providerKey(type?: string | null, ids?: Record<string, string | null> | null) {
  const kind = type === 'Movie' ? 'movie' : type === 'Series' ? 'tv' : undefined
  const tmdb = tmdbId(ids)
  return kind && tmdb ? kind + ':' + tmdb : undefined
}

export function tmdbId(ids?: Record<string, string | null> | null) {
  const raw = ids?.Tmdb ?? ids?.TMDB ?? ids?.tmdb
  return typeof raw === 'string' && /^\d+$/.test(raw) && positive(Number(raw)) ? Number(raw) : undefined
}

type Data = Record<string, unknown>
const object = (v: unknown): Data => v && typeof v === 'object' && !Array.isArray(v) ? v as Data : {}
const list = (v: unknown) => Array.isArray(v) ? v.map(object) : []
const text = (v: unknown) => typeof v === 'string' ? v.trim() : ''
const positive = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0
const availability = ['', '', 'Pending', 'Processing', 'Partially available', 'Available', 'Blocked', 'Removed']
const requests = ['', 'Pending', 'Approved', 'Declined', 'Failed', 'Completed']

export type Cancellation = { id: number; owner: number; is4k: boolean; seasons: number[]; label: string }
type CancelBody = { mediaType: Kind; tmdbId: number; is4k: boolean; seasons: number[] }

function pendingRequests(media: Data, kind: Kind, tmdbId: number): Cancellation[] {
  if (media.tmdbId !== tmdbId || (media.mediaType != null && media.mediaType !== kind)) return []
  const entries = list(media.requests)
  return entries.flatMap(request => {
    const owner = object(request.requestedBy).id
    const { id, is4k } = request
    if (!positive(id) || !positive(owner) || request.status !== 1 || typeof is4k !== 'boolean' ||
      (request.type != null && request.type !== kind) || (request.mediaType != null && request.mediaType !== kind) ||
      entries.some(other => other !== request && other.id === id)) return []
    if (request.seasons != null && !Array.isArray(request.seasons)) return []
    const seasons = list(request.seasons).map(s => s.seasonNumber)
    if (!seasons.every(positive) || seasons.length > maxRequestSeasons || new Set(seasons).size !== seasons.length ||
      (kind === 'movie' ? seasons.length !== 0 : seasons.length === 0)) return []
    seasons.sort((a, b) => a - b)
    const label = [is4k ? '4K' : 'Standard',
      seasons.length && (seasons.length === 1 ? 'Season ' : 'Seasons ') + seasons.join(', '), '#' + id].filter(Boolean).join(' · ')
    return [{ id, is4k, owner, seasons, label }]
  })
}

export function cancellationOptions(link: Link, item: PickItem): Cancellation[] {
  if (link.requestCancellation !== true) return []
  return item.pendingRequests?.filter(request => {
    if (request.owner !== link.id || (item.requestId != null && request.id !== item.requestId)) return false
    const movie = item.kind === 'movie'
    const capability = request.is4k ? 1024 | (movie ? 2048 : 4096) : 32 | (movie ? 262144 : 524288)
    return !!(link.permissions & (2 | 16 | capability))
  }) ?? []
}

function artwork(path: unknown, size: string) {
  return typeof path === 'string' && /^\/[a-zA-Z0-9_-]+\.(jpg|jpeg|png|webp)$/i.test(path)
    ? 'https://image.tmdb.org/t/p/' + size + path : undefined
}

function peopleFor(credits: Data): DiscoverPerson[] {
  const people = new Map<number, DiscoverPerson>()
  for (const row of [...list(credits.cast), ...list(credits.crew)]) {
    const id = row.id
    const title = text(row.name)
    const role = text(row.character) || text(row.job) || text(row.department)
    if (!positive(id) || !title || role === 'Thanks') continue
    const existing = people.get(id)
    if (existing) {
      if (role && !existing.role.split(' · ').includes(role)) existing.role = [existing.role, role].filter(Boolean).join(' · ')
      existing.poster ??= artwork(row.profilePath, 'w185')
    } else {
      const parts = title.split(/\s+/)
      const initials = (Array.from(parts[0])[0] + (parts.length > 1 ? Array.from(parts[parts.length - 1])[0] : '')).toUpperCase()
      people.set(id, { id, key: 'person:' + id, title, initials, role, poster: artwork(row.profilePath, 'w185') })
    }
  }
  return [...people.values()]
}

function premiereLabel(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return
  // Seerr supplies a calendar day. A local time conversion could show the previous day.
  const day = new Date(date + 'T00:00:00Z')
  if (!Number.isFinite(day.getTime()) || !day.toISOString().startsWith(date)) return
  return day.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
}

function pick(raw: Data, fallback?: Kind, history = false, upcoming = false): PickItem | undefined {
  const media = object(history ? raw.media : raw.mediaInfo)
  const id = history ? media.tmdbId : raw.id
  const kind = history ? media.mediaType : raw.mediaType ?? fallback
  if (!positive(id) || (kind !== 'movie' && kind !== 'tv')) return
  const title = text(raw.title) || text(raw.name) || text(media.title) || text(media.name)
  if (!title && !history) return
  const date = text(raw.releaseDate) || text(raw.firstAirDate)
  const year = date.match(/^\d{4}\b/)?.[0]
  const lastYear = text(raw.lastAirDate).match(/^\d{4}\b/)?.[0]
  const end = raw.inProduction === true ? 'Present'
    : raw.inProduction === false && lastYear && year && lastYear > year ? lastYear : undefined
  const lengths = Array.isArray(raw.episodeRunTime) ? raw.episodeRunTime.filter(positive) : []
  const runtime = kind === 'movie' ? (positive(raw.runtime) ? durationLabel(raw.runtime) : undefined)
    : lengths.length ? durationLabel(Math.round(lengths.reduce((a, b) => a + b, 0) / lengths.length)) + ' per episode' : undefined
  const rating = raw.voteAverage
  const seen = new Set<number>()
  const seasons = list(raw.seasons).flatMap(season => {
    const number = season.seasonNumber
    if (!positive(number) || seen.has(number)) return []
    seen.add(number)
    const episodes = positive(season.episodeCount)
      ? season.episodeCount + (season.episodeCount === 1 ? ' episode' : ' episodes') : undefined
    return [{ number, label: text(season.name) || 'Season ' + number, episodes, disabled: false, status: '' }]
  })
  return {
    requestId: history && positive(raw.id) ? raw.id : undefined,
    pendingRequests: pendingRequests(media, kind, id),
    key: kind + ':' + id + (history ? ':' + raw.id : ''), kind, id,
    title: title || (kind === 'movie' ? 'Movie ' : 'Series ') + id, year, runtime,
    premiere: upcoming ? premiereLabel(date) : undefined,
    yearRange: kind === 'tv' && year && end ? year + '–' + end : undefined,
    tagline: kind === 'movie' ? text(raw.tagline) || undefined : undefined,
    overview: text(raw.overview), poster: artwork(raw.posterPath ?? media.posterPath, 'w342'),
    backdrop: artwork(raw.backdropPath, 'w1280'),
    rating: typeof rating === 'number' && rating > 0 ? Math.round(rating * 10) / 10 : undefined,
    status: (history ? requests[Number(raw.status)] : availability[Number(media.status)]) || '',
    genres: list(raw.genres).map(g => text(g.name)).filter(Boolean),
    genreItems: list(raw.genres).flatMap(g => positive(g.id) && text(g.name) ? [{ id: g.id, name: text(g.name) }] : []),
    seasons
  }
}

function editionAvailability(raw: Data, item: PickItem, is4k: boolean) {
  const media = object(raw.mediaInfo)
  const field = is4k ? 'status4k' : 'status'
  let status = availability[Number(media[field])] || ''
  const statuses = new Map<number, string>()
  const mark = (number: unknown, label: string) => {
    if (!positive(number)) return
    const prior = statuses.get(number)
    if (!prior || prior === 'Removed') statuses.set(number, label)
  }
  for (const season of [...list(raw.seasons), ...list(media.seasons)]) {
    if (season[field] != null) mark(season.seasonNumber, availability[Number(season[field])] ?? 'Unknown')
  }
  for (const request of list(media.requests)) {
    if (request.is4k !== is4k || (request.status !== 1 && request.status !== 2)) continue
    if (item.kind === 'movie' && (!status || status === 'Removed')) status = requests[request.status]
    for (const season of list(request.seasons)) {
      const state = season.status ?? request.status
      if (state === 1 || state === 2) mark(season.seasonNumber, requests[state])
    }
  }
  const seasons = item.seasons.map(season => {
    const label = statuses.get(season.number) || ''
    return { ...season, status: label, disabled: !!label && label !== 'Removed' }
  })
  return { status, seasons }
}

export function editionItem(item: PickItem, is4k: boolean) {
  return is4k && item.fourK ? { ...item, ...item.fourK } : item
}

export const connectionIssues = {
  missing: { status: 'Not configured', message: 'This Jellyfin server does not offer a Siarr Manager connection to Seerr.' },
  unlinked: { status: 'Not linked', message: 'No linked Seerr account. Ask your server owner to check Siarr Manager.' },
  expired: { status: 'Session expired', message: 'Your session has expired. Sign in again, then check the connection.' },
  denied: { status: 'Access denied', message: 'Seerr denied access. Ask your server owner to check permissions.' },
  unavailable: { status: 'Unavailable', message: 'Seerr is unavailable. You can keep browsing Jellyfin and try again later.' }
}
export type ConnectionIssue = keyof typeof connectionIssues

export function connectionStatus(state: Link | ConnectionIssue | 'checking') {
  if (state === 'checking') return { status: 'Checking…', message: 'Checking your Seerr account with Siarr Manager.' }
  if (typeof state === 'string') return connectionIssues[state]
  const movie = requestPermission(state, 'movie') || (state.requestOptions && requestPermission(state, 'movie', true))
  const tv = requestPermission(state, 'tv') || (state.requestOptions && requestPermission(state, 'tv', true))
  return { status: 'Linked', message: movie || tv
    ? 'You can browse Discover and request ' + (movie && tv ? 'movies and shows.' : movie ? 'movies.' : 'shows.')
    : 'You can browse Discover. This account has no request permission.' }
}

export function allowed(link: Link, item: PickItem, is4k = false) {
  if (item.status === 'Blocked' || (is4k && (!link.requestOptions || !item.fourK))) return false
  const edition = editionItem(item, is4k)
  return requestPermission(link, item.kind, is4k) && (item.kind === 'movie'
    ? !edition.status || edition.status === 'Removed'
    : edition.status !== 'Available' && edition.status !== 'Blocked' && edition.seasons.some(s => !s.disabled))
}

export class DiscoverError extends Error {
  readonly rejected: boolean
  readonly issue?: ConnectionIssue
  constructor(message: string, rejected = false, issue?: ConnectionIssue) {
    super(message)
    this.rejected = rejected
    this.issue = issue
  }
}

export type DiscoverShelf = {
  id: Exclude<Section, 'search' | 'requests'>
  items: PickItem[]
  more: boolean
  failed?: boolean
}

// Keep the personal TV order even when a later page arrives first. A failed
// feed can be retried separately, but a lost account invalidates every row.
export async function loadDiscoverShelves(
  feed: ReturnType<typeof seerrFor>['feed'], link: Link, signal: AbortSignal,
  cached: DiscoverShelf[], publish: (rows: DiscoverShelf[]) => void
) {
  const ids: DiscoverShelf['id'][] = ['trending', 'movies', 'movies/upcoming', 'tv', 'tv/upcoming']
  const order = ids.filter(id => link.upcoming || !id.endsWith('/upcoming'))
  const rows = new Map(cached.map(row => [row.id, row]))
  const pending = order.filter(id => !rows.has(id))
  for (let i = 0; i < pending.length && !signal.aborted; i += 2) {
    const batch = await Promise.all(pending.slice(i, i + 2).map(async id => {
      try {
        return { id, ...await feed(id, '', 1, signal) }
      } catch (error) {
        if (error instanceof DiscoverError && error.issue) throw error
        return { id, items: [], more: false, failed: true }
      }
    }))
    if (signal.aborted) return
    for (const row of batch) rows.set(row.id, row)
    publish(order.flatMap(id => rows.get(id) ?? []))
  }
}

export function seerrFor(api: Api, userId: string) {
  // Keep a submission lock even after an ambiguous network failure. Never retry a write implicitly.
  const pending = new Set<string>()
  const submitted = new Map<string, string[]>()
  const CHOICE_TTL_MS = 3_600_000
  const CHOICE_MAX = 16
  const DETAIL_TTL_MS = 3_600_000
  const DETAIL_MAX = 100
  const choiceCache = new Map<string, { value: FilterChoice[]; expiresAt: number }>()
  const detailCache = new Map<string, { value: PickItem; expiresAt: number }>()
  function peekDetail(key: string): PickItem | undefined {
    const hit = detailCache.get(key)
    if (!hit) return undefined
    if (hit.expiresAt <= Date.now()) {
      detailCache.delete(key)
      return undefined
    }
    detailCache.delete(key)
    detailCache.set(key, hit)
    return hit.value
  }
  function putDetail(key: string, value: PickItem) {
    detailCache.delete(key)
    if (detailCache.size >= DETAIL_MAX) {
      const oldest = detailCache.keys().next().value
      if (oldest !== undefined) detailCache.delete(oldest)
    }
    detailCache.set(key, { value, expiresAt: Date.now() + DETAIL_TTL_MS })
  }
  async function call(path: string, signal: AbortSignal, params?: Record<string, string | number>,
    scoped?: { expected: number; data?: CancelBody | { mediaId: number; mediaType: Kind; seasons?: number[] } | (Omit<IssueTarget, 'title'> & { problem: IssueProblem }) }) {
    const response = await api.axiosInstance.request({
      url: api.getUri('SiarrLayout/v1/seerr/' + path), method: scoped?.data ? 'POST' : 'GET',
      headers: { Authorization: api.authorizationHeader, ...(scoped ? { 'X-Siarr-Seerr-User': String(scoped.expected) } : {}) },
      params, data: scoped?.data, signal, timeout: 12000, maxRedirects: 0, fetchOptions: { redirect: 'error' },
      validateStatus: () => true
    })
    const { status, data } = response
    // Manager returns 204 for a missing link. A 404 on a title is unrelated to account state.
    const issue = status === 204 ? 'unlinked' : status === 401 ? 'expired'
      : path === 'auth/me' && status === 404 ? 'missing' : path === 'auth/me' && status === 403 ? 'denied' : undefined
    if (issue) throw new DiscoverError(connectionIssues[issue].message, true, issue)
    if (path.endsWith('/cancel') && [400, 403, 404, 409].includes(status)) {
      throw new DiscoverError('This request may have changed. Refresh My requests to check its status.', true)
    }
    if (path === 'issue' && [400, 403, 404].includes(status)) {
      throw new DiscoverError('Report refused. Check the title and your linked Seerr account.', true)
    }
    if (status === 403) throw new DiscoverError('Seerr denied access. Check permissions and request limits.', true)
    if (status === 409) throw new DiscoverError('This request could not be added. Check My requests and refresh.')
    if (status < 200 || status >= 300) throw new DiscoverError('Seerr is unavailable. Try again later.')
    return object(data)
  }
  return {
    async link(signal: AbortSignal): Promise<Link> {
      const { id, permissions, issueReporting, requestCancellation, upcoming, discoverFilters, relatedTitles, personCredits, requestOptions } = await call('auth/me', signal).catch(error => {
        if (signal.aborted || error instanceof DiscoverError && error.issue) throw error
        throw new DiscoverError(connectionIssues.unavailable.message, false, 'unavailable')
      })
      if (!positive(id) || typeof permissions !== 'number' || !Number.isSafeInteger(permissions) || permissions < 0) {
        throw new DiscoverError(connectionIssues.unavailable.message, false, 'unavailable')
      }
      return { id, permissions, issueReporting: issueReporting === true, requestCancellation: requestCancellation === true, upcoming: upcoming === true, discoverFilters: discoverFilters === true, relatedTitles: relatedTitles === true, personCredits: personCredits === true, requestOptions: requestOptions === true }
    },
    async requestOptions(link: Link, kind: Kind, signal: AbortSignal) {
      if (!supportsOptions(link, kind)) throw new DiscoverError('Request options unavailable.')
      const result = await call('request-options/' + kind, signal, undefined, { expected: link.id })
      return requestPlan(link, kind, result)
    },
    async issueTarget(item: { id: string; type: string }, signal: AbortSignal): Promise<IssueTarget> {
      const library = getLibraryApi(api)
      const unmatched = () => new DiscoverError('This title could not be matched with Seerr. Check its TMDB ID.')
      async function read(id: string, type: string) {
        if (!/^[a-f0-9]{32}$/i.test(id.replace(/-/g, ''))) throw unmatched()
        const { data } = await library.getItem({ userId, itemId: id }, { signal, timeout: 8000 })
        if (!data || data.Id !== id || data.Type !== type) throw unmatched()
        return data
      }
      if (item.type !== 'Movie' && item.type !== 'Episode') throw unmatched()
      const fresh = await read(item.id, item.type)
      let title = text(fresh.Name)
      const movie = item.type === 'Movie'
      const mediaType = movie ? 'movie' : 'tv'
      let provider = fresh.ProviderIds
      let episode: { problemSeason: number; problemEpisode: number } | undefined
      if (!movie) {
        const season = fresh.ParentIndexNumber
        const number = fresh.IndexNumber
        if (!fresh.SeriesId || season == null || !Number.isSafeInteger(season) || season < 0 || !positive(number)) {
          throw new DiscoverError('The parent series or episode numbers are missing.')
        }
        const series = await read(fresh.SeriesId, 'Series')
        provider = series.ProviderIds
        episode = { problemSeason: season, problemEpisode: number }
        title = [text(series.Name), 'S' + season + ' E' + number, title].filter(Boolean).join(' · ')
      }
      const tmdbId = Number(providerKey(movie ? 'Movie' : 'Series', provider)?.split(':')[1])
      if (!positive(tmdbId) || !title) throw unmatched()
      const details = await call(mediaType + '/' + tmdbId, signal)
      const media = object(details.mediaInfo)
      if (details.id !== tmdbId || media.tmdbId !== tmdbId || !positive(media.id) ||
        (details.mediaType != null && details.mediaType !== mediaType) ||
        (media.mediaType != null && media.mediaType !== mediaType)) throw unmatched()
      return { title, itemId: item.id, mediaType, tmdbId, mediaId: media.id, ...episode }
    },
    async report(link: Link, target: IssueTarget, problem: IssueProblem, signal: AbortSignal) {
      if (!canReport(link) || !Object.prototype.hasOwnProperty.call(issueLabels, problem)) {
        throw new DiscoverError('Issue reporting is unavailable for this account.', true)
      }
      const { itemId, mediaType, mediaId, tmdbId, problemSeason, problemEpisode } = target
      const key = ['issue', link.id, mediaType, mediaId, problemSeason, problemEpisode, problem].join(':')
      if (pending.has(key)) throw new DiscoverError('This report was already sent or is awaiting confirmation. Check Seerr.')
      pending.add(key)
      try {
        const response = await call('issue', signal, undefined, {
          expected: link.id, data: { itemId, mediaType, mediaId, tmdbId, problemSeason, problemEpisode, problem }
        })
        if (!positive(response.id)) throw new Error()
      } catch (error) {
        if (error instanceof DiscoverError && error.rejected) {
          pending.delete(key)
          throw error
        }
        throw new DiscoverError('Report status unknown. Check Seerr before reporting again.')
      }
    },

    async discoverChoices(kind: BrowseKind, group: 'genres' | 'providers', signal: AbortSignal): Promise<FilterChoice[]> {
      const cacheKey = kind + ':' + group
      const hit = choiceCache.get(cacheKey)
      if (hit && hit.expiresAt > Date.now()) {
        choiceCache.delete(cacheKey)
        choiceCache.set(cacheKey, hit)
        return hit.value
      }
      const data = await call('discover/' + kind + '/' + group, signal)
      if (!Array.isArray(data.results)) throw new DiscoverError('Seerr returned invalid filters.')
      const seen = new Set<number>()
      const result = list(data.results).flatMap(({ id, name, backdrops }) => {
        if (!positive(id) || seen.has(id) || !text(name)) return []
        seen.add(id)
        return [{ id, name: text(name), backdrop: Array.isArray(backdrops) ? artwork(backdrops[0], 'w500') : undefined }]
      })
      if (!signal.aborted && result.length) {
        choiceCache.delete(cacheKey)
        if (choiceCache.size >= CHOICE_MAX) {
          const oldest = choiceCache.keys().next().value
          if (oldest !== undefined) choiceCache.delete(oldest)
        }
        choiceCache.set(cacheKey, { value: result, expiresAt: Date.now() + CHOICE_TTL_MS })
      }
      return result
    },
    async feed(section: Section, query: string, page: number, signal: AbortSignal, filters?: DiscoverFilters) {
      const path = section === 'search' ? 'search' : section === 'requests' ? 'request' : 'discover/' + section
      const params: Record<string, string | number> = section === 'search' ? { query, page }
        : filters && (section === 'movies' || section === 'tv') ? { page, ...discoverParams(section, filters) } : { page }
      const data = await call(path, signal, params)
      if (!Array.isArray(data.results)) throw new DiscoverError('Seerr returned an invalid list.')
      const upcoming = section.endsWith('/upcoming')
      const kind = section.startsWith('movies') ? 'movie' : section.startsWith('tv') ? 'tv' : undefined
      const items = list(data.results).flatMap(raw => {
        const item = pick(raw, kind, section === 'requests', upcoming)
        if (upcoming && item?.kind !== kind) return []
        return item ? [item] : []
      })
      // History has TMDB IDs but usually omits names and artwork. Limit concurrent lookups on TVs.
      if (section === 'requests') {
        const titles = new Map<string, Promise<PickItem | undefined>>()
        for (let offset = 0; offset < items.length && !signal.aborted; offset += 4) {
          await Promise.all(items.slice(offset, offset + 4).map(async (entry, index) => {
            const path = entry.kind + '/' + entry.id
            const cached = peekDetail(entry.kind + ':' + entry.id)
            const lookup = cached ? Promise.resolve(cached)
              : titles.get(path) ?? call(path, signal).then(data => pick(data, entry.kind)).catch(() => undefined)
            titles.set(path, lookup)
            const title = await lookup
            if (title?.kind === entry.kind && title.id === entry.id) {
              items[offset + index] = { ...title, key: entry.key, status: entry.status, requestId: entry.requestId }
            }
          }))
        }
      }
      return { items, more: page < 100 && page < Number(data.totalPages ?? object(data.pageInfo).pages) }
    },
    async related(item: PickItem, signal: AbortSignal): Promise<RelatedRow[]> {
      const rows: RelatedRow[] = [
        { id: 'similar', label: 'Similar', items: [] },
        { id: 'recommendations', label: 'Recommended', items: [] }
      ]
      await Promise.all(rows.map(async row => {
        try {
          const data = await call(item.kind + '/' + item.id + '/' + row.id, signal, { page: 1 })
          const seen = new Set([item.id])
          for (const raw of list(data.results)) {
            const title = pick(raw, item.kind)
            if (!title || title.kind !== item.kind || seen.has(title.id)) continue
            seen.add(title.id)
            row.items.push(title)
            if (row.items.length === 20) break
          }
        } catch (error) {
          // A missing shelf is optional. An expired or removed account invalidates both.
          if (signal.aborted || error instanceof DiscoverError && error.issue) throw error
        }
      }))
      return rows.filter(row => row.items.length)
    },
    async filmography(person: Pick<DiscoverPerson, 'id'>, signal: AbortSignal): Promise<PickItem[]> {
      if (!positive(person.id)) throw new DiscoverError('Person unavailable.')
      const data = await call('person/' + person.id + '/combined_credits', signal)
      if (data.id !== person.id || !Array.isArray(data.cast) || !Array.isArray(data.crew)) {
        throw new DiscoverError('Credits unavailable.')
      }
      const unique = new Map<string, { item: PickItem; date: string }>()
      for (const row of [...list(data.cast), ...list(data.crew)]) {
        if (row.adult === true || row.job === 'Thanks' || row.character === 'Thanks') continue
        const item = pick(row)
        if (!item) continue
        // Movie and TV IDs are separate namespaces, even in one person's credits.
        const date = text(item.kind === 'movie' ? row.releaseDate : row.firstAirDate)
        const previous = unique.get(item.key)
        if (!previous || previous.date < date) unique.set(item.key, { item, date })
      }
      return [...unique.values()].sort((a, b) => b.date.localeCompare(a.date)).map(entry => entry.item)
    },
    cachedDetail(item: Pick<PickItem, 'kind' | 'id' | 'requestId' | 'premiere'>): PickItem | undefined {
      const cached = peekDetail(item.kind + ':' + item.id)
      if (!cached) return undefined
      if (item.requestId != null || (item.premiere && !cached.premiere)) {
        return { ...cached, ...(item.requestId != null ? { requestId: item.requestId } : undefined),
          ...(item.premiere && !cached.premiere ? { premiere: item.premiere } : undefined) }
      }
      return cached
    },
    async detail(item: PickItem, signal: AbortSignal) {
      const cacheKey = item.kind + ':' + item.id
      const data = await call(item.kind + '/' + item.id, signal)
      const result = pick(data, item.kind, false, !!item.premiere)
      if (!result || result.kind !== item.kind || result.id !== item.id) throw new DiscoverError('Title unavailable.')
      result.fourK = editionAvailability(data, result, true)
      Object.assign(result, editionAvailability(data, result, false))
      if (data.relatedVideos) result.trailers = remoteTrailers(list(data.relatedVideos)
        .filter(video => video.type === 'Trailer').map(video => ({ name: text(video.name), url: text(video.url) })))
      if (data.credits) result.people = peopleFor(object(data.credits))
      if (!signal.aborted) putDetail(cacheKey, result)
      // A history entry must never surface a different request for the same title.
      if (item.requestId != null) result.requestId = item.requestId
      return result
    },
    async local(item: PickItem, signal: AbortSignal) {
      const type = item.kind === 'movie' ? 'Movie' : 'Series'
      const result = await getLibraryApi(api).getItems({ userId, recursive: true, includeItemTypes: [type],
        searchTerm: item.title, fields: ['ProviderIds'], limit: 40 }, { signal })
      return result.data.Items?.find(entry => entry.Type === type && entry.LocationType !== 'Virtual' &&
        providerKey(entry.Type, entry.ProviderIds) === item.kind + ':' + item.id)?.Id
    },
    async cancelRequest(link: Link, item: PickItem, requestId: number, signal: AbortSignal) {
      const target = cancellationOptions(link, item).find(request => request.id === requestId)
      if (!target) throw new DiscoverError('This request can no longer be cancelled.', true)
      const key = 'cancel:' + link.id + ':' + requestId
      if (pending.has(key)) throw new DiscoverError('Cancellation already sent. Check My requests.')
      pending.add(key)
      try {
        const data = await call('request/' + requestId + '/cancel', signal, undefined, {
          expected: link.id, data: {
            mediaType: item.kind, tmdbId: item.id, is4k: target.is4k, seasons: target.seasons
          }
        })
        if (data.id !== requestId) throw new Error()
        detailCache.delete(item.kind + ':' + item.id)
        // Only release submission locks for the exact request that Manager confirmed.
        const created = link.id + ':' + requestId
        submitted.get(created)?.forEach(lock => pending.delete(lock))
        submitted.delete(created)
      } catch (error) {
        if (error instanceof DiscoverError && error.rejected) {
          pending.delete(key)
          throw error
        }
        throw new DiscoverError('Cancellation status unknown. Check My requests before trying again.')
      }
    },
    async submit(link: Link, item: PickItem, seasons: number[], signal: AbortSignal, plan?: RequestPlan) {
      const is4k = !!plan?.is4k
      const edition = editionItem(item, is4k)
      const fields = requestFields(link, item.kind, plan)
      const numbers = [...new Set(seasons)].sort((a, b) => a - b)
      if (!allowed(link, item, is4k) || (item.kind === 'tv' ? !numbers.length ||
        numbers.length > maxRequestSeasons || numbers.some(n => !edition.seasons.some(s => s.number === n && !s.disabled)) : numbers.length > 0)) {
        throw new DiscoverError('Check your permissions and season selection.')
      }
      const keys = (numbers.length ? numbers : [0]).map(n => [link.id, item.kind, item.id, is4k, n].join(':'))
      if (keys.some(key => pending.has(key))) throw new DiscoverError('Already submitted. Check My requests before trying again.')
      keys.forEach(key => pending.add(key))
      try {
        const data = await call('request', signal, undefined, { expected: link.id, data: {
          mediaId: item.id, mediaType: item.kind, ...fields, ...(numbers.length ? { seasons: numbers } : {})
        } })
        if (!positive(data.id)) throw new Error()
        detailCache.delete(item.kind + ':' + item.id)
        submitted.set(link.id + ':' + data.id, keys)
      } catch (error) {
        if (error instanceof DiscoverError) {
          if (error.rejected) keys.forEach(key => pending.delete(key))
          throw error
        }
        throw new DiscoverError('Request status unknown. Check My requests before trying again.')
      }
    }
  }
}
