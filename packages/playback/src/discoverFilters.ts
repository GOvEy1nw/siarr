export type BrowseKind = 'movies' | 'tv'
export type FilterChoice = { id: number; name: string; backdrop?: string }
export type DiscoverFilters = {
  sort: 'popularity' | 'date' | 'title' | 'vote_average'
  ascending: boolean
  genre: number[]
  watchProviders: number[]
  certification: string[]
  status: number[]
  voteAverageGte?: number
}

export function defaultFilters(locked?: FilterChoice): DiscoverFilters {
  return {
    sort: 'popularity', ascending: false, genre: locked ? [locked.id] : [],
    watchProviders: [], certification: [], status: []
  }
}

export function discoverParams(kind: BrowseKind, filters: DiscoverFilters) {
  const tv = kind === 'tv'
  const { sort, ascending, genre, watchProviders, voteAverageGte, certification, status } = filters
  const field = sort === 'date' ? tv ? 'first_air_date' : 'release_date'
    : sort === 'title' ? tv ? 'original_name' : 'original_title' : sort
  const params: Record<string, string | number> = { sortBy: field + (ascending ? '.asc' : '.desc') }
  if (genre.length) params.genre = genre.join(',')
  if (watchProviders.length) params.watchProviders = watchProviders.join(',')
  if (voteAverageGte) params.voteAverageGte = voteAverageGte
  if (certification.length) params.certification = certification.join('|')
  if (tv && status.length) params.status = status.join('|')
  return params
}
