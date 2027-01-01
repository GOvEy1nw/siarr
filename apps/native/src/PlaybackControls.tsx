import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator, Animated, AppState, BackHandler, DeviceEventEmitter, Easing, FlatList, I18nManager, Image, Keyboard, Modal, NativeModules, findNodeHandle, PixelRatio, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, TVFocusGuideView,
  useTVEventHandler, useWindowDimensions, View
} from 'react-native'
import type { Stream, TrackSelection } from '@siarr/playback'
import { bitrateLabel, clock, finishTime, videoScales, scaleLabels, playbackSpeeds, subtitleDelaySteps, subtitleDelayLabel } from '@siarr/playback/src/controls'
import type { Card } from '@siarr/playback/src/library'
import type { DebugTrack } from '@siarr/playback/src/playbackInformation'
import type { useProbe } from '@siarr/playback/src/useProbe'
import { SiarrIcon, SiarrLoadingLogo, SiarrTrimmedLogo } from './Icons'
import { useSafeInsets } from './useSafeInsets'

type Props = {
  mpv?: boolean
  mpvOutput?: string
  stream: Stream
  host: React.RefObject<View | null>
  changeBoost: (db: number) => Promise<string | undefined>
  episode: ReturnType<typeof useProbe>['episode']
  ready: boolean
  foreground: boolean
  buffered: number
  buffering: boolean
  busy: boolean
  message: string
  elapsed: number
  duration: number
  paused: boolean
  setPaused: (paused: boolean) => void
  selectTrack: (selection: TrackSelection) => void
  seek: (seconds: number) => void
  exit: () => void
  onInset: (pixels: number) => void
  enterPiP?: () => void
  inPiP?: boolean
  videoSize?: { width: number; height: number }
}

const settingsGroups = ['Playback speed', 'Video scale', 'Subtitle delay', 'Playback information'] as const
type SettingsGroup = typeof settingsGroups[number]
type Menu = 'Subtitle language' | 'Subtitle results' | 'Queue' | 'Audio' | 'Centre channel boost' | 'Subtitles' | 'Playback settings' | SettingsGroup
const touch = !Platform.isTV
const PlaybackInteraction = React.createContext<() => void>(() => {})

function seekMultiplier(repeats: number, duration: number) {
  const count = Math.floor(repeats / 3)
  if (duration <= 0 || count <= 0) return 1
  if (duration < 1800) return count < 30 ? 1 : 2
  if (duration < 5400) return count < 13 ? 1 : count < 50 ? 2 : count < 75 ? 3 : 4
  if (duration < 9000) return count < 20 ? 1 : count < 40 ? 2 : count < 60 ? 4 : 6
  return count < 20 ? 1 : count < 40 ? 3 : count < 60 ? 6 : 10
}

function Button({ label, detail, children, onPress, preferred, disabled, primary, selected, buttonRef, reveal, nextFocusUp, nextFocusDown }: {
  label: string; detail?: string; children?: React.ReactNode; onPress: () => void; preferred?: boolean
  disabled?: boolean; primary?: boolean; selected?: boolean; reveal?: (y: number, node: View | null) => void
  buttonRef?: (node: View | null) => void; nextFocusUp?: number; nextFocusDown?: number
}) {
  const interact = React.useContext(PlaybackInteraction)
  const [focused, setFocused] = useState(false)
  const icon = !!children
  const button = useRef<View>(null)
  // Wait for the new player to load before reclaiming focus from the track dialog.
  useEffect(() => {
    if (!Platform.isTV || !primary || !preferred || disabled) return
    const frame = requestAnimationFrame(() => button.current?.requestTVFocus())
    return () => cancelAnimationFrame(frame)
  }, [primary, preferred, disabled])
  return <Pressable ref={node => { button.current = node; buttonRef?.(node) }} accessibilityRole="button" accessibilityLabel={detail ? label + ' · ' + detail : label} accessibilityState={{ disabled, selected }}
    disabled={disabled} focusable={!disabled} hasTVPreferredFocus={preferred && !disabled}
    nextFocusUp={nextFocusUp} nextFocusDown={nextFocusDown}
    onLayout={!touch && preferred && reveal ? event => reveal(event.nativeEvent.layout.y, button.current) : undefined}
    onPress={() => { interact(); onPress() }} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    style={({ pressed }) => [icon ? s.icon : s.choice, touch && (icon ? s.touchIcon : s.touchChoice),
      !icon && focused && s.selected, pressed && { opacity: 0.65 },
      disabled && { opacity: 0.3 }]}>
    {icon ? <View style={[s.symbol, primary && s.primary, touch && primary && s.touchPrimary,
      !focused && Platform.isTV && { opacity: 0.45 }]}>{children}</View> :
      <View style={{ flexShrink: 1 }}>
        <Text style={[s.text, focused && s.dark]}>{selected ? '✓  ' : ''}{label}</Text>
        {!!detail && <Text style={[s.informationLabel, focused && s.dark]} numberOfLines={2}>{detail}</Text>}
      </View>}
  </Pressable>
}

type Downloads = NonNullable<Stream['downloads']>
type Language = Awaited<ReturnType<Downloads['languages']>>[number]
type Result = Awaited<ReturnType<Downloads['search']>>[number]

function SubtitleResultRow({ row, preferred, disabled, onPress }: {
  row: Result; preferred: boolean; disabled: boolean; onPress: () => void
}) {
  const interact = React.useContext(PlaybackInteraction)
  const [focused, setFocused] = useState(false)
  return <Pressable accessibilityRole="button" accessibilityLabel={[row.label, row.detail].filter(Boolean).join(' · ')}
    accessibilityState={{ disabled }} disabled={disabled} focusable={!disabled} hasTVPreferredFocus={preferred && !disabled}
    onPress={() => { interact(); onPress() }} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    style={[s.choice, focused && s.selected, disabled && { opacity: 0.3 }]}>
    <View style={s.subtitleResultRow}>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        {row.hashMatch && <Text style={[s.hashMatchLabel, focused && s.dark]}>Exact hash match</Text>}
        <Text style={[s.text, focused && s.dark]} numberOfLines={2}>{row.label}</Text>
        {!!row.detail && <Text style={[s.informationLabel, focused && s.dark]} numberOfLines={2}>{row.detail}</Text>}
      </View>
      {row.rating !== undefined && <View style={s.ratingBadge}>
        <Text style={[s.informationLabel, focused && s.dark]}>{row.rating.toFixed(1)}</Text>
        <SiarrIcon name="star" size={13} color={focused ? '#92400e' : '#facc15'} />
      </View>}
    </View>
  </Pressable>
}

function SubtitleSearch({ downloads, mode, language, selectLanguage, openLanguages, choose, busy }: {
  downloads: Downloads
  mode: 'languages' | 'results'
  language: Language
  selectLanguage: (value: Language) => void
  openLanguages: () => void
  choose: Props['selectTrack']
  busy: boolean
}) {
  const [languages, setLanguages] = useState<Language[]>([])
  const [results, setResults] = useState<Result[]>([])
  const [draft, setDraft] = useState(language.code)
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState(mode === 'results' ? 'Searching…' : 'Loading languages…')
  const request = useRef<AbortController | null>(null)
  useEffect(() => { setDraft(language.code) }, [language.code])
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    request.current = controller
    setStatus(mode === 'results' ? 'Searching…' : 'Loading languages…')
    if (mode === 'results') setResults([])
    else setLanguages([])
    async function load() {
      try {
        if (mode === 'results') {
          const rows = await downloads.search(language.code, signal)
          if (signal.aborted) return
          setResults(rows)
          setStatus(rows.length ? '' : 'No subtitles found for "' + language.code + '". Try another language code.')
        } else {
          const rows = await downloads.languages(signal)
          if (signal.aborted) return
          setLanguages(rows)
          setStatus(rows.length ? '' : 'No languages available.')
        }
      } catch {
        if (!signal.aborted) setStatus('Search unavailable. Check your Jellyfin permissions and subtitle providers.')
      }
    }
    void load()
    return () => controller.abort()
  }, [downloads, mode, language.code])

  async function downloadOne(row: Result) {
    const signal = request.current?.signal
    if (!signal || signal.aborted || saving) return
    setSaving(true)
    setStatus('Downloading and applying subtitle…')
    try {
      const selection = await row.download(signal)
      if (signal.aborted) return
      if (selection) choose(selection)
      else {
        setSaving(false)
        setStatus('Could not identify the downloaded track. Reopen subtitles to check.')
      }
    } catch {
      if (!signal.aborted) {
        setSaving(false)
        setStatus('Could not confirm the download. Check Jellyfin before retrying.')
      }
    }
  }

  function submitDraft() {
    const clean = draft.trim().toLowerCase()
    Keyboard.dismiss()
    if (clean && clean !== language.code) selectLanguage({ code: clean, label: clean.toUpperCase() })
  }

  return <>
    {mode === 'results' && <View style={s.langSearchRow}>
      <Text style={s.informationLabel}>Language</Text>
      <TextInput value={draft} onChangeText={setDraft} editable={!busy && !saving}
        autoCapitalize="none" autoCorrect={false} returnKeyType="search"
        accessibilityLabel="Subtitle language code" placeholder="eng" placeholderTextColor="#8e8e98"
        onSubmitEditing={submitDraft} style={s.langInput} />
      <Button label="Search" disabled={busy || saving || !draft.trim()} onPress={submitDraft} />
      <Button label="All languages" disabled={busy || saving} onPress={openLanguages} />
    </View>}
    {!!status && <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 4 }}>
      {(saving || status === 'Searching…' || status === 'Loading languages…') && <ActivityIndicator color={white} size="small" />}
      <Text accessibilityLiveRegion="polite" style={s.text}>{status}</Text>
    </View>}
    {mode === 'languages' && languages.map((row, i) => <Button key={row.code} label={row.label} detail={row.code.toUpperCase()}
      preferred={i === 0} selected={row.code === language.code} disabled={busy} onPress={() => selectLanguage(row)} />)}
    {mode === 'results' && !saving && results.map((row, i) => <SubtitleResultRow key={i} row={row}
      preferred={i === 0} disabled={busy || saving} onPress={() => void downloadOne(row)} />)}
  </>
}

