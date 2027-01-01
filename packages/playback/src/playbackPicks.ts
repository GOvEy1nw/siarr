import { subtitleDelaySteps } from './controls.ts'
import type { Stream, Title } from './index.ts'
import { onlyForced, type MoviePick, type MovieSource, type Option, type TrackTraits } from './movieOptions.ts'

// Keep vault writes small on TVs. Each map is ordered by most recent choice.
const limit = 100
const valid = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 512
type Changes = Omit<MoviePick, 'sourceId'>
type Preference = TrackTraits & { language: string; label: string; plain: boolean; libass?: boolean }
type Preferences = { audio?: Preference | null; subtitle?: Preference | null | typeof onlyForced.value }

function option(value: MoviePick['audio']) {
  if (value === null) return null
  if (value && valid(value.value) && valid(value.label) && valid(value.language)) {
    return { value: value.value, label: value.label, language: value.language }
  }
}

function preference(value?: Preference | null) {
  if (value === null) return null
  if (!value || !valid(value.language) || !valid(value.label) || !Number.isInteger(value.order) ||
    !Number.isInteger(value.channels)) return
  const language = value.language.trim().toLowerCase()
  if (!language || /^(unknown|und|undetermined|mul|zxx)$/.test(language)) return
  const { label, channels, order, preferred, forced, sdh, external, commentary, descriptive, plain } = value
  return { language, label, channels, order, preferred: !!preferred, forced: !!forced, sdh: !!sdh,
    external: !!external, commentary: !!commentary, descriptive: !!descriptive, plain: !!plain, ...(value.libass === true && { libass: true }) }
}

function fromTrack(track?: Option | null) {
  if (track === null) return null
  if (track?.traits && track.language) return preference({
    ...track.traits, language: track.language, label: track.label, plain: track.value.endsWith(':plain'), libass: track.value.endsWith(':ass')
  })
}

function match(options: Option[], saved?: Preference | null) {
  if (!saved) return saved
  let best: Option | undefined
  let score = -1
  for (const option of options) {
    const t = option.traits
    // A commentary or signs track is not a substitute for the full programme.
    if (!t || saved.language !== option.language?.trim().toLowerCase() || saved.forced !== t.forced ||
      saved.commentary !== t.commentary || saved.descriptive !== t.descriptive) continue
    const rank = Number(!!saved.libass === option.value.endsWith(':ass')) * 2000 +
      Number(saved.plain === option.value.endsWith(':plain')) * 2000 +
      Number(saved.sdh === t.sdh) * 500 + Number(saved.preferred && t.preferred) * 500 +
      Number(saved.channels === t.channels) * 100 + Number(saved.external === t.external) * 100 +
      Number(saved.order === t.order) * 100 + Number(saved.label === option.label) * 10 + Number(t.preferred)
    if (rank > score) {
      score = rank
      best = option
    }
  }
  return best
}

function scopes(item: Title) {
  if (!valid(item.seriesId) || (item.type && item.type !== 'Episode')) return []
  const series = JSON.stringify([item.seriesId])
  return valid(item.seasonId) ? [JSON.stringify([item.seriesId, item.seasonId]), series] : [series]
}

function put<T>(map: Map<string, T>, key: string, value?: T) {
  map.delete(key)
  if (value) map.set(key, value)
  if (map.size > limit) map.delete(map.keys().next().value!)
}

// The stream URI is transient. Key offsets to the actual local track, never the series language.
export function subtitleDelayKey(stream?: Pick<Stream, 'item' | 'sourceId' | 'subtitleUri' | 'selectedSubtitleOption'>) {
  const track = stream?.selectedSubtitleOption
  if (stream?.subtitleUri && track && !track.burn) {
    return JSON.stringify([stream.item.id, stream.sourceId, track.value, track.language, track.label])
  }
}

