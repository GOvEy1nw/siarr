export const wallSortLabels = {
  SortName: 'Title', PremiereDate: 'Release date', DateCreated: 'Date added',
  DateLastContentAdded: 'Latest episode added', DatePlayed: 'Last played', SeriesDatePlayed: 'Last played',
  CommunityRating: 'Community rating', CriticRating: 'Critic rating', OfficialRating: 'Age rating',
  Runtime: 'Runtime', PlayCount: 'Play count', Random: 'Random'
}
export type WallSort = keyof typeof wallSortLabels
export type WallOptions = {
  sort: WallSort
  descending: boolean
  played: 'any' | 'watched' | 'unwatched'
  favorites: boolean
  rating: number
  facets?: WallFacets
}
export const defaultWallOptions: WallOptions = {
  sort: 'PremiereDate', descending: true, played: 'any', favorites: false, rating: 0
}

const movieSorts: WallSort[] = ['SortName', 'PremiereDate', 'DateCreated', 'DatePlayed', 'CommunityRating',
  'CriticRating', 'OfficialRating', 'Runtime', 'PlayCount', 'Random']
const seriesSorts: WallSort[] = ['SortName', 'PremiereDate', 'DateCreated', 'DateLastContentAdded',
  'SeriesDatePlayed', 'CommunityRating', 'CriticRating', 'OfficialRating', 'Random']

export function wallSorts(series: boolean) {
  return series ? seriesSorts : movieSorts
}

export function wallQuickSorts(sorts: WallSort[]) {
  return [
    { label: 'Released', sort: 'PremiereDate', descending: true },
    { label: 'Added', sort: sorts.includes('DateLastContentAdded') ? 'DateLastContentAdded' : 'DateCreated', descending: true },
    { label: 'Name', sort: 'SortName', descending: false },
    { label: 'Random', sort: 'Random', descending: false }
  ] as const
}

export const facetLabels = {
  genre: 'Genre', studio: 'Studio', age: 'Age rating', video: 'Video type', year: 'Year', decade: 'Decade'
}
export type WallFacet = keyof typeof facetLabels
export type WallFacets = Partial<Record<WallFacet, string[]>>
export type WallChoices = Partial<Record<WallFacet, { id: string; label: string }[]>>
export const videoChoices = ['4K', 'HD', 'SD', '3D', 'BluRay', 'Dvd'].map(id => ({
  id, label: id === 'BluRay' ? 'Blu-ray' : id === 'Dvd' ? 'DVD' : id
}))

export function wallCategories(inGenre: boolean): WallFacet[] {
  return [inGenre ? 'studio' : 'genre', 'age', 'video', 'year', 'decade']
}

export function facetCount(value: WallOptions) {
  return Object.values(value.facets ?? {}).filter(ids => ids?.length).length
}

function validFacet(field: WallFacet, id: string) {
  if (typeof id !== 'string' || !id.trim() || id.includes(',')) return false
  if (field === 'year' || field === 'decade') return /^[1-9]\d{3}$/.test(id) && (field !== 'decade' || id.endsWith('0'))
  if (field === 'video') return videoChoices.some(option => option.id === id)
  return field === 'age' ? id.length <= 128 : /^[a-z0-9-]{1,64}$/i.test(id)
}

export function toggleFacet(value: WallOptions, field: WallFacet, id: string) {
  const selected = value.facets?.[field] ?? []
  const next = selected.filter(entry => entry !== id)
  if (!selected.includes(id)) {
    // Jellyfin exposes HD/SD as a single boolean, and 4K cannot be SD.
    if (field === 'video') {
      if (id === 'SD') return setFacet(value, field, [...next.filter(v => v !== 'HD' && v !== '4K'), id])
      if (id === 'HD' || id === '4K') return setFacet(value, field, [...next.filter(v => v !== 'SD'), id])
    }
    next.push(id)
  }
  return setFacet(value, field, next)
}

export function setFacet(value: WallOptions, field: WallFacet, ids: string[]): WallOptions {
  const facets = { ...value.facets }
  if (ids.length) facets[field] = ids
  else delete facets[field]
  return { ...value, facets }
}

