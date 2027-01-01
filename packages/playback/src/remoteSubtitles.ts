import type { Api } from '@jellyfin/sdk'
import type { MediaSourceInfo } from '@jellyfin/sdk/lib/generated-client/models/media-source-info'
import type { MediaStream } from '@jellyfin/sdk/lib/generated-client/models/media-stream'
import { getLibraryApi, getLocalizationApi, getSubtitleApi } from '@jellyfin/sdk/lib/utils/api/index.js'
import { trackOptions } from './movieOptions.ts'
import { language } from './trackPreferences.ts'
import type { PlayerSettings } from './controls.ts'

function external(source: MediaSourceInfo, code: string) {
  return (source.MediaStreams ?? []).filter(t => t.Type === 'Subtitle' && t.IsExternal && language(t.Language) === code)
}

// Indices can shift when Jellyfin inserts a sidecar. Never mistake an old track
// for the download, even if the server hides filesystem paths from this account.
function identity(t: MediaStream) {
  return t.Path || JSON.stringify([t.Language, t.Codec, t.Title, t.DisplayTitle, t.IsForced, t.IsHearingImpaired])
}

export function addedSubtitle(before: MediaSourceInfo, after: MediaSourceInfo, code: string) {
  if (!before.Id || after.Id !== before.Id) return
  const old = external(before, code).map(identity)
  const current = external(after, code)
  if (current.length !== old.length + 1) return
  const added = current.filter(t => !old.includes(identity(t)))
  if (added.length === 1 && old.every(key => current.some(t => identity(t) === key))) return added[0]
}

function waitForRefresh(signal: AbortSignal, ms: number) {
  return new Promise<void>((resolve, reject) => {
    function cancel() {
      clearTimeout(timer)
      reject(new Error('Cancelled'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel)
      resolve()
    }, ms)
    if (signal.aborted) cancel()
    else signal.addEventListener('abort', cancel, { once: true })
  })
}

export async function serverLanguages(api: Api, signal: AbortSignal, preferred?: string) {
  const { data } = await getLocalizationApi(api).getCultures({ signal, timeout: 8000 })
  const labels = new Map<string, string>()
  for (const culture of data) {
    const code = language(culture.ThreeLetterISOLanguageName)
    if (code && code !== 'any' && !labels.has(code)) {
      labels.set(code, culture.DisplayName?.trim() || culture.Name?.trim() || code.toUpperCase())
    }
  }
  return [...labels].map(([code, label]) => ({ code, label })).sort((a, b) =>
    Number(b.code === preferred) - Number(a.code === preferred) || a.label.localeCompare(b.label))
}

export function remoteSubtitles(api: Api, userId: string, itemId: string, playing: MediaSourceInfo,
  audio: number | undefined, hls: boolean, preferred: string, assMode: PlayerSettings['assMode']) {
  const subtitles = getSubtitleApi(api)
  async function refresh(signal: AbortSignal) {
    const { data } = await getLibraryApi(api).getItem({ itemId, userId }, { signal, timeout: 5000 })
    const source = data.MediaSources?.find(s => s.Id === playing.Id)
    if (data.Id !== itemId || !source?.MediaStreams?.length) throw new Error('Version unavailable')
    return source
  }

  return {
    defaultLanguage: preferred,
    languages: (signal: AbortSignal) => serverLanguages(api, signal, preferred),
    async search(code: string, signal: AbortSignal) {
      const { data } = await subtitles.searchRemoteSubtitles({ itemId, language: code }, { signal, timeout: 20000 })
      const seen = new Set<string>()
      return data.slice().sort((a, b) => Number(!!b.IsHashMatch) - Number(!!a.IsHashMatch) ||
        (b.CommunityRating ?? 0) - (a.CommunityRating ?? 0) || (b.DownloadCount ?? 0) - (a.DownloadCount ?? 0))
        .flatMap(result => {
          const subtitleId = result.Id
          if (!subtitleId || seen.has(subtitleId) || /^\.{1,2}$/.test(subtitleId)) return []
          seen.add(subtitleId)
          return [{
            label: result.Name?.trim() || result.ProviderName || 'Subtitle',
            rating: typeof result.CommunityRating === 'number' && Number.isFinite(result.CommunityRating) ? result.CommunityRating : undefined,
            hashMatch: result.IsHashMatch === true,
            detail: [result.ProviderName, result.Format?.toUpperCase(), result.IsHashMatch && 'Exact match',
              result.Forced && 'Forced', result.HearingImpaired && 'SDH', result.MachineTranslated && 'Machine translated',
              result.AiTranslated && 'AI translated', result.DownloadCount && result.DownloadCount + ' downloads'].filter(Boolean).join(' · '),
            async download(signal: AbortSignal) {
              const before = await refresh(signal)
              await subtitles.downloadRemoteSubtitles({ itemId, subtitleId }, { signal, timeout: 30000 })
              // Even a failed download can return 204. Wait for the queued metadata refresh.
              for (const ms of [400, 900, 1600, 2500, 3500]) {
                await waitForRefresh(signal, ms)
                const after = await refresh(signal)
                const added = addedSubtitle(before, after, code)
                if (added?.Index == null) continue
                const options = trackOptions(after, false, assMode === 'libass').subtitleOptions.filter(t => t.index === added.Index)
                const option = assMode === 'plain' ? options.find(t => !t.burn) ?? options[0] : options[0]
                if (!option) return
                const selection = { subtitle: option.index, burn: option.burn, libass: option.libass }
                if (!hls || audio == null) return selection
                const audios = (s: MediaSourceInfo) => s.MediaStreams?.filter(t => t.Type === 'Audio') ?? []
                const previous = audios(playing)
                const ordinal = previous.findIndex(t => t.Index === audio)
                const next = audios(after)[ordinal]
                if (next?.Index == null || identity(next) !== identity(previous[ordinal])) return
                return { ...selection, audio: next.Index }
              }
            }
          }]
        })
    }
  }
}
