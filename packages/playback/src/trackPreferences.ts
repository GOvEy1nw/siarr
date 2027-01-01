import type { MediaSourceInfo } from '@jellyfin/sdk/lib/generated-client/models/media-source-info'
import type { UserConfiguration } from '@jellyfin/sdk/lib/generated-client/models/user-configuration'
import type { PlayerSettings } from './controls.ts'
import { canCopyAudio, hasAndroidContainer, trackOptions, type LocalAudio, type MovieSource, type Option, type TrackTraits } from './movieOptions.ts'

type TrackProfile = Pick<UserConfiguration, 'AudioLanguagePreference' | 'SubtitleLanguagePreference' | 'SubtitleMode'>
export type TrackPreferences = Pick<PlayerSettings, 'audioLanguage' | 'subtitleLanguage' | 'subtitleMode'>

// Jellyfin can send either the bibliographic or terminology ISO 639 code.
const aliases: Record<string, string> = {
  alb: 'sqi', arm: 'hye', baq: 'eus', bur: 'mya', chi: 'zho', cze: 'ces', dut: 'nld', fre: 'fra',
  geo: 'kat', ger: 'deu', gre: 'ell', ice: 'isl', mac: 'mkd', mao: 'mri', may: 'msa', per: 'fas',
  rum: 'ron', slo: 'slk', tib: 'bod', wel: 'cym'
}

export function language(value?: string | null) {
  const code = typeof value === 'string' ? value.trim().toLowerCase() : undefined
  if (!code || !/^[a-z]{3}$/.test(code) || /^(any|und|mul|zxx)$/.test(code)) return
  return aliases[code] ?? code
}

// Media3 may put tracks on different renderers, in a different order from Jellyfin.
// Use an unambiguous signature and have the player independently verify the file.
export function embeddedAudio(source: MediaSourceInfo, index: number | undefined, local: LocalAudio, extraCodecs: readonly string[] = []) {
  if (!hasAndroidContainer(source.Container)) return
  const tracks = source.MediaStreams?.filter(s => s.Type === 'Audio' && !s.IsExternal) ?? []
  if (tracks.length < 2) return
  const track = index === undefined ? tracks.find(s => s.IsDefault) ?? tracks[0] : tracks.find(s => s.Index === index)
  if (!track || track.Index == null || !canCopyAudio(track, local, extraCodecs)) return
  const codec = track.Codec?.toLowerCase(), channels = track.Channels, lang = language(track.Language) ?? 'und'
  if (!codec || !channels || channels < 1 || channels > 8) return
  if (tracks.some(s => s !== track && (s.Index === track.Index ||
    (s.Codec?.toLowerCase() === codec && s.Channels === channels && (language(s.Language) ?? 'und') === lang)))) return
  return { codec, channels, language: lang, count: tracks.length }
}

export function trackDefaults(profile?: TrackProfile | null, settings?: TrackPreferences) {
  const preferred = (value?: string, fallback?: string | null) =>
    language(!value || value === 'profile' ? fallback : value)
  const mode = !settings || settings.subtitleMode === 'profile'
    ? typeof profile?.SubtitleMode === 'string' ? profile.SubtitleMode.toLowerCase() : undefined
    : settings.subtitleMode
  return {
    audio: preferred(settings?.audioLanguage, profile?.AudioLanguagePreference),
    subtitle: preferred(settings?.subtitleLanguage, profile?.SubtitleLanguagePreference),
    mode: mode === 'onlyforced' ? 'forced' : mode || 'default'
  }
}

type Defaults = ReturnType<typeof trackDefaults>
type Track = { language: string; traits: TrackTraits }

function preferredAudio<T extends Track>(audio: T[], target: string | undefined, allowed?: (track: T) => boolean) {
  if (!target) return
  return audio.filter(t => language(t.language) === target && !t.traits.commentary && !t.traits.descriptive && (!allowed || allowed(t)))
    .sort((a, b) => Number(b.traits.preferred) - Number(a.traits.preferred) || b.traits.channels - a.traits.channels)[0]
}