function TimedPrompt({ episode, busy, paused, buffering, seek }: Pick<Props, 'episode' | 'busy' | 'paused' | 'buffering' | 'seek'>) {
  const action = episode.action!
  const active = !busy && !paused && !buffering
  const speed = episode.speed > 0 ? episode.speed : 1
  const totalSec = Math.max(0.1, action.total)
  const fullLabel = action.label + (action.remaining != null ? (action.automatic ? ' ' : ' · ') + action.remaining + 's' : '')
  const tvLabel = action.compactLabel
  const [pillWidth, setPillWidth] = useState(0)
  const initialFill = Math.max(0, Math.min(1, 1 - action.remainingExact / totalSec))
  const fill = useRef(new Animated.Value(initialFill)).current
  const running = useRef({ active: false, speed, startFill: initialFill, startAt: 0, totalMs: totalSec * 1000 })

  useEffect(() => {
    if (!pillWidth) return
    const totalMs = (action.tracksMediaTime ? totalSec / speed : totalSec) * 1000
    const targetFill = Math.max(0, Math.min(1, 1 - action.remainingExact / totalSec))
    if (!active) {
      if (running.current.active) {
        const elapsedFill = running.current.totalMs > 0
          ? (Date.now() - running.current.startAt) / running.current.totalMs : 0
        running.current.active = false
        running.current.startFill = Math.max(0, Math.min(1, running.current.startFill + elapsedFill))
        fill.stopAnimation(value => {
          if (Number.isFinite(value)) running.current.startFill = Math.max(0, Math.min(1, value))
        })
      }
      return
    }
    const now = Date.now()
    if (running.current.active && running.current.speed === speed && running.current.totalMs === totalMs) {
      const predictedFill = Math.min(1, running.current.startFill + (now - running.current.startAt) / totalMs)
      if (Math.abs(predictedFill - targetFill) * totalMs < 750) return
    }
    const startFill = running.current.active || Math.abs(running.current.startFill - targetFill) * totalMs >= 750
      ? targetFill
      : running.current.startFill
    const duration = Math.max(0, Math.round((1 - startFill) * totalMs))
    running.current = { active: true, speed, startFill, startAt: now, totalMs }
    fill.setValue(startFill)
    Animated.timing(fill, {
      toValue: 1, duration, easing: Easing.linear, useNativeDriver: true
    }).start()
  }, [pillWidth, active, speed, totalSec, action.tracksMediaTime, action.remaining, action.remainingExact, fill])

  useEffect(() => () => { fill.stopAnimation() }, [fill])

  const width = pillWidth || 1
  const translateX = useMemo(() => fill.interpolate({ inputRange: [0, 1], outputRange: [-width, 0] }), [fill, width])
  return <Pressable hasTVPreferredFocus={!busy} disabled={busy} accessibilityRole="button"
    accessibilityLabel={action.next ? fullLabel + ' · ' + action.next.name : fullLabel}
    accessibilityHint="Press Back to dismiss" style={s.tvPrompt}
    onLayout={e => {
      const measured = Math.ceil(e.nativeEvent.layout.width)
      if (measured > 0 && measured !== pillWidth) setPillWidth(measured)
    }}
    onPress={() => { episode.interact(); episode.activate(seek) }}>
    <Animated.View pointerEvents="none" style={[s.countdown, {
      width,
      opacity: pillWidth > 0 ? 1 : 0,
      transform: [{ translateX }]
    }]} />
    <SiarrIcon name="next" size={14} color={white} />
    <Text style={s.time} numberOfLines={1}>{tvLabel}</Text>
  </Pressable>
}

function SkipIndicator({ delta, pulse }: { delta: number; pulse: number }) {
  const backward = delta < 0
  const rotation = useRef(new Animated.Value(0)).current
  const currentAngle = useRef(0)
  useEffect(() => {
    const next = currentAngle.current + (backward ? -270 : 270)
    const anim = Animated.timing(rotation, { toValue: next, duration: 800, useNativeDriver: true })
    anim.start(() => { currentAngle.current = next })
    return () => anim.stop()
  }, [pulse, backward])
  const spin = rotation.interpolate({
    inputRange: [-3600, 3600],
    outputRange: ['-3600deg', '3600deg']
  })
  return <View pointerEvents="none" style={s.skipIndicator}>
    <Animated.View style={{ transform: [{ rotate: spin }, { scaleX: backward ? -1 : 1 }] }}>
      <SiarrIcon name="skip_circle" size={55} color={white} />
    </Animated.View>
    <Text style={s.skipSeconds}>{Math.abs(Math.round(delta))}</Text>
  </View>
}

function InformationRow({ label, value, first, buttonRef, onReady, onFocus }: {
  label: string; value: string; first: boolean; buttonRef?: (node: View | null) => void
  onReady?: (y: number) => void; onFocus: (y: number) => void
}) {
  const [focused, setFocused] = useState(false)
  const y = useRef(0)
  return <View ref={buttonRef} accessible accessibilityRole="text" accessibilityLabel={label + ': ' + value}
    focusable={!touch} hasTVPreferredFocus={!touch && first}
    onLayout={event => { y.current = event.nativeEvent.layout.y; onReady?.(y.current) }}
    onFocus={() => { setFocused(true); onFocus(y.current) }} onBlur={() => setFocused(false)}
    style={[s.informationRow, focused && s.selected]}>
    <Text style={[s.informationLabel, focused && s.dark]}>{label}</Text>
    <Text style={[s.text, s.informationValue, focused && s.dark]}>{value}</Text>
  </View>
}

function SeekPreview({ episode, stream, time, small }: Pick<Props, 'episode' | 'stream'> & { time: number; small: boolean }) {
  const [failed, setFailed] = useState<string>()
  const preview = episode.previewAt(time)
  const valid = preview && preview.width > 0 && preview.height > 0 && preview.columns > 0 && preview.rows > 0 &&
    preview.column >= 0 && preview.column < preview.columns && preview.row >= 0 && preview.row < preview.rows
  let w = small ? 112 : 160
  let h = preview && valid ? w * preview.height / preview.width : 0
  if (!touch && preview && valid) {
    h = 160
    w = Math.max(160, Math.min(320, Math.round(h * preview.width / preview.height)))
  }
  return <View pointerEvents="none" style={[s.seekPreview, !touch && s.tvSeekPreview]}>
    {preview && valid && failed !== preview.uri && <View style={[s.previewCrop, !touch && s.tvPreviewCrop, { width: w, height: h }]}>
      <Image source={{ uri: preview.uri, headers: stream.nativeSource.headers }} accessible={false} resizeMode="stretch"
        onError={() => setFailed(preview.uri)} style={{ position: 'absolute', width: w * preview.columns,
          height: h * preview.rows, left: -w * preview.column, top: -h * preview.row }} />
    </View>}
    {touch && <Text style={s.time}>{clock(time)}</Text>}
  </View>
}

function PlaybackTile({ name, image, caption, width, selected, preferred, headers, disabled, onPress, onFocus }: {
  name: string; image?: string; caption: string; width: number; selected?: boolean; preferred: boolean
  headers: Stream['nativeSource']['headers']; disabled: boolean; onPress: () => void; onFocus: () => void
}) {
  const interact = React.useContext(PlaybackInteraction)
  const [focused, setFocused] = useState(false)
  const [failed, setFailed] = useState(false)
  const button = useRef<View>(null)
  return <Pressable ref={button} accessibilityRole="button" accessibilityLabel={[name, caption].filter(Boolean).join(' · ')}
    accessibilityState={{ selected, disabled }} disabled={disabled} focusable={!disabled}
    hasTVPreferredFocus={!touch && preferred && !disabled}
    onLayout={() => { if (!touch && preferred && !disabled) button.current?.requestTVFocus() }}
    onFocus={() => { setFocused(true); onFocus() }} onBlur={() => setFocused(false)} onPress={() => { interact(); onPress() }}
    style={[s.chapterTile, { width }, focused && s.chapterFocus]}>
    <View style={[s.chapterImage, { height: width * 9 / 16 }]}>
      {!!image && !failed && <Image accessible={false} source={{ uri: image, headers }}
        style={StyleSheet.absoluteFill} resizeMode="cover" onError={() => setFailed(true)} />}
      {selected && <Text style={s.chapterBadge}>✓</Text>}
    </View>
    <Text style={s.text} numberOfLines={2}>{name}</Text>
    {!!caption && <Text style={s.time}>{caption}</Text>}
  </Pressable>
}

function ChapterRow({ episode, stream, elapsed, width, small, disabled, onSelect }: Pick<Props, 'episode' | 'stream' | 'elapsed'> & {
  width: number; small: boolean; disabled: boolean; onSelect: (time: number) => void
}) {
  const current = useRef(episode.chapterAt(elapsed)?.start ?? episode.chapters[0]?.start).current
  const index = Math.max(0, episode.chapters.findIndex(chapter => chapter.start === current))
  const cardWidth = Math.min(small ? 112 : 200, width * .6)
  const list = useRef<FlatList<Props['episode']['chapters'][number]>>(null)
  const initial = Math.min(index, Math.max(0, episode.chapters.length - Math.max(1, Math.floor(width / (cardWidth + 12)))))
  return <FlatList ref={list} horizontal data={episode.chapters} accessibilityLabel="Chapters"
    keyExtractor={(chapter, i) => chapter.start + ':' + i} style={[s.chapterRow, { height: cardWidth * 9 / 16 + 80 }]}
    initialScrollIndex={initial} initialNumToRender={5} maxToRenderPerBatch={3} windowSize={3}
    removeClippedSubviews={false} showsHorizontalScrollIndicator keyboardShouldPersistTaps="handled"
    getItemLayout={(_, i) => ({ length: cardWidth + 12, offset: (cardWidth + 12) * i, index: i })}
    ItemSeparatorComponent={() => <View style={{ width: 12 }} />}
    renderItem={({ item, index: i }) => <PlaybackTile name={item.name} image={item.image} caption={clock(item.start)}
      width={cardWidth} selected={item.start === current}
      preferred={i === index} headers={stream.nativeSource.headers} disabled={disabled}
      onPress={() => onSelect(item.start)} onFocus={() => list.current?.scrollToIndex({ index: i, animated: false, viewPosition: .4 })} />} />
}

type QueueEntries = Awaited<ReturnType<Props['episode']['loadQueue']>>

function QueueRow({ episode, stream, paused, close }: Pick<Props, 'episode' | 'stream' | 'paused'> & { close: () => void }) {
  const [entries, setEntries] = useState<QueueEntries>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const list = useRef<FlatList<QueueEntries[number]>>(null)
  const { loadQueue } = episode
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    void loadQueue(signal).then(items => {
      if (!signal.aborted) setEntries(items)
    }).catch(() => {
      if (!signal.aborted) setFailed(true)
    })
    return () => controller.abort()
  }, [loadQueue, attempt])

  const width = 248
  return <View style={s.queue}>
    <Text accessibilityRole="header" style={s.title}>Queue</Text>
    {entries?.length ? <FlatList horizontal ref={list} data={entries} accessibilityLabel="Upcoming episodes"
      keyExtractor={entry => entry.item.id} style={[s.chapterRow, { height: 224 }]}
      initialNumToRender={5} maxToRenderPerBatch={4} windowSize={3} removeClippedSubviews={false}
      showsHorizontalScrollIndicator={false}
      getItemLayout={(_, i) => ({ length: width + 16, offset: (width + 16) * i, index: i })}
      ItemSeparatorComponent={() => <View style={{ width: 16 }} />}
      renderItem={({ item: { item, image }, index }) => <PlaybackTile
        name={item.episodeHeading || item.name} caption={item.duration ? clock(item.duration) : ''}
        width={width} image={image} headers={stream.nativeSource.headers} preferred={index === 0} disabled={false}
        onFocus={() => list.current?.scrollToIndex({ index, animated: false, viewPosition: .4 })}
        onPress={() => episode.playQueued(item, paused)} />} />
      : <View style={s.queueStatus}>
        {!failed && !entries && <ActivityIndicator color={white} />}
        <Text style={s.text} accessibilityLiveRegion="polite">{failed ? 'Could not load the queue.'
          : entries ? 'No upcoming episodes.' : 'Loading upcoming episodes…'}</Text>
        {failed && <Button label="Retry" preferred onPress={() => { setFailed(false); setAttempt(n => n + 1) }} />}
        <Button label="Back" preferred={!failed} onPress={close} />
      </View>}
  </View>
}