export function playbackPicks() {
  const delays = new Map<string, number>()
  const entries = new Map<string, MoviePick>()
  const preferences = new Map<string, Preferences>()
  const listeners = new Set<() => void>()
  let revision = 0
  function set(id: string, pick?: MoviePick, changed = false) {
    if (!valid(id)) return
    const next = pick && valid(pick.sourceId)
      ? { sourceId: pick.sourceId, audio: option(pick.audio), subtitle: option(pick.subtitle) } : undefined
    if (!changed && JSON.stringify(entries.get(id)) === JSON.stringify(next)) return
    put(entries, id, next)
    revision++
    listeners.forEach(notify => notify())
  }
  return {
    set,
    get: (id: string) => entries.get(id),
    clearTracks(item: Title) {
      // Leave explicit choices on other episodes and per-track subtitle delays intact.
      let changed = false
      for (const key of scopes(item)) if (preferences.delete(key)) changed = true
      set(item.id, undefined, changed)
    },
    snapshot: () => revision,
    subscribe(notify: () => void) {
      listeners.add(notify)
      return () => { listeners.delete(notify) }
    },
    has(item: Title) {
      return entries.has(item.id) || scopes(item).some(key => {
        const p = preferences.get(key)
        return p?.audio || p?.subtitle !== undefined
      })
    },
    resolve(item: Title, source?: MovieSource): MoviePick | undefined {
      if (!source) return
      const own = entries.get(item.id)
      const current = own?.sourceId === source.value ? own : undefined
      const scope = scopes(item)
      function track(kind: keyof Changes, options: Option[]) {
        // null is an explicit Auto/Off. Only an absent choice can inherit.
        if (current?.[kind] !== undefined) return current[kind]
        for (const key of scope) {
          const rule = preferences.get(key)?.[kind]
        if (rule === onlyForced.value) return onlyForced
        const selected = match(options, rule)
          if (selected !== undefined) return selected
        }
      }
      return { sourceId: source.value, audio: track('audio', source.audio), subtitle: track('subtitle', source.subtitles) }
    },
    save(item: Title, sourceId: string, changes: Changes) {
      const keys = scopes(item)
      const own = entries.get(item.id)
      const next = { ...(own?.sourceId === sourceId ? own : { sourceId }), ...changes }
      const audio = fromTrack(changes.audio)
      const subtitle = changes.subtitle?.value === onlyForced.value ? onlyForced.value : fromTrack(changes.subtitle)
      // Details sends an explicit undefined for Auto. Omitting the key keeps the previous rule.
      const resetSubtitle = 'subtitle' in changes && changes.subtitle === undefined
      const changed = keys.length > 0 && (audio !== undefined || subtitle !== undefined || resetSubtitle)
      if (changed) {
        for (const key of keys) {
          const rules = { ...preferences.get(key) }
          if (audio !== undefined) rules.audio = audio
          if (resetSubtitle) delete rules.subtitle
          else if (subtitle !== undefined) rules.subtitle = subtitle
          put(preferences, key, rules.audio === undefined && rules.subtitle === undefined ? undefined : rules)
        }
      }
      const keep = (item.versionCount ?? 1) > 1 || next.audio || next.subtitle !== undefined ||
        (keys.length && next.audio === null)
      set(item.id, keep ? next : undefined, changed)
    },
    delay: (key: string) => delays.get(key) ?? 0,
    adjustDelay(key: string, step: number) {
      if (!subtitleDelaySteps.some(value => value === step)) return
      const current = delays.get(key) ?? 0
      const next = step === 0 ? 0 : current + step
      if (next === current || !Number.isSafeInteger(next * 1000)) return
      put(delays, key, next || undefined)
      revision++
      listeners.forEach(notify => notify())
    },
    restore(raw: string | null) {
      if (!raw) return
      let data
      try { data = JSON.parse(raw) } catch { return }
      const rows = Array.isArray(data) ? data : data?.items
      if (Array.isArray(rows)) {
        for (const row of rows.slice(-limit)) if (Array.isArray(row)) set(row[0], row[1])
      }
      if (Array.isArray(data?.delays)) {
        for (const row of data.delays.slice(-limit)) {
          if (Array.isArray(row) && typeof row[0] === 'string' && row[0].length <= 4096 &&
            Number.isSafeInteger(row[1]) && Number.isSafeInteger(row[1] * 1000) && row[1]) delays.set(row[0], row[1])
        }
      }
      if (Array.isArray(data?.preferences)) {
        for (const row of data.preferences.slice(-limit)) {
          if (!Array.isArray(row) || !valid(row[0])) continue
          preferences.set(row[0], { audio: preference(row[1]?.audio), subtitle: row[1]?.subtitle === onlyForced.value ? onlyForced.value : preference(row[1]?.subtitle) })
        }
      }
    },
    serialize() {
      const items = Array.from(entries)
      if (preferences.size || delays.size) {
        return JSON.stringify({ items, preferences: Array.from(preferences), delays: Array.from(delays) })
      }
      return items.length ? JSON.stringify(items) : null
    }
  }
}