export function wallFilters(value?: WallOptions, genre?: string) {
  const filters = value?.facets
  const video = filters?.video ?? []
  const videoTypes = video.filter((id): id is 'Dvd' | 'BluRay' => id === 'Dvd' || id === 'BluRay')
  const years = new Set(filters?.year?.map(Number))
  for (const decade of filters?.decade ?? []) {
    for (let i = 0; i < 10; i++) years.add(Number(decade) + i)
  }
  return {
    genreIds: genre ? [genre] : filters?.genre, studioIds: genre ? filters?.studio : undefined,
    officialRatings: filters?.age, years: years.size ? [...years] : undefined,
    isHd: video.includes('HD') ? true : video.includes('SD') ? false : undefined,
    is4K: video.includes('4K') || undefined, is3D: video.includes('3D') || undefined,
    videoTypes: videoTypes.length ? videoTypes : undefined
  }
}

export type WallSettings = {
  [key: `library:${string}`]: WallOptions
  hideWatched?: boolean
}

// The shared shortcut temporarily overrides the wall's own watched-state filter.
export function effectiveWallOptions(value: WallOptions, hideWatched = false): WallOptions {
  return hideWatched ? { ...value, played: 'unwatched' } : value
}

export function parseWallSettings(raw: string | null): WallSettings {
  const result: WallSettings = {}
  try {
    const saved = JSON.parse(raw ?? '{}')
    if (saved?.hideWatched === true) result.hideWatched = true
    for (const [key, value] of Object.entries(saved as Record<string, WallOptions>)) {
      if (!key.startsWith('library:') || !value || !Object.prototype.hasOwnProperty.call(wallSortLabels, value.sort) ||
          typeof value.descending !== 'boolean' || typeof value.favorites !== 'boolean' ||
          !['any', 'watched', 'unwatched'].includes(value.played) ||
          !Number.isInteger(value.rating) || value.rating < 0 || value.rating > 10) continue
      const wallKey = key as `library:${string}`
      result[wallKey] = { sort: value.sort, descending: value.descending, favorites: value.favorites,
        played: value.played, rating: value.rating }
      for (const field of wallCategories(key.includes(':genre:'))) {
        const ids = value.facets?.[field]
        if (!Array.isArray(ids)) continue
        const valid = [...new Set(ids.filter(id => validFacet(field, id)))]
        if (valid.length) result[wallKey] = setFacet(result[wallKey], field, valid)
      }
    }
  } catch { /* Use defaults when the saved preferences are unavailable. */ }
  return result
}

// Jellyfin's Random sort reshuffles each request. Shuffle stable pages and their positions
// once per open wall, keeping only indices so large libraries need no full catalogue download.
export type WallShuffle = { pages?: number[]; positions: Map<number, number[]> }

function shuffled(count: number) {
  const order = Array.from({ length: count }, (_, index) => index)
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    const swap = order[i]
    order[i] = order[j]
    order[j] = swap
  }
  return order
}

export async function randomWall<T>(shuffle: WallShuffle, start: number, retained: number, size: number,
  fetchPage: (offset: number) => Promise<{ Items?: T[] | null; TotalRecordCount?: number }>) {
  const items: T[] = []
  let cursor = start
  const first = !shuffle.pages || !start ? await fetchPage(0) : undefined
  if (first) {
    const count = Math.ceil((first.TotalRecordCount ?? first.Items?.length ?? 0) / size)
    if (shuffle.pages?.length !== count) {
      shuffle.pages = shuffled(count)
      shuffle.positions.clear()
    }
  }
  const pages = shuffle.pages ?? []
  while (cursor < pages.length * size && cursor < Math.max(start + size, retained)) {
    const offset = pages[cursor / size] * size
    const rows = (!offset && first ? first : await fetchPage(offset)).Items ?? []
    let order = shuffle.positions.get(offset)
    if (order?.length !== rows.length) {
      order = shuffled(rows.length)
      shuffle.positions.set(offset, order)
    }
    for (const index of order) items.push(rows[index])
    cursor += size
  }
  return { items, next: cursor < pages.length * size ? cursor : undefined }
}
