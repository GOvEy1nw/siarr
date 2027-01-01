import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Client, Marker, Stream, Title } from './index.ts'
import { subtitleDelayKey } from './playbackPicks.ts'
import type { PlayerSettings } from './controls.ts'
import { canAutoPlay, segmentAction } from './segments.ts'

type Action = NonNullable<ReturnType<typeof segmentAction>>

export function useEpisode(client: Client | undefined, stream: Stream | undefined, busy: boolean,
  settings: PlayerSettings, complete: (next?: Title, ended?: boolean) => Promise<void>) {
  // Automatic episode transitions and track changes must not reset viewer inactivity.
  const lastInput = useRef(0)
  const interact = useCallback(() => { lastInput.current = Date.now() }, [])
  function autoPlay() { return canAutoPlay(settings.inactivityHours, lastInput.current, Date.now()) }
  const [scale, setScale] = useState(settings.scale)
  const [speed, setSpeed] = useState(1)
  // Only a fresh play request resets these. Keep overrides during handoffs and auto-next.
  function begin() {
    interact()
    setScale(settings.scale)
    setSpeed(1)
  }
  useLayoutEffect(() => { stream?.setPlaybackRate(speed) }, [stream, speed])
  const item = stream?.item
  // Track switches replace the player, but keep this episode's decisions.
  const state = useMemo(() => ({
    navigation: undefined as Awaited<ReturnType<Client['navigation']>> | undefined,
    previous: undefined as Title | undefined,
    markers: [] as Marker[], next: undefined as Title | undefined, dismissed: new Set<string>(),
    duration: item?.duration ?? 0, last: 0, elapsed: 0, active: '', action: undefined as Action | undefined
  }), [client, item?.id, item?.markerId, stream?.sourceId])
  const [, render] = useState(0)
  const delayKey = subtitleDelayKey(stream)
  const subtitleDelay = delayKey ? client?.picks.delay(delayKey) : undefined
  function adjustSubtitleDelay(stepMs: number) {
    if (!delayKey || !client || busy) return
    interact()
    client.picks.adjustDelay(delayKey, stepMs)
    render(n => n + 1)
  }
  useEffect(() => {
    if (!client || !item) return
    const controller = new AbortController()
    const { signal } = controller
    // Optional metadata must never delay opening the stream.
    if (stream) void client.navigation(item, stream.sourceId, signal).then(navigation => {
      if (signal.aborted) return
      state.navigation = navigation
      render(n => n + 1)
    }).catch(() => {})
    void client.markers(item, signal).then(markers => {
      if (!signal.aborted) state.markers = markers
    }).catch(() => {})
    void client.adjacentEpisodes(item, signal).then(neighbours => {
      if (signal.aborted || !neighbours) return
      state.previous = neighbours.previous
      state.next = neighbours.next
      render(n => n + 1)
    }).catch(() => {})
    return () => controller.abort()
  }, [state])

  function show(action?: Action) {
    const old = state.action
    if (action?.key === old?.key && action?.remaining === old?.remaining && action?.next === old?.next &&
      action?.automatic === old?.automatic && action?.compactLabel === old?.compactLabel) return
    state.action = action
    render(n => n + 1)
  }
  function progress(time: number, paused: boolean, seek = false) {
    if (!stream || !Number.isFinite(time)) return
    stream.progress(time, paused, seek)
    const marker = state.markers.find(m => m.start <= time && time < m.end)
    // The fallback tracks media time until EOF. Marker timers count real playing seconds.
    const left = state.duration - time
    const fallback = !marker && state.next && left > 0 && left <= 15 && !state.markers.some(m => m.type === 'Outro')
    const delta = (time - state.last) / speed
    state.last = time
    if (!marker && !fallback) {
      state.active = ''
      return show()
    }
    const key = marker ? marker.type + marker.start : 'fallback'
    const playing = !busy && !paused && !seek
    if (state.active !== key) state.elapsed = 0
    else if (playing && delta > 0 && delta < 1.5) state.elapsed += delta
    state.active = key
    const action = segmentAction(marker, state.next, settings.autoSkip, state.elapsed, left, settings.skipOff)
    if (!action || state.dismissed.has(action.key)) return show()
    if (action.remaining > 0) return show(action)
    if (!playing) return
    state.dismissed.add(action.key)
    show()
    if (!action.automatic) return
    if (action.next && !autoPlay()) return
    if (action.next || action.finish) {
      if (state.duration > 0) stream.progress(state.duration, true)
      return void complete(action.next, true)
    }
    if (action.seek !== undefined) return target(action.seek)
  }
  function target(end: number) {
    return state.duration > 0 ? Math.min(state.duration, end) : end
  }
  function dismiss() {
    if (!state.action) return
    state.dismissed.add(state.action.key)
    show()
  }
  function activate(seek: (seconds: number) => void) {
    const action = state.action
    if (busy || !action) return
    dismiss()
    if (action.next || action.finish) {
      if (stream && state.duration > 0) stream.progress(state.duration, true)
      return void complete(action.next, true)
    }
    if (action.seek !== undefined) seek(target(action.seek))
  }
  function canGoPrevious(time: number) {
    return !!state.previous && time >= 0 && time < 3
  }
  const loadQueue = useCallback((signal: AbortSignal) =>
    client && item ? client.upcomingEpisodes(item, signal) : Promise.resolve([]), [client, item])
  const queueSelection = useRef<Stream | undefined>(undefined)
  function playQueued(next: Title, paused: boolean) {
    const sameQueue = !!stream?.item.queue && next.queue === stream.item.queue
    if (!stream || busy || state.action || queueSelection.current === stream ||
        next.id === stream.item.id || (!sameQueue && (next.type !== 'Episode' || !next.seriesId ||
        next.seriesId !== stream.item.seriesId))) return
    queueSelection.current = stream
    interact()
    void complete({ ...next, resume: 0, fromStart: true, startPaused: paused }).finally(() => {
      if (queueSelection.current === stream) queueSelection.current = undefined
    })
  }
  function playNext() {
    if (!stream || busy || !state.next) return
    interact()
    void complete({ ...state.next, resume: 0, fromStart: true })
  }
  function previousOrRestart(time: number, seek: (seconds: number) => void) {
    if (!stream || busy) return
    interact()
    if (state.previous && canGoPrevious(time)) {
      void complete({ ...state.previous, resume: 0, fromStart: true })
    } else seek(0)
  }
  function ended() {
    if (stream && state.duration > 0) stream.progress(state.duration, true)
    const next = state.dismissed.has('end') || !autoPlay() ? undefined : state.next
    return complete(next, true)
  }
  function loaded(duration: number) {
    if (Number.isFinite(duration) && duration > 0) state.duration = duration
  }
  return {
    scale, setScale, speed, setSpeed, begin, subtitleDelay, adjustSubtitleDelay,
    action: state.action, interact, progress, dismiss, activate, ended, loaded,
    hasNext: !!state.next, playNext, canGoPrevious, previousOrRestart,
    canOpenQueue: (item?.type === 'Episode' && !!item.seriesId && (!item.queue || !!state.next)) || (!!item?.queue && !!state.next),
    loadQueue, playQueued,
    chapters: state.navigation?.chapters ?? [],
    trickplayUrls: state.navigation?.trickplayUrls ?? [],
    chapterAt: (time: number) => state.navigation?.chapterAt(time),
    previewAt: (time: number) => state.navigation?.previewAt(time)
  }
}
