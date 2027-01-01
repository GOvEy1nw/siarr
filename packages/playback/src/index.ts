import { Api } from '@jellyfin/sdk'
import { getAuthenticationApi, getLibraryApi, getMediaInfoApi, getMediaSegmentApi, getShowApi, getSessionApi, getUserApi } from '@jellyfin/sdk/lib/utils/api/index.js'
import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto'
import axios from 'axios'
import { diagnostics } from './diagnostics.ts'
import { quickConnectApproval, userOptions, type UserOptions } from './authentication.ts'
import { bitrateLabel, defaultPlayerSettings, type PlayerSettings } from './controls.ts'
import { remoteSubtitles, serverLanguages } from './remoteSubtitles.ts'
import { dvFallbackRanges, videoRange, type NativeHdr, type HdrOverrides } from './videoRange.ts'
import { debugTrackList, playbackInformation, transcodeDetails } from './playbackInformation.ts'
import { seerrFor } from './seerr.ts'
import type { LayoutStore } from './layout.ts'
import { libraryFor } from './library.ts'
import { navigationFor, timelineFor, type Timeline } from './timeline.ts'
import { playbackPicks } from './playbackPicks.ts'
import { embeddedAudio, preferredTracks, previewTracks, trackDefaults, type TrackPreferences } from './trackPreferences.ts'
import { androidContainers, extraAudioCodecs, mpvAudioCodecs, mpvContainers, onlyForced, canCopyAudio, fileAudioIndex, moviePlayback, movieSources, trackOptions, type DeviceAudio, type LocalAudio, type MovieSource, type Option, type MovieStart } from './movieOptions.ts'

type EpisodeQueue = { entries: Title[]; seen: Set<string>; offset?: number; first?: string }
export type Title = {
  queue?: EpisodeQueue; timeline?: Timeline; id: string; name: string; resume: number
  // Launch-only override. Carry through version selection and same-item retries, never into saved picks.
  playWith?: 'exo' | 'transcode' | { external: string }
  fromStart?: boolean; startPaused?: boolean; title?: string; episodeHeading?: string; versionCount?: number
  type?: string; seriesId?: string; seasonId?: string; markerId?: string; duration?: number
}
export type Marker = { type: 'Intro' | 'Recap' | 'Outro' | 'Commercial' | 'Preview'; start: number; end: number }

function titles(items: BaseItemDto[] = []): Title[] {
  return items.flatMap(item => item.Id ? [{
    id: item.Id, name: [item.SeriesName, item.Name].filter(Boolean).join(' · ') || 'Untitled',
    versionCount: item.MediaSourceCount ?? 1,
    resume: seconds(item.UserData?.PlaybackPositionTicks ?? 0),
    type: item.Type ?? undefined,
    seriesId: item.Type === 'Episode' ? item.SeriesId ?? undefined : undefined,
    seasonId: item.Type === 'Episode' ? item.SeasonId ?? item.ParentId ?? undefined : undefined,
    duration: seconds(item.RunTimeTicks ?? 0)
  }] : [])
}
function availableEpisode(row: BaseItemDto, seriesId: string) {
  return !!row.Id && row.Type === 'Episode' && row.SeriesId === seriesId && !row.IsPlaceHolder && !row.IsFolder &&
    row.LocationType !== 'Virtual' && row.LocationType !== 'Offline' && row.PlayAccess !== 'None' && row.MediaSourceCount !== 0
}

function queueTitle(row: BaseItemDto): Title {
  const item = titles([row])[0]
  const number = row.IndexNumber == null ? '' :
    (row.ParentIndexNumber == null ? '' : 'S' + String(row.ParentIndexNumber).padStart(2, '0')) +
    'E' + String(row.IndexNumber).padStart(2, '0')
  return { ...item, title: row.SeriesName || item.name, episodeHeading: [number, row.Name].filter(Boolean).join(' ') || item.name }
}

export type VersionChoice = {
  item: Title
  versions: ({ id: string; label: string } & TrackSelection)[]
  lastId?: string
}
const ticks = 10_000_000
export const seconds = (value: number) => Math.max(0, value) / ticks

export type TrackSelection = { audio?: number; subtitle?: number; burn?: boolean; onlyForced?: boolean; libass?: boolean }
export type SupportedVideoCodec = 'hevc' | 'av1' | 'h264' | 'vp9' | 'vp8' | 'mpeg2video' | 'mpeg' | 'mpeg4' | 'vc1'
export type VideoSupport = (video: {
  codec: SupportedVideoCodec; hardwareOnly?: boolean; width: number; height: number; fps: number; bitDepth: number; bitrate: number; hdr?: NativeHdr
  dvLevel?: number; overrideDisplay?: boolean; requireDvConverter?: boolean
}) => Promise<boolean | NativeHdr>

function normalizeVideoCodec(codec?: string | null): SupportedVideoCodec | undefined {
  switch (codec?.toLowerCase()) {
    case 'hevc': case 'h265': case 'h.265': return 'hevc'
    case 'av1': return 'av1'
    case 'h264': case 'avc': case 'h.264': return 'h264'
    case 'vp9': return 'vp9'
    case 'vp8': return 'vp8'
    case 'mpeg2video': case 'mpeg2': return 'mpeg2video'
    case 'mpeg': return 'mpeg'
    case 'mpeg4': case 'mp4v': case 'xvid': case 'divx': return 'mpeg4'
    case 'vc1': case 'wmv3': return 'vc1'
    default: return undefined
  }
}

export type Platform = 'web' | 'android' | 'apple'
export type WebCapabilities = {
  containers?: readonly string[]
  audio?: LocalAudio
  extraAudio?: readonly string[]
  hdr?: boolean
}

export class BitrateLimitError extends Error {}
export class HdrConversionError extends Error {}
export class AudioConversionError extends Error {}

// Jellyfin returns /videos/... even when hosted below a reverse-proxy prefix.
function playlistUrl(api: Api, path: string) {
  const base = new URL(api.basePath + '/')
  const url = new URL(path, base)
  if (url.origin !== base.origin || url.username || url.password || !url.pathname.endsWith('.m3u8')) {
    throw new Error('Invalid Jellyfin playlist')
  }
  if (!url.pathname.startsWith(base.pathname)) {
    url.pathname = base.pathname + url.pathname.replace(/^\/+/, '')
  }
  // Use the current session's credentials only, and keep native URLs token-free.
  for (const key of [...url.searchParams.keys()]) {
    if (/^api_?key$/i.test(key)) url.searchParams.delete(key)
  }
  return url.href
}

export async function connect(server: string, username: string, password: string, device: string, platform: Platform = 'web', supports?: VideoSupport) {
  const url = new URL(server.trim())
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Invalid Jellyfin base address')
  }
  // A fresh ID prevents two simultaneous probes from taking over the same session.
  const api = new Api(url.href.replace(/\/+$/, ''), { name: 'Siarr', version: '0.1.0' },
    { name: device, id: 'siarr-' + Date.now() + '-' + Math.random().toString(36).slice(2) },
    '', axios.create({
      timeout: 15_000,
      adapter: 'fetch',
      withCredentials: false,
      maxRedirects: 0,
      fetchOptions: { redirect: 'error' }
    }))
  const { data } = await getAuthenticationApi(api).authenticateUserByName({
    authenticateUserByName: { Username: username.trim(), Pw: password }
  })
  const userId = data.User?.Id
  if (!userId || !api.accessToken) throw new Error('Sign-in failed')
  return buildClient(api, userId, userOptions(data.User), platform, supports)
}

function copiesVideo(params: URLSearchParams, codec: string) {
  const reasons = params.get('TranscodeReasons')?.split(',') ?? []
  return (params.get('allowVideoStreamCopy') ?? params.get('AllowVideoStreamCopy')) !== 'false' &&
    reasons.length > 0 && params.get('VideoCodec') === codec &&
    reasons.every(r => ['ContainerNotSupported', 'AudioCodecNotSupported', 'AudioChannelsNotSupported', 'DirectPlayError'].includes(r))
}

