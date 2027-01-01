export type RemoteTrailer = { name: string; url: string }

export function remoteTrailers(videos: RemoteTrailer[]) {
  const trailers = new Map<string, RemoteTrailer>()
  for (const { name, url } of videos) {
    // Only hand a canonical video link to Android, never a provider-supplied intent or redirect.
    const id = /^https:\/\/(?:(?:www\.)?youtube\.com\/watch\?v=|youtu\.be\/)([\w-]{11})$/.exec(url)?.[1]
    if (id && name && !trailers.has(id)) trailers.set(id, { name, url: 'https://www.youtube.com/watch?v=' + id })
  }
  return [...trailers.values()]
}

function priority({ name }: RemoteTrailer) {
  if (/official (theatrical )?trailer/i.test(name)) return 0
  if (/teaser/i.test(name)) return 3
  return /trailer/i.test(name) ? 1 : 2
}

export function movieTrailers(videos: { Name?: string | null; Url?: string | null }[]) {
  return remoteTrailers(videos.map(video => ({
    name: typeof video?.Name === 'string' && video.Name.trim() ? video.Name.trim() : 'Trailer',
    url: typeof video?.Url === 'string' ? video.Url.trim() : ''
  })).sort((a, b) => priority(a) - priority(b) || a.name.localeCompare(b.name)))
}