type PlayerStats = {
  display?: string; rendered?: number; dropped?: number; heap?: string
  video?: string; audio?: string; bufferMs?: number
  videoDecoder?: string; audioDecoder?: string; audioOutput?: string; audioEncoding?: number
  transferBps?: number; estimateBps?: number
  tracks?: DebugTrack[]
}

function formatAudioConversion(stream: Stream, mpv: boolean | undefined, mpvOutput: string | undefined,
  stats: PlayerStats | undefined, boostDb: number) {
  const info = stream.audioConvInfo
  const channels = info?.channels ?? 0
  const boost = boostDb > 0 && channels >= 6 ? ` (+${boostDb}dB C)` : ''
  const engine = mpv ? 'MPV' : 'FFmpeg'
  if (mpv) {
    if (mpvOutput?.includes('passthrough')) return 'No - Bitstream passthrough'
    if (mpvOutput?.includes('AC-3')) return `Yes - On-device AC-3 5.1 (${engine})${boost}`
    if (mpvOutput?.includes('stereo') && channels > 2) return `Yes - On-device stereo downmix (${engine})${boost}`
    return boost ? `Yes - On-device PCM (${engine})${boost}` : 'No - Direct PCM'
  }
  if (info?.serverAc3) return 'No - Server AC-3 transcode'
  const enc = stats?.audioEncoding
  if (enc != null && [5, 6, 7, 8, 14, 18].includes(enc)) {
    if (info?.nativeAc3 && enc === 5 && !stats?.audioDecoder?.toLowerCase().includes('ffmpeg')) {
      return 'No - Bitstream passthrough'
    }
    return stats?.audioDecoder?.toLowerCase().includes('ffmpeg')
      ? `Yes - On-device AC-3 5.1 (${engine})${boost}`
      : 'No - Bitstream passthrough'
  }
  if (info?.needsStereo && channels > 2) return `Yes - Stereo downmix (Server)`
  if (boost) return `Yes - On-device PCM (${engine})${boost}`
  return 'No - Direct PCM'
}

function TrackTable({ tracks, onFocusChange }: { tracks: DebugTrack[]; onFocusChange: (focused: boolean) => void }) {
  const [expanded, setExpanded] = useState(false)
  const selectedTracks = tracks.filter(t => t.selected)
  const visible = expanded ? tracks : (selectedTracks.length ? selectedTracks : tracks.slice(0, 3))
  const extra = Math.max(0, tracks.length - selectedTracks.length)
  return <View style={s.trackTable}>
    <View style={s.trackHeaderRow}>
      <Text style={[s.trackCell, { flex: 0.55, textAlign: 'center' }]}>Selected</Text>
      <Text style={[s.trackCell, { flex: 0.35 }]}>ID</Text>
      <Text style={[s.trackCell, { flex: 0.45 }]}>Type</Text>
      <Text style={[s.trackCell, { flex: 0.65 }]}>Codec</Text>
      <Text style={[s.trackCell, { flex: 1.05 }]}>Supported</Text>
      <Text style={[s.trackCell, { flex: 1.15 }]}>Labels</Text>
    </View>
    <ScrollView style={{ maxHeight: 150 }} showsVerticalScrollIndicator={false}>
      {visible.map((track, idx) => <Pressable key={track.type + ':' + track.id + ':' + idx}
        focusable={!touch} onFocus={() => onFocusChange(true)} onBlur={() => onFocusChange(false)}
        style={({ focused }) => [s.trackRow, track.selected && s.trackRowSelected, focused && s.trackRowFocused]}>
        <View style={{ flex: 0.55, alignItems: 'center', justifyContent: 'center' }}>
          {track.selected ? <SiarrIcon name="check" size={11} color={white} /> : <Text style={s.trackCell}>-</Text>}
        </View>
        <Text style={[s.trackCell, { flex: 0.35 }]} numberOfLines={1}>{track.id}</Text>
        <Text style={[s.trackCell, { flex: 0.45 }]} numberOfLines={1}>{track.type}</Text>
        <Text style={[s.trackCell, { flex: 0.65 }]} numberOfLines={1}>{track.codec}</Text>
        <Text style={[s.trackCell, { flex: 1.05 }]} numberOfLines={1}>{track.supported}</Text>
        <Text style={[s.trackCell, { flex: 1.15 }]} numberOfLines={1}>{track.labels.join(', ') || '-'}</Text>
      </Pressable>)}
    </ScrollView>
    {extra > 0 && <View style={{ alignItems: 'flex-end', marginTop: 4 }}>
      <Pressable focusable={!touch} accessibilityRole="button"
        onFocus={() => onFocusChange(true)} onBlur={() => onFocusChange(false)}
        onPress={() => setExpanded(v => !v)}
        style={({ focused }) => [s.trackToggleBtn, focused && s.selected]}>
        {({ focused }) => <Text style={[s.trackToggleText, focused && s.dark]}>
          {expanded ? 'Hide' : `Show more (${extra})`}
        </Text>}
      </Pressable>
    </View>}
  </View>
}

function Diagnostics({ stream, host, mpv, mpvOutput, videoSize, buffered, elapsed, boostDb, onFocusChange }:
  Pick<Props, 'stream' | 'host' | 'mpv' | 'mpvOutput' | 'videoSize' | 'buffered' | 'elapsed'> & {
    boostDb: number; onFocusChange: (focused: boolean) => void
  }) {
  const [stats, setStats] = useState<PlayerStats>()
  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>
    async function update() {
      const tag = findNodeHandle(host.current)
      const method = mpv ? NativeModules.SiarrCodecs?.deviceStats : NativeModules.SiarrCodecs?.playbackStats
      const sample = tag && method ? await method(tag).catch(() => null) : null
      if (!active) return
      setStats(sample ?? undefined)
      timer = setTimeout(update, 2000)
    }
    void update()
    return () => { active = false; clearTimeout(timer) }
  }, [host, stream, mpv])
  const delivery = stream.playbackInfo
  const get = (label: string) => delivery.find(row => row.label === label)?.value
  const rate = (bps?: number) => bps && bps > 0 ? bitrateLabel(Math.round(bps / 1000) * 1000) : undefined
  const mpvVideo = mpv && videoSize?.width && videoSize?.height
    ? `${Math.round(videoSize.width)} × ${Math.round(videoSize.height)}` : undefined
  const mpvBufferSec = mpv ? Math.max(0, buffered - elapsed) : undefined
  const audioConv = formatAudioConversion(stream, mpv, mpvOutput, stats, boostDb)
  const tc = stream.transcodeInfo
  const columns: [string, string | undefined][][] = [
    [
      ['Backend', mpv ? 'MPV' : 'ExoPlayer'],
      ['Play method', get('Play method')],
      ['Video decoder', mpv ? 'mediacodec-copy' : stats?.videoDecoder],
      ['Audio decoder', mpv ? 'MPV AudioTrack' : (stats?.audioDecoder ?? 'Passthrough / None')],
      ['Audio Conv', audioConv],
      ['Display', stats?.display]
    ],
    [
      ['Source', get('Source video')],
      ['Video format', stats?.video ?? mpvVideo],
      ['Audio output', mpv ? (mpvOutput || 'AudioTrack') : (stats?.audioOutput ?? stats?.audio)],
      ['Bitrate', rate(stats?.transferBps) ?? get('Source bitrate')],
      ['Bitrate (est)', rate(stats?.estimateBps)],
      ['Frames', stats?.rendered != null ? `${stats.rendered} rendered · ${stats.dropped ?? 0} dropped` : undefined],
      ['Buffer', stats?.bufferMs != null ? (stats.bufferMs / 1000).toFixed(1) + 's' : mpvBufferSec != null ? mpvBufferSec.toFixed(1) + 's' : undefined],
      ['Memory', stats?.heap]
    ]
  ]
  if (tc) {
    columns.push([
      ['Reason', tc.reasons],
      ['Container', tc.container],
      ['Target rate', tc.bitrate ? bitrateLabel(tc.bitrate) : undefined],
      ['Video', [tc.videoCodec, tc.width && tc.height ? `${tc.width}×${tc.height}` : undefined].filter(Boolean).join(', ')],
      ['Video Direct', tc.videoDirect ? 'true' : 'false'],
      ['Audio', [tc.audioCodec, tc.audioChannels ? `ch=${tc.audioChannels}` : undefined].filter(Boolean).join(', ')],
      ['Audio Direct', tc.audioDirect ? 'true' : 'false']
    ])
  }
  const tracks = stats?.tracks?.length ? stats.tracks : stream.debugTracks
  return <View pointerEvents="box-none" style={s.diagnosticsWrap}>
    <View style={s.diagnostics}>
      {columns.map((column, i) => <View key={i} style={{ flex: 1, gap: 3 }}>
        {column.map(([key, value]) => value && <View style={{ flexDirection: 'row' }} key={key}>
          <Text style={s.statLabel}>{key}</Text>
          <Text style={s.statValue} numberOfLines={2}>{value}</Text>
        </View>)}
      </View>)}
    </View>
    {!!tracks?.length && <TrackTable tracks={tracks} onFocusChange={onFocusChange} />}
  </View>
}

let speedSubscription = 0

function useSpeedAvailable(host: Props['host'], enabled: boolean) {
  const [available, setAvailable] = useState(true)
  useEffect(() => {
    setAvailable(true)
    if (!enabled) return
    const tag = findNodeHandle(host.current)
    if (!tag) return
    // A track change can replace the player inside the same native host.
    const id = ++speedSubscription
    const listener = DeviceEventEmitter.addListener('SiarrPlaybackSpeed:' + id, setAvailable)
    void NativeModules.SiarrCodecs.observePlaybackSpeed(tag, id).catch(() => {})
    return () => listener.remove()
  }, [host, enabled])
  return !enabled || available
}