export function buildClient(api: Api, userId: string, options: UserOptions, platform: Platform, supports?: VideoSupport, layoutStore?: LayoutStore, nativeAss = false, webCapabilities?: WebCapabilities) {
  const { audioConversionDenied } = options
  // Keep only playback metadata. Fetch another page when the last queued episode opens.
  async function unwatchedAt(seriesId: string, queue: EpisodeQueue, index: number, signal: AbortSignal): Promise<Title | undefined> {
    const limit = 100
    while (!queue.entries[index] && queue.offset != null && !signal.aborted) {
      const startIndex = queue.offset
      const { data } = await getShowApi(api).getEpisodes({
        userId, seriesId, startIndex, limit, isMissing: false, fields: ['MediaSourceCount'],
        enableImages: false, enableUserData: true
      }, { signal, timeout: 6000 })
      if (signal.aborted) return
      const page = data.Items ?? []
      const end = startIndex + page.length
      // Stop on servers that ignore paging instead of requesting the same page repeatedly.
      if (!page.length || (startIndex && queue.first === page[0]?.Id)) {
        queue.offset = undefined
        break
      }
      queue.first = page[0]?.Id
      queue.offset = (data.TotalRecordCount != null ? end < data.TotalRecordCount : page.length === limit) ? end : undefined
      for (const row of page) {
        if (!row.Id || !availableEpisode(row, seriesId) || row.UserData?.Played !== false || queue.seen.has(row.Id)) continue
        queue.seen.add(row.Id)
        queue.entries.push(queueTitle(row))
      }
    }
    const entry = queue.entries[index]
    if (entry) return { ...entry, queue, resume: 0, fromStart: true }
  }

  const sessions = getSessionApi(api)
  let playerKey = 0
  let deviceAudio: DeviceAudio = false
  let nativeTrackSelection = false
  async function localAudio(): Promise<LocalAudio> {
    if (platform === 'apple') return 'apple'
    if (platform === 'web') return webCapabilities?.audio ?? false
    // Recheck before each selection. Bluetooth or a failed sink can change the route mid-session.
    if (typeof deviceAudio === 'boolean' || Array.isArray(deviceAudio)) return !!deviceAudio
    const ac3 = await deviceAudio.canPassAc3().catch(() => false)
    if (!ac3) return false
    const eac3 = await deviceAudio.canPassEac3?.().catch(() => false)
    return eac3 ? 'dolby' : 'ac3'
  }
  let directAudio: string[] = platform === 'web' && webCapabilities?.extraAudio
    ? extraAudioCodecs.filter(codec => webCapabilities.extraAudio!.includes(codec)) : []
  let localTracks: TrackPreferences | undefined
  let defaults = trackDefaults(options.trackProfile)
  const picks = playbackPicks()
  const libass = nativeAss && platform === 'android'
  let assMode: PlayerSettings['assMode'] = libass ? 'libass' : 'server'
  let mpvEnabled = false
  const libraryOptions = { ...options, localAudio, directAudio: () => directAudio, libass }
  let maxBitrate = defaultPlayerSettings.maxBitrate
  let convertHdr = false
  let hdrOverrides: HdrOverrides = {}
  let dolby: { convertDv7?: boolean; preferDv?: boolean; allowInvalidDv?: boolean } = {}
  return {
    picks,
    quickConnect: quickConnectApproval(api, userId),
    diagnostics: diagnostics(api),
    trackLanguages: {
      get profile() { return trackDefaults(libraryOptions.trackProfile) },
      preview: (source: MovieSource, audio?: Option) => previewTracks(source, audio, defaults),
      load: (signal: AbortSignal) => serverLanguages(api, signal)
    },
    async refreshProfile(signal: AbortSignal) {
      const { data: user } = await getUserApi(api).getCurrentUser({ signal, timeout: 6000 })
      if (signal.aborted || user?.Id !== userId || !user.Configuration || typeof user.Configuration !== 'object' ||
          Array.isArray(user.Configuration) ||
          user.Policy?.IsDisabled === true || user.Policy?.EnableMediaPlayback === false) return false
      const next = userOptions(user)
      const previous = libraryOptions.trackProfile
      if (libraryOptions.hidePlayedInLatest === next.hidePlayedInLatest &&
          previous?.AudioLanguagePreference === next.trackProfile?.AudioLanguagePreference &&
          previous?.SubtitleLanguagePreference === next.trackProfile?.SubtitleLanguagePreference &&
          previous?.SubtitleMode === next.trackProfile?.SubtitleMode) return false
      libraryOptions.hidePlayedInLatest = next.hidePlayedInLatest
      libraryOptions.trackProfile = next.trackProfile
      defaults = trackDefaults(next.trackProfile, localTracks)
      return true
    },
    setLocalAudio(enabled: DeviceAudio, selectFileAudio = false) {
      nativeTrackSelection = platform === 'android' && selectFileAudio
      deviceAudio = platform === 'android' ? enabled : false
      directAudio = platform === 'android' && Array.isArray(enabled)
        ? extraAudioCodecs.filter(codec => enabled.includes(codec))
        : platform === 'web' && webCapabilities?.extraAudio
          ? extraAudioCodecs.filter(codec => webCapabilities.extraAudio!.includes(codec))
          : []
    },
    setTrackPreferences(settings: TrackPreferences & { assMode?: PlayerSettings['assMode']; preferMpv?: boolean }, mpvAvailable = false) {
      mpvEnabled = platform === 'android' && mpvAvailable && settings.preferMpv === true
      localTracks = settings
      defaults = trackDefaults(libraryOptions.trackProfile, settings)
      assMode = libass ? settings.assMode ?? 'libass' : 'server'
    },
    setConvertHdr(enabled: boolean, overrides: HdrOverrides = {}, options: typeof dolby = {}) {
      convertHdr = enabled
      hdrOverrides = overrides
      dolby = { convertDv7: options.convertDv7, preferDv: options.preferDv, allowInvalidDv: options.allowInvalidDv }
    },
    setMaxBitrate(value: number) { maxBitrate = value },
    platform,
    server: api.basePath,
    library: libraryFor(api, userId, layoutStore, platform, libraryOptions),
    seerr: seerrFor(api, userId),
    iptvProfile: JSON.stringify([api.basePath, userId]),
    logout() {
      return sessions.reportSessionEnded()
    },
    async iptvSettings(signal: AbortSignal): Promise<unknown> {
      const response = await api.axiosInstance.get(api.getUri('SiarrLayout/v1/iptv'), {
        headers: { Authorization: api.authorizationHeader }, signal,
        validateStatus: status => status === 200 || status === 204 || status === 404
      })
      return response.status === 200 ? response.data : undefined
    },
    async titles(): Promise<Title[]> {
      const { data } = await getLibraryApi(api).getItems({
        userId, recursive: true, includeItemTypes: ['Movie', 'Episode', 'Video'],
        fields: ['MediaSourceCount'], enableUserData: true, sortBy: ['DateCreated'], sortOrder: ['Descending'], limit: 60
      })
      return titles(data.Items ?? [])
    },
    async navigation(item: Title, sourceId: string, signal: AbortSignal) {
      const itemId = item.markerId ?? item.id
      let timeline = item.timeline
      if (!timeline) {
        const { data } = await getLibraryApi(api).getItem({ itemId, userId }, { signal })
        if (data.Id !== itemId) throw new Error('Unexpected timeline item')
        timeline = timelineFor(api, data)
      }
      return navigationFor(api, item.id, sourceId, timeline)
    },
    async markers(item: Title, signal: AbortSignal): Promise<Marker[]> {
      const itemId = item.markerId ?? item.id
      const { data } = await getMediaSegmentApi(api).getItemSegments({ itemId }, { signal })
      return (data.Items ?? []).flatMap<Marker>(segment => {
        const { Type: type, StartTicks: start, EndTicks: end, ItemId } = segment
        if ((ItemId && ItemId !== itemId) || !type || type === 'Unknown' || !['Intro', 'Recap', 'Outro', 'Commercial', 'Preview'].includes(type) ||
            typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start) ||
            !Number.isFinite(end) || start < 0 || end <= start) return []
        return [{ type, start: seconds(start), end: seconds(end) }]
      }).sort((a, b) => a.start - b.start)
    },
    firstUnwatched(seriesId: string, signal: AbortSignal) {
      return unwatchedAt(seriesId, { entries: [], seen: new Set(), offset: 0 }, 0, signal)
    },
    async seriesTarget(seriesId: string, signal: AbortSignal): Promise<Title | undefined> {
      const upcoming = await getShowApi(api).getNextUp({
        userId, seriesId, limit: 1, enableResumable: true,
        fields: ['MediaSourceCount'], enableImages: false, enableUserData: true
      }, { signal, timeout: 4000 }).catch(() => undefined)
      if (signal.aborted) return
      const next = upcoming?.data.Items?.find(row => availableEpisode(row, seriesId))
      if (next) return queueTitle(next)
      const unwatched = await unwatchedAt(seriesId, { entries: [], seen: new Set(), offset: 0 }, 0, signal).catch(() => undefined)
      if (signal.aborted || unwatched) return unwatched
      const { data } = await getShowApi(api).getEpisodes({
        userId, seriesId, limit: 1, isMissing: false,
        fields: ['MediaSourceCount'], enableImages: false, enableUserData: true
      }, { signal, timeout: 6000 })
      if (signal.aborted) return
      const first = data.Items?.find(row => availableEpisode(row, seriesId))
      return first ? { ...queueTitle(first), resume: 0, fromStart: true } : undefined
    },
    async shuffledEpisodes(seriesId: string, signal: AbortSignal): Promise<Title | undefined> {
      const { data } = await getLibraryApi(api).getItems({
        userId, parentId: seriesId, recursive: true, includeItemTypes: ['Episode'],
        sortBy: ['Random'], limit: 100, isMissing: false, fields: ['MediaSourceCount'],
        enableImages: false, enableUserData: true
      }, { signal, timeout: 6000 })
      if (signal.aborted) return
      const queue: EpisodeQueue = { entries: [], seen: new Set() }
      for (const row of data.Items ?? []) {
        if (!row.Id || !availableEpisode(row, seriesId) || queue.seen.has(row.Id)) continue
        queue.seen.add(row.Id)
        queue.entries.push(queueTitle(row))
      }
      const entry = queue.entries[0]
      if (entry) return { ...entry, queue, resume: 0, fromStart: true }
    },
    async collectionTarget(boxSetId: string, shuffle: boolean, signal: AbortSignal,
      options?: { sort?: 'PremiereDate' | 'SortName' | 'CommunityRating' | 'DateCreated'; descending?: boolean; played?: 'any' | 'unwatched' | 'watched' }): Promise<Title | undefined> {
      const sort = options?.sort ?? 'PremiereDate'
      const { data } = await getLibraryApi(api).getItems({
        userId, parentId: boxSetId, recursive: true, includeItemTypes: ['Movie', 'Episode', 'Video'],
        sortBy: shuffle ? ['Random'] : [sort, 'SortName'],
        sortOrder: shuffle ? undefined : [options?.descending ? 'Descending' : 'Ascending'],
        isPlayed: options?.played === 'watched' ? true : options?.played === 'unwatched' ? false : undefined,
        limit: 100, isMissing: false, fields: ['MediaSourceCount'], enableImages: false, enableUserData: true
      }, { signal, timeout: 6000 })
      if (signal.aborted) return
      const queue: EpisodeQueue = { entries: [], seen: new Set() }
      for (const row of data.Items ?? []) {
        if (!row.Id || row.LocationType === 'Virtual' || row.PlayAccess === 'None' ||
            (row.Type !== 'Movie' && row.Type !== 'Episode' && row.Type !== 'Video') || queue.seen.has(row.Id)) continue
        queue.seen.add(row.Id)
        queue.entries.push(queueTitle(row))
      }
      const entry = queue.entries[0]
      if (entry) return { ...entry, queue, resume: 0, fromStart: true }
    },
    async upcomingEpisodes(item: Title, signal: AbortSignal) {
      const { seriesId, queue } = item
      if (signal.aborted || (!queue && (!seriesId || item.type !== 'Episode'))) return []
      // Match the 100-item playlist including the current item. Never advance the
      // unwatched cursor here: adjacentEpisodes owns its paging and continuation policy.
      const limit = 100
      const entries: Title[] = []
      if (queue) {
        const index = queue.entries.findIndex(entry => entry.id === item.id)
        if (index < 0) return []
        for (const entry of queue.entries.slice(index + 1, index + limit)) {
          if (entry.id !== item.id && (!seriesId || queue.offset === undefined || (entry.seriesId === seriesId && entry.type === 'Episode'))) {
            entries.push({ ...entry, queue })
          }
        }
      } else {
        const seen = new Set([item.id])
        let startIndex = 0
        for (let page = 0; page < 3 && entries.length < limit - 1; page++) {
          const { data } = await getShowApi(api).getEpisodes({
            userId, seriesId: seriesId!, startItemId: item.id, startIndex, limit, isMissing: false,
            fields: ['MediaSourceCount'], enableImages: false, enableUserData: true
          }, { signal, timeout: 6000 })
          if (signal.aborted) return []
          const rows = (data.Items ?? []).slice(0, limit)
          if (!rows.length) break
          // Some servers ignore the cursor. Never offer earlier episodes as upcoming.
          const anchor = rows.findIndex(row => row.Id === item.id && row.SeriesId === seriesId && row.Type === 'Episode')
          if (!page && anchor < 0) throw new Error('Current episode missing from queue')
          const previousSize = seen.size
          for (const row of rows.slice(anchor + 1)) {
            if (!row.Id || row.Type !== 'Episode' || row.SeriesId !== seriesId || seen.has(row.Id)) continue
            seen.add(row.Id)
            if (availableEpisode(row, seriesId!)) entries.push(queueTitle(row))
            if (entries.length === limit - 1) break
          }
          startIndex += rows.length
          if ((page > 0 && seen.size === previousSize) ||
            (data.TotalRecordCount != null ? startIndex >= data.TotalRecordCount : rows.length < limit)) break
        }
      }
      return entries.map(entry => ({
        item: { ...entry, resume: 0, fromStart: true },
        image: api.getUri('Items/' + encodeURIComponent(entry.id) + '/Images/Primary', {
          maxWidth: 400, maxHeight: 225, format: 'Webp', quality: 75
        })
      }))
    },
    async adjacentEpisodes(item: Title, signal: AbortSignal) {
      if (item.queue) {
        const index = item.queue.entries.findIndex(entry => entry.id === item.id)
        if (index < 0) return
        if (item.queue.offset !== undefined && item.seriesId) {
          const previous = index > 0 ? await unwatchedAt(item.seriesId, item.queue, index - 1, signal) : undefined
          const next = await unwatchedAt(item.seriesId, item.queue, index + 1, signal)
          return { previous, next }
        }
        const entryAt = (i: number) => {
          const found = item.queue!.entries[i]
          return found ? { ...found, queue: item.queue, resume: 0, fromStart: true } : undefined
        }
        return { previous: index > 0 ? entryAt(index - 1) : undefined, next: entryAt(index + 1) }
      }
      if (!item.seriesId) return
      const { data } = await getShowApi(api).getEpisodes({
        userId, seriesId: item.seriesId, adjacentTo: item.id, limit: 3, isMissing: false,
        fields: ['MediaSourceCount'], enableImages: false, enableUserData: true
      }, { signal })
      // Preserve the server's order across seasons. Don't skip over invalid or unavailable rows.
      const rows = data.Items ?? []
      const index = rows.findIndex(row => row.Id === item.id)
      if (index < 0 || rows[index].SeriesId !== item.seriesId || rows[index].Type !== 'Episode') return
      function neighbour(row?: BaseItemDto) {
        if (!row?.Id || row.Id === item.id || row.Type !== 'Episode' || row.SeriesId !== item.seriesId ||
            row.LocationType === 'Virtual' || row.PlayAccess === 'None') return
        return titles([row])[0]
      }
      return { previous: neighbour(rows[index - 1]), next: neighbour(rows[index + 1]) }
    },
    async versions(item: Title): Promise<VersionChoice> {
      const { data } = await getLibraryApi(api).getItems({ userId, ids: [item.id], fields: ['MediaSources'] })
      const sources = data.Items?.find(entry => entry.Id === item.id)?.MediaSources ?? []
      const options = movieSources(sources, platform, audioConversionDenied, await localAudio(), libass, directAudio)
      if (!options.length) throw new Error('No versions available')
      const saved = picks.get(item.id)
      const versions = options.map(source => {
        const pick = picks.resolve(item, source)
        const { start } = moviePlayback([source], false, pick)
        return { id: source.value, label: source.label, ...start?.tracks, ...(pick?.subtitle === null && { subtitle: -1 }) }
      })
      const lastId = versions.find(v => v.id === saved?.sourceId)?.id
      return { item, versions, lastId }
    },
    async openMovie(item: Title, start: MovieStart, onReportError: () => void, forceHls = false) {
      if ((item.versionCount ?? 1) > 1) {
        const choice = await this.versions(item)
        // Details can outlive the media scan. Resolve remembered picks against the fresh streams.
        const tracks = choice.lastId === start.sourceId ? undefined : start.tracks
        return this.openVersion(choice, start.sourceId, onReportError, forceHls, tracks)
      }
      return this.open(item, onReportError, forceHls, start.sourceId, start.tracks, {})
    },
    async openVersion(choice: VersionChoice, id: string, onReportError: () => void, forceHls = false, tracks?: TrackSelection) {
      const version = choice.versions.find(v => v.id === id)
      if (!version) throw new Error('Version unavailable')
      // Jellyfin stores progress on the individual file, while the library row
      // returns only the primary version's position. Never seek using the other cut.
      const { data } = await getLibraryApi(api).getItem({ userId, itemId: id })
      if (data.Id !== id) throw new Error('Version unavailable')
      const resume = choice.item.fromStart ? 0 : seconds(data.UserData?.PlaybackPositionTicks ?? 0)
      const timeline = timelineFor(api, data)
      timeline.sheets ??= choice.item.timeline?.sheets
      const item = { ...choice.item, timeline, resume, markerId: id, duration: seconds(data.RunTimeTicks ?? 0) }
      const selection = tracks ?? { audio: version.audio, subtitle: version.subtitle, burn: version.burn, onlyForced: version.onlyForced, libass: version.libass }
      // A submitted version menu includes Audio Auto even when its audio index is absent.
      const intent = tracks ? { audio: tracks.audio, ...(tracks.onlyForced ? { onlyForced: true }
        : tracks.subtitle !== undefined && { subtitle: tracks.subtitle }) } : {}
      return this.open(item, onReportError, forceHls, id, selection, intent)
    },
    async open(item: Title, onReportError: () => void, forceHls = false, sourceId?: string, requested: TrackSelection = {}, intent: TrackSelection = requested, retry?: 'media3' | 'stereo') {
      if ((item.versionCount ?? 1) > 1 && !sourceId) throw new Error('Choose a version first')
      if (!sourceId && !requested.onlyForced && picks.has(item) && requested.audio === undefined && requested.subtitle === undefined) {
        // Quick play has no detail metadata. Re-check this file before applying saved indices.
        const choice = await this.versions(item).catch(() => undefined)
        const saved = choice?.versions.length === 1
          ? choice.versions[0] : choice?.versions.find(v => v.id === choice.lastId)
        if (saved && (saved.onlyForced || saved.audio !== undefined || saved.subtitle !== undefined)) {
          sourceId = saved.id
          requested = { audio: saved.audio, subtitle: saved.subtitle, burn: saved.burn, onlyForced: saved.onlyForced, libass: saved.libass }
        }
      }
      const container = platform === 'android' ? androidContainers.join(',')
        : platform === 'apple' ? 'mp4,mov,m4v'
        : webCapabilities?.containers?.length ? webCapabilities.containers.join(',') : 'mp4'
      const containerSet = new Set(container.split(','))
      // A failed local selection retries with the requested index muxed by Jellyfin.
      const followForced = requested.onlyForced === true
      let styled = libass && requested.libass === true
      let automaticPlain = false
      let subtitle = followForced ? -1 : requested.subtitle ?? -1
      const apple = platform === 'apple'
      // On Apple, plain text subtitles render in our authenticated client-side WebVTT overlay
      // without forcing H.264 video burn-in; bitmap/styled tracks still request server burn-in.
      let burn = subtitle !== -1 && requested.burn === true
      const forceConversion = item.playWith === 'transcode'
      let convertVideo = forceHls || forceConversion || burn
      let audioIndex = requested.audio
      // If the receiver rejected AC-3 and FFmpeg is off, retrying the same
      // file can leave the video playing with no decoder for its audio.
      let convertAudio = retry === 'stereo'
      if (convertAudio && audioConversionDenied) throw new AudioConversionError()
      // ponytail: prebuilt libsiarrmpv.so hardcodes sid=no -> rebuild native mpv/bridge.c via NDK to support native MPV subtitles & delay.
      let tryMpv = !item.playWith && mpvEnabled && !retry && !followForced && subtitle === -1
      const media3Audio = !convertAudio && await localAudio()
      // MPV can decode surround files independently. HLS and player retries still use the device profile.
      let local = tryMpv && !convertVideo ? true : media3Audio
      const fileCodecs = convertAudio ? [] : directAudio
      let filePick = false
      let tryFileAudio = nativeTrackSelection && !retry && !tryMpv
      let serverAc3 = false
      let channels = media3Audio === true || media3Audio === 'dolby' ? 8 : media3Audio === 'ac3' || media3Audio === 'apple' ? 6 : 2
      let audioCodecs = media3Audio === 'dolby' || media3Audio === 'apple' ? 'aac,ac3,eac3'
        : media3Audio === 'ac3' ? 'aac,ac3'
        : media3Audio ? ['aac', 'ac3', 'eac3', ...fileCodecs].join(',')
        : 'aac'
      const bitrate = forceHls ? Math.min(maxBitrate, 1_000_000) : maxBitrate
      function directProfiles(videoCodec: string) {
        const extra = fileCodecs.length ? [{ container, codecs: fileCodecs.join(','), limit: 6 }] : []
        const formats = local === 'dolby' && !convertAudio
          ? [{ container, codecs: 'aac', limit: 2 }, { container, codecs: 'ac3', limit: 6 }, { container, codecs: 'eac3', limit: 8 }, ...extra]
          : local === 'ac3' && !convertAudio
            ? [{ container, codecs: 'aac', limit: 2 }, { container, codecs: 'ac3', limit: 6 }, ...extra]
            : local !== media3Audio && !convertVideo
              ? [{ container, codecs: [...mpvAudioCodecs].join(','), limit: 8 }]
              : [{ container, codecs: audioCodecs, limit: channels }]
        return {
          CodecProfiles: formats.map(({ codecs, limit }) => ({
            Type: 'VideoAudio' as const, Codec: codecs,
            Conditions: [{ Condition: 'LessThanEqual' as const, Property: 'AudioChannels' as const, Value: String(limit), IsRequired: false }]
          })),
          DirectPlayProfiles: formats.map(({ container, codecs }) => ({
            Type: 'Video' as const, Container: container, VideoCodec: videoCodec, AudioCodec: codecs
          }))
        }
      }
      const negotiate = (videoCodec: string, version = sourceId) => getMediaInfoApi(api).getPostedPlaybackInfo({
        itemId: item.id,
        playbackInfoDto: {
          UserId: userId, MediaSourceId: version, MaxStreamingBitrate: bitrate, MaxAudioChannels: local !== media3Audio && !convertVideo ? 8 : channels,
          // Both hosts seek on the full VOD timeline after loading metadata.
          StartTimeTicks: Math.round(item.resume * ticks),
          AudioStreamIndex: audioIndex,
          SubtitleStreamIndex: burn ? subtitle : -1,
          EnableDirectPlay: (audioIndex === undefined || tryMpv || filePick || tryFileAudio) && !convertVideo && !convertAudio, EnableDirectStream: !convertVideo, EnableTranscoding: true,
          AllowVideoStreamCopy: !convertVideo, AllowAudioStreamCopy: !convertAudio,
          DeviceProfile: {
            Name: 'Siarr ' + platform, MaxStreamingBitrate: bitrate, MaxStaticBitrate: bitrate,
            SubtitleProfiles: burn ? [] : [{ Format: 'vtt', Method: 'External' }],
            ...directProfiles(videoCodec),
            TranscodingProfiles: [{
              Type: 'Video', Context: 'Streaming', Protocol: 'hls', Container: videoCodec === 'h264' ? 'ts' : 'mp4',
              VideoCodec: videoCodec, AudioCodec: audioCodecs, MaxAudioChannels: String(channels),
              MinSegments: 1, BreakOnNonKeyFrames: true
            }]
          }
        }
      })
      let { data } = await negotiate('h264')
      // Probe the actual file, not a generic codec name. Only advertise a positive
      // result for this exact version, never for a different edition or forced encode.
      let videoCodec = 'h264'
      let version = sourceId
      const candidate = data.MediaSources?.find(s => s.Id && (!sourceId || s.Id === sourceId))
      const video = candidate?.MediaStreams?.find(s => s.Type === 'Video')
      const rawCodec = video?.Codec?.toLowerCase()
      const codec = normalizeVideoCodec(rawCodec)
      const allowInvalid = dolby.allowInvalidDv === true
      let range = videoRange(video, allowInvalid)
      const nativeHdr = !convertHdr && (platform === 'android' || platform === 'apple' || (platform === 'web' && webCapabilities?.hdr === true)) && range && range !== 'HDR' && range !== 'Dolby Vision' &&
        hdrOverrides[range] !== 'disable' ? range : undefined
      let effectiveHdr = nativeHdr
      let dv = !!nativeHdr?.startsWith('DV')
      const hybrid = (stream?: typeof video) => stream?.Hdr10PlusPresentFlag === true ||
        stream?.VideoRangeType?.toUpperCase().endsWith('HDR10PLUS') === true
      let rewriteDv7 = false
      // A manual selection of the file default needs no remux. Confirm the
      // selected index again after negotiation before allowing direct play.
      if (candidate?.Id && audioIndex !== undefined && !convertVideo && audioIndex === fileAudioIndex(candidate, fileCodecs)) {
        filePick = true
        version = candidate.Id
      }
      // A remux-only account may still have a playable secondary track. Never
      // replace an explicit selection, even if it needs conversion.
      if (candidate?.Id && audioConversionDenied && audioIndex === undefined) {
        const tracks = candidate.MediaStreams?.filter(s => s.Type === 'Audio') ?? []
        const initial = tracks.find(s => s.Index === candidate.DefaultAudioStreamIndex) ??
          tracks.find(s => s.IsDefault) ?? tracks[0]
        const compatible = tracks.filter(s => s.Index != null && canCopyAudio(s, local, fileCodecs))
        if (initial && !compatible.includes(initial) && (initial.Index == null || initial.Index !== fileAudioIndex(candidate, fileCodecs))) {
          const preferred = defaults.audio ? preferredTracks(candidate, defaults, undefined, false, apple, true, local, undefined, fileCodecs) : undefined
          audioIndex = preferred?.audio ?? compatible[0]?.Index ?? undefined
        }
      }
      let h264Fallback = false
      if (supports && candidate?.Id && !convertVideo && (!range || nativeHdr) && codec) {
        const width = video?.Width, height = video?.Height
        const fps = video?.ReferenceFrameRate || video?.AverageFrameRate || video?.RealFrameRate
        if (codec === 'hevc' || codec === 'av1' || codec === 'vp9') {
          const bitDepth = video?.BitDepth ?? (range || /10/.test(video?.Profile ?? '') || video?.PixelFormat === 'yuv420p10le' ? 10 : 8)
          // The platform probes cover Main/Profile0/Profile2 4:2:0. Dolby Vision also requires its own decoder.
          const profile = video?.Profile?.toLowerCase().replace(/\s+/g, '')
          const profileOk = !profile || (codec === 'hevc'
            ? (bitDepth === 10 ? profile === 'main10' : profile === 'main' || profile === 'main10')
            : codec === 'av1'
              ? (profile === 'main' || profile === 'main10')
              : (bitDepth === 10 ? profile === 'profile2' || profile === '2' : profile === 'profile0' || profile === '0' || profile === 'profile2' || profile === '2'))
          const yuv420 = !video?.PixelFormat || (bitDepth === 10
            ? video.PixelFormat === 'yuv420p10le'
            : video.PixelFormat === 'yuv420p' || video.PixelFormat === 'yuvj420p')
          const probe = (format?: NativeHdr, convert = false) =>
            width && height && fps && (bitDepth === 8 || bitDepth === 10) && profileOk && yuv420
              ? supports({ codec, width, height, bitDepth, fps, bitrate: video.BitRate || candidate.Bitrate || 0,
                  ...(format && { hdr: format, overrideDisplay: hdrOverrides[format] === 'enable' }),
                  ...(format?.startsWith('DV') && { dvLevel: video.DvLevel! }), ...(convert && { requireDvConverter: true }) }).catch(() => false)
              : false
          // Prefer native profile 7. Only substitute profile 8.1 for a valid HDR10 base.
          let capability = await probe(nativeHdr)
          if (nativeHdr === 'DV7' && capability === false && dolby.convertDv7 && hdrOverrides.DV8 !== 'disable' &&
              videoRange(video) === 'DV7') {
            rewriteDv7 = await probe('DV8', true) === 'DV8'
          }
          // Single-layer backward-compatible DV (Profile 8 / Profile 10) can fall back to its HDR10/HDR10+/HLG base layer.
          if (!rewriteDv7 && capability === false && (nativeHdr === 'DV8' || nativeHdr === 'DV10')) {
            for (const fallback of dvFallbackRanges(video)) {
              if (hdrOverrides[fallback] === 'disable') continue
              if (await probe(fallback) === fallback) {
                effectiveHdr = fallback
                dv = false
                capability = fallback
                break
              }
            }
          }
          // A legacy boolean codec probe never authorises native HDR.
          if (rewriteDv7 || capability === (effectiveHdr ?? true)) {
            const targetCodec = rawCodec ?? codec
            const result = await negotiate(targetCodec, candidate.Id)
            if (result.data.MediaSources?.some(s => s.Id === candidate.Id && (s.SupportsDirectPlay || s.TranscodingUrl))) {
              data = result.data
              version = candidate.Id
              videoCodec = targetCodec
            }
          }
        } else if (!range && (codec === 'vp8' || codec === 'mpeg2video' || codec === 'mpeg' || codec === 'mpeg4' || codec === 'vc1')) {
          const effectiveFps = fps || 30
          if (width && height && await supports({ codec, width, height, bitDepth: 8, fps: effectiveFps,
              bitrate: video.BitRate || candidate.Bitrate || 0 }).catch(() => false) === true) {
            const targetCodec = rawCodec ?? codec
            const result = await negotiate(targetCodec, candidate.Id)
            if (result.data.MediaSources?.some(s => s.Id === candidate.Id && (s.SupportsDirectPlay || s.TranscodingUrl))) {
              data = result.data
              version = candidate.Id
              videoCodec = targetCodec
            }
          }
        } else if (!range && codec === 'h264') {
          const hi10 = video?.BitDepth === 10 || /high\s*10/i.test(video?.Profile ?? '')
          const refFrames = video?.RefFrames ?? 0
          const exceedsRef = (width != null && width >= 1900 && refFrames > 4) || (width != null && width >= 1200 && refFrames > 12)
          if (exceedsRef) {
            h264Fallback = true
          } else if (hi10) {
            const effectiveFps = fps || 30
            const ok = width && height && await supports({ codec: 'h264', width, height, bitDepth: 10, fps: effectiveFps,
              bitrate: video.BitRate || candidate.Bitrate || 0 }).catch(() => false) === true
            if (!ok) h264Fallback = true
          }
        }
      }
      const maskPlus = dv && dolby.preferDv && hybrid(video)
      if (candidate?.Id && videoCodec === 'h264' && (h264Fallback || (range && !convertVideo) || audioIndex !== requested.audio || (filePick && !tryMpv))) {
        convertVideo ||= !!range || h264Fallback
        version = candidate.Id
        data = (await negotiate('h264', version)).data
      }
      function selectSource() {
        const candidates = (data.MediaSources ?? []).filter(s => s.Id && (!version || s.Id === version))
        const targetNorm = normalizeVideoCodec(videoCodec) ?? videoCodec
        const direct = (audioIndex === undefined || tryMpv || filePick || tryFileAudio) && !convertVideo && !convertAudio && candidates.find(s => s.SupportsDirectPlay && (s.Bitrate ?? 0) <= bitrate &&
          (!filePick || fileAudioIndex(s, fileCodecs) === audioIndex) &&
          !s.MediaStreams?.some(m => m.Type === 'Video' && m.Codec && (normalizeVideoCodec(m.Codec) ?? m.Codec.toLowerCase()) !== targetNorm) &&
          s.Container?.toLowerCase().split(',').some(c => containerSet.has(c.trim())))
        const source = direct || candidates.find(s =>
          (s.SupportsTranscoding || (!convertVideo && s.SupportsDirectStream)) && s.TranscodingUrl &&
          (!s.TranscodingSubProtocol || s.TranscodingSubProtocol === 'hls'))
        return { candidates, direct, source }
      }
      async function checkedSource() {
        const result = selectSource()
        const selected = result.source
        const actual = selected?.MediaStreams?.find(s => s.Type === 'Video')
        const actualRange = videoRange(actual, allowInvalid)
        if (convertVideo || (!range && !actualRange)) return result
        // A new audio choice may turn a direct file into HLS. Only accept an
        // unchanged source and a remux with no video conversion reasons.
        if (selected && effectiveHdr && actualRange === nativeHdr && normalizeVideoCodec(videoCodec) === codec &&
            normalizeVideoCodec(actual?.Codec) === codec && actual?.Width === video?.Width && actual?.Height === video?.Height &&
            actual?.Profile === video?.Profile && actual?.PixelFormat === video?.PixelFormat &&
            (actual?.ReferenceFrameRate || actual?.AverageFrameRate || actual?.RealFrameRate) ===
              (video?.ReferenceFrameRate || video?.AverageFrameRate || video?.RealFrameRate)) {
          // A video copy in an HLS remux does not guarantee the Dolby Vision metadata survives.
          if (result.direct && (!dv || (actual?.DvLevel === video?.DvLevel &&
              actual?.DvBlSignalCompatibilityId === video?.DvBlSignalCompatibilityId &&
              actual?.VideoRangeType === video?.VideoRangeType && hybrid(actual) === hybrid(video) &&
              (!rewriteDv7 || videoRange(actual) === 'DV7')))) return result
          if (!dv && !result.direct) {
            const params = new URL(playlistUrl(api, selected.TranscodingUrl!)).searchParams
            if (copiesVideo(params, videoCodec)) return result
          }
        }
        range ??= actualRange
        version = selected?.Id ?? version
        convertVideo = true
        videoCodec = 'h264'
        data = (await negotiate('h264', version)).data
        return selectSource()
      }
      let { candidates, direct, source } = await checkedSource()
      // Don't ask Jellyfin to copy audio we already know the receiver cannot accept.
      const needsConversion = (index?: number) => (local === 'ac3' || local === 'dolby') && index !== undefined &&
        source?.MediaStreams?.some(s => s.Type === 'Audio' && s.Index === index && !canCopyAudio(s, local, fileCodecs))
      // Resolve only against the actual cut. Automatic choices must never become saved intent.
      const saved = picks.get(item.id)
      const automatic = followForced || (requested.subtitle === undefined && !(saved?.sourceId === source?.Id && saved?.subtitle === null))
      if (source?.Id && (followForced || defaults.audio || defaults.mode !== 'none')) {
        const rules = followForced ? { ...defaults, mode: onlyForced.value } : defaults
        const preferred = preferredTracks(source, rules, audioIndex, !!direct, apple, audioConversionDenied, local,
          direct ? fileAudioIndex(direct, fileCodecs) : undefined, fileCodecs)
        const changeAudio = preferred.audio !== audioIndex
        if (automatic && preferred.subtitle) {
          subtitle = preferred.subtitle.index
          const localScript = !!preferred.subtitle.plainLabel && requested.burn !== true
          styled = localScript && assMode === 'libass'
          automaticPlain = localScript && assMode === 'plain'
          const localImage = platform === 'android' && preferred.subtitle.embeddedImage && !!direct &&
            (!changeAudio || (tryFileAudio && !!embeddedAudio(source, preferred.audio, local, fileCodecs))) && requested.burn !== true
          burn = !styled && !automaticPlain && !localImage && (preferred.subtitle.serverOnly || (followForced && requested.burn === true))
        }
        const render = automatic && burn
        audioIndex = preferred.audio
        if (render || (changeAudio && !needsConversion(audioIndex))) {
          version = source.Id
          if (render) {
            convertVideo = true
            videoCodec = 'h264'
          }
          data = (await negotiate(videoCodec, version)).data
          ;({ candidates, direct, source } = await checkedSource())
        }
      }
      // Check the final cut and subtitle selection before relying on a local track pick.
      async function mpvRoute(selected: typeof source) {
        if (!selected || !direct || platform !== 'android' || range || followForced || subtitle !== -1) return
        const mpvContainer = selected.Container?.toLowerCase().split(',').map(c => c.trim())
          .find(c => (mpvContainers as readonly string[]).includes(c))
        if (!mpvContainer) return
        const streams = selected.MediaStreams ?? []
        const picture = streams.find(s => s.Type === 'Video')
        if (!picture?.Width || !picture.Height || videoRange(picture)) return
        const tracks = streams.filter(s => s.Type === 'Audio')
        const input = audioIndex === undefined ? tracks.find(s => s.IsDefault) ?? tracks[0] : tracks.find(s => s.Index === audioIndex)
        const inputCodec = input?.Codec?.toLowerCase() ?? ''
        const audioOk = tryMpv ? mpvAudioCodecs.has(inputCodec) : canCopyAudio(input ?? {}, local)
        if (input?.Index == null || input.IsExternal || !input.Channels ||
            input.Channels < 1 || input.Channels > 8 || !audioOk) return
        const hardwareOnly = picture.Width > 2560 || picture.Height > 1440
        if (hardwareOnly) {
          const fps = picture.ReferenceFrameRate || picture.AverageFrameRate || picture.RealFrameRate
          const picCodec = normalizeVideoCodec(picture.Codec)
          const bitDepth = picture.BitDepth ?? 8
          // The earlier HEVC/AV1 check also allows software decoders. Large frames require hardware.
          if (!tryMpv || !supports || !fps || (bitDepth !== 8 && bitDepth !== 10) ||
              (picCodec !== 'hevc' && picCodec !== 'av1' && picCodec !== 'h264' && picCodec !== 'vp9') ||
              normalizeVideoCodec(videoCodec) !== picCodec ||
              (picCodec === 'h264' && (bitDepth !== 8 || (picture.PixelFormat && picture.PixelFormat !== 'yuv420p') ||
                !/^(high|main|baseline|constrained baseline)$/i.test(picture.Profile ?? ''))) ||
              await supports({ codec: picCodec, width: picture.Width, height: picture.Height, bitDepth, fps,
                bitrate: picture.BitRate || selected.Bitrate || 0, hardwareOnly: true }).catch(() => false) !== true) return
        }
        // MPV uses 1-based embedded audio ordinals. Verify the demux index again at playback.
        const track = tracks.filter(s => !s.IsExternal)
          .sort((a, b) => (a.Index ?? Infinity) - (b.Index ?? Infinity)).indexOf(input) + 1
        return { container: mpvContainer, hardwareOnly, audio: {
          channels: input.Channels, codec: inputCodec, track, side: /side/i.test(input.ChannelLayout ?? '')
        } }
      }
      // MPV can be offered for a default file, but only the selected player can pin an explicit track.
      const mpv = tryMpv || audioIndex === undefined ? await mpvRoute(source) : undefined
      const restoreProfile = !mpv && local !== media3Audio
      if (restoreProfile) local = media3Audio
      const fileAudio = direct && tryFileAudio ? embeddedAudio(direct, audioIndex, local, fileCodecs) : undefined
      if (restoreProfile || (direct && audioIndex !== undefined && !mpv && !filePick && !fileAudio && !needsConversion(audioIndex))) {
        version = direct ? direct.Id! : source?.Id ?? version
        tryMpv = false
        tryFileAudio = false
        data = (await negotiate(videoCodec, version)).data
        ;({ candidates, direct, source } = await checkedSource())
      }
      // A copy profile alone cannot confirm the codec or channel limit of a server conversion.
      const activeAudioCodecs = tryMpv && mpv ? [...mpvAudioCodecs] : fileCodecs
      if (local && source?.Id) {
        const tracks = source.MediaStreams?.filter(s => s.Type === 'Audio') ?? []
        const index = audioIndex ?? (direct ? tracks.find(s => s.IsDefault)?.Index : source.DefaultAudioStreamIndex)
        const input = index == null ? tracks[0] : tracks.find(s => s.Index === index)
        const reasons = !direct && source.TranscodingUrl
          ? new URL(playlistUrl(api, source.TranscodingUrl)).searchParams.get('TranscodeReasons') : ''
        const nativeTrack = direct && input?.Index != null && input.Index === fileAudioIndex(direct, activeAudioCodecs)
        if ((input && !nativeTrack && !canCopyAudio(input, local, activeAudioCodecs)) || /Audio(Channels|Codec)NotSupported/.test(reasons ?? '')) {
          if (audioConversionDenied) throw new AudioConversionError()
          convertAudio = true
          // An AC-3 receiver can still play surround without a local FFmpeg encoder.
          if ((local === 'ac3' || local === 'dolby') && input?.Index != null && (input.Channels ?? 0) > 2 &&
            input.Codec && (local === 'ac3' ? !/^ac3$/i.test(input.Codec) : !/^(ac3|eac3|dd\+)$/i.test(input.Codec))) {
            serverAc3 = true
            audioIndex = input.Index
          }
          channels = serverAc3 ? 6 : 2
          audioCodecs = serverAc3 ? 'ac3' : 'aac'
          version = source.Id
          data = (await negotiate(videoCodec, version)).data
          ;({ candidates, direct, source } = await checkedSource())
          if (!source && !serverAc3) throw new AudioConversionError()
        }
      }
      // An HLS remux has no embedded container image subtitles. Re-negotiate
      // the same file for server rendering, never request an image track as VTT.
      if (platform === 'android' && source?.Id && !direct && !burn && subtitle >= 0 &&
          trackOptions(source, false).subtitleTracks.some(t => t.index === subtitle && t.embeddedImage)) {
        version = source.Id
        burn = convertVideo = true
        videoCodec = 'h264'
        data = (await negotiate(videoCodec, version)).data
        ;({ candidates, direct, source } = await checkedSource())
      }
      if (serverAc3) {
        const params = source?.TranscodingUrl && !direct
          ? new URL(playlistUrl(api, source.TranscodingUrl)).searchParams : undefined
        if (params?.get('AudioCodec') !== 'ac3' || params.get('TranscodingMaxAudioChannels') !== '6' ||
          params.get('AudioStreamIndex') !== String(audioIndex)) {
          serverAc3 = false
          channels = 2
          audioCodecs = 'aac'
          data = (await negotiate(videoCodec, version)).data
          ;({ candidates, direct, source } = await checkedSource())
          if (!source) throw new AudioConversionError()
        }
      }
      const hdr = range ?? videoRange(source?.MediaStreams?.find(s => s.Type === 'Video'))
      if (hdr && !source?.Id) throw new HdrConversionError()
      if (!source?.Id && candidates.length && candidates.every(s => (s.Bitrate ?? 0) > maxBitrate)) {
        throw new BitrateLimitError()
      }
      if (!source?.Id && audioConversionDenied && candidate) {
        const tracks = candidate.MediaStreams?.filter(s => s.Type === 'Audio' &&
          (audioIndex === undefined || s.Index === audioIndex)) ?? []
        const fileIndex = fileAudioIndex(candidate, fileCodecs)
        if (tracks.length && !tracks.some(s => canCopyAudio(s, local, fileCodecs) || (fileIndex != null && s.Index === fileIndex))) {
          throw new AudioConversionError()
        }
      }
      if (!source?.Id || !data.PlaySessionId) throw new Error('No compatible playback source')
      const { audioTracks, subtitleTracks, subtitleOptions } = trackOptions(source, apple, libass,
        platform === 'android' && !forceHls && !forceConversion && (!!direct || (burn && audioIndex === undefined)))
      const preferred = direct ? audioTracks.find(t => t.isDefault) :
        audioTracks.find(t => t.index === source.DefaultAudioStreamIndex)
      const audio = audioIndex ?? preferred?.index ?? audioTracks[0]?.index
      if ((audioIndex !== undefined && !audioTracks.some(t => t.index === audio)) ||
          (subtitle !== -1 && !subtitleTracks.some(t => t.index === subtitle))) {
        throw new Error('Track unavailable')
      }
      const input = source.MediaStreams?.find(s => s.Type === 'Audio' && s.Index === audio)
      const track = subtitleTracks.find(t => t.index === subtitle)
      // Stripping ASS styling must be an explicit choice, including on playback retry.
      if (styled && (!track?.plainLabel || burn)) throw new Error('Styled subtitle unavailable')
      const plain = !styled && !burn && track?.plainLabel !== undefined &&
        (automaticPlain || (!followForced && requested.burn === false))
      const imageSubtitle = platform === 'android' && direct && !burn && track?.embeddedImage && track.imageKind
        ? (() => {
            const images = subtitleTracks.filter(t => t.embeddedImage && t.imageKind === track.imageKind)
            return { kind: track.imageKind, ordinal: images.indexOf(track), count: images.length }
          })()
        : undefined
      const pgs = imageSubtitle?.kind === 'pgs' ? { ordinal: imageSubtitle.ordinal, count: imageSubtitle.count } : undefined
      if (!burn && track?.serverOnly && !plain && !styled && !imageSubtitle) {
        throw new Error('This subtitle requires server rendering')
      }
      const subtitleUri = burn || imageSubtitle || subtitle === -1 ? undefined : api.getUri(
        'Videos/' + encodeURIComponent(item.id) + '/' + encodeURIComponent(source.Id) + '/Subtitles/' + subtitle + (styled ? '/Stream.ass' : '/0/Stream.vtt'))
      const ids = { ItemId: item.id, MediaSourceId: source.Id, PlaySessionId: data.PlaySessionId }
      const uri = direct ? api.getUri('Videos/' + encodeURIComponent(item.id) + '/stream', {
        static: true, mediaSourceId: source.Id, playSessionId: data.PlaySessionId,
        deviceId: api.deviceInfo.id
      }) : playlistUrl(api, source.TranscodingUrl!)
      const params = new URL(uri).searchParams
      // Jellyfin can rewrite Channels to 2 in PlaybackInfo even when a remux-only
      // account receives the original six-channel stream. Check the reason too.
      const reasons = params.get('TranscodeReasons')?.split(',') ?? []
      const fileIndex = fileAudioIndex(source, activeAudioCodecs)
      const nativeTrack = direct && audio != null && audio === fileIndex
      const needsStereo = !serverAc3 && (convertAudio || reasons.includes('AudioChannelsNotSupported') ||
        (local && input ? (!nativeTrack && !canCopyAudio(input, local, activeAudioCodecs)) || reasons.includes('AudioCodecNotSupported')
          : (input?.Channels ?? 0) > 2 || /^(dts|dca|truehd)/i.test(input?.Codec ?? '')))
      if (!local && audioConversionDenied && input?.Codec && input.Codec.toLowerCase() !== 'aac') throw new AudioConversionError()
      if (needsStereo && (direct || audioConversionDenied || params.get('AudioCodec') !== 'aac' ||
          params.get('TranscodingMaxAudioChannels') !== '2')) {
        throw new AudioConversionError()
      }
      if (hdr && convertVideo && (params.get('VideoCodec') !== 'h264' ||
          (params.get('allowVideoStreamCopy') ?? params.get('AllowVideoStreamCopy')) !== 'false')) {
        throw new HdrConversionError()
      }
      if (burn && (params.get('SubtitleMethod') !== 'Encode' || params.get('SubtitleStreamIndex') !== String(subtitle))) {
        throw new Error('Jellyfin did not confirm subtitle rendering')
      }
      if (!direct && audioIndex !== undefined && params.get('AudioStreamIndex') !== String(audioIndex)) {
        throw new Error('Jellyfin did not confirm the audio track')
      }
      const copying = !direct && !convertVideo && copiesVideo(params, videoCodec) &&
        source.MediaStreams?.some(s => s.Type === 'Video' && (normalizeVideoCodec(s.Codec) ?? s.Codec?.toLowerCase()) === (normalizeVideoCodec(videoCodec) ?? videoCodec))
      const method: 'DirectPlay' | 'DirectStream' | 'Transcode' = direct ? 'DirectPlay' : copying ? 'DirectStream' : 'Transcode'
      const report = { ...ids, PlayMethod: method, PlaybackRate: 1, CanSeek: true, AudioStreamIndex: audio, SubtitleStreamIndex: subtitle }
      const selectedSubtitleOption = subtitleOptions.find(o => o.index === subtitle && ((!track?.plainLabel && !track?.embeddedImage) || (o.burn === burn && o.libass === styled)))
      const file = platform === 'android' && direct && !rewriteDv7 && !maskPlus &&
        subtitle === -1 && !followForced && audioIndex === undefined && intent.audio === undefined && intent.subtitle === undefined
        ? source.Container?.toLowerCase().split(',').map(c => c.trim()).find(c => (mpvContainers as readonly string[]).includes(c))
        : undefined
      let started = false
      let stopped = false
      let position = item.resume
      let paused = item.startPaused ?? false
      let lastReport = 0
      let queue = Promise.resolve()
      function send(request: () => Promise<unknown>) {
        queue = queue.then(request).then(() => {}).catch(onReportError)
      }
      return {
        versionLabel: (item.versionCount ?? 1) > 1 ? source.Name?.trim() || source.Container?.toUpperCase() : undefined,
        item: { ...item }, forceHls, burn, subtitleTracks, subtitleUri, pgs, imageSubtitle,
        // Artwork and source metadata describe the original, even after tone mapping.
        hdrPlayback: !!effectiveHdr && !convertVideo && (!!direct || !!copying),
        downloads: platform === 'android' && options.canManageSubtitles && (item.type === 'Movie' || item.type === 'Episode')
          ? remoteSubtitles(api, userId, item.markerId ?? item.id, source, audio, !direct, defaults.subtitle ?? defaults.audio ?? 'eng', assMode)
          : undefined,
        loadAss: styled && subtitleUri ? async (signal: AbortSignal) => {
          const { data } = await api.axiosInstance.get<string>(subtitleUri, {
            signal, responseType: 'text', timeout: 15000, maxContentLength: 4 * 1024 * 1024,
            headers: { Authorization: api.authorizationHeader }
          })
          if (typeof data !== 'string' || data.length > 4 * 1024 * 1024 || !/^\[Events\]\s*$/im.test(data)) {
            throw new Error('Invalid styled subtitles')
          }
          return data
        } : undefined,
        // The TV control cycles in order. An unplayable track would block all later ones.
        audioTracks: audioConversionDenied ? audioTracks.filter(t => t.index === audio || t.index === fileIndex ||
          source.MediaStreams?.some(s => s.Type === 'Audio' && s.Index === t.index && canCopyAudio(s, local, fileCodecs))) : audioTracks,
        subtitleOptions,
        selectedSubtitleOption, intent, automaticSubtitles: automatic,
        // A conversion requested for subtitles alone must not pin the server's
        // default audio index when returning to the embedded picture track.
        nativeAc3: serverAc3 || ((local === 'ac3' || local === 'dolby') && !convertAudio &&
          (input?.Codec?.toLowerCase() === 'ac3' || (local === 'dolby' && input?.Codec?.toLowerCase() === 'eac3'))),
        automaticAudio: audioIndex === undefined,
        selection: { audio, subtitle, ...(styled && { libass: true }), ...(followForced && { onlyForced: true }), ...(plain || imageSubtitle ? { burn: false } : burn && track?.embeddedImage ? { burn: true } : {}) },
        get paused() { return paused },
        startPaused: paused,
        // Explicit tracks, conversion and in-player retries stay with Siarr.
        externalContainer: paused ? undefined : file,
        mpvAudio: mpv?.audio,
        mpvHardwareOnly: mpv?.hardwareOnly === true,
        mpvContainer: !item.playWith && direct && (tryMpv || file) ? mpv?.container : undefined,
        fileAudio: direct ? fileAudio : undefined,
        requiresMpvAudio: !!mpv && ((audioIndex !== undefined && !filePick) || (!!input && !canCopyAudio(input, media3Audio, fileCodecs))),
        // Read the live position after negotiation. Queue reports behind the old stop
        // without keeping the old video playing while cleanup is in flight.
        handoff(previous: { position: number; paused: boolean; stop(): Promise<void> }) {
          this.externalContainer = undefined
          if (!tryMpv) this.mpvContainer = undefined
          this.item.resume = position = previous.position
          this.startPaused = paused = previous.paused
          queue = previous.stop()
        },
        get browserSubtitleUrl() {
          if (!subtitleUri) return undefined
          const url = new URL(subtitleUri)
          url.searchParams.set('ApiKey', api.accessToken)
          return url.href
        },
        // A server may reuse its session ID across track changes. Reset local player state on every handoff.
        playerKey: ++playerKey,
        sessionId: ids.PlaySessionId,
        sourceId: ids.MediaSourceId,
        hls: !direct,
        canRetry: videoCodec !== 'h264' && !forceHls,
        get position() { return position },
      get playbackInfo() {
        return playbackInformation({ source, method, reasons, audio, subtitle, burn, styled, pgs: !!pgs, imageSubtitle: imageSubtitle?.kind, forceHls: forceHls || forceConversion, bitrate, speed: report.PlaybackRate })
      },
        debugTracks: debugTrackList(source, audio, subtitle),
        transcodeInfo: transcodeDetails(source, method, reasons, params, !!copying, forceHls || forceConversion, bitrate,
          !convertAudio && !serverAc3 && !needsStereo),
        audioConvInfo: {
          serverAc3,
          needsStereo,
          nativeAc3: serverAc3 || ((local === 'ac3' || local === 'dolby') && !convertAudio &&
            (input?.Codec?.toLowerCase() === 'ac3' || (local === 'dolby' && input?.Codec?.toLowerCase() === 'eac3'))),
          channels: input?.Channels ?? 0,
          codec: input?.Codec?.toLowerCase() ?? ''
        },
        route: (direct ? 'Direct play · ' + source.Container?.toUpperCase() + ' · ' + videoCodec.toUpperCase()
          : copying ? 'HLS · direct stream · ' + videoCodec.toUpperCase()
          : burn ? 'HLS · server-rendered subtitles · video conversion'
          : hdr ? 'HDR source · H.264 conversion requested'
          : forceHls || forceConversion ? 'HLS · ' + bitrateLabel(bitrate) + ' target · video copy disabled' : 'HLS · stream copy allowed') +
          (serverAc3 ? ' · AC-3 5.1 requested' : needsStereo ? ' · AAC stereo requested' : ''),
        // RNV passes the progressive type to the Android plugin locally. Never put
        // processing flags into the authenticated URL or headers.
        nativeSource: { uri, headers: { Authorization: api.authorizationHeader },
          type: !direct ? 'm3u8' : rewriteDv7 ? maskPlus ? 'siarr-dv81-mask' : 'siarr-dv81'
            : maskPlus ? 'siarr-dv-mask' : undefined },
        // HTML media elements cannot set the Jellyfin authorization header.
        get browserUrl() {
          const url = new URL(uri)
          // Jellyfin 12.4 rejects the legacy api_key spelling on HLS masters.
          url.searchParams.set(direct ? 'api_key' : 'ApiKey', api.accessToken)
          return url.href
        },
        setPlaybackRate(rate: number) {
        if (stopped || rate === report.PlaybackRate || !(rate > 0 && Number.isFinite(rate))) return
        report.PlaybackRate = rate
        if (started) this.progress(position, paused, true)
      },
      playing(isPaused = false) {
          if (stopped) return
          if (started) return this.progress(position, isPaused, true)
          paused = isPaused
          started = true
          // A failed track negotiation or decoder startup must not replace the last working choice.
          // Only an explicit change should teach the next episode. Preserve automatic choices on handoff.
          const audio = audioTracks.find(t => t.index === intent.audio)
          if ((item.versionCount ?? 1) > 1 || 'audio' in intent || 'subtitle' in intent || intent.onlyForced) {
            picks.save(item, ids.MediaSourceId, {
              ...('audio' in intent && { audio: audio ? { ...audio, value: String(audio.index) } : null }),
              ...(intent.onlyForced ? { subtitle: onlyForced } : 'subtitle' in intent && { subtitle: selectedSubtitleOption ?? null })
            })
          }
          lastReport = Date.now()
          const playbackStartInfo = { ...report, IsPaused: paused, PositionTicks: Math.round(position * ticks) }
          send(() => sessions.reportPlaybackStart({ playbackStartInfo }))
        },
        progress(time: number, isPaused = false, force = false) {
          if (stopped || !started || !Number.isFinite(time) || time < 0) return
          paused = isPaused
          position = time
          if (!force && Date.now() - lastReport < 10000) return
          lastReport = Date.now()
          const playbackProgressInfo = { ...report, PositionTicks: Math.round(position * ticks), IsPaused: paused }
          send(() => sessions.reportPlaybackProgress({ playbackProgressInfo }))
        },
        stop(leavingPage = false) {
          if (stopped) return queue
          stopped = true
          const playbackStopInfo = { ...ids, PositionTicks: Math.round(position * ticks) }
          const params = { DeviceId: api.deviceInfo.id, PlaySessionId: ids.PlaySessionId }
          if (leavingPage && platform === 'web') {
            // Dispatch while the document is still alive. The ordinary report queue
            // may never run another callback once the browser navigates away.
            const headers = { Authorization: api.authorizationHeader }
            const requests = []
            if (started) requests.push(fetch(api.getUri('Sessions/Playing/Stopped'), {
              method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
              body: JSON.stringify(playbackStopInfo), keepalive: true, redirect: 'error'
            }))
            if (!direct) requests.push(fetch(api.getUri('Videos/ActiveEncodings', params), {
              method: 'DELETE', headers, keepalive: true, redirect: 'error'
            }))
            queue = Promise.all(requests).then(responses => {
              if (responses.some(response => !response.ok)) onReportError()
            }).catch(onReportError)
            return queue
          }
          if (started) {
            send(() => sessions.reportPlaybackStopped({ playbackStopInfo }))
          }
          if (!direct) {
            send(() => api.axiosInstance.delete(api.getUri('Videos/ActiveEncodings'), {
              params,
              headers: { Authorization: api.authorizationHeader }
            }))
          }
          return queue
        }
      }
    }
  }
}

export type Client = Awaited<ReturnType<typeof connect>>
export type Stream = Awaited<ReturnType<Client['open']>>