// Preview the library metadata only. Playback resolves again against the negotiated cut.
export function previewTracks(source: MovieSource, audio: Option | undefined, defaults: Defaults) {
  const automatic = preferredAudio(source.audio, defaults.audio) ?? source.audio.find(t => t.traits.preferred) ?? source.audio[0]
  const spoken = language((audio ?? automatic)?.language)
  const subtitle = preferredSubtitle(source.subtitles, defaults, spoken)
  const forced = subtitle?.traits.forced && !/\bforced\b/i.test(subtitle.name)
  return { audio: automatic?.name, subtitle: subtitle ? subtitle.name + (forced ? ' · Forced' : '') : 'Off' }
}

export function preferredTracks(source: MediaSourceInfo, defaults: Defaults,
  audioIndex: number | undefined, direct: boolean, apple: boolean, restricted: boolean, localAudio: LocalAudio,
  fileAudio?: number, extraCodecs: readonly string[] = []) {
  const { audioTracks, subtitleTracks } = trackOptions(source, apple)
  const automatic = (direct ? audioTracks.find(t => t.isDefault)
    : audioTracks.find(t => t.index === source.DefaultAudioStreamIndex)) ?? audioTracks[0]
  const wanted = audioIndex === undefined ? preferredAudio(audioTracks, defaults.audio, t =>
    !restricted || t.index === fileAudio || !!source.MediaStreams?.some(s => s.Type === 'Audio' && s.Index === t.index && canCopyAudio(s, localAudio, extraCodecs))) : undefined
  const audio = audioIndex ?? (wanted && wanted !== automatic ? wanted.index : undefined)
  const spoken = language((audio === undefined ? automatic : audioTracks.find(t => t.index === audio))?.language)

  return { audio, subtitle: preferredSubtitle(subtitleTracks, defaults, spoken) }
}

function preferredSubtitle<Caption extends Track>(subtitleTracks: Caption[], defaults: Defaults, spoken?: string) {
  const target = defaults.subtitle
  const matches = (t: Caption) => !target || language(t.language) === target
  const unknown = (t: Caption) => !language(t.language)
  // Break ties after external and default flags, preserving file order for equivalent tracks.
  function priority(t: Caption) {
    if (target && matches(t)) return t.traits.forced ? 3 : 4
    if (t.traits.forced) return unknown(t) ? 2 : 1
    return 0
  }
  const tracks = subtitleTracks.filter(t => !t.traits.commentary).sort((a, b) =>
    Number(b.traits.external) - Number(a.traits.external) ||
    Number(b.traits.preferred) - Number(a.traits.preferred) || priority(b) - priority(a))
  const forced = () => tracks.find(t => t.traits.forced && matches(t)) ??
    tracks.find(t => t.traits.forced && unknown(t))
  switch (defaults.mode) {
    // The in-player rule follows the selected audio if no preferred signs track exists.
    case 'only-forced':
      return (target && tracks.find(t => t.traits.forced && language(t.language) === target)) ||
        (spoken && tracks.find(t => t.traits.forced && language(t.language) === spoken)) ||
        tracks.find(t => t.traits.forced && unknown(t))
    case 'forced': return forced()
    case 'default':
      return tracks.find(t => matches(t) && (t.traits.preferred || t.traits.forced)) ??
        tracks.find(t => t.traits.preferred || t.traits.forced)
    case 'smart':
      if (!target) return tracks.find(t => t.traits.preferred)
      if (spoken === (defaults.audio ?? target)) return forced()
      return tracks.find(matches) ?? tracks.find(unknown)
    case 'always': {
      const eligible = (t: Caption) => matches(t) || unknown(t)
      return tracks.find(t => !t.traits.forced && eligible(t)) ?? tracks.find(eligible)
    }
  }
}