export default function PlaybackControls({ host, mpv, mpvOutput, changeBoost, stream, episode, ready, busy, message, elapsed, duration,
  paused, setPaused, selectTrack, seek, exit, onInset, enterPiP, inPiP = false, videoSize, foreground, buffered, buffering }: Props) {
  const { action } = episode
  const settings = episode.playerSettings
  const timeout = settings.controllerTimeoutMs
  const diagnosticsAvailable = !touch && Platform.OS === 'android'
  const [boostMessage, setBoostMessage] = useState('')
  const [savingBoost, setSavingBoost] = useState(false)
  const [boostFocus, setBoostFocus] = useState(false)
  const [debug, setDebug] = useState(diagnosticsAvailable && settings.showDebugInfo)
  const [debugFocused, setDebugFocused] = useState(false)
  const { width, height } = useWindowDimensions()
  const insets = useSafeInsets()
  const compact = width < 500
  const short = touch && height < 420
  const side = width < 370 ? s.narrowSide : s.side
  const [logoFailed, setLogoFailed] = useState<string>()
  // Library cards carry display metadata, while retries and automatic next items can be plain titles.
  const item: Partial<Card> = stream.item
  const subtitleLine = [item.episodeHeading, stream.versionLabel].filter(Boolean).join(' · ')
  const [visible, setVisible] = useState(touch || paused)
  const [loading, setLoading] = useState(false)
  const [menu, setMenu] = useState<Menu>()
  const downloads = touch ? undefined : stream.downloads
  const [language, setLanguage] = useState<Language>(() => {
    const code = downloads?.defaultLanguage || 'eng'
    return { code, label: code.toUpperCase() }
  })
  const resumeAfterSearch = useRef(false)
  const [downloadFocus, setDownloadFocus] = useState(false)
  const searching = menu === 'Subtitle language' || menu === 'Subtitle results'
  const [subFirstNode, setSubFirstNode] = useState<View | null>(null)
  const [subLastNode, setSubLastNode] = useState<View | null>(null)
  const subFirstTag = !touch && subFirstNode ? findNodeHandle(subFirstNode) ?? undefined : undefined
  const subLastTag = !touch && subLastNode ? findNodeHandle(subLastNode) ?? undefined : undefined
  const [delayFocus, setDelayFocus] = useState(false)
  const [utilityFocus, setUtilityFocus] = useState<'settings' | 'queue'>()
  const [settingsGroup, setSettingsGroup] = useState<SettingsGroup>('Playback speed')
  const delayFromSubtitles = menu === 'Subtitle delay' && delayFocus
  const inSettingsGroup = !delayFromSubtitles && menu === settingsGroup
  const speedAvailable = useSpeedAvailable(host, diagnosticsAvailable && !mpv && ready)
  const preferredGroup = settingsGroup === 'Subtitle delay' && episode.subtitleDelay === undefined ? 'Playback speed' : settingsGroup
  const activeGroup = preferredGroup === 'Playback speed' && !speedAvailable ? 'Video scale' : preferredGroup
  React.useLayoutEffect(() => {
    if (speedAvailable) return
    if (episode.speed !== 1) episode.setSpeed(1)
    if (menu === 'Playback speed') setMenu('Playback settings')
  }, [speedAvailable, menu, episode.speed, episode.setSpeed])
  const [playbackInfo, setPlaybackInfo] = useState<{ label: string; value: string }[]>([])
  const settingsButton = useRef<View>(null)
  const queueButton = useRef<View>(null)
  const settingEntry = useRef<View>(null)
  const menuList = useRef<ScrollView>(null)
  const [pulse, setPulse] = useState(0)
  const [skipPulse, setSkipPulse] = useState(0)
  const [scrub, setScrub] = useState<number>()
  const [peek, setPeek] = useState<number>()
  const [seekDelta, setSeekDelta] = useState(0)
  const [scaleHint, setScaleHint] = useState('')
  const lastTap = useRef<{ time: number; zone: 'left' | 'center' | 'right' }>({ time: 0, zone: 'center' })
  const tapTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const pinchStart = useRef<number | undefined>(undefined)
  const scaleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => { clearTimeout(tapTimer.current); clearTimeout(scaleTimer.current) }, [])
  useEffect(() => {
    if (!inPiP) return
    setVisible(false)
    setMenu(undefined)
    setChaptersOpen(false)
  }, [inPiP])
  const lastSeek = useRef({ time: 0, target: 0, delta: 0 })
  const heldSeek = useRef<ReturnType<typeof setInterval> | undefined>(undefined)
  const pendingSeek = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const pauseCommand = useRef(paused)
  useEffect(() => { pauseCommand.current = paused }, [paused])
  const [chaptersOpen, setChaptersOpen] = useState(false)
  const [barFocused, setBarFocused] = useState(false)
  const [preferBar, setPreferBar] = useState(false)
  const [panelHeight, setPanelHeight] = useState(0)
  const barWidth = useRef(0)
  const seekBar = useRef<View>(null)
  const canSeek = ready && duration > 0 && !busy
  const mediaTime = useRef(elapsed)
  mediaTime.current = elapsed
  const isolated = !touch && (!!action || !foreground)
  const panelVisible = visible && !isolated && menu !== 'Subtitle delay'
  const transportBlocked = busy || !ready || !!menu || chaptersOpen || isolated
  const finishingPreview = !visible && peek !== undefined && settings.seekMode === 'trickplay'
  const keyMode = transportBlocked ? null : !canSeek ? 'controls' : !visible ? 'hidden' : barFocused ? 'bar' : 'controls'
  React.useLayoutEffect(() => {
    if (touch || Platform.OS !== 'android') return
    NativeModules.SiarrCodecs?.playbackKeys?.(keyMode)
    return () => NativeModules.SiarrCodecs?.playbackKeys?.(null)
  }, [keyMode])
  const previousLabel = episode.canGoPrevious(elapsed) ? 'Previous episode' : 'Restart'
  const time = scrub ?? (!touch && (barFocused || !visible) && peek !== undefined ? peek : elapsed)
  const left = Math.max(0, duration - time)
  const wallLeft = left / (episode.speed > 0 ? episode.speed : 1)
  const progress = duration > 0 ? Math.min(1, Math.max(0, time / duration)) : 0
  const playedOrBuffered = duration > 0 ? Math.min(1, Math.max(progress, buffered / duration)) : 0
  // Progress events stop while paused, but the clock and estimated finish keep moving.
  const [, tick] = useState(0)
  useEffect(() => {
    if (touch || !panelVisible || !paused) return
    const timer = setInterval(() => tick(n => n + 1), 1000)
    return () => clearInterval(timer)
  }, [panelVisible, paused])
  // Prefetch all trickplay tile sheets into disk/HTTP cache shortly after playback starts
  // so timeline scrubbing previews appear instantly without competing with initial video buffering.
  useEffect(() => {
    const urls = episode.trickplayUrls
    const headers = stream.nativeSource.headers
    if (!urls.length || !NativeModules.SiarrArtwork?.prefetchTrickplay) return
    const timer = setTimeout(() => {
      NativeModules.SiarrArtwork?.prefetchTrickplay?.(urls, headers ?? null)
    }, 1500)
    return () => {
      clearTimeout(timer)
      NativeModules.SiarrArtwork?.prefetchTrickplay?.([], null)
    }
  }, [episode.trickplayUrls, stream.nativeSource.headers])
  const followForced = stream.selection.onlyForced
  const subtitle = stream.subtitleTracks.find(track => track.index === stream.selection.subtitle)
  const audio = stream.audioTracks.find(track => track.index === stream.selection.audio)
  const previewTime = scrub ?? peek ?? (!touch && barFocused ? elapsed : undefined)
  const showLoader = !touch && foreground && !action && !menu && !chaptersOpen &&
    (!ready || (buffering && !paused && peek === undefined))
  useEffect(() => {
    if (!showLoader) { setLoading(false); return }
    const timer = setTimeout(() => setLoading(true), 250)
    return () => clearTimeout(timer)
  }, [showLoader])

  function show() {
    setVisible(true)
    setPulse(n => n + 1)
  }
  useEffect(() => {
    if (message || paused) show()
  }, [message, paused])
  useEffect(() => {
    if (!visible || paused || menu || chaptersOpen || busy || !ready || scrub !== undefined || debugFocused) return
    const id = setTimeout(() => setVisible(false), timeout)
    return () => clearTimeout(id)
  }, [visible, paused, menu, chaptersOpen, busy, ready, scrub, pulse, timeout, debugFocused])
  useEffect(() => {
    if (peek === undefined) return
    const timer = setTimeout(() => setPeek(undefined), 1500)
    return () => clearTimeout(timer)
  }, [peek, pulse])
  useEffect(() => {
    if (!visible || isolated) {
      setBarFocused(false)
      setPreferBar(false)
      setUtilityFocus(undefined)
    }
    onInset((touch ? visible : panelVisible) ? PixelRatio.getPixelSizeForLayoutSize(panelHeight) : 0)
  }, [visible, isolated, panelVisible, panelHeight, onInset])

  const seeking = scrub !== undefined || peek !== undefined
  useEffect(() => {
    if (touch || Platform.OS !== 'android' || !ready || (!stream.imageSubtitle && !stream.subtitleUri) || stream.loadAss) return
    const tag = findNodeHandle(host.current)
    if (tag) NativeModules.SiarrCodecs.captionControls(tag, !!stream.imageSubtitle && panelVisible, seeking)
  }, [ready, stream, panelVisible, seeking, host])

  function choose(change: TrackSelection) {
    resumeAfterSearch.current = false
    setMenu(undefined)
    selectTrack(change)
  }
  function openSubtitleSearch() {
    if (!downloads) return
    setDelayFocus(false)
    const code = downloads.defaultLanguage || 'eng'
    setLanguage({ code, label: code.toUpperCase() })
    resumeAfterSearch.current = !pauseCommand.current
    if (!pauseCommand.current) {
      pauseCommand.current = true
      setPaused(true)
    }
    setMenu('Subtitle results')
  }
  function restoreSearchPause() {
    if (!resumeAfterSearch.current) return
    resumeAfterSearch.current = false
    pauseCommand.current = false
    setPaused(false)
  }
  function previousEpisode() {
    if (transportBlocked) return
    resetSeek()
    show()
    episode.previousOrRestart(mediaTime.current, seek)
  }
  function nextEpisode() {
    if (transportBlocked || !episode.hasNext) return
    resetSeek()
    if (touch) show()
    else setVisible(false)
    episode.playNext()
  }
  function closeMenu() {
    episode.interact()
    if (menu === 'Centre channel boost') {
      setBoostFocus(true)
      setMenu('Audio')
      return
    }
    if (menu === 'Subtitle language') {
      setMenu('Subtitle results')
      return
    }
    if (menu === 'Subtitle results') {
      restoreSearchPause()
      setDownloadFocus(true)
      setMenu('Subtitles')
      return
    }
    setDownloadFocus(false)
    if (delayFromSubtitles) {
      setMenu('Subtitles')
      return
    }
    setDelayFocus(false)
    if (inSettingsGroup) {
      setMenu('Playback settings')
      return
    }
    setMenu(undefined)
    show()
    if (menu === 'Playback settings' && !touch) requestAnimationFrame(() => settingsButton.current?.requestTVFocus())
  }
  function revealSetting(y: number, node = settingEntry.current) {
    menuList.current?.scrollTo({ y: Math.max(0, y - 12), animated: false })
    if (!touch) node?.requestTVFocus()
  }
  function openSettingsGroup(group: SettingsGroup) {
    if (group === 'Playback information') {
      const rows = stream.playbackInfo.map(({ label, value }) => ({ label, value }))
      rows.push({ label: 'Video scale', value: scaleLabels[episode.scale] })
      if (videoSize && Number.isFinite(videoSize.width) && Number.isFinite(videoSize.height) && videoSize.width > 0 && videoSize.height > 0) {
        rows.push({ label: 'Decoded video', value: Math.round(videoSize.width) + ' × ' + Math.round(videoSize.height) + ' px' })
      }
      setPlaybackInfo(rows)
    }
    setDelayFocus(false)
    setSettingsGroup(group)
    setMenu(group)
  }

  function stopHolding() {
    clearInterval(heldSeek.current)
    heldSeek.current = undefined
  }
  function cancelSeek() {
    stopHolding()
    clearTimeout(pendingSeek.current)
    pendingSeek.current = undefined
    lastSeek.current.time = 0
  }
  function resetSeek() {
    cancelSeek()
    setPeek(undefined)
  }
  function commitSeek() {
    const target = pendingSeek.current !== undefined ? lastSeek.current.target : undefined
    resetSeek()
    if (target !== undefined) seek(target)
    return target
  }

  function stopPlayback() {
    // A stop can unmount Video before its onSeek callback reports the absolute destination.
    const target = commitSeek()
    if (target !== undefined) stream.progress(target, paused)
    exit()
  }

  // A replacement player (retry, new track or episode) owns its own absolute timeline.
  React.useLayoutEffect(() => {
    if (transportBlocked || !canSeek) resetSeek()
    return cancelSeek
  }, [transportBlocked, canSeek])
  useEffect(() => {
    // Android's system UI can take key-up without moving the app to the background.
    if (touch || Platform.OS !== 'android') return
    const sub = AppState.addEventListener('blur', resetSeek)
    return () => sub.remove()
  }, [])

  function skip(forward: boolean, remote = false, repeats = 0, batch = false) {
    if (!canSeek || isolated) return
    const now = Date.now()
    const last = lastSeek.current
    const recent = remote && now - last.time < 800
    const base = recent ? last.target : mediaTime.current
    const step = (forward ? settings.forward : -settings.back) * seekMultiplier(repeats, duration)
    const target = Math.min(duration, Math.max(0, base + step))
    const delta = target - base + (recent && last.delta * step > 0 ? last.delta : 0)
    lastSeek.current = { time: now, target, delta }
    setSeekDelta(delta)
    setSkipPulse(n => n + 1)
    setPeek(target)
    clearTimeout(pendingSeek.current)
    pendingSeek.current = undefined
    if (batch) {
      // Preview the absolute target immediately, but only seek the decoder once the viewer settles.
      pendingSeek.current = setTimeout(() => {
        pendingSeek.current = undefined
        seek(target)
      }, 750)
    } else seek(target)
    if (target === 0 || target === duration) stopHolding()
    if (!remote || visible) show()
    else setPulse(n => n + 1)
  }

  function closeQueue() {
    episode.interact()
    setMenu(undefined)
    show()
    requestAnimationFrame(() => queueButton.current?.requestTVFocus())
  }
  // Return control immediately to a timed prompt or a replacement stream.
  React.useLayoutEffect(() => {
    if (menu === 'Queue' && (isolated || busy || !ready)) setMenu(undefined)
  }, [menu, isolated, busy, ready])
  function back() {
    if (action) episode.dismiss()
    else if (menu === 'Queue') closeQueue()
    else if (!touch && visible && !paused) {
      commitSeek()
      setVisible(false)
    } else stopPlayback()
    return true
  }
  // Android Modal consumes Back first. The remaining priority is prompt, temporary controls, exit.
  const backHandler = useRef(back)
  React.useLayoutEffect(() => { backHandler.current = back })
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => backHandler.current())
    return () => sub.remove()
  }, [])
  function closeChapters() {
    episode.interact()
    setChaptersOpen(false)
    setPreferBar(true)
    show()
    if (!touch) requestAnimationFrame(() => seekBar.current?.requestTVFocus())
  }
  function toggle() {
    if (isolated) return
    if (!touch && (pendingSeek.current !== undefined ||
      (peek !== undefined && barFocused) || finishingPreview)) {
      commitSeek()
      if (visible) show()
      return
    }
    manualPause(!pauseCommand.current)
  }
  function manualPause(next: boolean) {
    const wasPaused = pauseCommand.current
    const committed = commitSeek()
    pauseCommand.current = next
    if (!touch && wasPaused && !next) setVisible(false)
    else show()
    if (committed === undefined && wasPaused && !next && canSeek && settings.resumeBack > 0) {
      lastSeek.current.time = 0
      seek(Math.max(0, elapsed - settings.resumeBack))
    }
    setPaused(next)
  }
  function touchTime(x: number) {
    return Math.min(1, Math.max(0, x / barWidth.current)) * duration
  }

  function openAudio() {
    if (busy || !stream.audioTracks.length) return
    commitSeek()
    show()
    setUtilityFocus(undefined)
    setBoostFocus(false)
    setBoostMessage('')
    setMenu('Audio')
  }

  useTVEventHandler(event => {
    const { eventType: key, eventKeyAction, seekRepeat = 0 } = event as typeof event & { seekRepeat?: number }
    if (['up', 'down', 'left', 'right', 'longUp', 'longDown', 'longLeft', 'longRight', 'select', 'menu', 'info',
      'playPause', 'play', 'pause', 'captions', 'audioTrack', 'seekLeft', 'seekRight', 'next', 'previous', 'fastForward', 'rewind'].includes(key)) episode.interact()
    if (menu === 'Queue' && !isolated && (key === 'up' || key === 'longUp') && eventKeyAction !== 0) {
      closeQueue()
      return
    }
    if (menu || chaptersOpen || isolated) return
    if (key === 'seekLeft' || key === 'seekRight') {
      if (canSeek && (barFocused || !visible)) {
        skip((key === 'seekRight') !== I18nManager.isRTL, true, seekRepeat, barFocused || settings.seekMode === 'trickplay')
      }
      return
    }
    const long = key === 'longLeft' || key === 'longRight'
    const directional = long || key === 'left' || key === 'right'
    if (long && eventKeyAction === 1) {
      stopHolding()
      return
    }
    if (directional && canSeek && (barFocused || !visible)) {
      const forward = (key === 'right' || key === 'longRight') !== I18nManager.isRTL
      const batch = !touch && (barFocused || settings.seekMode === 'trickplay')
      // Android react-native-tvos sends a single long-direction down/up pair, not repeat counts.
      if (long && eventKeyAction === 0) {
        if (heldSeek.current !== undefined) return
        let repeats = 0
        const repeat = () => skip(forward, true, repeats++, batch)
        heldSeek.current = setInterval(repeat, 100)
        repeat()
      } else if (eventKeyAction === 1 || eventKeyAction === undefined) {
        stopHolding()
        skip(forward, true, 0, batch)
      }
      return
    }
    if (eventKeyAction !== undefined && eventKeyAction !== 1) return
    if (key === 'stop') return stopPlayback()
    if (busy) return
    if (key === 'playPause' || key === 'play' || key === 'pause') {
      manualPause(key === 'playPause' ? !pauseCommand.current : key === 'pause')
    } else if (key === 'audioTrack') {
      openAudio()
    } else if (key === 'captions' && (stream.subtitleOptions.length || downloads)) {
      commitSeek()
      show()
      setUtilityFocus(undefined)
      setDelayFocus(false)
      setMenu('Subtitles')
    } else if (key === 'select' && barFocused && visible) {
      // The focused rail is a View. All other OK presses belong to their Pressable.
      toggle()
    } else if (key === 'next') {
      nextEpisode()
    } else if (key === 'previous') {
      previousEpisode()
    } else if (key === 'fastForward' || key === 'rewind') {
      stopHolding()
      skip(key === 'fastForward', true)
    } else if (directional || ['up', 'down', 'longUp', 'longDown', 'menu', 'info'].includes(key)) {
      if (!visible) commitSeek()
      show()
    }
  })

  function openChapters() {
    setUtilityFocus(undefined)
    resetSeek()
    show()
    setChaptersOpen(true)
  }

  const tracks = <>
    <Button label={'Subtitles: ' + (followForced ? 'Only forced' : stream.selectedSubtitleOption?.label ?? 'Off')}
      disabled={busy || (!stream.subtitleOptions.length && !downloads)} onPress={() => { setUtilityFocus(undefined); setDelayFocus(false); setMenu('Subtitles') }}>
      {touch && !compact ? <Text style={s.controlText}>Subtitles</Text> : <SiarrIcon name="captions" size={18} color={white} />}
    </Button>
    <Button label={'Audio: ' + (audio?.label ?? 'Default')}
      disabled={busy || !stream.audioTracks.length} onPress={openAudio}>
      {touch && !compact ? <Text style={s.controlText}>Audio</Text> : <SiarrIcon name="volume" size={18} color={white} />}
    </Button>
    {touch && enterPiP && ready && <Button label="Picture in Picture" disabled={busy} onPress={enterPiP}>
      <Text style={s.controlText}>PiP</Text>
    </Button>}
    <Button label="Playback settings" disabled={busy || !ready} preferred={utilityFocus === 'settings' && !menu && !chaptersOpen}
      buttonRef={node => { settingsButton.current = node }} onPress={() => {
        show(); setPreferBar(false); setUtilityFocus('settings'); setMenu('Playback settings')
      }}><SiarrIcon name="settings" size={18} color={white} /></Button>
    {!touch && episode.canOpenQueue && <Button label="Queue" disabled={transportBlocked}
      buttonRef={node => { queueButton.current = node }}
      preferred={utilityFocus === 'queue' && !menu && !chaptersOpen}
      onPress={() => {
        resetSeek()
        setPreferBar(false)
        setUtilityFocus('queue')
        setMenu('Queue')
      }}>
      <SiarrIcon name="queue" size={18} color={white} />
    </Button>}
  </>

  const railWidth = visible ? barWidth.current : width * .896
  const previewWidth = touch ? (short || compact ? 128 : 176) : 284
  const endsAtLabel = duration > 0 ? 'Ends at ' + finishTime(wallLeft) : ''
  const timeline = <>
    {previewTime !== undefined && canSeek && <View pointerEvents="none" style={[
      s.previewAnchor, { left: Math.max(0, Math.min(Math.max(0, railWidth - previewWidth),
        (duration > 0 ? previewTime / duration : 0) * railWidth - previewWidth / 2)) }
    ]}>
      <SeekPreview episode={episode} stream={stream} time={previewTime} small={short || compact} />
    </View>}
    <View pointerEvents="none" style={[s.rail, touch && s.touchRail, (barFocused || scrub !== undefined) && s.railFocused]}>
      <View style={[s.buffer, { width: `${playedOrBuffered * 100}%` }]} />
      <View style={[s.fill, !touch && !barFocused && s.fillIdle, { width: `${progress * 100}%` }]} />
      {(touch || barFocused || scrub !== undefined) && (
        <View style={[s.thumb, touch ? s.touchThumb : s.tvThumbFocused, { left: `${progress * 100}%` }]} />
      )}
    </View>
    <View pointerEvents="none" style={[s.times, touch && s.touchTimes]}>
      <Text style={s.time}>{clock(time)}</Text>
      {duration > 0 && <Text style={s.time}>{clock(left)}</Text>}
    </View>
  </>

  return <PlaybackInteraction.Provider value={episode.interact}>
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill} onTouchStart={e => {
      episode.interact()
      if (touch && e.nativeEvent.touches.length === 2) {
        const [a, b] = e.nativeEvent.touches
        pinchStart.current = Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY)
      }
    }} onTouchMove={e => {
      if (!touch || !pinchStart.current || e.nativeEvent.touches.length !== 2) return
      const [a, b] = e.nativeEvent.touches
      const dist = Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY)
      const ratio = dist / Math.max(1, pinchStart.current)
      if (ratio > 1.2 && episode.scale !== 'crop') {
        pinchStart.current = undefined
        episode.setScale('crop')
        setScaleHint('Crop to fill')
        clearTimeout(scaleTimer.current)
        scaleTimer.current = setTimeout(() => setScaleHint(''), 1200)
      } else if (ratio < 0.82 && episode.scale !== 'fit') {
        pinchStart.current = undefined
        episode.setScale('fit')
        setScaleHint('Fit to screen')
        clearTimeout(scaleTimer.current)
        scaleTimer.current = setTimeout(() => setScaleHint(''), 1200)
      }
    }} onTouchEnd={() => { pinchStart.current = undefined }}>
    <Pressable style={StyleSheet.absoluteFill} focusable={!visible && !action}
      hasTVPreferredFocus={!visible && !action} accessible={!visible && (touch || !action)}
      importantForAccessibility={visible || (!touch && action) ? 'no' : 'yes'}
      accessibilityRole="button" accessibilityLabel={touch ? 'Show playback controls' : finishingPreview ? 'Finish seeking'
        : !settings.oneClickPause ? 'Show playback controls' : paused ? 'Play' : 'Pause'}
      onPress={e => {
        episode.interact()
        if (isolated) return
        if (menu === 'Queue') return closeQueue()
        if (touch) {
          const x = e.nativeEvent.locationX
          const zone: 'left' | 'center' | 'right' = x < width * 0.35 ? 'left' : x > width * 0.65 ? 'right' : 'center'
          const now = Date.now()
          if (zone !== 'center' && canSeek && lastTap.current.zone === zone && now - lastTap.current.time < 280) {
            clearTimeout(tapTimer.current)
            lastTap.current = { time: now, zone }
            skip(zone === 'right', true)
            return
          }
          lastTap.current = { time: now, zone }
          clearTimeout(tapTimer.current)
          const nextVisible = !visible
          if (zone === 'center' || !canSeek) {
            setVisible(nextVisible)
          } else {
            tapTimer.current = setTimeout(() => setVisible(nextVisible), 230)
          }
          return
        }
        if (visible) {
          if (!paused) setVisible(false)
        } else if (finishingPreview) commitSeek()
        else if (settings.oneClickPause && !busy) toggle()
        else show()
      }} />
    {touch && !!scaleHint && !inPiP && <View pointerEvents="none" style={s.scaleBadge}>
      <Text style={s.scaleBadgeText}>{scaleHint}</Text>
    </View>}
    {touch && visible && !inPiP && <View pointerEvents="box-none" style={[s.touchHeader, {
      paddingTop: Math.max(8, insets.top + 4),
      paddingLeft: Math.max(12, insets.left + 10),
      paddingRight: Math.max(12, insets.right + 10)
    }]} onTouchStart={show}>
      <Button label="Stop and return" disabled={busy} onPress={exit}>
        <Text style={s.controlText}>‹ Back</Text>
      </Button>
      <View pointerEvents="none" style={{ flex: 1, paddingHorizontal: 8 }}>
        <Text style={s.touchTitle} numberOfLines={1}>{stream.item.name}</Text>
        {!!stream.versionLabel && !short && <Text style={s.text} numberOfLines={1}>{stream.versionLabel}</Text>}
      </View>
      {tracks}
    </View>}
    {!touch && panelVisible && <View pointerEvents="box-none" style={s.tvBackdrop}>
      {debug && !menu && !chaptersOpen && <Diagnostics mpv={mpv} mpvOutput={mpvOutput} host={host} stream={stream}
        videoSize={videoSize} buffered={buffered} elapsed={elapsed} boostDb={settings.centreBoostDb}
        onFocusChange={focused => { setDebugFocused(focused); if (focused) show() }} />}
      {!debug && !!item.logo && logoFailed !== item.logo && (
        <View pointerEvents="none" style={s.logo}>
          <SiarrTrimmedLogo uri={item.logo} title={item.title || stream.item.name} width={160} height={56} align="start"
            onError={() => setLogoFailed(item.logo)} />
        </View>
      )}
      {!debug && settings.showClock && <Text style={[s.time, s.clock]}>{finishTime(0)}</Text>}
    </View>}
    {loading && showLoader && <View pointerEvents="none" style={[s.loading, { backgroundColor: ready ? 'rgba(0,0,0,0.25)' : '#000' }]}>
      {touch ? <ActivityIndicator color={white} size="large" accessibilityLabel="Buffering" /> : <SiarrLoadingLogo />}
    </View>}
    {!inPiP && <View pointerEvents="box-none" style={s.bottom}>
      {!visible && !isolated && peek !== undefined && (settings.seekMode === 'trickplay'
        ? <View pointerEvents="none" style={[s.slider, s.trickplay]}>{timeline}</View>
        : <View pointerEvents="none" style={s.hiddenSeek}>
          {!touch ? <SkipIndicator delta={seekDelta} pulse={skipPulse} />
            : <Text style={[s.time, s.delta]}>{seekDelta >= 0 ? '+' : '−'}{Math.abs(Math.round(seekDelta))}s</Text>}
          {settings.seekMode === 'minimal' && <View style={[s.fill, { height: 3, width: `${progress * 100}%` }]} />}
        </View>)}
      {!touch && action && !menu && !chaptersOpen && <TimedPrompt key={action.key} episode={episode} busy={busy} paused={paused} buffering={buffering} seek={seek} />}
      {touch && action && <View key={action.key} style={[s.prompt, s.touchPrompt, {
        marginBottom: panelVisible ? 8 : Math.max(16, insets.bottom + 12),
        marginRight: Math.max(16, insets.right + 12)
      }]}>
        {action.next && !compact && !short && <Text numberOfLines={1} style={[s.text, { flexShrink: 1 }]}>{action.next.name}</Text>}
        <Button label={action.label + (action.remaining != null ? (action.automatic ? ' ' : ' · ') + action.remaining + 's' : '')}
          preferred={!menu && !chaptersOpen && !utilityFocus} disabled={busy} onPress={() => episode.activate(seek)} />
        <Button label={action.next ? 'Cancel' : 'Dismiss'} onPress={episode.dismiss} />
      </View>}
      {panelVisible && menu === 'Queue' && !busy && ready &&
        <View onLayout={e => setPanelHeight(e.nativeEvent.layout.height)}>
          <QueueRow key={stream.playerKey} episode={episode} stream={stream} paused={paused} close={closeQueue} />
        </View>}
      {panelVisible && menu !== 'Queue' && <View style={touch ? [s.touchPanel, {
        paddingBottom: Math.max(12, insets.bottom + 8),
        paddingLeft: Math.max(18, insets.left + 14),
        paddingRight: Math.max(18, insets.right + 14)
      }] : s.panel} onLayout={e => setPanelHeight(e.nativeEvent.layout.height)}
        onTouchStart={show} onFocus={show}>
        {!!message && <Text accessibilityLiveRegion="polite" style={s.text} numberOfLines={short ? 1 : 2}>{message}</Text>}
        {!touch && <View style={s.heading}>
          <Text style={[s.title, compact && { fontSize: 21 }]} numberOfLines={1} ellipsizeMode="middle">{item.title || stream.item.name}</Text>
          {(!!subtitleLine || !!endsAtLabel) && (
            <View style={s.metaRow}>
              <Text style={s.subtitleText} numberOfLines={1} ellipsizeMode="middle">{subtitleLine}</Text>
              {!!endsAtLabel && <Text style={s.endsAtText} numberOfLines={1}>{endsAtLabel}</Text>}
            </View>
          )}
        </View>}
        {touch && (episode.chapters.length > 0 || (!!endsAtLabel && !short) || (!!item.episodeHeading && !short)) && (
          <View style={s.touchAboveBar}>
            <View style={s.touchAboveLeft}>
              {episode.chapters.length > 0 && <Button label="Chapters" disabled={!canSeek} onPress={openChapters} />}
              {!short && !!item.episodeHeading && <Text style={s.subtitleText} numberOfLines={1}>{item.episodeHeading}</Text>}
            </View>
            {!!endsAtLabel && (!compact || !episode.chapters.length) && (
              <Text style={s.endsAtText} numberOfLines={1}>{endsAtLabel}</Text>
            )}
          </View>
        )}
        <TVFocusGuideView trapFocusLeft trapFocusRight>
          <View ref={seekBar} accessible accessibilityRole="adjustable" accessibilityLabel="Seek"
            accessibilityState={touch ? { disabled: !canSeek } : undefined}
            accessibilityValue={{ text: clock(time) + ' of ' + clock(duration) }}
            accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
            onAccessibilityAction={e => { episode.interact(); skip(e.nativeEvent.actionName === 'increment') }}
            focusable={canSeek} hasTVPreferredFocus={preferBar && !action && canSeek}
            onFocus={() => setBarFocused(true)} onBlur={() => {
              setBarFocused(false)
              if (!touch && !transportBlocked) commitSeek()
            }}
            onLayout={e => { barWidth.current = e.nativeEvent.layout.width }}
            onStartShouldSetResponder={() => canSeek && barWidth.current > 0}
            onResponderGrant={e => setScrub(touchTime(e.nativeEvent.locationX))}
            onResponderMove={e => setScrub(touchTime(e.nativeEvent.locationX))}
            onResponderTerminate={() => { setScrub(undefined); setPeek(undefined) }}
            onResponderRelease={e => {
              setScrub(undefined)
              setPeek(undefined)
              if (canSeek && barWidth.current > 0) seek(touchTime(e.nativeEvent.locationX))
              show()
            }} style={[s.slider, touch && s.touchSlider]}>
            {timeline}
          </View>
        </TVFocusGuideView>
        <View style={[s.row, touch ? { gap: compact ? 12 : 24 } : s.tvTransportRow]}>
          {!touch && <View style={side}>
            {episode.chapters.length > 0 && <Button label="Chapters" disabled={!canSeek} onPress={openChapters}>
              <Text style={s.controlText}>Chapters</Text>
            </Button>}
          </View>}
          {!compact && <Button label={previousLabel} disabled={transportBlocked} onPress={previousEpisode}>
            {touch ? <Text style={s.skip}>|◀︎</Text> : <SiarrIcon name="prev" size={18} color={white} />}
          </Button>}
          <Button label={'Rewind ' + settings.back + ' seconds'} disabled={!canSeek} onPress={() => skip(false)}>
            {touch ? <Text style={s.controlText}>−{settings.back}s</Text> : <SiarrIcon name="rewind" size={18} color={white} />}
          </Button>
          <Button primary preferred={ready && !action && !preferBar && !menu && !chaptersOpen && !utilityFocus} label={paused ? 'Play' : 'Pause'}
            disabled={busy} onPress={toggle}>
            {paused
              ? (touch ? <Text style={s.play}>▶︎</Text> : <SiarrIcon name="play_arrow" size={19} color="#050506" />)
              : (touch ? <View style={s.pause} /> : <SiarrIcon name="pause" size={19} color="#050506" />)}
          </Button>
          <Button label={'Forward ' + settings.forward + ' seconds'} disabled={!canSeek} onPress={() => skip(true)}>
            {touch ? <Text style={s.controlText}>+{settings.forward}s</Text> : <SiarrIcon name="forward" size={18} color={white} />}
          </Button>
          {!compact && <Button label="Next episode" disabled={transportBlocked || !episode.hasNext} onPress={nextEpisode}>
            {touch ? <Text style={s.skip}>▶︎|</Text> : <SiarrIcon name="next" size={18} color={white} />}
          </Button>}
          {!touch && <View style={[side, s.rightControls]}>{tracks}</View>}
        </View>
        {compact && <View style={s.compactTransport}>
          <Button label={previousLabel} disabled={transportBlocked} onPress={previousEpisode}>
            <Text style={s.controlText}>{previousLabel === 'Previous episode' ? 'Previous' : 'Restart'}</Text>
          </Button>
          <Button label="Next episode" disabled={transportBlocked || !episode.hasNext} onPress={nextEpisode}>
            <Text style={s.controlText}>Next</Text>
          </Button>
        </View>}
      </View>}
    </View>}
    {chaptersOpen && <Modal transparent onRequestClose={closeChapters}
      onDismiss={() => { if (!touch) seekBar.current?.requestTVFocus() }}>
      <View style={[s.shade, touch && { justifyContent: 'center' }]} onTouchStart={episode.interact}>
        {touch && <Pressable style={StyleSheet.absoluteFill} accessible={false} onPress={closeChapters} />}
        <View style={[s.dialog, touch && s.touchDialog, short && { padding: 12, gap: 6 }]}>
          <Text accessibilityRole="header" style={s.title}>Chapters</Text>
          <ChapterRow episode={episode} stream={stream} elapsed={elapsed} small={short} width={Math.min(width * .9, touch ? 540 : 680) - 36}
            disabled={!canSeek} onSelect={time => { seek(Math.min(duration, Math.max(0, time))); closeChapters() }} />
          <Button label="Close" onPress={closeChapters} />
        </View>
      </View>
    </Modal>}
    {menu && menu !== 'Queue' && <Modal transparent onRequestClose={closeMenu} onDismiss={() => {
      if (!touch && utilityFocus === 'settings') settingsButton.current?.requestTVFocus()
    }}>
      <View style={[s.shade, touch ? { justifyContent: 'center' } : s.tvShade,
        !touch && (searching || menu === 'Audio' || menu === 'Subtitles' || menu === 'Centre channel boost') && { alignItems: 'flex-end' },
        menu === 'Subtitle delay' && s.delayShade]} onTouchStart={episode.interact}>
        {touch && <Pressable style={StyleSheet.absoluteFill} accessible={false} onPress={closeMenu} />}
        <View style={[s.dialog, touch ? s.touchDialog : s.tvDialog, short && { padding: 12, gap: 6 }]}>
          <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={s.title}>{menu}
            {menu === 'Subtitle delay' && '  ·  ' + subtitleDelayLabel(episode.subtitleDelay ?? 0)}</Text>
          <ScrollView key={menu} ref={menuList} style={{ flexShrink: 1 }} contentContainerStyle={{ gap: 6 }}>
            {searching && downloads ? <SubtitleSearch downloads={downloads} mode={menu === 'Subtitle language' ? 'languages' : 'results'}
              language={language} busy={busy}
              selectLanguage={row => { setLanguage(row); setMenu('Subtitle results') }}
              openLanguages={() => setMenu('Subtitle language')} choose={choose} />
              : menu === 'Playback settings' ? settingsGroups.map(group =>
              group === 'Subtitle delay' && episode.subtitleDelay === undefined ? null :
              <View key={group} onLayout={event => { if (group === activeGroup) revealSetting(group === 'Video scale' && !speedAvailable ? 0 : event.nativeEvent.layout.y) }}>
                <Button label={group === 'Playback information' ? group : group + ' · ' + (
                  group === 'Video scale' ? scaleLabels[episode.scale] : group === 'Subtitle delay'
                    ? subtitleDelayLabel(episode.subtitleDelay ?? 0) : episode.speed + '×')}
                  preferred={group === activeGroup} disabled={busy || (group === 'Playback speed' && !speedAvailable)}
                  buttonRef={group === activeGroup ? node => { settingEntry.current = node } : undefined}
                  onPress={() => openSettingsGroup(group)} />
                {group === 'Playback speed' && !speedAvailable &&
                  <Text style={s.informationLabel}>Speed is fixed at 1× while sending encoded audio to your receiver.</Text>}
              </View>
            ) : menu === 'Playback information' ? playbackInfo.map((row, index) =>
              <InformationRow key={row.label + ':' + index} label={row.label} value={row.value} first={index === 0}
                buttonRef={index === 0 ? node => { settingEntry.current = node } : undefined}
                onReady={index === 0 ? revealSetting : undefined}
                onFocus={y => menuList.current?.scrollTo({ y: Math.max(0, y - 12), animated: false })} />
            ) : menu === 'Video scale' ? videoScales.map(scale =>
              <View key={scale} onLayout={event => { if (episode.scale === scale) revealSetting(event.nativeEvent.layout.y) }}>
                <Button label={scaleLabels[scale]} selected={episode.scale === scale} preferred={episode.scale === scale}
                  buttonRef={episode.scale === scale ? node => { settingEntry.current = node } : undefined}
                  disabled={busy} onPress={() => { episode.setScale(scale); setMenu(undefined); show() }} />
              </View>
            ) : menu === 'Playback speed' ? playbackSpeeds.map(speed =>
              <View key={speed} onLayout={event => { if (episode.speed === speed) revealSetting(event.nativeEvent.layout.y) }}>
                <Button label={speed + '×'} selected={episode.speed === speed} preferred={episode.speed === speed}
                  buttonRef={episode.speed === speed ? node => { settingEntry.current = node } : undefined}
                  disabled={busy || !speedAvailable} onPress={() => { episode.setSpeed(speed); setMenu(undefined); show() }} />
              </View>
            ) : menu === 'Subtitle delay' ? <View style={s.delayRow}>
              {subtitleDelaySteps.map(step =>
                <Button key={step} label={step ? subtitleDelayLabel(step) : 'Reset'} preferred={step === 0}
                  disabled={busy} onPress={() => episode.adjustSubtitleDelay(step)} />)}
            </View> : menu === 'Centre channel boost' ? Array.from({ length: 13 }, (_, db) =>
              <View key={db} onLayout={event => { if (settings.centreBoostDb === db) revealSetting(event.nativeEvent.layout.y) }}>
                <Button label={db ? '+' + db + ' dB' : 'Off'} preferred={settings.centreBoostDb === db}
                  selected={settings.centreBoostDb === db} disabled={busy || !ready}
                  buttonRef={settings.centreBoostDb === db ? node => { settingEntry.current = node } : undefined}
                  onPress={async () => {
                    if (savingBoost) return
                    if (db === settings.centreBoostDb) return closeMenu()
                    setSavingBoost(true)
                    try { setBoostMessage(await changeBoost(db) ?? '') }
                    catch { setBoostMessage('Could not update centre channel boost.') }
                    finally { setSavingBoost(false) }
                  }} />
              </View>
            ) : menu === 'Audio' ? stream.audioTracks.map(track =>
              <Button key={track.index} label={track.label} detail={track.detail} reveal={revealSetting} preferred={!boostFocus && audio === track} selected={audio === track}
                disabled={busy} onPress={() => audio === track ? setMenu(undefined) : choose({ audio: track.index })} />
            ) : <>
              <Button label="Off" selected={!subtitle && !followForced} preferred={!downloadFocus && !subtitle && !followForced} disabled={busy}
                buttonRef={setSubFirstNode} nextFocusUp={subLastTag}
                onPress={() => subtitle || followForced ? choose({ subtitle: -1 }) : setMenu(undefined)} />
              <Button label="Only forced" selected={followForced} preferred={!downloadFocus && !delayFocus && followForced} disabled={busy}
                onPress={() => followForced ? setMenu(undefined) : choose({ onlyForced: true })} />
              {downloads && <>
                <View style={s.menuDivider} />
                <Button label="Search and download subtitles" preferred={downloadFocus} disabled={busy}
                  onPress={openSubtitleSearch} />
              </>}
              {stream.subtitleOptions.length > 0 && <View style={s.menuDivider} />}
              {stream.subtitleOptions.map((option, idx) => {
                const isLast = idx === stream.subtitleOptions.length - 1 && episode.subtitleDelay === undefined && !(subtitle && !subtitle.serverOnly)
                return <Button key={option.value} label={option.label} detail={option.detail} reveal={revealSetting}
                  buttonRef={isLast ? setSubLastNode : undefined} nextFocusDown={isLast ? subFirstTag : undefined}
                  preferred={!downloadFocus && !delayFocus && !followForced && option === stream.selectedSubtitleOption} selected={!followForced && option === stream.selectedSubtitleOption}
                  disabled={busy} onPress={() => !followForced && option === stream.selectedSubtitleOption ? setMenu(undefined)
                    : choose({ subtitle: option.index, burn: option.burn, libass: option.libass })} />
              })}
              {(episode.subtitleDelay !== undefined || (subtitle && !subtitle.serverOnly)) && <View style={s.menuDivider} />}
              {episode.subtitleDelay !== undefined && <View onLayout={event => {
                if (delayFocus) revealSetting(event.nativeEvent.layout.y)
              }}>
                <Button label={'Subtitle delay · ' + subtitleDelayLabel(episode.subtitleDelay)} disabled={busy}
                  preferred={delayFocus}
                  buttonRef={node => { settingEntry.current = node; if (!(subtitle && !subtitle.serverOnly)) setSubLastNode(node) }}
                  nextFocusDown={!(subtitle && !subtitle.serverOnly) ? subFirstTag : undefined}
                  onPress={() => { setDownloadFocus(false); setDelayFocus(true); setMenu('Subtitle delay') }} />
              </View>}
              {subtitle && !subtitle.serverOnly && <Button label={stream.burn ? 'Use native' : 'Use server'}
                buttonRef={setSubLastNode} nextFocusDown={subFirstTag}
                disabled={busy} onPress={() => choose({ burn: !stream.burn })} />}
            </>}
            {Platform.OS === 'android' && (mpv || settings.audioDecoder !== 'disabled') && menu === 'Audio' && <View
              onLayout={event => { if (boostFocus) revealSetting(event.nativeEvent.layout.y) }}>
              <Button label={'Centre channel boost · ' + (settings.centreBoostDb ? '+' + settings.centreBoostDb + ' dB' : 'Off')}
                preferred={boostFocus} buttonRef={boostFocus ? node => { settingEntry.current = node } : undefined}
                disabled={busy || !ready} onPress={() => setMenu('Centre channel boost')} />
            </View>}
            {diagnosticsAvailable && menu === 'Playback settings' && <Button
              label={debug ? 'Hide diagnostics' : 'Show diagnostics'} disabled={busy}
              onPress={() => { setDebug(value => !value); closeMenu() }} />}
            {!touch && menu === 'Playback settings' && <Button label="Stop and return" disabled={busy} onPress={stopPlayback} />}
          </ScrollView>
          {!!message && <Text accessibilityLiveRegion="polite" numberOfLines={touch ? 2 : undefined} style={s.text}>{message}</Text>}
          {menu === 'Centre channel boost' && <Text style={s.informationLabel} accessibilityLiveRegion="polite">
            {boostMessage || 'Adjust dialogue on decoded surround tracks.'}
          </Text>}
          <Button label={menu === 'Subtitle language' ? '‹ Results' : menu === 'Subtitle results' ? '‹ Subtitles'
            : menu === 'Centre channel boost' ? '‹ Audio' : delayFromSubtitles ? '‹ Subtitles'
            : inSettingsGroup ? '‹ Playback settings' : 'Close'} onPress={closeMenu} />
        </View>
      </View>
    </Modal>}
    </View>
  </PlaybackInteraction.Provider>
}

const white = '#f2f2f2'
const s = StyleSheet.create({
  diagnosticsWrap: { position: 'absolute', top: 18, left: 24, right: 24, borderRadius: 12,
    backgroundColor: '#101013eb', padding: 14, gap: 10 },
  diagnostics: { flexDirection: 'row', gap: 18 },
  statLabel: { width: 84, fontSize: 11, lineHeight: 15, color: '#bcbcc4' },
  statValue: { flex: 1, fontSize: 11, lineHeight: 15, color: white, fontWeight: '600', fontVariant: ['tabular-nums'] },
  trackTable: { borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.14)', paddingTop: 8, gap: 3 },
  trackHeaderRow: { flexDirection: 'row', gap: 4, paddingVertical: 2, paddingHorizontal: 4 },
  trackRow: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 3, paddingHorizontal: 4, borderRadius: 3 },
  trackRowSelected: { backgroundColor: 'rgba(255,255,255,0.12)' },
  trackRowFocused: { backgroundColor: 'rgba(110,231,183,0.28)' },
  trackCell: { fontSize: 10, lineHeight: 14, color: white, fontVariant: ['tabular-nums'] },
  trackToggleBtn: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12, backgroundColor: '#28282b' },
  trackToggleText: { fontSize: 11, fontWeight: '600', color: white },
  skipIndicator: { alignSelf: 'center', width: 55, height: 55, marginBottom: 64, alignItems: 'center', justifyContent: 'center' },
  skipSeconds: { position: 'absolute', color: white, fontSize: 13, fontWeight: '700', fontVariant: ['tabular-nums'] },
  subtitleResultRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  hashMatchLabel: { color: '#6ee7b7', fontSize: 11, fontWeight: '700' },
  ratingBadge: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  langSearchRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 4 },
  langInput: { width: 76, minHeight: 38, color: white, backgroundColor: '#202024', borderRadius: 8,
    borderWidth: 1, borderColor: 'rgba(255,255,255,0.25)', paddingHorizontal: 10, fontSize: 14 },
  menuDivider: { height: 1, backgroundColor: 'rgba(255,255,255,0.12)', marginVertical: 3 },
  informationRow: { minHeight: 46, paddingHorizontal: 14, paddingVertical: 9, gap: 3, borderRadius: 8, backgroundColor: '#28282b' },
  informationLabel: { color: '#c3c3cb', fontSize: 12, lineHeight: 16, fontWeight: '600' },
  informationValue: { fontSize: 14, lineHeight: 20 },
  loading: { ...StyleSheet.absoluteFillObject, justifyContent: 'center', alignItems: 'center', backgroundColor: '#0004' },
  hiddenSeek: { width: '100%' },
  delta: { alignSelf: 'center', fontSize: 20, marginBottom: 70, paddingHorizontal: 14, paddingVertical: 6,
    backgroundColor: '#050506bb', borderRadius: 16 },
  trickplay: { marginHorizontal: '5.2%', marginBottom: 16 },
  buffer: { position: 'absolute', left: 0, top: 0, height: '100%', backgroundColor: '#f2f2f280', borderRadius: 4 },
  tvPrompt: { flexDirection: 'row', gap: 5, alignSelf: 'flex-end', marginRight: 50, marginBottom: 22, minWidth: 125, height: 29,
    justifyContent: 'center', alignItems: 'center', paddingHorizontal: 10, borderRadius: 15,
    overflow: 'hidden', backgroundColor: '#3f3f3fa6' },
  countdown: { position: 'absolute', left: 0, top: 0, bottom: 0, backgroundColor: '#fff3' },
  queue: { paddingHorizontal: '5.2%', paddingBottom: 16, gap: 12 },
  queueStatus: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingVertical: 16 },
  chapterControl: { alignItems: 'flex-start', marginVertical: 4 },
  touchAboveBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginTop: 4, marginBottom: 2 },
  touchAboveLeft: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 10 },
  chapterRow: { flexGrow: 0, flexShrink: 1, minHeight: 100 },
  chapterTile: { gap: 4, borderRadius: 6, padding: 3, borderWidth: 2, borderColor: 'transparent' },
  chapterFocus: { borderColor: white },
  chapterImage: { backgroundColor: '#28282b', borderRadius: 4, overflow: 'hidden' },
  chapterBadge: { position: 'absolute', top: 4, right: 4, color: white, backgroundColor: '#0009', paddingHorizontal: 4 },
  previewAnchor: { position: 'absolute', bottom: '100%', zIndex: 2 },
  seekPreview: { alignItems: 'center', gap: 4, padding: 6, borderRadius: 6, backgroundColor: '#050506ee' },
  tvSeekPreview: { padding: 0, backgroundColor: 'transparent', marginBottom: 10 },
  previewCrop: { overflow: 'hidden', borderRadius: 3, backgroundColor: '#28282b' },
  tvPreviewCrop: { borderRadius: 6, borderWidth: 1.5, borderColor: '#f2f2f2cc' },
  bottom: { position: 'absolute', bottom: 0, left: 0, right: 0 },
  tvBackdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: '#00000038',
    experimental_backgroundImage: 'linear-gradient(180deg, transparent 0%, rgba(0,0,0,0.18) 54%, rgba(0,0,0,0.68) 100%)' },
  logo: { position: 'absolute', left: 26, top: 25, width: 160, height: 56 },
  clock: { position: 'absolute', right: 27, top: 25, fontSize: 15, fontWeight: '500', color: white },
  panel: { paddingHorizontal: '5.2%', paddingBottom: 17 },
  heading: { gap: 7, marginBottom: 12 },
  metaRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 16 },
  subtitleText: { flex: 1, minWidth: 0, color: white, fontSize: 14, lineHeight: 18 },
  endsAtText: { flexShrink: 0, color: white, fontSize: 14, lineHeight: 18, fontVariant: ['tabular-nums'] },
  title: { color: white, fontSize: 28, lineHeight: 33, fontWeight: '700', maxWidth: '78%' },
  text: { color: white, fontSize: 16 },
  dark: { color: '#050506' },
  prompt: { alignSelf: 'flex-end', marginHorizontal: '4%', marginBottom: 16, padding: 8,
    flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#050506dd', borderRadius: 16 },
  slider: { height: 42, justifyContent: 'flex-start', paddingTop: 4 },
  rail: { height: 4, borderRadius: 2, justifyContent: 'center', backgroundColor: '#f2f2f240' },
  railFocused: { height: 8, borderRadius: 4 },
  fill: { height: '100%', borderRadius: 4, backgroundColor: white },
  fillIdle: { backgroundColor: white },
  thumb: { position: 'absolute', marginLeft: -6, width: 12, height: 12, borderRadius: 6, backgroundColor: '#ffffff' },
  tvThumbFocused: { marginLeft: -7, width: 14, height: 14, borderRadius: 7 },
  times: { marginTop: 10, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  touchTimes: { marginTop: 12 },
  time: { color: white, fontSize: 14, lineHeight: 18, fontVariant: ['tabular-nums'] },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  tvTransportRow: { gap: 5, marginTop: 6 },
  compactTransport: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 16 },
  side: { flex: 1, flexDirection: 'row', alignItems: 'center' },
  rightControls: { justifyContent: 'flex-end', gap: 10 },
  narrowSide: { flexDirection: 'row' },
  icon: { minWidth: Platform.isTV ? 26 : 48, height: Platform.isTV ? 32 : 48, alignItems: 'center', justifyContent: 'center' },
  symbol: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  primary: { backgroundColor: white, width: 32, height: 32, borderRadius: 16 },
  skip: { color: white, fontSize: 17, letterSpacing: -2, fontWeight: '700' },
  play: { color: '#050506', fontSize: 22, marginLeft: 3 },
  pause: { width: 14, height: 18, borderLeftWidth: 5, borderRightWidth: 5, borderColor: '#050506' },
  tvShade: { backgroundColor: 'transparent', alignItems: 'flex-start', padding: 8 },
  tvDialog: { width: '46%', minWidth: 300, maxWidth: 540, padding: 12, borderRadius: 8,
    borderTopLeftRadius: 8, borderTopRightRadius: 8 },
  delayShade: { justifyContent: 'flex-start', paddingTop: '3%', backgroundColor: 'transparent' },
  delayRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, justifyContent: 'center' },
  shade: { flex: 1, backgroundColor: '#0009', alignItems: 'center', justifyContent: 'flex-end' },
  dialog: { width: '95%', maxWidth: 680, maxHeight: '90%', padding: 18, gap: 10,
    backgroundColor: '#101012', borderTopLeftRadius: 18, borderTopRightRadius: 18 },
  choice: { minHeight: 46, paddingHorizontal: 16, paddingVertical: 10, justifyContent: 'center',
    backgroundColor: '#28282b', borderRadius: 24 },
  selected: { backgroundColor: white },
  touchHeader: { position: 'absolute', top: 0, left: 0, right: 0, flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: '3%', backgroundColor: '#050506bb' },
  touchTitle: { color: white, fontSize: 18, fontWeight: '600' },
  touchPanel: { paddingHorizontal: '5%', paddingVertical: 8, backgroundColor: '#050506cc' },
  touchIcon: { width: 'auto', minWidth: 56, height: 60, paddingHorizontal: 10 },
  touchChoice: { minHeight: 48, flexShrink: 1 },
  touchPrimary: { width: 56, height: 56, borderRadius: 28 },
  controlText: { color: white, fontSize: 17, fontWeight: '600' },
  touchSlider: { height: 54, paddingTop: 10 },
  touchRail: { height: 6 },
  touchThumb: { width: 20, height: 20, borderRadius: 10, marginLeft: -10 },
  touchPrompt: { maxWidth: '92%', marginBottom: 8 },
  touchDialog: { width: '90%', maxWidth: 540, maxHeight: '82%', borderRadius: 18 },
  scaleBadge: { position: 'absolute', alignSelf: 'center', top: '42%', backgroundColor: 'rgba(10,10,12,0.82)',
    paddingHorizontal: 18, paddingVertical: 8, borderRadius: 20, borderWidth: 1, borderColor: 'rgba(255,255,255,0.2)' },
  scaleBadgeText: { color: white, fontSize: 15, fontWeight: '700' }
})
