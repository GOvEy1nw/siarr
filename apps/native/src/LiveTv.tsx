import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Animated, AppState, BackHandler, Easing, findNodeHandle, FlatList, Image, Keyboard, Modal, NativeModules, PanResponder, Platform, Pressable, RefreshControl, requireNativeComponent, ScrollView, StyleSheet, Text, TextInput, TVFocusGuideView, UIManager, useTVEventHandler, useWindowDimensions, View, type DimensionValue, type StyleProp, type ViewStyle } from 'react-native'
import { Action, directionPressed, TvNavigation } from './Library'
import { SiarrIcon, SiarrLoadingLogo, SiarrPillIcon } from './Icons'
import { useImmersivePlayback, useSafeInsets } from './useSafeInsets'
import Video, { SelectedTrackType } from 'react-native-video'
import type { IptvState } from '@siarr/playback/src/useIptv'
import type { AccountInfo, Provider } from '@siarr/playback/src/iptv'
import { guideCellAtTime } from '@siarr/playback/src/guideGrid'

const HOUR_MS = 3_600_000
const VISIBLE_HOURS = 3
const MOBILE_CHANNEL_W = 92
const MOBILE_OVERLAP = 10
const MOBILE_ROW_HEIGHT = 64
const MOBILE_CARD_HEIGHT = 58
const liveControlsStyles = { hideLiveBadge: true }
const logoTintCache = new Map<string, string>()

function cellStartClock(cell: GuideCell) {
  const dash = cell.time.indexOf('–')
  return (dash >= 0 ? cell.time.slice(0, dash) : cell.time).trim()
}

function guideDayHeading(visibleMs: number, nowMs: number) {
  const target = new Date(visibleMs)
  const today = new Date(nowMs)
  if (target.toDateString() === today.toDateString()) return 'Today'
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1)
  if (target.toDateString() === tomorrow.toDateString()) return 'Tomorrow'
  return target.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
}

type LiveTrackPayload = { index: number; title?: string; language?: string; selected?: boolean }
type NativeLivePlayerProps = {
  uri: string
  resizeMode: 'contain' | 'cover' | 'stretch'
  bufferDuration?: number
  audioIndex?: number
  captionIndex?: number
  paused?: boolean
  style?: StyleProp<ViewStyle>
  onLiveBuffer?: (e: { nativeEvent: { isBuffering?: boolean } }) => void
  onLiveLoad?: (e: { nativeEvent: { audioTracks?: LiveTrackPayload[]; textTracks?: LiveTrackPayload[] } }) => void
  onLiveReady?: () => void
  onLiveError?: (e: { nativeEvent: { message?: string } }) => void
  onLiveEnd?: () => void
}
const NativeLivePlayer = Platform.OS === 'ios' && UIManager.getViewManagerConfig?.('SiarrLivePlayer')
  ? requireNativeComponent<NativeLivePlayerProps>('SiarrLivePlayer')
  : undefined

function blendHex(base: string, brand: string, ratio: number, alpha: number) {
  const b = parseInt(base.slice(1), 16)
  const t = parseInt(brand.slice(1), 16)
  if (!Number.isFinite(b) || !Number.isFinite(t)) return `rgba(20,22,29,${alpha})`
  const r = Math.round(((b >> 16) & 255) * (1 - ratio) + ((t >> 16) & 255) * ratio)
  const g = Math.round(((b >> 8) & 255) * (1 - ratio) + ((t >> 8) & 255) * ratio)
  const bl = Math.round((b & 255) * (1 - ratio) + (t & 255) * ratio)
  return `rgba(${r},${g},${bl},${alpha})`
}

function useChannelTint(logo: string | undefined, fallback: string, enabled: boolean) {
  const [tint, setTint] = useState(() => (logo && logoTintCache.get(logo)) || fallback)
  useEffect(() => {
    const paletteBridge = NativeModules.SiarrPalette ?? NativeModules.SiarrArtwork
    if (!enabled || !logo || !paletteBridge?.logoTint) {
      setTint(fallback)
      return
    }
    const cached = logoTintCache.get(logo)
    if (cached !== undefined) {
      setTint(cached || fallback)
      return
    }
    let alive = true
    void paletteBridge.logoTint(logo).then((hex: string | null) => {
      if (logoTintCache.size >= 256) logoTintCache.delete(logoTintCache.keys().next().value!)
      logoTintCache.set(logo, hex || '')
      if (alive) setTint(hex || fallback)
    }).catch(() => { if (alive) setTint(fallback) })
    return () => { alive = false }
  }, [logo, fallback, enabled])
  return tint
}

export function formatAccountSummary(info?: AccountInfo) {
  if (!info) return ''
  const parts: string[] = []
  if (info.status) parts.push('Account ' + info.status)
  if (info.expiresAt) {
    parts.push('Expires ' + new Date(info.expiresAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }))
  } else if (info.status) {
    parts.push('No expiry')
  }
  return parts.join(' · ')
}

function LiveControls({ children }: { children: React.ReactNode }) {
  if (Platform.isTV) return <View style={s.row}>{children}</View>
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.row}
    style={{ flexGrow: 0 }}>{children}</ScrollView>
}

function TvButton({ label, onPress, disabled = false, preferred, selected, accessibilityLabel, compact = false, buttonRef, onFocus, wrap = false }: {
  label: string; onPress: () => void; disabled?: boolean; preferred?: boolean; selected?: boolean; accessibilityLabel?: string; compact?: boolean
  buttonRef?: React.Ref<View>; onFocus?: () => void; wrap?: boolean
}) {
  const [focused, setFocused] = useState(false)
  return <Pressable ref={buttonRef} accessible accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label}
    accessibilityState={{ disabled, selected }} disabled={disabled} focusable={!disabled}
    hasTVPreferredFocus={preferred && !disabled} onPress={onPress}
    onFocus={() => { setFocused(true); onFocus?.() }} onBlur={() => setFocused(false)}
    style={[s.button, compact && s.buttonCompact, selected && s.selected, focused && s.focus, disabled && s.disabled]}>
    <Text style={[s.buttonText, compact && s.compactButtonText, focused && s.focusText]} numberOfLines={wrap ? undefined : compact ? 1 : 2}>{label}</Text>
  </Pressable>
}

function Field({ label, value, onChangeText, secret = false, disabled = false }: {
  label: string; value: string; onChangeText: (text: string) => void; secret?: boolean; disabled?: boolean
}) {
  const [focused, setFocused] = useState(false)
  return <View style={s.field}>
    <Text style={s.muted}>{label}</Text>
    <TextInput accessibilityLabel={label} value={value} onChangeText={onChangeText} editable={!disabled}
      autoCapitalize="none" autoCorrect={false} autoComplete="off" secureTextEntry={secret}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      style={[s.input, focused && s.selected]} />
  </View>
}

export function playlistAge(now: number, time: number) {
  const minutes = Math.floor((now - time) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return minutes + ' min ago'
  if (minutes < 1440) return Math.floor(minutes / 60) + 'h ago'
  return Math.floor(minutes / 1440) + 'd ago'
}

function Status({ tv, compact = false }: { tv: IptvState; compact?: boolean }) {
  const message = tv.message || (tv.retrying ? 'Reconnecting…' : tv.busy ? 'Loading live TV…' : tv.loadingGuide && !tv.playing ? 'Updating guide…' : tv.playing && !tv.mediaActive ? 'Channel unavailable. Retry or choose another channel.' : '')
  if (!message) return null
  return <View style={[s.status, compact && s.statusCompact]} accessibilityLiveRegion="polite">
    {(tv.busy || tv.retrying) && <ActivityIndicator color="#ffffff" />}
    <Text style={[s.text, s.grow, compact && s.compactText]}>{message}</Text>
  </View>
}

const drawerWidth = 320
const miniRowHeight = Platform.isTV ? 48 : 74

function MiniChannel({ channel, tv, preferred, onSelect, onFocus }: {
  channel: IptvState['channels'][number]; tv: IptvState; preferred: boolean; onSelect: () => void; onFocus: () => void
}) {
  const [failedLogo, setFailedLogo] = useState<string>()
  const logo = tv.showLogos && channel.logo !== failedLogo ? channel.logo : undefined
  const playing = tv.playing?.id === channel.id
  const enabled = tv.miniGuide && !tv.busy
  return <Pressable accessible accessibilityRole="button" accessibilityLabel={channel.name}
    accessibilityHint={channel.now || 'Watch this channel'} accessibilityState={{ disabled: !enabled, selected: playing }}
    focusable={enabled} disabled={!enabled} hasTVPreferredFocus={preferred && enabled} onPress={onSelect} onFocus={onFocus}
    style={({ focused }) => [Platform.isTV ? s.miniChannel : s.channelTune,
      tv.showColours && { borderLeftWidth: 5, borderLeftColor: channel.brand },
      playing && s.miniPlaying, focused && s.miniFocus, tv.busy && s.disabled]}>
    {({ focused }) => <>
      {!!logo && <Image source={{ uri: logo }} style={Platform.isTV ? s.miniLogo : s.logo} resizeMode="contain" onError={() => setFailedLogo(logo)} />}
      <View style={s.grow}>
        {(tv.showNames || !logo) && <Text style={[Platform.isTV ? s.miniName : s.channelText, focused && s.focusText]} numberOfLines={1}>{channel.name}</Text>}
        {!!channel.now && <Text style={[Platform.isTV ? s.miniProgramme : s.muted, focused && s.focusText]} numberOfLines={1}>{channel.now}</Text>}
      </View>
    </>}
  </Pressable>
}

function MiniGuide({ tv, showControls }: { tv: IptvState; showControls: () => void }) {
  const insets = useSafeInsets()
  const progress = useRef(new Animated.Value(0)).current
  const list = useRef<FlatList<GuideChannel>>(null)
  const [mounted, setMounted] = useState(false)
  useEffect(() => {
    if (!Platform.isTV || (!tv.miniGuide && !mounted)) return
    if (tv.miniGuide) setMounted(true)
    const animation = Animated.timing(progress, {
      toValue: tv.miniGuide ? 1 : 0, duration: tv.miniGuide ? 220 : 160, useNativeDriver: true
    })
    animation.start(({ finished }) => { if (finished && !tv.miniGuide) setMounted(false) })
    return () => animation.stop()
  }, [tv.miniGuide])
  if (!tv.miniGuide && !mounted) return null

  const active = Math.max(0, tv.channels.findIndex(c => c.id === tv.playing?.id))
  return <View style={StyleSheet.absoluteFill} pointerEvents={tv.miniGuide ? 'auto' : 'none'}
    importantForAccessibility={tv.miniGuide ? 'auto' : 'no-hide-descendants'}>
    <Pressable style={StyleSheet.absoluteFill} accessible={false} focusable={false} onPress={() => tv.showMiniGuide(false)} />
    <Animated.View style={Platform.isTV ? [s.drawer, { opacity: progress, transform: [
      { translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [-drawerWidth, 0] }) }
    ] }] : [s.miniGuide, {
      paddingTop: Math.max(20, insets.top + 12),
      paddingBottom: Math.max(20, insets.bottom + 12),
      paddingLeft: Math.max(20, insets.left + 12)
    }]}>
      <Text style={Platform.isTV ? s.miniHeading : s.sectionTitle} numberOfLines={1}>{tv.activeItem?.label || tv.activeGroup.label}</Text>
      <FlatList ref={list} data={tv.channels} keyExtractor={channel => channel.id}
        windowSize={5} removeClippedSubviews={false} initialScrollIndex={Math.max(0, active - 2)} showsVerticalScrollIndicator={false}
        getItemLayout={(_, index) => ({ length: miniRowHeight, offset: miniRowHeight * index, index })}
        renderItem={({ item, index }) => <MiniChannel channel={{ ...item, ...tv.grid.nowNext(item.epg) }} tv={tv} preferred={index === active}
          onFocus={() => {
            tv.grid.viewport(index)
            if (Platform.isTV) list.current?.scrollToIndex({ index: Math.max(0, index - 2), animated: false })
          }}
          onSelect={() => { Keyboard.dismiss(); tv.tune(item.id); showControls() }} />} />
      {(!Platform.isTV || !tv.channels.length) && <TvButton label="Close" onPress={() => tv.showMiniGuide(false)} />}
    </Animated.View>
  </View>
}

type GuideCell = ReturnType<IptvState['grid']['cells']>[number]
type GuideChannel = IptvState['channels'][number]
const GUIDE_ROW_HEIGHT = 52
type GuideNavigation = {
  register: (key: string, node: View | null) => void
  focus: (channel: GuideChannel, cell: GuideCell) => void
  blur: (key: string) => void
  select: (channelId: string, cell: GuideCell) => void
  menu: (channelId: string, cell: GuideCell) => void
  focusRow: (index: number) => void
}
const cellKey = (id: string, start: number) => id + ':' + start

const ProgrammeCell = React.memo(function ProgrammeCell({ channel, cell, rowIndex, showColours, busy, preferred, navigation, leftPx, widthPx, tint, continuous, clippedStart, clippedStop, currentTime }: {
  channel: GuideChannel; cell: GuideCell; rowIndex: number; showColours: boolean; busy: boolean; preferred: boolean; navigation: GuideNavigation
  leftPx?: number; widthPx?: number; tint: string; continuous: boolean; clippedStart?: number; clippedStop?: number; currentTime: number
}) {
  const [focused, setFocused] = useState(false)
  const [node, setNode] = useState<View | null>(null)
  const key = cellKey(channel.id, cell.start)
  const tag = Platform.isTV && node ? findNodeHandle(node) ?? undefined : undefined
  useEffect(() => {
    navigation.register(key, node)
    return () => navigation.register(key, null)
  }, [key, node, navigation])
  const startMs = clippedStart ?? cell.start
  const stopMs = clippedStop ?? cell.stop
  const isLive = !cell.missing && cell.start <= currentTime && currentTime < cell.stop
  const isPast = !cell.missing && cell.stop <= currentTime
  const elapsedFraction = isPast ? 1
    : isLive && stopMs > startMs ? Math.max(0, Math.min(1, (currentTime - startMs) / (stopMs - startMs)))
    : 0
  const elapsedWidth: DimensionValue | number = isPast
    ? '100%'
    : widthPx !== undefined
      ? Math.max(0, elapsedFraction * widthPx - 1.5)
      : (elapsedFraction * 100 + '%') as DimensionValue
  const tvCellBg = Platform.isTV
    ? cell.missing
      ? '#131418'
      : showColours
        ? blendHex('#101116', tint, 0.28, 0.96)
        : '#1a1b20'
    : undefined
  const tvElapsedBg = Platform.isTV && elapsedFraction > 0
    ? showColours
      ? blendHex('#1c1e26', tint, 0.46, 0.98)
      : 'rgba(255,255,255,0.12)'
    : undefined
  const hideLabel = widthPx !== undefined ? widthPx < 22 : cell.fraction < 0.025
  return <View style={widthPx !== undefined
    ? { position: 'absolute', top: 0, bottom: 0, left: leftPx ?? 0, width: widthPx, paddingRight: 3 }
    : { width: (cell.fraction * 100 + '%') as DimensionValue, paddingRight: 2 }}>
    <Pressable ref={setNode} nextFocusUp={tag} nextFocusDown={tag}
      nextFocusLeft={continuous ? tag : undefined} nextFocusRight={continuous ? tag : undefined}
      accessibilityRole="button" accessible disabled={busy} focusable={!busy}
      accessibilityLabel={channel.name + ' · ' + cell.title + ' · ' + cell.time}
      accessibilityHint={cell.future ? 'Show programme actions' : 'Select to preview, select again for full screen; hold for actions'}
      hasTVPreferredFocus={preferred && !busy}
      onFocus={() => { setFocused(true); navigation.focusRow(rowIndex); navigation.focus(channel, cell) }}
      onBlur={() => { setFocused(false); navigation.blur(key) }}
      onPress={() => { Keyboard.dismiss(); navigation.select(channel.id, cell) }}
      delayLongPress={400} onLongPress={() => { Keyboard.dismiss(); navigation.menu(channel.id, cell) }}
      style={[s.programmeCell, !Platform.isTV && cell.future && s.futureCell,
        !Platform.isTV && showColours && { backgroundColor: tint + (cell.future ? '32' : '55') },
        !Platform.isTV && cell.missing && s.missingCell,
        Platform.isTV && { backgroundColor: tvCellBg },
        focused && s.focusedCell, busy && s.disabled]}>
      {Platform.isTV && elapsedFraction > 0 && <View pointerEvents="none"
        style={[s.tvCellElapsed, { width: elapsedWidth, backgroundColor: tvElapsedBg }]} />}
      <Text style={[s.programmeTitle, cell.missing && (Platform.isTV ? s.tvMissingTitle : s.muted)]} numberOfLines={Platform.isTV ? 1 : 2}>
        {hideLabel ? '' : cell.title}
      </Text>
    </Pressable>
  </View>
})

const MobileProgrammeCell = React.memo(function MobileProgrammeCell({
  channel, cell, showColours, showNames, busy, navigation, leftPx, widthPx, clippedStart, clippedStop, currentTime, tint
}: {
  channel: GuideChannel; cell: GuideCell; showColours: boolean; showNames: boolean; busy: boolean
  navigation: GuideNavigation; leftPx: number; widthPx: number; clippedStart: number; clippedStop: number; currentTime: number
  tint: string
}) {
  const isLive = !cell.missing && cell.start <= currentTime && currentTime < cell.stop
  const elapsedPx = isLive && clippedStop > clippedStart
    ? Math.max(0, Math.min(widthPx, ((currentTime - clippedStart) / (clippedStop - clippedStart)) * widthPx))
    : 0
  const bg = cell.missing
    ? '#131418'
    : showColours
      ? blendHex('#101116', tint, 0.28, 0.96)
      : '#1a1b20'
  const progressBg = showColours
    ? blendHex('#1c1e26', tint, 0.46, 0.98)
    : 'rgba(255,255,255,0.10)'
  const hideLabel = widthPx < 44
  const startClock = cellStartClock(cell)
  const showChannelPrefix = showNames && !cell.future && !cell.missing
  const padLeft = Math.max(12, Math.round(MOBILE_OVERLAP - leftPx + 8))
  return <View style={{ position: 'absolute', top: 0, left: leftPx, width: widthPx, paddingRight: 5, height: MOBILE_CARD_HEIGHT }}>
    <Pressable accessibilityRole="button" accessible disabled={busy}
      accessibilityLabel={channel.name + ' · ' + cell.title + ' · ' + cell.time}
      accessibilityHint={cell.future ? 'Show programme actions' : 'Tap to preview, tap again for full screen; hold for actions'}
      onPress={() => { Keyboard.dismiss(); navigation.select(channel.id, cell) }}
      delayLongPress={400} onLongPress={() => { Keyboard.dismiss(); navigation.menu(channel.id, cell) }}
      style={({ pressed }) => [s.mobileCell, { backgroundColor: bg }, pressed && { opacity: 0.82 }, busy && s.disabled]}>
      {elapsedPx > 0 && <View pointerEvents="none"
        style={[s.mobileCellProgress, { width: elapsedPx, backgroundColor: progressBg }]} />}
      {!hideLabel && <View style={[s.mobileCellContent, { paddingLeft: padLeft }]}>
        {!cell.missing && <View style={s.mobileCellMetaRow}>
          {showChannelPrefix && <Text style={s.mobileCellChannel} numberOfLines={1}>{channel.name}</Text>}
          <Text style={s.mobileCellTime} numberOfLines={1}>{startClock}</Text>
        </View>}
        <Text style={[s.mobileCellTitle, cell.missing && s.mobileMissingTitle]} numberOfLines={1}>
          {cell.title}
        </Text>
      </View>}
    </Pressable>
  </View>
})

const MobileGuideRow = React.memo(function MobileGuideRow({
  channel, isPreviewing, showNames, showLogos, showColours, busy,
  windowStart, windowEnd, currentTime, getCells, navigation,
  hourWidth, totalTimelineWidth, cullStartMs, cullEndMs, negScrollX
}: {
  channel: GuideChannel; isPreviewing: boolean; showNames: boolean; showLogos: boolean; showColours: boolean; busy: boolean
  windowStart: number; windowEnd: number; currentTime: number; getCells: IptvState['grid']['cells']
  navigation: GuideNavigation; hourWidth: number; totalTimelineWidth: number
  cullStartMs: number; cullEndMs: number; negScrollX: Animated.AnimatedInterpolation<number>
}) {
  const [failedLogo, setFailedLogo] = useState<string>()
  const cells = useMemo(() => getCells(channel), [getCells, channel])
  const entry = cells.find(cell => !cell.future && cell.stop > currentTime) ?? cells[0]
  const logo = showLogos && channel.logo !== failedLogo ? channel.logo : undefined
  const tint = useChannelTint(logo, channel.brand, showColours)

  let visibleCells = cells
  if (cells.length) {
    let firstIdx = cells.findIndex(c => c.stop > cullStartMs)
    if (firstIdx < 0) firstIdx = 0
    let lastIdx = cells.length - 1
    while (lastIdx > firstIdx && cells[lastIdx].start >= cullEndMs) lastIdx--
    visibleCells = cells.slice(firstIdx, lastIdx + 1)
  }

  return <View style={s.mobileGuideRow}>
    <View style={s.mobileChannelMask}>
      <Pressable accessible accessibilityRole="button" accessibilityLabel={channel.name}
        accessibilityHint="Tap to preview channel; hold for actions"
        disabled={busy || !entry}
        onPress={() => { if (entry) { Keyboard.dismiss(); navigation.select(channel.id, entry) } }}
        delayLongPress={400} onLongPress={() => { if (entry) { Keyboard.dismiss(); navigation.menu(channel.id, entry) } }}
        style={({ pressed }) => [
          s.mobileChannelTile,
          { backgroundColor: showColours ? blendHex('#1b1c22', tint, 0.34, 1) : '#1d1e24' },
          isPreviewing && s.mobileChannelActive,
          pressed && { opacity: 0.82 }
        ]}>
        {logo ? <Image source={{ uri: logo }} style={s.mobileChannelLogo} resizeMode="contain" onError={() => setFailedLogo(logo)} />
          : <Text style={s.mobileChannelFallback} numberOfLines={2}>{channel.name}</Text>}
        {channel.favorite && <View pointerEvents="none" style={s.mobileFavBadge}>
          <SiarrIcon name="heart" size={10} color="#ffffffd8" />
        </View>}
      </Pressable>
    </View>
    <View style={s.mobileProgrammeTrack}>
      <Animated.View style={{ width: totalTimelineWidth, height: MOBILE_CARD_HEIGHT, position: 'relative', transform: [{ translateX: negScrollX }] }}>
        {visibleCells.map(cell => {
          const clippedStart = Math.max(windowStart, cell.start)
          const clippedStop = Math.min(windowEnd, cell.stop)
          const leftPx = Math.max(0, ((clippedStart - windowStart) / HOUR_MS) * hourWidth)
          const widthPx = Math.max(12, ((clippedStop - clippedStart) / HOUR_MS) * hourWidth)
          return <MobileProgrammeCell key={cell.start + ':' + cell.stop}
            channel={channel} cell={cell} showColours={showColours} showNames={showNames} busy={busy}
            navigation={navigation} leftPx={leftPx} widthPx={widthPx} clippedStart={clippedStart} clippedStop={clippedStop}
            currentTime={currentTime} tint={tint} />
        })}
      </Animated.View>
    </View>
  </View>
})

const GuideRow = React.memo(function GuideRow({ channel, rowIndex, isPreviewing, showNames, showLogos, showColours, busy,
  windowStart, windowEnd, currentTime, playhead, getCells, preferred, preferredCellStart, navigation, height, channelColWidth, continuous,
  hourWidth, totalTimelineWidth, cullStartMs, cullEndMs, negScrollX, toggleFavorite }: {
  channel: GuideChannel; rowIndex: number; isPreviewing: boolean; showNames: boolean; showLogos: boolean; showColours: boolean; busy: boolean
  windowStart: number; windowEnd: number; currentTime: number; playhead?: number; getCells: IptvState['grid']['cells']
  preferred: boolean; preferredCellStart?: number; navigation: GuideNavigation; height: number
  channelColWidth: number; continuous: boolean; hourWidth: number; totalTimelineWidth: number
  cullStartMs: number; cullEndMs: number; negScrollX: Animated.AnimatedInterpolation<number>
  toggleFavorite: (id: string) => void
}) {
  const [focused, setFocused] = useState(false)
  const [failedLogo, setFailedLogo] = useState<string>()
  const cells = useMemo(() => getCells(channel), [getCells, channel])
  const entry = cells.find(cell => !cell.future && cell.stop > currentTime) ?? cells[0]
  const logo = showLogos && channel.logo !== failedLogo ? channel.logo : undefined
  const tint = useChannelTint(logo, channel.brand, showColours)

  let visibleCells = cells
  if (continuous && cells.length) {
    let firstIdx = cells.findIndex(c => c.stop > cullStartMs)
    if (firstIdx < 0) firstIdx = 0
    let lastIdx = cells.length - 1
    while (lastIdx > firstIdx && cells[lastIdx].start >= cullEndMs) lastIdx--
    visibleCells = cells.slice(firstIdx, lastIdx + 1)
  }

  return <View style={[s.guideRow, { height }]}>
    {Platform.isTV ? <View style={[s.tvGuideChannel, { width: channelColWidth }]}>
      {showNames ? <View style={s.tvChannelNamed}>
        {!!logo && <Image source={{ uri: logo }} style={s.tvGuideLogoNamed} resizeMode="contain" onError={() => setFailedLogo(logo)} />}
        <Text style={[s.tvChannelName, s.grow]} numberOfLines={1}>{channel.name}</Text>
      </View> : <View style={s.tvChannelIconOnly}>
        {!!logo
          ? <Image source={{ uri: logo }} style={s.tvGuideLogoOnly} resizeMode="contain" onError={() => setFailedLogo(logo)} />
          : <Text style={[s.tvChannelName, { textAlign: 'center' }]} numberOfLines={1}>{channel.name}</Text>}
      </View>}
      {isPreviewing && <View pointerEvents="none" style={s.previewDot} />}
      {channel.favorite && <View pointerEvents="none" style={s.channelFavIcon}>
        <SiarrIcon name="heart" size={9} color="rgba(255,255,255,0.72)" />
      </View>}
    </View> : <View style={s.guideChannel}>
      <Pressable accessible accessibilityRole="button" accessibilityLabel={channel.name}
        accessibilityHint="Select to preview or hold for channel actions"
        disabled={busy || !entry} focusable={!busy && !!entry}
        onFocus={() => { setFocused(true); navigation.focusRow(rowIndex); if (entry) navigation.focus(channel, entry) }}
        onBlur={() => setFocused(false)}
        onPress={() => { if (entry) { Keyboard.dismiss(); navigation.select(channel.id, entry) } }}
        delayLongPress={400} onLongPress={() => { if (entry) { Keyboard.dismiss(); navigation.menu(channel.id, entry) } }}
        style={[s.guideChannelName, showColours && { borderLeftWidth: 4, borderLeftColor: tint },
          isPreviewing && s.selected, focused && s.focus]}>
        {!!logo && <Image source={{ uri: logo }} style={s.guideLogo} resizeMode="contain" onError={() => setFailedLogo(logo)} />}
        {(showNames || !logo) && <Text style={[s.guideName, s.grow, focused && s.focusText]} numberOfLines={2}>{channel.name}</Text>}
      </Pressable>
      <TvButton compact label={channel.favorite ? '★' : '☆'} selected={channel.favorite} disabled={busy}
        accessibilityLabel={(channel.favorite ? 'Remove favourite: ' : 'Add favourite: ') + channel.name}
        onPress={() => toggleFavorite(channel.id)} />
    </View>}
    {continuous ? <View style={[s.programmeRow, { overflow: 'hidden' }]}>
      <Animated.View style={{ width: totalTimelineWidth, height: '100%', position: 'relative', transform: [{ translateX: negScrollX }] }}>
        {visibleCells.map(cell => {
          const clippedStart = Math.max(windowStart, cell.start)
          const clippedStop = Math.min(windowEnd, cell.stop)
          if (clippedStop <= clippedStart) return null
          const leftPx = Math.max(0, ((clippedStart - windowStart) / HOUR_MS) * hourWidth)
          const widthPx = Math.max(8, ((clippedStop - clippedStart) / HOUR_MS) * hourWidth)
          return <ProgrammeCell key={cell.start + ':' + cell.stop}
            cell={cell} channel={channel} rowIndex={rowIndex} showColours={showColours} busy={busy} navigation={navigation}
            leftPx={leftPx} widthPx={widthPx} tint={tint} continuous clippedStart={clippedStart} clippedStop={clippedStop} currentTime={currentTime}
            preferred={preferred && (preferredCellStart !== undefined ? cell.start === preferredCellStart : cell === entry)} />
        })}
      </Animated.View>
    </View> : <View style={s.programmeRow}>
      {cells.map(cell => <ProgrammeCell key={cell.start + ':' + cell.stop}
        cell={cell} channel={channel} rowIndex={rowIndex} showColours={showColours} busy={busy} navigation={navigation}
        tint={tint} continuous={false} currentTime={currentTime}
        preferred={preferred && (preferredCellStart !== undefined ? cell.start === preferredCellStart : cell === entry)} />)}
    </View>}
  </View>
})

type TimelineControl = {
  jumpNow: () => void
  shiftHours: (deltaHours: number) => void
}

function GuideGrid({ tv, onUp, onDown, entryRef, enabled, timelineControl }: {
  tv: IptvState; onUp: () => void; onDown: () => void; entryRef: React.RefObject<View | null>; enabled: boolean
  timelineControl: React.MutableRefObject<TimelineControl | null>
}) {
  const [size, setSize] = useState({ width: 0, height: 0 })
  const list = useRef<FlatList<GuideChannel>>(null)
  const nodes = useRef(new Map<string, View>())
  const active = useRef<{ key: string; id: string; time: number } | undefined>(undefined)
  const unmountedFocus = useRef<{ id: string; time: number } | undefined>(undefined)
  const pending = useRef<{ key: string; time: number } | undefined>(undefined)
  const frame = useRef<number | undefined>(undefined)
  const current = useRef(tv)
  current.current = tv
  const entered = useRef(false)
  const lastScrolledRow = useRef(-1)
  const isTouchMobile = !Platform.isTV
  const narrowViewport = isTouchMobile && size.width > 0 && size.width < 680
  const continuous = tv.grid.continuous
  const channelColWidth = isTouchMobile ? MOBILE_CHANNEL_W : (tv.showNames ? 176 : 76)
  const channelGap = isTouchMobile ? -MOBILE_OVERLAP : 8
  const visibleHours = isTouchMobile ? (narrowViewport ? 1.45 : 2.75) : VISIBLE_HOURS
  const timelineViewportWidth = Math.max(200, size.width - channelColWidth - channelGap)
  const hourWidth = timelineViewportWidth / visibleHours
  const halfHourWidth = hourWidth / 2
  const totalHours = Math.max(visibleHours, tv.grid.duration / HOUR_MS)
  const totalTimelineWidth = hourWidth * totalHours
  const maxScroll = Math.max(0, totalTimelineWidth - timelineViewportWidth)
  const scrollX = useRef(new Animated.Value(0)).current
  const negScrollX = useMemo(() => Animated.multiply(scrollX, -1), [scrollX])
  const scrollOffset = useRef(0)
  const panStartX = useRef(0)
  const panAnim = useRef<Animated.CompositeAnimation | undefined>(undefined)
  const [visibleStartHour, setVisibleStartHour] = useState(0)
  const [pulling, setPulling] = useState(false)
  const layoutRef = useRef({ hourWidth, timelineViewportWidth, maxScroll })
  layoutRef.current = { hourWidth, timelineViewportWidth, maxScroll }

  useEffect(() => {
    if (pulling && !tv.busy && !tv.loadingGuide) setPulling(false)
  }, [pulling, tv.busy, tv.loadingGuide])

  useEffect(() => {
    const id = scrollX.addListener(({ value }) => {
      scrollOffset.current = value
      const hour = Math.max(0, Math.floor(value / Math.max(1, layoutRef.current.hourWidth)))
      setVisibleStartHour(prev => prev === hour ? prev : hour)
    })
    return () => {
      scrollX.removeListener(id)
      panAnim.current?.stop()
    }
  }, [scrollX])

  function setTimelineScroll(next: number, animated = false) {
    panAnim.current?.stop()
    panAnim.current = undefined
    const clamped = Math.max(0, Math.min(layoutRef.current.maxScroll, next))
    if (animated) {
      const anim = Animated.timing(scrollX, {
        toValue: clamped, duration: 220, easing: Easing.out(Easing.cubic), useNativeDriver: true
      })
      panAnim.current = anim
      anim.start(({ finished }) => { if (finished && panAnim.current === anim) panAnim.current = undefined })
    } else {
      scrollOffset.current = clamped
      scrollX.setValue(clamped)
    }
  }

  const panResponder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponderCapture: (_, g) =>
      isTouchMobile && continuous && Math.abs(g.dx) > 9 && Math.abs(g.dx) > Math.abs(g.dy) * 1.25,
    onPanResponderGrant: () => {
      panAnim.current?.stop()
      panAnim.current = undefined
      panStartX.current = scrollOffset.current
    },
    onPanResponderMove: (_, g) => {
      const next = Math.max(0, Math.min(layoutRef.current.maxScroll, panStartX.current - g.dx))
      scrollOffset.current = next
      scrollX.setValue(next)
    },
    onPanResponderRelease: (_, g) => {
      if (Math.abs(g.vx) < 0.15) return
      const target = Math.max(0, Math.min(layoutRef.current.maxScroll, scrollOffset.current - g.vx * 220))
      if (Math.abs(target - scrollOffset.current) < 4) return
      const anim = Animated.timing(scrollX, {
        toValue: target, duration: 250, easing: Easing.out(Easing.cubic), useNativeDriver: true
      })
      panAnim.current = anim
      anim.start(({ finished }) => { if (finished && panAnim.current === anim) panAnim.current = undefined })
    },
    onPanResponderTerminationRequest: () => false
  }), [isTouchMobile, continuous, scrollX])

  function ensureCellVisible(cell: GuideCell, windowStart: number) {
    if (!continuous) return
    const { hourWidth: hw, timelineViewportWidth: vw } = layoutRef.current
    const slotStartPx = Math.max(0, (cell.start - windowStart) / HOUR_MS) * hw
    const slotEndPx = Math.max(slotStartPx + 28, (Math.min(windowStart + current.current.grid.duration, cell.stop) - windowStart) / HOUR_MS) * hw
    const cur = scrollOffset.current
    if (!(slotEndPx > cur + 24 && slotStartPx < cur + vw - 24)) {
      setTimelineScroll(slotStartPx - hw * 0.2)
    }
  }

  useEffect(() => {
    if (!continuous) { timelineControl.current = null; return }
    timelineControl.current = {
      jumpNow() {
        setTimelineScroll(0)
        const state = current.current
        const ch = state.channels.find(c => c.id === active.current?.id) ?? state.channels[0]
        if (!ch) return
        const cell = guideCellAtTime(state.grid.cells(ch), state.grid.currentTime)
        if (!cell) return
        const key = cellKey(ch.id, cell.start)
        pending.current = { key, time: state.grid.currentTime }
        requestAnimationFrame(() => nodes.current.get(key)?.requestTVFocus())
      },
      shiftHours(deltaHours: number) {
        const next = scrollOffset.current + deltaHours * layoutRef.current.hourWidth
        setTimelineScroll(next)
        const state = current.current
        const targetTime = state.grid.start + Math.round((scrollOffset.current / Math.max(1, layoutRef.current.hourWidth)) * HOUR_MS) + 60_000
        const ch = state.channels.find(c => c.id === active.current?.id) ?? state.channels[0]
        if (!ch) return
        const cell = guideCellAtTime(state.grid.cells(ch), targetTime)
        if (!cell) return
        const key = cellKey(ch.id, cell.start)
        pending.current = { key, time: targetTime }
        requestAnimationFrame(() => nodes.current.get(key)?.requestTVFocus())
      }
    }
    return () => { timelineControl.current = null }
  }, [continuous])

  // Reset horizontal scroll when switching channel groups
  useEffect(() => {
    lastScrolledRow.current = -1
    if (continuous) setTimelineScroll(0)
  }, [continuous, tv.group, tv.activeItem?.id])

  const rulerHeight = continuous ? (isTouchMobile ? 36 : 24) : 0
  const listHeight = Math.max(0, size.height - rulerHeight)
  const rowHeight = Platform.isTV ? Math.max(38, Math.min(44, listHeight / 7)) : MOBILE_ROW_HEIGHT
  const cullStartMs = tv.grid.start + Math.max(0, visibleStartHour - 2) * HOUR_MS
  const cullEndMs = tv.grid.start + (visibleStartHour + Math.ceil(visibleHours) + 4) * HOUR_MS
  const nowOffsetPx = continuous && tv.grid.currentTime >= tv.grid.start && tv.grid.currentTime <= tv.grid.start + tv.grid.duration
    ? ((tv.grid.currentTime - tv.grid.start) / HOUR_MS) * hourWidth : undefined
  const dayHeading = useMemo(
    () => guideDayHeading(tv.grid.start + visibleStartHour * HOUR_MS, tv.grid.currentTime),
    [tv.grid.start, visibleStartHour, tv.grid.currentTime]
  )

  const navigation = useMemo<GuideNavigation>(() => ({
    register(key, node) {
      if (!node) {
        if (entryRef.current === nodes.current.get(key)) entryRef.current = null
        nodes.current.delete(key)
        if (active.current?.key === key) {
          unmountedFocus.current = { id: active.current.id, time: active.current.time }
          active.current = undefined
        }
        return
      }
      nodes.current.set(key, node)
      if (!entryRef.current) entryRef.current = node
      if (pending.current?.key === key) {
        if (frame.current !== undefined) cancelAnimationFrame(frame.current)
        if (!current.current.busy) node.requestTVFocus()
      }
    },
    focus(channel, cell) {
      const key = cellKey(channel.id, cell.start)
      const state = current.current
      const time = pending.current?.key === key ? pending.current.time :
        (cell.start <= state.grid.currentTime && state.grid.currentTime < cell.stop
          ? state.grid.currentTime
          : Math.max(state.grid.start, Math.min(cell.stop - 1, cell.start + 60_000)))
      pending.current = undefined
      unmountedFocus.current = undefined
      active.current = { key, id: channel.id, time }
      entryRef.current = nodes.current.get(key) ?? null
      ensureCellVisible(cell, state.grid.start)
      state.grid.focus(channel.id, cell, time)
    },
    blur(key) { if (active.current?.key === key) active.current = undefined },
    select(channelId, cell) { current.current.grid.select(channelId, cell) },
    menu(channelId, cell) { current.current.grid.menu(channelId, cell) },
    focusRow(index) {
      if (lastScrolledRow.current === index) return
      lastScrolledRow.current = index
      list.current?.scrollToIndex({ index, animated: false, viewPosition: .5 })
    }
  }), [continuous])
  useEffect(() => () => { if (frame.current !== undefined) cancelAnimationFrame(frame.current) }, [])
  useEffect(() => {
    if (!enabled) { unmountedFocus.current = undefined; return }
    const lost = unmountedFocus.current
    if (!Platform.isTV || !lost || !entered.current || tv.busy || tv.settingsOpen || tv.grid.actions || tv.fullscreen) return
    unmountedFocus.current = undefined
    const ch = tv.channels.find(c => c.id === lost.id)
    const cell = ch && guideCellAtTime(tv.grid.cells(ch), lost.time)
    if (!ch || !cell) return
    const key = cellKey(ch.id, cell.start)
    pending.current = { key, time: lost.time }
    const immediate = nodes.current.get(key)
    if (immediate) immediate.requestTVFocus()
    else {
      if (frame.current !== undefined) cancelAnimationFrame(frame.current)
      frame.current = requestAnimationFrame(() => {
        if (pending.current?.key === key) nodes.current.get(key)?.requestTVFocus()
      })
    }
  }, [tv.grid.cells, enabled, tv.busy, tv.settingsOpen, tv.grid.actions, tv.fullscreen, tv.channels])
  useEffect(() => {
    if (!Platform.isTV || !enabled || entered.current || tv.busy || tv.settingsOpen || !listHeight || !tv.channels.length) return
    const request = requestAnimationFrame(() => {
      const state = current.current
      const channel = state.channels.find(item => item.id === state.grid.details?.channel.id) ?? state.channels[0]
      const cell = channel && (state.grid.details?.channel.id === channel.id ? state.grid.details.cell
        : state.grid.cells(channel).find(item => !item.future && item.stop > state.grid.currentTime) ?? state.grid.cells(channel)[0])
      const node = cell && channel ? nodes.current.get(cellKey(channel.id, cell.start)) : undefined
      if (node && !state.busy && !state.settingsOpen) {
        entered.current = true
        entryRef.current = node
        node.requestTVFocus()
      }
    })
    return () => cancelAnimationFrame(request)
  }, [enabled, tv.busy, tv.settingsOpen, tv.channels.length, listHeight])
  // Restore TV focus instantly onto the playing/focused channel cell when returning from fullscreen
  // (since the EPG stays mounted behind fullscreen to eliminate the multi-second black flash).
  const wasFullscreen = useRef(tv.fullscreen)
  useEffect(() => {
    const prev = wasFullscreen.current
    wasFullscreen.current = tv.fullscreen
    if (!Platform.isTV || !prev || tv.fullscreen || !enabled || tv.busy || tv.settingsOpen || !tv.channels.length) return
    const targetId = tv.playing?.id ?? tv.grid.details?.channel.id ?? tv.channels[0]?.id
    const idx = tv.channels.findIndex(c => c.id === targetId)
    const ch = idx >= 0 ? tv.channels[idx] : tv.channels[0]
    if (!ch) return
    const cell = guideCellAtTime(tv.grid.cells(ch), tv.grid.currentTime) ?? tv.grid.cells(ch)[0]
    if (!cell) return
    const key = cellKey(ch.id, cell.start)
    pending.current = { key, time: tv.grid.currentTime }
    if (idx >= 0) {
      lastScrolledRow.current = idx
      list.current?.scrollToIndex({ index: idx, animated: false, viewPosition: .5 })
    }
    const immediate = nodes.current.get(key)
    if (immediate) {
      immediate.requestTVFocus()
    } else {
      if (frame.current !== undefined) cancelAnimationFrame(frame.current)
      frame.current = requestAnimationFrame(() => {
        if (pending.current?.key === key) nodes.current.get(key)?.requestTVFocus()
      })
    }
  }, [tv.fullscreen, enabled, tv.busy, tv.settingsOpen, tv.channels, tv.playing?.id])
  useTVEventHandler(event => {
    const state = current.current
    const focused = active.current
    if (!enabled || !focused || state.busy || state.grid.actions || state.fullscreen || state.settingsOpen ||
        !directionPressed(event.eventKeyAction)) return
    const vDelta = event.eventType === 'up' || event.eventType === 'longUp' ? -1 :
      event.eventType === 'down' || event.eventType === 'longDown' ? 1 : 0
    const hDelta = continuous ? (event.eventType === 'left' || event.eventType === 'longLeft' ? -1 :
      event.eventType === 'right' || event.eventType === 'longRight' ? 1 : 0) : 0
    if (!vDelta && !hDelta) return
    const index = state.channels.findIndex(channel => channel.id === focused.id)
    if (index < 0) return
    if (hDelta) {
      const channel = state.channels[index]
      const rowCells = state.grid.cells(channel)
      const currentIdx = rowCells.findIndex(c => cellKey(channel.id, c.start) === focused.key)
      const nextIdx = (currentIdx < 0 ? 0 : currentIdx) + hDelta
      if (nextIdx < 0 || nextIdx >= rowCells.length) return
      const targetCell = rowCells[nextIdx]
      const nextTime = targetCell.start <= state.grid.currentTime && state.grid.currentTime < targetCell.stop
        ? state.grid.currentTime
        : Math.max(state.grid.start, Math.min(targetCell.stop - 1, targetCell.start + 60_000))
      const key = cellKey(channel.id, targetCell.start)
      pending.current = { key, time: nextTime }
      ensureCellVisible(targetCell, state.grid.start)
      if (frame.current !== undefined) cancelAnimationFrame(frame.current)
      const immediate = nodes.current.get(key)
      if (immediate) {
        immediate.requestTVFocus()
      } else {
        frame.current = requestAnimationFrame(() => {
          if (pending.current?.key === key) nodes.current.get(key)?.requestTVFocus()
        })
      }
      return
    }
    const target = index + vDelta
    if (target < 0) { pending.current = undefined; unmountedFocus.current = undefined; onUp(); return }
    if (target >= state.channels.length) { pending.current = undefined; unmountedFocus.current = undefined; onDown(); return }
    const channel = state.channels[target]
    const cell = guideCellAtTime(state.grid.cells(channel), focused.time)
    if (!cell) return
    const key = cellKey(channel.id, cell.start)
    pending.current = { key, time: focused.time }
    if (lastScrolledRow.current !== target) {
      lastScrolledRow.current = target
      list.current?.scrollToIndex({ index: target, animated: false, viewPosition: .5 })
    }
    if (frame.current !== undefined) cancelAnimationFrame(frame.current)
    const immediate = nodes.current.get(key)
    if (immediate) {
      immediate.requestTVFocus()
    } else {
      frame.current = requestAnimationFrame(() => {
        if (pending.current?.key === key) nodes.current.get(key)?.requestTVFocus()
      })
    }
  })
  const onVisibleRows = useRef(({ viewableItems }: { viewableItems: { index: number | null }[] }) => {
    const index = viewableItems[0]?.index
    if (index != null) current.current.grid.viewport(index)
  }).current
  const selected = Math.max(0, tv.channels.findIndex(channel => channel.id === tv.grid.details?.channel.id))
  const windowStart = tv.grid.start
  const windowEnd = windowStart + tv.grid.duration
  const getCells = tv.grid.cells
  const toggleFav = useMemo(() => (id: string) => current.current.toggleFavorite(id), [])
  const playingId = tv.playing?.id
  const initialFocusId = !entered.current ? tv.grid.details?.channel.id : undefined
  const initialFocusCellStart = !entered.current ? tv.grid.details?.cell.start : undefined
  const renderRow = React.useCallback(({ item, index }: { item: GuideChannel; index: number }) => {
    if (isTouchMobile && continuous) {
      return <MobileGuideRow channel={item} isPreviewing={playingId === item.id}
        showNames={tv.showNames} showLogos={tv.showLogos} showColours={tv.showColours} busy={tv.busy}
        windowStart={windowStart} windowEnd={windowEnd} currentTime={tv.grid.currentTime}
        getCells={getCells} navigation={navigation}
        hourWidth={hourWidth} totalTimelineWidth={totalTimelineWidth}
        cullStartMs={cullStartMs} cullEndMs={cullEndMs} negScrollX={negScrollX} />
    }
    const isInitial = enabled && !entered.current && (initialFocusId ? initialFocusId === item.id : index === 0)
    return <GuideRow channel={item} rowIndex={index} isPreviewing={playingId === item.id}
      showNames={tv.showNames} showLogos={tv.showLogos} showColours={tv.showColours} busy={tv.busy || !enabled}
      windowStart={windowStart} windowEnd={windowEnd} currentTime={tv.grid.currentTime} playhead={tv.grid.playhead}
      getCells={getCells} navigation={navigation} height={rowHeight} channelColWidth={channelColWidth}
      continuous={continuous} hourWidth={hourWidth} totalTimelineWidth={totalTimelineWidth}
      cullStartMs={cullStartMs} cullEndMs={cullEndMs} negScrollX={negScrollX} toggleFavorite={toggleFav}
      preferred={isInitial} preferredCellStart={isInitial ? initialFocusCellStart : undefined} />
  }, [isTouchMobile, enabled, initialFocusId, initialFocusCellStart, playingId, tv.showNames, tv.showLogos, tv.showColours, tv.busy,
    windowStart, windowEnd, tv.grid.currentTime, tv.grid.playhead, getCells, navigation, rowHeight,
    channelColWidth, continuous, hourWidth, totalTimelineWidth, cullStartMs, cullEndMs, negScrollX, toggleFav])
  return <View style={s.listViewport} onLayout={({ nativeEvent }) => {
    const { width, height } = nativeEvent.layout
    if (Math.abs(width - size.width) > 1 || Math.abs(height - size.height) > 1) setSize({ width, height })
  }}>
    {continuous && size.width > 0 && (isTouchMobile ? <View style={s.mobileRulerRow}>
      <Pressable accessibilityRole="button" accessibilityLabel={dayHeading + ', jump to now'}
        onPress={() => setTimelineScroll(0, true)}
        style={[s.mobileDayWrap, { width: channelColWidth + channelGap }]}>
        <Text style={s.mobileDayText} numberOfLines={1}>{dayHeading}</Text>
      </Pressable>
      <View style={[s.grow, s.mobileRulerViewport]}>
        <Animated.View style={{ flexDirection: 'row', width: totalTimelineWidth, height: 32, alignItems: 'center', transform: [{ translateX: negScrollX }] }}>
          {tv.grid.labels.map((label, idx) => {
            const hideFirstPast = idx === 0 && tv.grid.ticks[0] < tv.grid.currentTime - 5 * 60_000
            return <View key={idx} style={{ width: halfHourWidth, justifyContent: 'center' }}>
              {!hideFirstPast && <Text style={s.mobileRulerLabel} numberOfLines={1}>{label}</Text>}
            </View>
          })}
        </Animated.View>
        {nowOffsetPx !== undefined && <Animated.View pointerEvents="none"
          style={[s.mobilePlayheadTriangle, { left: nowOffsetPx - 5, transform: [{ translateX: negScrollX }] }]} />}
      </View>
    </View> : <View style={s.tvRulerRow}>
      <View style={{ width: channelColWidth + channelGap }} />
      <View style={[s.grow, { height: 22, overflow: 'hidden' }]}>
        <Animated.View style={{ flexDirection: 'row', width: totalTimelineWidth, height: 22, transform: [{ translateX: negScrollX }] }}>
          {tv.grid.labels.map((label, idx) => <View key={idx} style={{ width: halfHourWidth, justifyContent: 'flex-end' }}>
            <Text style={s.tvRulerLabel} numberOfLines={1}>{label}</Text>
            <View style={s.tvRulerTick} />
          </View>)}
        </Animated.View>
        {nowOffsetPx !== undefined && <Animated.View pointerEvents="none"
          style={[s.playheadTriangle, { left: nowOffsetPx - 4, transform: [{ translateX: negScrollX }] }]} />}
      </View>
    </View>)}
    {listHeight > 0 && <View style={{ height: listHeight, position: 'relative' }} {...(isTouchMobile && continuous ? panResponder.panHandlers : {})}>
      <FlatList ref={list} style={{ height: listHeight }} data={tv.channels} keyExtractor={channel => channel.id}
        onViewableItemsChanged={onVisibleRows}
        refreshControl={isTouchMobile ? <RefreshControl refreshing={pulling} onRefresh={() => {
          if (tv.busy || tv.loadingGuide || pulling) return
          setPulling(true)
          tv.refresh()
        }} tintColor="#f8f8fa" colors={['#f8f8fa']} progressBackgroundColor="#1c1c20" /> : undefined}
        keyboardShouldPersistTaps="handled" initialNumToRender={10} windowSize={6} removeClippedSubviews={false}
        showsVerticalScrollIndicator={false}
        initialScrollIndex={selected} getItemLayout={(_, index) => ({ length: rowHeight, offset: rowHeight * index, index })}
        onScrollToIndexFailed={({ index }) => list.current?.scrollToOffset({ offset: rowHeight * index, animated: false })}
        renderItem={renderRow}
        ListEmptyComponent={<View style={s.empty}>
          <Text style={s.sectionTitle}>{tv.busy ? 'Loading channels…' : 'No channels to show'}</Text>
          {!tv.busy && <Text style={s.muted}>Try another group or refresh Live TV.</Text>}
        </View>} />
    </View>}
  </View>
}

export function ProviderForm({ tv, initial, onSaved, onCancel, onSaving }: {
  tv: IptvState; initial?: Provider; onSaved?: () => void; onCancel?: () => void; onSaving?: (value: boolean) => void
}) {
  const [serverUrl, setServerUrl] = useState(initial?.serverUrl ?? '')
  const [username, setUsername] = useState(initial?.username ?? '')
  const [password, setPassword] = useState(initial?.password ?? '')
  const [streamFormat, setStreamFormat] = useState<Provider['streamFormat']>(initial?.streamFormat ?? 'AUTO')
  const [customEpgUrl, setCustomEpgUrl] = useState(initial?.customEpgUrl ?? '')
  const [remember, setRemember] = useState(!!initial && tv.savedLogin)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const locked = saving || tv.busy || tv.managed
  return <ScrollView contentContainerStyle={s.form} keyboardShouldPersistTaps="handled">
    <Text style={s.sectionTitle}>{initial ? 'Edit provider' : 'Connect an Xtream provider'}</Text>
    <Text style={s.muted}>Use the connection details supplied by your TV provider.</Text>
    {!initial && tv.savedLogin && <TvButton label="Forget saved provider" onPress={tv.disconnect} />}
    <Field label="Server URL" value={serverUrl} onChangeText={setServerUrl} disabled={locked} />
    {/^http:\/\//i.test(serverUrl) && <Text style={s.hint}>HTTP sends provider credentials and streams unencrypted. Prefer HTTPS when supported.</Text>}
    <View style={s.row}>
      <View style={s.grow}><Field label="Username" value={username} onChangeText={setUsername} disabled={locked} /></View>
      <View style={s.grow}><Field label="Password" value={password} onChangeText={setPassword} secret disabled={locked} /></View>
    </View>
    <Text style={s.muted}>Stream format</Text>
    <View style={s.row}>
      {(['AUTO', 'HLS', 'TS', 'FMP4'] as const).map(format => <TvButton key={format} disabled={locked}
        label={format === 'AUTO' ? 'Auto' : format === 'FMP4' ? 'fMP4' : format} selected={streamFormat === format} onPress={() => setStreamFormat(format)} />)}
    </View>
    <Field label="Custom EPG URL (optional)" value={customEpgUrl} onChangeText={setCustomEpgUrl} disabled={locked} />
    {!!tv.storageNotice && <Text style={s.hint} accessibilityLiveRegion="polite">{tv.storageNotice}</Text>}
    {failed && <Text style={s.text} accessibilityLiveRegion="polite">Could not update the provider. Check the connection details and try again.</Text>}
    <View style={[s.row, { flexWrap: 'wrap' }]}>
      {tv.canRemember && <TvButton label={'Remember on this device · ' + (remember ? 'On' : 'Off')}
        disabled={locked} selected={remember} onPress={() => setRemember(!remember)} />}
      <TvButton label={saving ? 'Saving…' : initial ? 'Save and reconnect' : 'Connect'}
        disabled={locked || !serverUrl.trim() || !username.trim() || !password} onPress={async () => {
          if (locked) return
          Keyboard.dismiss()
          const credentials = { serverUrl: serverUrl.trim(), username: username.trim(), password, streamFormat,
            customEpgUrl: customEpgUrl.trim() || undefined }
          if (!initial) { setPassword(''); tv.login(credentials, remember); return }
          setSaving(true)
          onSaving?.(true)
          setFailed(false)
          const saved = await tv.saveProvider(credentials, remember)
          setSaving(false)
          onSaving?.(false)
          if (saved) { setPassword(''); onSaved?.() } else setFailed(true)
        }} />
      {onCancel && <TvButton label="Cancel" preferred disabled={saving || tv.busy} onPress={onCancel} />}
    </View>
  </ScrollView>
}

type LiveAudio = { index: number; group: number; track: number; label: string; selected: boolean }
type LiveFormat = {
  height?: number; fps?: number; layout?: string
  tracks: LiveAudio[]
}

function useLiveFormat(host: React.RefObject<View | null>, session?: number) {
  const [snapshot, setSnapshot] = useState<{ session: number; format: LiveFormat }>()
  useEffect(() => {
    if (session === undefined || !NativeModules.SiarrCodecs?.liveFormat) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout>
    async function update(key: number) {
      const tag = findNodeHandle(host.current)
      const format: LiveFormat | null = tag ? await NativeModules.SiarrCodecs.liveFormat(tag).catch(() => null) : null
      if (cancelled) return
      if (format) setSnapshot({ session: key, format })
      timer = setTimeout(() => { void update(key) }, 1500)
    }
    void update(session)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [host, session])
  return session !== undefined && snapshot?.session === session ? snapshot.format : undefined
}

function LiveDetails({ tv, format }: { tv: IptvState; format?: LiveFormat }) {
  const station = tv.playing!
  const [failedLogo, setFailedLogo] = useState<string>()
  const logo = tv.showLogos && station.logo !== failedLogo ? station.logo : undefined
  const height = format?.height
  const resolution = height && (height >= 2160 ? '4K' : height >= 1080 ? '1080p' : height >= 720 ? '720p' : height + 'p')
  const slot = station.programme
  return <View style={s.broadcast} pointerEvents="none">
    {!!logo && <Image source={{ uri: logo }} resizeMode="contain" style={s.stationLogo} onError={() => setFailedLogo(logo)} />}
    <View style={s.grow}>
      <View style={s.broadcastLine}>
        <Text numberOfLines={1} style={s.stationName}>{station.name}</Text>
        <Text style={s.liveTag}>LIVE</Text>
        {!!resolution && <Text style={s.formatTag}>{resolution}</Text>}
        {!!format?.fps && <Text style={s.formatTag}>{format.fps}fps</Text>}
        {!!format?.layout && <Text style={s.formatTag}>{format.layout}</Text>}
      </View>
      <Text numberOfLines={1} style={s.broadcastTitle}>{station.now || station.name}</Text>
      <View style={s.broadcastLine}>
        {slot && <>
          <Text style={s.schedule}>{slot.time}</Text>
          <View style={s.progressTrack} accessibilityRole="progressbar" accessibilityLabel="Programme progress"
            accessibilityValue={{ min: 0, max: 100, now: Math.round(slot.progress) }}>
            <View style={[s.progressFill, { width: (slot.progress + '%') as DimensionValue }]} />
          </View>
        </>}
        {!!station.next && <Text numberOfLines={1} style={s.upNext}>Up next · {station.next}</Text>}
      </View>
    </View>
  </View>
}

function TrackPicker({ tv, kind, format, host, close }: {
  tv: IptvState; kind: 'audio' | 'captions'; format?: LiveFormat; host: React.RefObject<View | null>; close: () => void
}) {
  const [unavailable, setUnavailable] = useState(false)
  const list = useRef<ScrollView>(null)
  const positions = useRef(new Map<number, number>())
  const selected = useRef<View>(null)
  const focused = useRef(false)
  const frame = useRef<number | undefined>(undefined)
  useEffect(() => () => { if (frame.current !== undefined) cancelAnimationFrame(frame.current) }, [])
  const options = kind === 'audio' ? format?.tracks ?? tv.audioOptions : tv.captionOptions
  async function choose(index: number) {
    if (kind === 'captions') tv.selectCaptions(index)
    else if (format) {
      const tag = findNodeHandle(host.current)
      const option = format.tracks[index]
      if (!tag || !option || !await NativeModules.SiarrCodecs.selectLiveAudio(tag, option.group, option.track).catch(() => false)) {
        setUnavailable(true)
        return
      }
    } else tv.selectAudio(index)
    close()
  }
  return <View style={s.actionsBackdrop}><View style={s.actionsDialog}>
    <Text style={s.sectionTitle} accessibilityRole="header">{kind === 'audio' ? 'Audio tracks' : 'Subtitles'}</Text>
    <ScrollView ref={list} style={{ maxHeight: 280 }} contentContainerStyle={{ gap: 8 }}>
      {options.map(option => <View key={option.index} onLayout={({ nativeEvent }) => {
        const y = nativeEvent.layout.y
        positions.current.set(option.index, y)
        if (Platform.isTV && option.selected && !focused.current && !tv.busy && tv.mediaActive) {
          focused.current = true
          frame.current = requestAnimationFrame(() => {
            list.current?.scrollTo({ y: Math.max(0, y - 12), animated: false })
            selected.current?.requestTVFocus()
          })
        }
      }}>
        <TvButton buttonRef={option.selected ? selected : undefined} wrap
          label={(option.selected ? '✓ ' : '') + option.label} accessibilityLabel={option.label}
          selected={option.selected} preferred={option.selected} disabled={tv.busy || !tv.mediaActive}
          onFocus={() => list.current?.scrollTo({ y: Math.max(0, (positions.current.get(option.index) ?? 0) - 12), animated: false })}
          onPress={() => { void choose(option.index) }} />
      </View>)}
      {unavailable && <Text style={s.muted} accessibilityLiveRegion="polite">That audio track is unavailable. Choose another track.</Text>}
      {!options.length && <Text style={s.muted}>No tracks available.</Text>}
    </ScrollView>
    <TvButton label="Cancel" preferred={!options.length} onPress={close} />
  </View></View>
}

function MobileChannelGroups({ tv }: { tv: IptvState }) {
  const [open, setOpen] = useState(false)
  const insets = useSafeInsets()
  const { width } = useWindowDimensions()
  const curated = tv.groups.some(group => group.id.startsWith('pill:'))
  const active = tv.activeGroup
  const subItems = active.items.length > 1 ? active.items : []
  const hasGroupIcon = !!(active.iconKey || active.icon)
  const showShortLabelInPill = !hasGroupIcon || (active.iconKey === 'tv' && !curated)

  return <>
    <View style={s.mobileGroupsRow}>
      <Pressable accessibilityRole="button"
        accessibilityLabel={'Channel group, current ' + active.label}
        accessibilityState={{ expanded: open, disabled: tv.busy }}
        disabled={tv.busy} onPress={() => setOpen(true)}
        style={({ pressed }) => [s.mobileGroupPill, pressed && { opacity: 0.78 }, tv.busy && s.disabled]}>
        {hasGroupIcon && (!showShortLabelInPill) ? (
          <SiarrPillIcon iconKey={active.iconKey} fallback={active.icon} size={20} color="#f2f2f2" />
        ) : (
          <Text numberOfLines={1} style={s.mobileGroupPillLabel}>
            {active.id === 'all' ? 'All' : active.label}
          </Text>
        )}
        <SiarrIcon name="chevron_down" size={14} color="#f2f2f2" style={{ marginTop: 1 }} />
      </Pressable>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.grow}
        contentContainerStyle={s.mobileSubTabs} keyboardShouldPersistTaps="handled">
        {subItems.length > 0 ? subItems.map(item => {
          const selected = item.id === tv.activeItem?.id
          return <Pressable key={item.id} accessibilityRole="tab"
            accessibilityState={{ selected, disabled: tv.busy }}
            accessibilityLabel={item.label} disabled={tv.busy}
            onPress={() => { if (!selected) tv.setChoice(item.id) }}
            style={({ pressed }) => [s.mobileSubTab, pressed && { opacity: 0.7 }]}>
            <Text style={[s.mobileSubTabText, selected && s.mobileSubTabActive]}>{item.label}</Text>
          </Pressable>
        }) : curated ? (
          <View style={s.mobileSubTab}>
            <Text style={[s.mobileSubTabText, s.mobileSubTabActive]} numberOfLines={1}>
              {tv.activeItem?.label || active.label}
            </Text>
          </View>
        ) : tv.groups.map(group => {
          const selected = tv.group === group.id
          return <Pressable key={group.id} accessibilityRole="tab"
            accessibilityState={{ selected, disabled: tv.busy }}
            accessibilityLabel={group.label} disabled={tv.busy}
            onPress={() => {
              if (selected) return
              tv.selectGroup(group.id)
              if (group.items.length) tv.setChoice(group.items[0].id)
            }}
            style={({ pressed }) => [s.mobileSubTab, pressed && { opacity: 0.7 }]}>
            <Text style={[s.mobileSubTabText, selected && s.mobileSubTabActive]} numberOfLines={1}>{group.label}</Text>
          </Pressable>
        })}
      </ScrollView>
    </View>

    <Modal transparent visible={open} animationType="fade" onRequestClose={() => setOpen(false)}>
      <View style={[s.mobileGroupShade, { paddingTop: insets.top + 20, paddingBottom: Math.max(24, insets.bottom + 16) }]}>
        <Pressable style={StyleSheet.absoluteFill} accessible={false} onPress={() => setOpen(false)} />
        <View style={[s.mobileGroupSheet, { width: Math.min(360, width - 32) }]}>
          <Text accessibilityRole="header" style={s.mobileGroupSheetTitle}>Channel groups</Text>
          <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ gap: 6 }} keyboardShouldPersistTaps="handled">
            {tv.groups.map(group => {
              const selected = tv.group === group.id
              return <Pressable key={group.id} accessibilityRole="button"
                accessibilityLabel={group.label} accessibilityState={{ selected, disabled: tv.busy }}
                disabled={tv.busy}
                onPress={() => {
                  setOpen(false)
                  if (selected) return
                  tv.selectGroup(group.id)
                  if (group.items.length) tv.setChoice(group.items[0].id)
                }}
                style={({ pressed }) => [s.mobileGroupOption, selected && s.mobileGroupOptionSelected, pressed && { opacity: 0.75 }]}>
                <View style={s.mobileGroupOptionLeft}>
                  {(!!group.iconKey || !!group.icon) && (
                    <SiarrPillIcon iconKey={group.iconKey} fallback={group.icon} size={18} color="#f2f2f2" />
                  )}
                  <Text numberOfLines={1} style={[s.mobileGroupOptionText, selected && s.mobileGroupOptionTextSelected]}>
                    {group.label}
                  </Text>
                </View>
                {selected && <SiarrIcon name="check" size={14} color="#f8f8fa" />}
              </Pressable>
            })}
          </ScrollView>
          <Pressable accessibilityRole="button" accessibilityLabel="Cancel" onPress={() => setOpen(false)}
            style={({ pressed }) => [s.mobileGroupCancel, pressed && { opacity: 0.75 }]}>
            <Text style={s.mobileGroupCancelText}>Cancel</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  </>
}

function ChannelGroups({ tv, selectedButton, focused, onUp, onDown, disabled = false }: {
  tv: IptvState; selectedButton: React.RefObject<View | null>; focused: React.RefObject<boolean>; onUp?: () => void; onDown: () => void; disabled?: boolean
}) {
  const navigation = React.useContext(TvNavigation)
  const curated = tv.groups.some(group => group.id.startsWith('pill:'))
  const visibleGroups = Platform.isTV && curated && !tv.search && tv.group !== 'all'
    ? tv.groups.filter(group => group.id !== 'all')
    : tv.groups
  const [entry, setEntry] = useState<View | null>(null)
  const register = React.useCallback((node: View | null) => {
    selectedButton.current = node
    setEntry(node)
  }, [selectedButton])
  const locked = disabled || tv.busy
  useTVEventHandler(event => {
    if (disabled) return
    if (focused.current && event.eventType === 'up' && directionPressed(event.eventKeyAction)) {
      if (onUp) onUp()
      else navigation?.header.current?.requestTVFocus()
    } else if (focused.current && event.eventType === 'down' && directionPressed(event.eventKeyAction)) {
      onDown()
    }
  })
  return <TVFocusGuideView trapFocusUp={!!navigation || !!onUp} destinations={entry ? [entry] : undefined}
    onFocus={() => { focused.current = true }} onBlur={() => { focused.current = false }}>
    <ScrollView horizontal style={s.groupScroll} contentContainerStyle={s.groupStrip}
      accessibilityLabel="Channel groups" showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled">
      {visibleGroups.map(group => {
        const items = group.items.length ? group.items : [group]
        const single = items.length === 1
        return <View key={group.id} style={curated && (single ? s.groupCapsuleSingle : s.groupCapsule)}>
          {curated && !single && (!!group.iconKey || !!group.icon) && <View style={s.groupIconWrap}>
            <SiarrPillIcon iconKey={group.iconKey} fallback={group.icon} size={16} color="#f2f2f2" />
          </View>}
          {items.map(item => {
            const active = tv.group === group.id && (!group.items.length || item.id === tv.activeItem?.id)
            const choose = () => {
              if (active) return
              tv.selectGroup(group.id)
              if (group.items.length) tv.setChoice(item.id)
            }
            return curated ? <Pressable key={item.id} ref={active ? register : undefined} accessibilityRole="tab"
              accessibilityState={{ selected: active, disabled: locked }} accessibilityLabel={item.label}
              focusable={!locked} disabled={locked} onPress={choose}
              style={({ focused }) => [s.groupChoice, single && s.groupChoiceSingle, active && s.groupSelected, focused && s.groupFocus]}>
              {({ focused }) => <View style={s.groupChoiceInner}>
                {single && (!!group.iconKey || !!group.icon) && <SiarrPillIcon iconKey={group.iconKey} fallback={group.icon} size={15} color="#f2f2f2" />}
                <Text style={[s.groupText, !active && !focused && s.groupDim]}>{item.label}</Text>
              </View>}
            </Pressable> : <Action key={item.id} tab section label={item.label} selected={active}
              buttonRef={active ? register : undefined} disabled={locked} onPress={choose} />
          })}
        </View>
      })}
    </ScrollView>
  </TVFocusGuideView>
}

export default function LiveTv({ tv, bufferSize = 'Medium' }: { tv: IptvState; bufferSize?: 'Small' | 'Medium' | 'Large' }) {
  const liveBufferSec = { Small: 2, Medium: 3, Large: 6 }[bufferSize]
  const [searchFocused, setSearchFocused] = useState(false)
  const [toolsOpen, setToolsOpen] = useState(false)
  const [failedPreviewLogo, setFailedPreviewLogo] = useState<string>()
  const [previewTop, setPreviewTop] = useState(Platform.isTV ? 0 : 4)
  const [previewFocused, setPreviewFocused] = useState(false)
  const [buffering, setBuffering] = useState(false)
  const [confirmDisconnect, setConfirmDisconnect] = useState(false)
  const navigation = React.useContext(TvNavigation)
  const groupFocused = useRef(false)
  const groupButton = useRef<View>(null)
  const previewButton = useRef<View>(null)
  const guideEntry = useRef<View>(null)
  const timelineControl = useRef<TimelineControl | null>(null)
  const searchInput = useRef<TextInput>(null)
  function focusGroup() {
    groupButton.current?.requestTVFocus()
  }
  useEffect(() => {
    if (!navigation || !tv.connected || tv.settingsOpen || tv.fullscreen) return
    navigation.register(focusGroup)
    return () => navigation.register()
  }, [navigation, tv.connected, tv.settingsOpen, tv.fullscreen])
  const settingsButton = useRef<View>(null)
  const editButton = useRef<View>(null)
  const audioButton = useRef<View>(null)
  const captionButton = useRef<View>(null)
  const [editing, setEditing] = useState<Provider>()
  const [ordering, setOrdering] = useState(false)
  const openedSettingsFromTools = useRef(false)
  const groupOrderButton = useRef<View>(null)
  useEffect(() => {
    if (!tv.settingsOpen || tv.channelGroups.length < 2) setOrdering(false)
  }, [tv.settingsOpen, tv.channelGroups.length])
  const savingProvider = useRef(false)
  const [trackMenu, setTrackMenu] = useState<'audio' | 'captions'>()
  const modalOpen = useRef(false)
  modalOpen.current = !!editing || !!trackMenu || toolsOpen || tv.settingsOpen || confirmDisconnect
  const [controlsVisible, setControlsVisible] = useState(true)
  const current = useRef(tv)
  current.current = tv
  const playing = tv.playing
  const details = tv.grid.details
  const previewLogo = tv.showLogos && details?.channel.logo !== failedPreviewLogo ? details?.channel.logo : undefined
  function closeTools() {
    openedSettingsFromTools.current = false
    setToolsOpen(false)
    tv.setSettingsOpen(false)
    Keyboard.dismiss()
    requestAnimationFrame(() => settingsButton.current?.requestTVFocus())
  }
  function closeGuideSettings() {
    if (ordering) {
      setOrdering(false)
      requestAnimationFrame(() => groupOrderButton.current?.requestTVFocus())
      return
    }
    tv.setSettingsOpen(false)
    if (Platform.isTV && openedSettingsFromTools.current) {
      openedSettingsFromTools.current = false
      setToolsOpen(true)
    }
  }
  const hadSettings = useRef(false)
  useEffect(() => {
    if (hadSettings.current && !tv.settingsOpen && !toolsOpen && Platform.isTV) {
      requestAnimationFrame(() => settingsButton.current?.requestTVFocus())
    }
    hadSettings.current = tv.settingsOpen
  }, [tv.settingsOpen, toolsOpen])
  useEffect(() => {
    if (!tv.visible || tv.fullscreen || !tv.connected) setToolsOpen(false)
  }, [tv.visible, tv.fullscreen, tv.connected])
  const source = useMemo(() => playing
    ? { uri: playing.uri, type: playing.format === 'fmp4' ? 'mp4' : playing.format, isNetwork: true }
    : undefined, [playing?.key, playing?.uri, playing?.format])
  const overlayVisible = useRef(true)
  const controlsTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const readyKey = useRef<number | undefined>(undefined)
  const videoHost = useRef<View>(null)
  const fullVideo = Platform.isTV && tv.fullscreen && tv.mediaActive && !tv.miniGuide
  const format = useLiveFormat(videoHost, fullVideo && controlsVisible ? playing?.key : undefined)
  const audioAvailable = format ? format.tracks.length > 0 : tv.audioOptions.length > 0
  useEffect(() => {
    if (!fullVideo || Platform.OS !== 'android') return
    NativeModules.SiarrCodecs?.playbackKeys?.('live')
    return () => NativeModules.SiarrCodecs?.playbackKeys?.(null)
  }, [fullVideo])

  function hideControls() {
    clearTimeout(controlsTimer.current)
    overlayVisible.current = false
    setControlsVisible(false)
  }

  function showControls() {
    clearTimeout(controlsTimer.current)
    overlayVisible.current = true
    setControlsVisible(true)
    const state = current.current
    if (!modalOpen.current && state.playing && state.fullscreen && state.mediaActive && readyKey.current === state.playing.key && !state.message && !state.retrying) {
      controlsTimer.current = setTimeout(hideControls, 5000)
    }
  }

  const controlsActionsRef = useRef({ show: showControls, hide: hideControls })
  controlsActionsRef.current = { show: showControls, hide: hideControls }
  const mobileFullSwipe = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponderCapture: (_, g) =>
      !Platform.isTV && current.current.fullscreen && !current.current.miniGuide && !modalOpen.current &&
      Math.abs(g.dy) > 18 && Math.abs(g.dy) > Math.abs(g.dx) * 1.35,
    onPanResponderRelease: (_, g) => {
      const state = current.current
      if (!state.fullscreen || state.miniGuide || state.busy) return
      if (g.dy <= -40) {
        state.step(1)
        controlsActionsRef.current.show()
      } else if (g.dy >= 40) {
        state.step(-1)
        controlsActionsRef.current.show()
      }
    },
    onPanResponderTerminationRequest: () => false
  }), [])

  useEffect(() => {
    if (playing && tv.fullscreen) showControls()
    return () => clearTimeout(controlsTimer.current)
  }, [playing?.key, tv.fullscreen, tv.message, tv.retrying, tv.mediaActive])

  function openTracks(kind: 'audio' | 'captions') {
    if (!tv.mediaActive || tv.busy) return
    if (kind === 'captions' ? !tv.captionOptions.length : !audioAvailable && !NativeModules.SiarrCodecs?.liveFormat) return
    clearTimeout(controlsTimer.current)
    overlayVisible.current = true
    setControlsVisible(true)
    setTrackMenu(kind)
  }

  function closeTrackMenu() {
    const target = trackMenu === 'audio' ? audioButton : captionButton
    setTrackMenu(undefined)
    modalOpen.current = false
    showControls()
    requestAnimationFrame(() => target.current?.requestTVFocus())
  }
  function finishEditor() {
    setEditing(undefined)
    requestAnimationFrame(() => (editButton.current ?? settingsButton.current)?.requestTVFocus())
  }
  function closeEditor() {
    if (!savingProvider.current && !current.current.busy) finishEditor()
  }
  useEffect(() => {
    setTrackMenu(undefined)
  }, [playing?.key, tv.fullscreen])
  useEffect(() => {
    setBuffering(!!playing && tv.mediaActive && readyKey.current !== playing.key)
    if (Platform.OS === 'ios' && !NativeLivePlayer && playing && tv.mediaActive) {
      void NativeModules.SiarrCodecs?.configureAudioSession?.().catch(() => {})
    }
  }, [playing?.key, tv.mediaActive])
  useEffect(() => {
    if (!playing || !tv.mediaActive) setBuffering(false)
  }, [playing, tv.mediaActive])
  useEffect(() => {
    if (tv.managed || !tv.visible) { setEditing(undefined); setConfirmDisconnect(false) }
  }, [tv.managed, tv.visible])

  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      const state = current.current
      if (confirmDisconnect) { setConfirmDisconnect(false); return true }
      if (state.grid.actions) state.grid.dismiss()
      else if (state.miniGuide) state.showMiniGuide(false)
      else if (state.settingsOpen) state.setSettingsOpen(false)
      else if (state.playing && state.fullscreen) {
        if (overlayVisible.current) hideControls()
        else state.backToPreview()
      } else if (state.playing) state.guide()
      else if (navigation && state.connected && !navigation.focused.current && !state.busy) {
        navigation.header.current?.requestTVFocus()
      } else state.close()
      return true
    })
    const background = AppState.addEventListener('change', state => {
      if (state !== 'active') {
        if (current.current.playing || current.current.retrying) current.current.suspend()
      } else {
        current.current.resume()
      }
    })
    return () => { back.remove(); background.remove() }
  }, [confirmDisconnect])

  useEffect(() => {
    if ((playing || tv.retrying) && AppState.currentState && AppState.currentState !== 'active') current.current.suspend()
  }, [playing?.key, tv.retrying])

  useTVEventHandler(event => {
    const state = current.current
    if (Platform.isTV && previewFocused && !state.fullscreen && !modalOpen.current && !state.grid.actions && directionPressed(event.eventKeyAction)) {
      if (event.eventType === 'up') { navigation?.header.current?.requestTVFocus(); return }
      if (event.eventType === 'down') { focusGroup(); return }
    }
    // Reveal after release so the opening OK cannot press a newly mounted control.
    if (!state.playing || !state.fullscreen || state.grid.actions || state.miniGuide || modalOpen.current || (event.eventKeyAction !== undefined && event.eventKeyAction !== 1)) return
    if (event.eventType === 'audioTrack' || event.eventType === 'captions') {
      openTracks(event.eventType === 'audioTrack' ? 'audio' : 'captions')
    } else if (event.eventType === 'left' && !overlayVisible.current && state.channels.length) {
      state.showMiniGuide(true)
    } else if (event.eventType === 'channelDown' || (!overlayVisible.current && (event.eventType === 'up' || event.eventType === 'longUp'))) {
      showControls()
      if (!state.busy) state.step(-1)
    } else if (event.eventType === 'channelUp' || (!overlayVisible.current && (event.eventType === 'down' || event.eventType === 'longDown'))) {
      showControls()
      if (!state.busy) state.step(1)
    } else if (event.eventType === 'select' || event.eventType === 'right' ||
      event.eventType === 'info' || event.eventType === 'menu' ||
      (overlayVisible.current && ['left', 'up', 'down', 'longUp', 'longDown'].includes(event.eventType))) showControls()
  })

  const [settingsHeight, setSettingsHeight] = useState(0)
  const entries: { id: string; label: string; icon?: string; channelCount?: number }[] = ordering ? tv.channelGroups : tv.categories
  const moveEntry = ordering ? tv.moveGroup : tv.moveCategory
  const guideSettings = <>
    {ordering ? <>
      <View style={s.settingsRow}>
        <TvButton compact label="Done" preferred onPress={closeGuideSettings} />
        <TvButton compact label="Reset group order" onPress={tv.resetGroups} />
      </View>
      <Text style={s.muted}>Move whole groups without changing the categories inside them.</Text>
    </> : <>
      <View style={s.settingsRow}>
        <TvButton compact={Platform.isTV} label="Done" preferred onPress={closeGuideSettings} />
        <Text style={s.text}>Guide offset · {tv.offset} min</Text>
        <TvButton compact={Platform.isTV} label="−30 min" disabled={tv.offset <= -tv.guideOffsetLimit} onPress={() => tv.adjustOffset(-30)} />
        <TvButton compact={Platform.isTV} label="+30 min" disabled={tv.offset >= tv.guideOffsetLimit} onPress={() => tv.adjustOffset(30)} />
        <TvButton compact={Platform.isTV} label="Reset guide" onPress={tv.resetGuide} />
      </View>
      {(Platform.isTV || Platform.OS === 'ios' || Platform.OS === 'android') && (tv.managed || !!tv.manualFormat) && <View style={s.settingsRow}>
        <Text style={s.text}>Stream format</Text>
        {(tv.managed ? ([undefined, 'AUTO', 'TS', 'HLS', 'FMP4'] as const) : (['AUTO', 'TS', 'HLS', 'FMP4'] as const)).map(choice => {
          const label = choice === undefined ? 'Manager' : choice === 'AUTO' ? 'Auto' : choice === 'TS' ? 'MPEG-TS' : choice === 'FMP4' ? 'fMP4' : 'HLS'
          const selected = tv.managed ? choice === tv.managedFormat : choice === tv.manualFormat
          return <TvButton key={label} compact label={label} selected={selected}
            disabled={tv.busy} onPress={() => {
              if (tv.managed) tv.setManagedFormat(choice)
              else if (choice) tv.setManualFormat(choice)
            }} />
        })}
        <Text accessibilityLiveRegion="polite" style={s.muted}>Next tune · {tv.nextFormat === 'ts' ? 'MPEG-TS' : tv.nextFormat === 'fmp4' ? 'fMP4' : 'HLS'}</Text>
      </View>}
      {!tv.managed && <TvButton buttonRef={editButton} compact label="Edit provider" disabled={tv.busy}
        onPress={() => setEditing(tv.providerDraft())} />}
      <View style={s.settingsRow}>
        {(Platform.OS === 'android' || Platform.OS === 'ios') && <TvButton compact={Platform.isTV} label={tv.loadingGuide ? 'Syncing…' : 'Sync playlist & EPG'}
          disabled={tv.busy || tv.loadingGuide} onPress={tv.refresh} />}
        <TvButton compact={Platform.isTV} label={'Refresh · ' + (tv.refreshHours ? tv.refreshHours + 'h' : 'Manual')} onPress={tv.cycleRefresh} />
        <TvButton compact={Platform.isTV} label={'Names · ' + (tv.showNames ? 'On' : 'Off')} selected={tv.showNames} onPress={tv.toggleNames} />
        <TvButton compact={Platform.isTV} label={'Logos · ' + (tv.showLogos ? 'On' : 'Off')} selected={tv.showLogos} onPress={tv.toggleLogos} />
        <TvButton compact={Platform.isTV} label={'Colours · ' + (tv.showColours ? 'On' : 'Off')} selected={tv.showColours} onPress={tv.toggleColours} />
      </View>
      <View style={s.settingsRow}>
        {Platform.isTV && tv.channelGroups.length > 1 && <TvButton compact label="Reorder groups" buttonRef={groupOrderButton}
          onPress={() => setOrdering(true)} />}
        <TvButton compact={Platform.isTV} label="Show all" onPress={() => tv.showCategories(true)} />
        <TvButton compact={Platform.isTV} label="Hide all" onPress={() => tv.showCategories(false)} />
        <Text style={[s.muted, s.grow]}>Hiding a category also hides its channels in Favourites.</Text>
      </View>
    </>}
    <View style={s.listViewport} onLayout={({ nativeEvent }) => setSettingsHeight(nativeEvent.layout.height)}>
      {settingsHeight > 0 && <FlatList style={{ height: settingsHeight }} key={ordering ? 'groups' : 'categories'}
        data={entries} keyExtractor={item => item.id} removeClippedSubviews={false}
        renderItem={({ item, index }) => <View style={[s.row, s.channel]}>
          <Text style={[s.text, s.grow]} numberOfLines={1}>{item.icon && item.icon + '  '}{item.label}</Text>
          {Platform.isTV && item.channelCount !== undefined && <Text style={s.muted}>
            {item.channelCount} {item.channelCount === 1 ? 'channel' : 'channels'}
          </Text>}
          {!ordering && <TvButton compact={Platform.isTV} label={tv.hidden.has(item.id) ? 'Show' : 'Hide'} onPress={() => tv.toggleCategory(item.id)} />}
          <TvButton compact={Platform.isTV} label="Move up" accessibilityLabel={'Move ' + item.label + ' up'}
            disabled={!index} onPress={() => moveEntry(index, -1)} />
          <TvButton compact={Platform.isTV} label="Move down" accessibilityLabel={'Move ' + item.label + ' down'}
            disabled={index + 1 === entries.length} onPress={() => moveEntry(index, 1)} />
        </View>} />}
    </View>
  </>

  const { width, height } = useWindowDimensions()
  const insets = useSafeInsets()
  const isTouchMobile = !Platform.isTV
  const narrow = isTouchMobile && width < 680
  const mobilePreviewHeight = narrow
    ? Math.min(Math.round(width * 9 / 16), Math.round(height * 0.34))
    : Math.min(Math.round(width * 9 / 16), Math.round(height * 0.30), 230)
  const mobilePreviewTop = narrow ? insets.top : previewTop
  useImmersivePlayback(isTouchMobile && tv.fullscreen && !!playing)
  const mediaLayer = <View ref={videoHost} collapsable={false} style={[s.mediaFrame,
    playing && tv.mediaActive && s.mediaActiveBg,
    tv.fullscreen ? s.mediaFullscreen : isTouchMobile ? [
      s.mobileMediaPreview,
      narrow
        ? { top: mobilePreviewTop, left: 0, right: 0, height: mobilePreviewHeight, borderRadius: 0 }
        : { top: previewTop, left: Math.max(16, insets.left + 12), right: Math.max(16, insets.right + 12), height: mobilePreviewHeight, borderRadius: 12 }
    ] : [
      s.mediaPreview,
      playing && s.mediaPreviewActive,
      { top: previewTop }
    ],
    (!tv.connected || (isTouchMobile && tv.settingsOpen)) && !tv.fullscreen && s.mediaHidden,
    previewFocused && !tv.fullscreen && s.previewFocusedBorder]}>
    {playing && tv.mediaActive && (NativeLivePlayer ? <NativeLivePlayer
      key={playing.key}
      uri={playing.uri}
      resizeMode={tv.aspect.resizeMode}
      bufferDuration={liveBufferSec}
      audioIndex={tv.audioIndex ?? -1}
      captionIndex={tv.captionIndex}
      paused={false}
      style={StyleSheet.absoluteFill}
      onLiveBuffer={({ nativeEvent }) => setBuffering(!!nativeEvent?.isBuffering)}
      onLiveLoad={({ nativeEvent }) => {
        setBuffering(false)
        tv.updateTracks(playing.key, {
          audio: nativeEvent?.audioTracks ?? [],
          captions: nativeEvent?.textTracks ?? []
        })
      }}
      onLiveReady={() => {
        setBuffering(false)
        tv.ready(playing.key)
        if (current.current.playing?.key !== playing.key || !current.current.mediaActive || readyKey.current === playing.key) return
        readyKey.current = playing.key
        showControls()
      }}
      onLiveError={() => { setBuffering(false); tv.failed(playing.key) }}
      onLiveEnd={() => { setBuffering(false); tv.failed(playing.key) }}
    /> : <Video source={source}
      style={StyleSheet.absoluteFill} resizeMode={tv.aspect.resizeMode} controls={false} focusable={false}
      preferredForwardBufferDuration={Platform.OS === 'ios' ? liveBufferSec : undefined}
      controlsStyles={Platform.OS === 'android' ? liveControlsStyles : undefined}
      selectedAudioTrack={tv.audioIndex === undefined ? undefined : { type: SelectedTrackType.INDEX, value: tv.audioIndex }}
      selectedTextTrack={tv.captionIndex < 0 ? { type: SelectedTrackType.DISABLED } : { type: SelectedTrackType.INDEX, value: tv.captionIndex }}
      onBuffer={({ isBuffering }) => setBuffering(isBuffering)}
      onLoad={({ audioTracks, textTracks }) => {
        setBuffering(false)
        tv.updateTracks(playing.key, { audio: audioTracks ?? [], captions: textTracks ?? [] })
      }}
      onProgress={() => { setBuffering(prev => prev ? false : prev) }}
      onAudioTracks={({ audioTracks }) => tv.updateTracks(playing.key, { audio: audioTracks })}
      onTextTracks={({ textTracks }) => tv.updateTracks(playing.key, { captions: textTracks })}
      ignoreSilentSwitch="ignore" playInBackground={false} playWhenInactive={false}
      onReadyForDisplay={() => {
        setBuffering(false)
        tv.ready(playing.key)
        if (current.current.playing?.key !== playing.key || !current.current.mediaActive || readyKey.current === playing.key) return
        readyKey.current = playing.key
        showControls()
      }}
      onError={() => { setBuffering(false); tv.failed(playing.key) }}
      onEnd={() => { setBuffering(false); tv.failed(playing.key) }} />)}
    {playing && tv.mediaActive && buffering && !tv.retrying && !tv.message && <View pointerEvents="none" style={s.bufferingOverlay}>
      <ActivityIndicator color="#f2f2f2" size={tv.fullscreen ? 'large' : 'small'} />
    </View>}
    {!playing && (Platform.isTV ? <Pressable ref={previewButton} style={s.previewPlaceholder} accessibilityRole="button"
      accessibilityLabel={details ? 'Preview ' + details.channel.name : 'Live preview'}
      disabled={tv.busy || !details} onPress={tv.grid.watch}
      onFocus={() => setPreviewFocused(true)} onBlur={() => setPreviewFocused(false)}>
      {previewLogo ? <Image source={{ uri: previewLogo }} style={s.previewLogo} resizeMode="contain" accessible={false}
        onError={() => setFailedPreviewLogo(previewLogo)} />
        : <Text style={[s.text, { textAlign: 'center' }]} numberOfLines={2}>{details?.channel.name ?? 'Live preview'}</Text>}
      <Text style={s.previewIdleChip}>Press OK to preview</Text>
    </Pressable> : <View style={s.mobilePreviewIdle} pointerEvents="none">
      <SiarrLoadingLogo width={128} height={38} color="#f2f2f2" animate={false} />
      <Text style={s.mobilePreviewSub}>Select a channel to preview</Text>
    </View>)}
    {playing && !tv.fullscreen && <Pressable ref={previewButton} style={StyleSheet.absoluteFill}
      accessibilityRole="button" accessibilityLabel={tv.mediaActive ? 'Expand preview: ' + playing.name : 'Retry ' + playing.name}
      focusable disabled={tv.busy} onPress={tv.mediaActive ? tv.expand : tv.retry} onFocus={() => setPreviewFocused(true)}
      onBlur={() => setPreviewFocused(false)}>
      {isTouchMobile ? <View pointerEvents="none" style={s.mobilePreviewOverlay}>
        <Text style={s.mobilePreviewMeta} numberOfLines={1}>
          {playing.name}{playing.programme ? ' · ' + playing.programme.time : ''}
        </Text>
        <Text style={s.mobilePreviewTitle} numberOfLines={1}>
          {tv.mediaActive ? (playing.now || playing.name) : (tv.retrying ? 'Reconnecting…' : 'Channel unavailable · Tap to retry')}
        </Text>
      </View> : <>
        {!tv.mediaActive && <Text style={s.previewHint}>Channel unavailable · Retry below</Text>}
      </>}
    </Pressable>}
    {playing && tv.fullscreen && <>
    <MiniGuide tv={tv} showControls={showControls} />
    {Platform.isTV ? <>
      {!tv.miniGuide && <Pressable style={StyleSheet.absoluteFill} accessible={!controlsVisible} accessibilityRole="button"
        accessibilityLabel="Show live TV controls" focusable={!controlsVisible}
        hasTVPreferredFocus={!controlsVisible} onPress={showControls} />}
      {!tv.miniGuide && controlsVisible && <View style={[s.playerPanel, s.tvPanel]} onTouchStart={showControls}>
        <LiveDetails tv={tv} format={format} />
        <Status tv={tv} compact />
        <LiveControls>
          <TvButton compact label="Mini guide" preferred={!trackMenu}
            disabled={!tv.channels.length} onPress={() => { hideControls(); tv.showMiniGuide(true) }} />
          <TvButton compact label={playing.favorite ? 'Remove favourite' : 'Add favourite'} selected={playing.favorite}
            disabled={tv.busy} onPress={() => tv.toggleFavorite(playing.id)} />
          {audioAvailable && <TvButton compact buttonRef={audioButton}
            label="Audio tracks" disabled={tv.busy || !tv.mediaActive}
            onPress={() => openTracks('audio')} />}
          {!!tv.captionLabel && <TvButton compact buttonRef={captionButton}
            label="Captions" disabled={tv.busy || !tv.mediaActive}
            onPress={() => openTracks('captions')} />}
          <TvButton compact label={'Aspect · ' + tv.aspect.label} onPress={() => { showControls(); tv.cycleAspect() }} />
          {(!!tv.message || !tv.mediaActive) && <TvButton compact label="Retry" disabled={tv.busy || tv.retrying} onPress={tv.retry} />}
        </LiveControls>
      </View>}
    </> : !tv.miniGuide && (() => {
      const portrait = height > width
      const videoH = Math.round(width * 9 / 16)
      const guideTop = portrait
        ? Math.max(insets.top + 12, Math.round((height - videoH) / 2) - 54)
        : Math.max(14, insets.top + 10)
      const guideLeft = Math.max(portrait ? 14 : 20, insets.left + 12)
      const portraitInfoTop = Math.min(height - Math.max(132, insets.bottom + 108), Math.round((height + videoH) / 2) + 16)
      return <View style={StyleSheet.absoluteFill} {...mobileFullSwipe.panHandlers}>
        <Pressable style={StyleSheet.absoluteFill} accessible={!controlsVisible} accessibilityRole="button"
          accessibilityLabel={controlsVisible ? 'Hide live TV controls' : 'Show live TV controls'}
          onPress={() => { if (overlayVisible.current) hideControls(); else showControls() }} />
        {controlsVisible && <>
          <Pressable accessibilityRole="button" accessibilityLabel="Back to guide"
            onPress={tv.backToPreview}
            style={({ pressed }) => [s.liveFloatingBack, { top: guideTop, left: guideLeft }, pressed && { opacity: 0.75 }]}>
            <Text style={s.liveFloatingBackText}>‹ Guide</Text>
          </Pressable>
          <View style={portrait
            ? [s.mobileFullInfoPortrait, { top: portraitInfoTop, left: guideLeft, right: Math.max(14, insets.right + 12) }]
            : [s.mobileFullInfoLandscape, {
                paddingLeft: guideLeft,
                paddingRight: Math.max(20, insets.right + 12),
                paddingBottom: Math.max(18, insets.bottom + 12)
              }]}
            onTouchStart={showControls}>
            <View style={s.mobileFullRow}>
              <View style={s.mobileFullIcons}>
                <Pressable accessibilityRole="button" accessibilityLabel="Mini guide" hitSlop={6}
                  disabled={!tv.channels.length}
                  onPress={() => { hideControls(); tv.showMiniGuide(true) }}
                  style={({ pressed }) => [s.mobileEpgBadge, !tv.channels.length && s.disabled, pressed && { opacity: 0.72 }]}>
                  <Text style={s.mobileEpgBadgeText}>EPG</Text>
                </Pressable>
                <Pressable accessibilityRole="button"
                  accessibilityLabel={playing.favorite ? 'Remove favourite' : 'Add favourite'}
                  hitSlop={6} disabled={tv.busy}
                  onPress={() => { showControls(); tv.toggleFavorite(playing.id) }}
                  style={({ pressed }) => [s.mobileHeartBtn, pressed && { opacity: 0.72 }]}>
                  {playing.favorite
                    ? <SiarrIcon name="heart" size={22} color="#ef4444" />
                    : <Text style={s.mobileHeartOutline}>♡</Text>}
                </Pressable>
              </View>
              <View style={s.mobileFullMetaCol}>
                <Text style={s.mobileFullChannelLine} numberOfLines={1}>
                  {playing.name}{playing.programme ? ' · ' + playing.programme.time : ''}
                </Text>
                <Text style={s.mobileFullNowLine} numberOfLines={1}>
                  Now · {playing.now || 'Programme information unavailable'}
                </Text>
                <Text style={s.mobileFullNextLine} numberOfLines={1}>
                  Next · {playing.next || 'Programme information unavailable'}
                </Text>
              </View>
            </View>
            {(!!tv.message || !tv.mediaActive) && <View style={s.mobileFullErrorRow}>
              <Text style={s.mobileFullChannelLine} numberOfLines={1}>
                {tv.message || (tv.retrying ? 'Reconnecting…' : 'Channel unavailable')}
              </Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Retry" disabled={tv.busy || tv.retrying}
                onPress={tv.retry} style={({ pressed }) => [s.mobileFullRetryBtn, pressed && { opacity: 0.75 }]}>
                <Text style={s.mobileFullRetryText}>Retry</Text>
              </Pressable>
            </View>}
          </View>
        </>}
      </View>
    })()}
    </>}
  </View>

  return <View style={s.root}>
    {mediaLayer}
    {(tv.connected || !tv.fullscreen) && (isTouchMobile && tv.connected && !tv.settingsOpen ? <View
      pointerEvents={tv.fullscreen ? 'none' : 'auto'}
      importantForAccessibility={tv.fullscreen ? 'no-hide-descendants' : 'auto'}
      style={[s.mobilePage, tv.fullscreen && s.epgHiddenBehindFullscreen, {
      paddingTop: narrow ? insets.top : 4,
      paddingLeft: Math.max(0, insets.left),
      paddingRight: Math.max(0, insets.right),
      ...(!narrow ? { paddingBottom: Math.max(8, insets.bottom) } : {})
    }]}>
      <View style={{ height: mobilePreviewHeight }} onLayout={({ nativeEvent }) => {
        if (!tv.fullscreen && !narrow) setPreviewTop(nativeEvent.layout.y)
      }} />
      <MobileChannelGroups tv={tv} />
      {(!!tv.message || tv.retrying || !!tv.storageNotice) && !playing && <View style={{ paddingHorizontal: 12, marginBottom: 4 }}>
        <Status tv={tv} compact />
        {!!tv.storageNotice && <Text accessibilityLiveRegion="polite" style={[s.muted, s.compactText]}>{tv.storageNotice}</Text>}
      </View>}
      <View style={[s.listViewport, { paddingHorizontal: 12 }]}>
        <GuideGrid tv={tv} entryRef={guideEntry} enabled={!tv.fullscreen && !toolsOpen && !tv.settingsOpen && !tv.grid.actions && !confirmDisconnect}
          timelineControl={timelineControl}
          onUp={focusGroup} onDown={() => settingsButton.current?.requestTVFocus()} />
      </View>
    </View> : <View
      pointerEvents={tv.fullscreen ? 'none' : 'auto'}
      importantForAccessibility={tv.fullscreen ? 'no-hide-descendants' : 'auto'}
      style={[s.page, tv.connected && s.compactPage, tv.fullscreen && s.epgHiddenBehindFullscreen, narrow && { paddingHorizontal: 16, paddingTop: insets.top + 8 }, !Platform.isTV && !narrow && {
      paddingLeft: Math.max(20, insets.left + 12),
      paddingRight: Math.max(20, insets.right + 12),
      paddingBottom: Math.max(12, insets.bottom + 8)
    }]}>
    {(!tv.connected || (tv.settingsOpen && !Platform.isTV)) && <View style={[s.header, tv.connected && s.compactHeader]}>
      <View style={s.grow}>
        {!tv.connected && <Text style={s.eyebrow}>SIARR / IPTV</Text>}
        <Text style={tv.connected ? s.compactTitle : s.title} accessibilityRole="header">Live TV</Text>
      </View>
      {Platform.isTV && <TvButton compact={tv.connected} label="Back to library" preferred={tv.busy || !tv.connected} onPress={tv.close} />}
    </View>}
    {(!Platform.isTV || !tv.connected) && <Status tv={tv} compact={tv.connected} />}
    {!!tv.storageNotice && (!Platform.isTV || !tv.connected) && <Text accessibilityLiveRegion="polite" style={s.muted}>{tv.storageNotice}</Text>}
    {tv.connected && Platform.isTV && <View style={s.hero} onLayout={({ nativeEvent }) => { if (!tv.fullscreen && nativeEvent.layout.height > 0) setPreviewTop(nativeEvent.layout.y) }}>
      <Text style={s.heroTitle} numberOfLines={1}>{details?.cell.title ?? playing?.now ?? 'Choose a channel'}</Text>
      <View style={s.heroMetadata}>
        <Text style={s.heroChannel} numberOfLines={1}>{details?.channel.name ?? playing?.name}</Text>
        {!!details && <Text style={s.heroTimePill}>{details.cell.time.replace(/\s*–\s*/g, ' - ')}</Text>}
        {!!details && details.cell.start <= tv.grid.currentTime && tv.grid.currentTime < details.cell.stop && <Text style={s.heroLiveTag}>LIVE</Text>}
        {tv.loadingGuide && !tv.programmeCount && <Text style={s.heroTimePill}>Updating guide…</Text>}
        {!!details?.cell.subtitle && <Text style={s.heroTimePill} numberOfLines={1}>{details.cell.subtitle}</Text>}
      </View>
      <Text style={s.heroDescription} numberOfLines={3}>{details?.cell.description || 'No programme description available.'}</Text>
    </View>}
    {!tv.connected ? tv.busy ? <View style={[s.empty, { flex: 1, alignItems: 'center', justifyContent: 'center' }]}>
      <SiarrLoadingLogo />
      <Text style={s.sectionTitle}>Connecting to live TV</Text>
      {Platform.isTV && <Text style={s.muted}>You can cancel with Back to library.</Text>}
    </View> : tv.managed ? <View style={s.empty}>
      <Text style={s.sectionTitle}>Your server manages live TV</Text>
      <Text style={s.muted}>Refresh to check the connection.</Text>
      <TvButton label="Refresh" onPress={tv.refresh} />
    </View> : <ProviderForm tv={tv} /> : tv.settingsOpen && !Platform.isTV ? guideSettings : <>
      <View style={s.groupsBar}>
        <View style={s.grow}><ChannelGroups tv={tv} selectedButton={groupButton} focused={groupFocused} disabled={tv.fullscreen}
          onUp={Platform.isTV && playing ? () => previewButton.current?.requestTVFocus() : undefined}
          onDown={() => guideEntry.current?.requestTVFocus()} /></View>
        {Platform.isTV && <Pressable ref={settingsButton} accessible accessibilityRole="button"
          accessibilityLabel={tv.search ? 'Guide tools, search active' : 'Guide tools'}
          focusable={!tv.busy && !tv.fullscreen} disabled={tv.busy || tv.fullscreen} onPress={() => setToolsOpen(true)}
          style={({ focused }) => [s.tvToolsBtn, focused && s.groupFocus, tv.busy && s.disabled]}>
          {({ focused }) => <>
            <SiarrIcon name="settings" size={13} color={focused ? '#f2f2f2' : 'rgba(255,255,255,0.68)'} />
            {!!tv.search && <View style={s.tvToolsDot} />}
          </>}
        </Pressable>}
      </View>
      {(!Platform.isTV || !tv.grid.continuous) && <View style={s.timeHeader}>
        <View style={s.timeChannel}>{!Platform.isTV && <Text style={[s.muted, s.compactText]}>{tv.channels.length} channels</Text>}</View>
        <View style={s.timeLabels}>
          {tv.grid.labels.map((label, index) => <Text key={index} style={s.timeLabel}>{label}</Text>)}
        </View>
      </View>}
      <View style={[s.listViewport, Platform.isTV && s.guideBleed]}>
        <GuideGrid tv={tv} entryRef={guideEntry} enabled={!tv.fullscreen && !toolsOpen && !tv.settingsOpen && !tv.grid.actions && !confirmDisconnect}
          timelineControl={timelineControl}
          onUp={focusGroup} onDown={() => settingsButton.current?.requestTVFocus()} />
      </View>
    </>}
    </View>)}
    <Modal transparent visible={Platform.isTV && tv.connected && (toolsOpen || tv.settingsOpen) && !tv.fullscreen}
      onRequestClose={tv.settingsOpen ? closeGuideSettings : closeTools}>
      <View style={s.actionsBackdrop}><View style={[s.actionsDialog, { maxWidth: 640 }, tv.settingsOpen && { height: '90%' }]}>
        <View style={s.row}>
          <Text style={[s.sectionTitle, s.grow]} accessibilityRole="header">{ordering ? 'Channel group order' : tv.settingsOpen ? 'Guide settings' : 'Guide tools'}</Text>
          {tv.settingsOpen && !ordering && <Text style={s.muted}>
            {tv.categories.filter(c => !tv.hidden.has(c.id)).length} of {tv.categories.length} categories shown
          </Text>}
        </View>
        {tv.settingsOpen && !ordering && <Text style={s.muted}>
          Playlist updated {playlistAge(tv.grid.currentTime, tv.playlistTime)} · {tv.channelCount} {tv.channelCount === 1 ? 'channel' : 'channels'} · {tv.loadingGuide
            ? 'Updating guide…' : tv.programmeCount === undefined ? 'Guide unavailable'
              : tv.programmeCount + (tv.programmeCount === 1 ? ' programme' : ' programmes')}
          {formatAccountSummary(tv.accountInfo) ? ' · ' + formatAccountSummary(tv.accountInfo) : ''}
        </Text>}
        {tv.settingsOpen ? guideSettings : <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ gap: 10 }} keyboardShouldPersistTaps="handled">
        <Text style={s.muted}>{tv.grid.date} · {tv.channels.length} channels</Text>
        <TextInput ref={searchInput} accessibilityLabel="Search channels" placeholder="Search channels" placeholderTextColor="#c1c1c7"
          value={tv.search} onChangeText={tv.setSearch} autoCorrect={false} autoCapitalize="none"
          editable={!tv.busy} style={[s.input, searchFocused && s.selected]} returnKeyType="search"
          onFocus={() => setSearchFocused(true)} onBlur={() => setSearchFocused(false)}
          onSubmitEditing={() => { closeTools(); requestAnimationFrame(() => guideEntry.current?.requestTVFocus()) }} />
        <View style={[s.row, { flexWrap: 'wrap' }]}>
          {!!tv.search && <TvButton compact label="Clear search" disabled={tv.busy} onPress={() => tv.setSearch('')} />}
          <TvButton compact label="‹ 3h" accessibilityLabel="Jump back 3 hours" disabled={tv.busy || (!tv.grid.continuous && !tv.grid.canPrevious)}
            onPress={() => { if (tv.grid.continuous) { closeTools(); timelineControl.current?.shiftHours(-3) } else tv.grid.shift(-1) }} />
          <TvButton compact label="Now" accessibilityLabel="Return guide to now" disabled={tv.busy}
            onPress={() => { if (tv.grid.continuous) { closeTools(); timelineControl.current?.jumpNow() } else tv.grid.now() }} />
          <TvButton compact label="3h ›" accessibilityLabel="Jump ahead 3 hours" disabled={tv.busy || (!tv.grid.continuous && !tv.grid.canNext)}
            onPress={() => { if (tv.grid.continuous) { closeTools(); timelineControl.current?.shiftHours(3) } else tv.grid.shift(1) }} />
        </View>
        <Status tv={tv} compact />
        {!!tv.storageNotice && <Text accessibilityLiveRegion="polite" style={s.muted}>{tv.storageNotice}</Text>}
        <View style={[s.row, { flexWrap: 'wrap' }]}>
          <TvButton compact label="Guide settings" disabled={tv.busy} onPress={() => { openedSettingsFromTools.current = true; setToolsOpen(false); tv.setSettingsOpen(true) }} />
          <TvButton compact label={tv.loadingGuide ? 'Updating guide…' : 'Refresh'} disabled={tv.busy || tv.loadingGuide} onPress={tv.refresh} />
          {playing && <>
            <TvButton compact label="Full screen" disabled={tv.busy} onPress={() => { setToolsOpen(false); tv.expand() }} />
            <TvButton compact label="Stop preview" onPress={tv.guide} />
            {(!!tv.message || !tv.mediaActive) && <TvButton compact label="Retry preview" disabled={tv.busy || tv.retrying} onPress={tv.retry} />}
          </>}
          {!tv.managed && <TvButton compact label={tv.savedLogin ? 'Disconnect and forget' : 'Disconnect'} disabled={tv.busy}
            onPress={() => { setToolsOpen(false); setConfirmDisconnect(true) }} />}
          <TvButton compact label="Done" preferred onPress={closeTools} />
        </View>
        </ScrollView>}
      </View></View>
    </Modal>
    <Modal transparent visible={confirmDisconnect && !tv.managed} onRequestClose={() => setConfirmDisconnect(false)}>
      <View style={s.actionsBackdrop}><View style={[s.actionsDialog, { maxWidth: 460 }]}>
        <Text style={s.sectionTitle} accessibilityRole="header">Disconnect IPTV provider?</Text>
        <Text style={s.muted}>{tv.savedLogin ? 'This will disconnect Live TV and forget the saved provider credentials on this device.' : 'This will disconnect your current Live TV session.'}</Text>
        <View style={s.row}>
          <TvButton label="Cancel" preferred onPress={() => setConfirmDisconnect(false)} />
          <TvButton label={tv.savedLogin ? 'Disconnect and forget' : 'Disconnect'} onPress={() => { setConfirmDisconnect(false); tv.disconnect() }} />
        </View>
      </View></View>
    </Modal>
    <Modal transparent visible={tv.grid.actions && !!details} onRequestClose={tv.grid.dismiss}>
      <View style={s.actionsBackdrop}>
        {details && <View style={s.actionsDialog}>
          <Text style={s.sectionTitle} accessibilityRole="header">{details.cell.title}</Text>
          <Text style={s.muted}>{details.channel.name} · {details.cell.time}</Text>
          <ScrollView style={{ maxHeight: 160 }} focusable>
            <Text style={s.text}>{details.cell.description || 'Programme information unavailable.'}</Text>
          </ScrollView>
          {details.cell.future && <Text style={s.muted}>This programme is later. Watch live now tunes the channel currently on air.</Text>}
          <View style={[s.row, { flexWrap: 'wrap' }]}>
            <TvButton label="Watch live now" preferred disabled={tv.busy} onPress={tv.grid.watch} />
            <TvButton label="Watch fullscreen" disabled={tv.busy} onPress={tv.grid.watchFull} />
            <TvButton label={details.channel.favorite ? 'Remove favourite' : 'Add favourite'} disabled={tv.busy}
              onPress={() => { tv.toggleFavorite(details.channel.id); tv.grid.dismiss() }} />
            <TvButton label="Refresh" disabled={tv.busy} onPress={() => { tv.refresh(); tv.grid.dismiss() }} />
            <TvButton label="Cancel" onPress={tv.grid.dismiss} />
          </View>
        </View>}
      </View>
    </Modal>
    <Modal transparent visible={!!trackMenu && tv.fullscreen && !!playing} onRequestClose={closeTrackMenu}>
      {trackMenu && <TrackPicker tv={tv} host={videoHost} format={format} kind={trackMenu} close={closeTrackMenu} />}
    </Modal>
    <Modal transparent visible={!!editing && !tv.managed} onRequestClose={closeEditor}>
      <View style={s.actionsBackdrop}><View style={s.actionsDialog}>
        {editing && <ProviderForm tv={tv} initial={editing} onCancel={closeEditor} onSaved={finishEditor}
          onSaving={value => { savingProvider.current = value }} />}
      </View></View>
    </Modal>
  </View>
}

const s = StyleSheet.create({

  root: { flex: 1, backgroundColor: Platform.isTV ? 'transparent' : '#050506' },
  compactPage: { paddingHorizontal: Platform.isTV ? 24 : 20, paddingTop: Platform.isTV ? 0 : 12, paddingBottom: Platform.isTV ? 0 : 12, gap: Platform.isTV ? 8 : 6 },
  compactHeader: { height: 34 },
  compactTitle: { color: 'white', fontSize: 21, fontWeight: '700' },
  compactRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  buttonCompact: { paddingHorizontal: 12, paddingVertical: 5, minHeight: 32, borderRadius: 18 },
  compactButtonText: { fontSize: 12 },
  statusCompact: { padding: 6, gap: 8 },
  compactText: { fontSize: 14 },
  hero: { height: 112, paddingLeft: Platform.isTV ? 219 : 215, justifyContent: Platform.isTV ? 'flex-start' : 'center', gap: Platform.isTV ? 6 : 3 },
  heroMetadata: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  heroChannel: { color: 'rgba(255,255,255,0.5)', fontSize: 11, lineHeight: 14, fontWeight: '700', flexShrink: 1 },
  heroTitle: { color: 'white', fontSize: Platform.isTV ? 24 : 22, lineHeight: Platform.isTV ? 28 : undefined, fontWeight: Platform.isTV ? '700' : '600', letterSpacing: Platform.isTV ? -0.125 : 0 },
  heroTimePill: { color: '#f2f2f2', backgroundColor: 'rgba(255,255,255,0.06)', fontSize: 11, lineHeight: 14, paddingHorizontal: 5, paddingVertical: 2, borderRadius: 2.5, overflow: 'hidden' },
  heroLiveTag: { color: '#08080a', backgroundColor: '#ffffff', paddingHorizontal: 5, paddingVertical: 1.5, borderRadius: 2.5, fontSize: 10, lineHeight: 13, fontWeight: '700', overflow: 'hidden' },
  heroDescription: { color: Platform.isTV ? '#f2f2f2' : '#c1c1c7', maxWidth: 423, fontSize: Platform.isTV ? 11 : 12, lineHeight: Platform.isTV ? 14 : 16 },
  heroActions: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 3 },
  mediaFrame: { position: 'absolute', backgroundColor: 'transparent', overflow: 'hidden', zIndex: 2 },
  mediaActiveBg: { backgroundColor: 'black' },
  mediaPreview: { top: 0, left: Platform.isTV ? 24 : 20, width: 199, height: 112, borderWidth: 1, borderColor: 'rgba(255,255,255,0.25)', borderRadius: 8 },
  mediaPreviewActive: { borderRadius: 4, borderColor: 'rgba(255,255,255,0.45)' },
  previewFocusedBorder: { borderWidth: 1.5, borderColor: '#ffffff' },
  epgHiddenBehindFullscreen: { opacity: 0 },
  bufferingOverlay: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.22)' },
  mediaFullscreen: { top: 0, right: 0, bottom: 0, left: 0 },
  mediaHidden: { display: 'none' },
  previewPlaceholder: { flex: 1, padding: 12, alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: 'rgba(0,0,0,0.35)' },
  previewLogo: { width: 92, height: 50 },
  previewIdleChip: { position: 'absolute', bottom: 6, left: 6, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4, color: 'rgba(255,255,255,0.8)', fontSize: 10, backgroundColor: 'rgba(0,0,0,0.55)' },
  previewHint: { position: 'absolute', bottom: 0, left: 0, right: 0, padding: 4, color: 'white', fontSize: Platform.isTV ? 10 : 12, textAlign: 'center', backgroundColor: 'rgba(10,10,12,0.8)' },
  guideTools: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36 },
  searchCompact: { minHeight: 36, paddingHorizontal: 10, paddingVertical: 4, fontSize: 14, flex: 1 },
  groupsBar: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  tvToolsBtn: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.1)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' },
  tvToolsDot: { position: 'absolute', top: 4, right: 4, width: 5, height: 5, borderRadius: 2.5, backgroundColor: '#ffffff' },
  settingsRow: { flexDirection: 'row', alignItems: 'center', gap: Platform.isTV ? 6 : 12, flexWrap: Platform.isTV ? 'wrap' : 'nowrap' },
  groupScroll: { flexGrow: 0, height: Platform.isTV ? 30 : 48 },
  groupStrip: { alignItems: 'center', gap: 8, paddingHorizontal: 0 },
  groupCapsule: { flexDirection: 'row', alignItems: 'center', paddingLeft: 8, paddingRight: 2, paddingVertical: 2, gap: 2, borderRadius: 24,
    backgroundColor: 'rgba(255,255,255,0.1)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' },
  groupCapsuleSingle: { flexDirection: 'row', alignItems: 'center', padding: 2, borderRadius: 24,
    backgroundColor: 'rgba(255,255,255,0.1)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' },
  groupIconWrap: { marginRight: 4, alignItems: 'center', justifyContent: 'center' },
  groupChoice: { justifyContent: 'center', borderRadius: 22, height: Platform.isTV ? 24 : 42, paddingHorizontal: Platform.isTV ? 8 : 9,
    borderWidth: 1, borderColor: 'transparent' },
  groupChoiceSingle: { paddingLeft: 6, paddingRight: 10 },
  groupChoiceInner: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  groupSelected: { backgroundColor: 'transparent' },
  groupFocus: { borderColor: '#f2f2f2' },
  groupText: { color: '#f2f2f2', fontWeight: '700', fontSize: Platform.isTV ? 11 : 15, lineHeight: Platform.isTV ? 14 : undefined },
  groupDim: { opacity: .4 },
  guideBleed: { marginHorizontal: -24, paddingLeft: 12 },
  tvRulerRow: { flexDirection: 'row', height: 22, marginBottom: 2, alignItems: 'flex-end' },
  tvRulerLabel: { color: 'rgba(255,255,255,0.65)', fontSize: 10, lineHeight: 12, fontWeight: '500' },
  tvRulerTick: { marginLeft: 10, marginTop: 2, width: 1, height: 4, backgroundColor: 'rgba(255,255,255,0.35)' },
  playheadTriangle: { position: 'absolute', bottom: 0, width: 0, height: 0,
    borderLeftWidth: 4, borderRightWidth: 4, borderTopWidth: 5,
    borderLeftColor: 'transparent', borderRightColor: 'transparent', borderTopColor: '#f5f5f7' },
  tvGuideChannel: { marginRight: 8, height: '100%', justifyContent: 'center', position: 'relative' },
  tvChannelNamed: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 4, flex: 1 },
  tvChannelIconOnly: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4, flex: 1 },
  tvGuideLogoNamed: { width: 36, height: 26 },
  tvGuideLogoOnly: { width: 58, height: 28 },
  tvChannelName: { color: 'rgba(255,255,255,0.9)', fontSize: 11, lineHeight: 14, fontWeight: '600' },
  previewDot: { position: 'absolute', top: 2, right: 2, width: 6, height: 6, borderRadius: 3, backgroundColor: '#ffffff' },
  channelFavIcon: { position: 'absolute', bottom: 2, right: 2 },
  timeHeader: { flexDirection: 'row', height: Platform.isTV ? 18 : 22, alignItems: 'center', marginHorizontal: Platform.isTV ? -20 : 0 },
  timeChannel: { width: Platform.isTV ? 88 : 176, paddingRight: 6 },
  timeLabels: { flex: 1, flexDirection: 'row' },
  timeLabel: { flex: 1, color: '#c1c1c7', fontSize: 11, paddingLeft: 5 },
  guideRow: { height: GUIDE_ROW_HEIGHT, paddingBottom: 4, flexDirection: 'row' },
  guideChannel: { width: Platform.isTV ? 88 : 176, paddingRight: 6, flexDirection: 'row', gap: 4 },
  guideChannelName: { flex: 1, minWidth: 0, flexDirection: Platform.isTV ? 'column' : 'row', alignItems: 'center', justifyContent: 'center',
    gap: Platform.isTV ? 0 : 5, paddingHorizontal: 5, backgroundColor: Platform.isTV ? 'transparent' : '#202024',
    borderWidth: Platform.isTV ? 1 : 2, borderColor: Platform.isTV ? 'transparent' : '#ffffff20', borderRadius: 6 },
  guideLogo: { width: Platform.isTV ? 48 : 28, height: 28 },
  guideName: { color: 'white', fontSize: Platform.isTV ? 9 : 13, lineHeight: Platform.isTV ? 11 : undefined, fontWeight: '600' },
  programmeRow: { flex: 1, minWidth: 0, flexDirection: 'row' },
  programmeCell: { flex: 1, minWidth: 0, justifyContent: 'center', paddingHorizontal: Platform.isTV ? 8 : 6, backgroundColor: '#202024',
    borderWidth: Platform.isTV ? 1.5 : 2, borderColor: Platform.isTV ? 'transparent' : '#ffffff20', borderRadius: Platform.isTV ? 5 : 6, overflow: 'hidden', position: 'relative' },
  tvCellElapsed: { position: 'absolute', top: 0, bottom: 0, left: 0 },
  focusedCell: { borderColor: '#ffffff', ...(Platform.isTV ? {} : { backgroundColor: 'rgba(255,255,255,0.18)' }) },
  programmeTitle: { color: 'white', fontSize: Platform.isTV ? 11 : 13, lineHeight: Platform.isTV ? 14 : 16, fontWeight: Platform.isTV ? '500' : '400' },
  tvMissingTitle: { color: 'rgba(255,255,255,0.45)', fontWeight: '400' },
  futureCell: { backgroundColor: '#19191c' },
  missingCell: { backgroundColor: '#111114', borderStyle: 'dashed' },
  actionsBackdrop: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: 'rgba(0,0,0,0.8)', padding: 20 },
  actionsDialog: { width: '85%', maxWidth: 720, maxHeight: '95%', padding: 20, gap: 10, backgroundColor: '#050506', borderColor: '#ffffff20', borderWidth: 2, borderRadius: 12 },

  page: { flex: 1, backgroundColor: Platform.isTV ? 'transparent' : '#050506', paddingHorizontal: 30, paddingVertical: 19, gap: 12 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  grow: { flex: 1, minWidth: 0 },
  eyebrow: { color: 'rgba(255,255,255,0.72)', fontSize: 14, letterSpacing: 3, fontWeight: '700' },
  title: { color: 'white', fontSize: 38, fontWeight: '700' },
  sectionTitle: { color: 'white', fontSize: 22, fontWeight: '600' },
  text: { color: 'white', fontSize: 18 },
  muted: { color: '#c1c1c7', fontSize: 16 },
  hint: { color: '#c1c1c7', fontSize: 14 },
  button: { flexShrink: 1, minWidth: 0, backgroundColor: '#202024', paddingHorizontal: 18, paddingVertical: 12, borderRadius: 10, borderWidth: 2, borderColor: '#ffffff20', justifyContent: 'center' },
  buttonText: { color: 'white', fontSize: 18, fontWeight: '600' },
  selected: { borderColor: '#ffffff' },
  focus: { backgroundColor: '#ffffff', borderColor: '#ffffff' },
  focusText: { color: '#050506' },
  disabled: { opacity: 0.45 },
  input: { minHeight: 52, color: 'white', backgroundColor: '#202024', paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10, borderWidth: 2, borderColor: '#ffffff20', fontSize: 18 },
  field: { gap: 6 },
  form: { gap: 14, maxWidth: 900, paddingBottom: 24 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, backgroundColor: '#202024', borderRadius: 10 },
  empty: { padding: 24, gap: 14, alignItems: 'flex-start' },
  listViewport: { flex: 1, minHeight: 0 },
  channel: { height: 68, marginBottom: 6, flexDirection: 'row', gap: 12 },
  channelTune: { height: miniRowHeight - 6, marginBottom: 6, minWidth: 0, backgroundColor: '#202024', borderRadius: 10, borderWidth: 2, borderColor: '#ffffff20', paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center', gap: 14 },
  logo: { width: 56, height: 42 },
  drawer: { width: drawerWidth, maxWidth: '100%', flex: 1, backgroundColor: 'rgba(14,16,21,0.94)', paddingHorizontal: 14, paddingVertical: 18, gap: 10 },
  miniHeading: { color: 'white', fontSize: 16, fontWeight: '700' },
  miniChannel: { height: miniRowHeight - 4, marginBottom: 4, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 10,
    borderRadius: 6, borderWidth: 1, borderColor: 'transparent', backgroundColor: '#ffffff0d' },
  miniPlaying: { backgroundColor: '#ffffff24', borderColor: '#ffffff' },
  miniFocus: { backgroundColor: 'white', borderColor: 'white' },
  miniLogo: { width: 40, height: 24 },
  miniName: { color: 'white', fontSize: 12, fontWeight: '600' },
  miniProgramme: { color: '#ffffffcf', fontSize: 10 },
  channelText: { color: 'white', fontSize: 20, fontWeight: '600' },
  tvPanel: { paddingHorizontal: 32, paddingBottom: 22, paddingTop: 40, backgroundColor: 'transparent',
    experimental_backgroundImage: 'linear-gradient(to bottom, rgba(0,0,0,0) 0%, rgba(0,0,0,.78) 50%, rgba(0,0,0,.94) 100%)' },
  broadcast: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  stationLogo: { width: 76, height: 42 },
  broadcastLine: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  stationName: { color: '#ffffffbf', fontSize: 12, fontWeight: '600', flexShrink: 1 },
  liveTag: { color: '#08080a', backgroundColor: '#ffffff', paddingHorizontal: 5, paddingVertical: 1, borderRadius: 3, fontSize: 10, fontWeight: '700' },
  formatTag: { color: 'white', backgroundColor: '#ffffff24', fontSize: 11, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 },
  broadcastTitle: { color: 'white', fontWeight: '700', fontSize: 22, lineHeight: 26, marginVertical: 4 },
  schedule: { color: '#ffffffbf', fontSize: 11 },
  progressTrack: { height: 4, flex: 1, overflow: 'hidden', backgroundColor: '#ffffff33', borderRadius: 2 },
  progressFill: { height: 4, backgroundColor: '#ffffff' },
  upNext: { color: '#ffffffb0', fontSize: 11, maxWidth: '45%' },

  miniGuide: { width: '48%', minWidth: 330, maxWidth: '100%', flex: 1, backgroundColor: 'rgba(10,10,12,0.96)', padding: 20, gap: 12 },
  liveFloatingBack: { position: 'absolute', zIndex: 10, height: 36, paddingHorizontal: 14, borderRadius: 18,
    backgroundColor: 'rgba(12,12,15,0.75)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.2)', justifyContent: 'center' },
  liveFloatingBackText: { color: '#f8f8fa', fontSize: 15, fontWeight: '600' },
  playerPanel: { position: 'absolute', bottom: 0, left: 0, right: 0, padding: 28, gap: 10, backgroundColor: 'rgba(10,10,12,0.94)' },
  playerTitle: { color: 'white', fontSize: 30, fontWeight: '700' },

  // Mobile Live TV redesign (always-visible 16:9 preview, clean group bar, clean continuous EPG)
  mobilePage: { flex: 1, backgroundColor: '#050506' },
  mobileMediaPreview: { backgroundColor: '#0c0c0f', overflow: 'hidden' },
  mobilePreviewIdle: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, backgroundColor: '#0c0c0f', paddingHorizontal: 20 },
  mobilePreviewSub: { color: 'rgba(255,255,255,0.68)', fontSize: 13.5, fontWeight: '500', textAlign: 'center' },
  mobilePreviewOverlay: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: 14, paddingTop: 34, paddingBottom: 12,
    gap: 2, backgroundColor: 'transparent',
    experimental_backgroundImage: 'linear-gradient(180deg, rgba(0,0,0,0) 0%, rgba(0,0,0,0.48) 46%, rgba(0,0,0,0.88) 100%)' },
  mobilePreviewMeta: { color: 'rgba(255,255,255,0.88)', fontSize: 12.5, lineHeight: 16, fontWeight: '500' },
  mobilePreviewTitle: { color: '#ffffff', fontSize: 19, lineHeight: 24, fontWeight: '700' },

  mobileGroupsRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingTop: 14, paddingBottom: 10, gap: 16 },
  mobileGroupPill: { flexDirection: 'row', alignItems: 'center', gap: 7, height: 36, paddingHorizontal: 14, borderRadius: 18,
    backgroundColor: '#18181d', borderWidth: 1, borderColor: 'rgba(255,255,255,0.16)', flexShrink: 0 },
  mobileGroupPillLabel: { color: '#f5f5f7', fontSize: 14, fontWeight: '700', maxWidth: 110 },
  mobileSubTabs: { flexDirection: 'row', alignItems: 'center', gap: 22, paddingRight: 12 },
  mobileSubTab: { paddingVertical: 6 },
  mobileSubTabText: { color: '#7a7a85', fontSize: 16, lineHeight: 20, fontWeight: '600' },
  mobileSubTabActive: { color: '#f8f8fa', fontWeight: '700' },
  mobileGroupShade: { flex: 1, backgroundColor: 'rgba(0,0,0,0.78)', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  mobileGroupSheet: { backgroundColor: '#19191d', borderRadius: 18, padding: 18, gap: 12, maxHeight: '78%' },
  mobileGroupSheetTitle: { color: '#f8f8fa', fontSize: 20, fontWeight: '700' },
  mobileGroupOption: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 14, paddingVertical: 11,
    borderRadius: 12, backgroundColor: '#ffffff0c', gap: 10 },
  mobileGroupOptionSelected: { backgroundColor: '#ffffff20' },
  mobileGroupOptionLeft: { flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1, minWidth: 0 },
  mobileGroupOptionText: { color: '#d8d8e0', fontSize: 15, fontWeight: '600', flexShrink: 1 },
  mobileGroupOptionTextSelected: { color: '#ffffff', fontWeight: '700' },
  mobileGroupCancel: { height: 42, borderRadius: 21, backgroundColor: '#ffffff16', alignItems: 'center', justifyContent: 'center', marginTop: 2 },
  mobileGroupCancelText: { color: '#f8f8fa', fontSize: 15, fontWeight: '700' },

  mobileRulerRow: { flexDirection: 'row', alignItems: 'center', height: 34, marginBottom: 4 },
  mobileDayWrap: { justifyContent: 'center', paddingLeft: 2, paddingRight: 8 },
  mobileDayText: { color: '#f8f8fa', fontSize: 20, lineHeight: 24, fontWeight: '700' },
  mobileRulerViewport: { height: 32, overflow: 'hidden', position: 'relative', justifyContent: 'center' },
  mobileRulerLabel: { color: '#8e8e98', fontSize: 15, lineHeight: 20, fontWeight: '500', fontVariant: ['tabular-nums'] },
  mobilePlayheadTriangle: { position: 'absolute', top: 13, width: 0, height: 0,
    borderLeftWidth: 4.5, borderRightWidth: 4.5, borderTopWidth: 6,
    borderLeftColor: 'transparent', borderRightColor: 'transparent', borderTopColor: '#f5f5f7' },

  mobileGuideRow: { height: MOBILE_ROW_HEIGHT, paddingBottom: 6, flexDirection: 'row', alignItems: 'center' },
  mobileChannelMask: { width: MOBILE_CHANNEL_W, height: MOBILE_CARD_HEIGHT, zIndex: 2, backgroundColor: '#050506', borderRadius: 12 },
  mobileChannelTile: { width: MOBILE_CHANNEL_W, height: MOBILE_CARD_HEIGHT, borderRadius: 12, overflow: 'hidden',
    paddingHorizontal: 10, paddingVertical: 8,
    alignItems: 'center', justifyContent: 'center', position: 'relative' },
  mobileChannelActive: { borderWidth: 1.5, borderColor: 'rgba(255,255,255,0.85)' },
  mobileChannelLogo: { width: '100%', height: '100%' },
  mobileChannelFallback: { color: '#f5f5f7', fontSize: 12, lineHeight: 15, fontWeight: '700', textAlign: 'center', paddingHorizontal: 6 },
  mobileFavBadge: { position: 'absolute', top: 5, right: 5, width: 18, height: 18, borderRadius: 9,
    backgroundColor: 'rgba(0,0,0,0.48)', alignItems: 'center', justifyContent: 'center' },

  mobileProgrammeTrack: { flex: 1, height: MOBILE_CARD_HEIGHT, marginLeft: -MOBILE_OVERLAP, overflow: 'hidden', zIndex: 1 },
  mobileCell: { flex: 1, height: MOBILE_CARD_HEIGHT, borderRadius: 12, overflow: 'hidden', justifyContent: 'center', position: 'relative' },
  mobileCellProgress: { position: 'absolute', top: 0, bottom: 0, left: 0 },
  mobileCellContent: { paddingLeft: 12, paddingRight: 10, gap: 2 },
  mobileCellMetaRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  mobileCellChannel: { color: 'rgba(255,255,255,0.72)', fontSize: 12, lineHeight: 15, fontWeight: '500', flexShrink: 1 },
  mobileCellTime: { color: 'rgba(255,255,255,0.52)', fontSize: 12, lineHeight: 15, fontWeight: '500', fontVariant: ['tabular-nums'], flexShrink: 0 },
  mobileCellTitle: { color: '#f5f5f7', fontSize: 15.5, lineHeight: 20, fontWeight: '500' },
  mobileMissingTitle: { color: 'rgba(255,255,255,0.42)', fontSize: 14 },

  mobileFullInfoPortrait: { position: 'absolute', gap: 8 },
  mobileFullInfoLandscape: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingTop: 40, gap: 8,
    backgroundColor: 'transparent',
    experimental_backgroundImage: 'linear-gradient(180deg, rgba(0,0,0,0) 0%, rgba(0,0,0,0.52) 48%, rgba(0,0,0,0.88) 100%)' },
  mobileFullRow: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  mobileFullIcons: { alignItems: 'center', justifyContent: 'center', gap: 10 },
  mobileEpgBadge: { width: 28, height: 24, borderRadius: 5, backgroundColor: '#c4c4cc',
    alignItems: 'center', justifyContent: 'center' },
  mobileEpgBadgeText: { color: '#0c0c0f', fontSize: 10, lineHeight: 12, fontWeight: '800', letterSpacing: -0.3 },
  mobileHeartBtn: { width: 28, height: 26, alignItems: 'center', justifyContent: 'center' },
  mobileHeartOutline: { color: '#d0d0d8', fontSize: 25, lineHeight: 27, fontWeight: '400', textAlign: 'center' },
  mobileFullMetaCol: { flex: 1, minWidth: 0, gap: 4 },
  mobileFullChannelLine: { color: 'rgba(255,255,255,0.68)', fontSize: 13, lineHeight: 17, fontWeight: '500',
    textShadowColor: 'rgba(0,0,0,0.7)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 3 },
  mobileFullNowLine: { color: '#f5f5f7', fontSize: 14.5, lineHeight: 19, fontWeight: '600',
    textShadowColor: 'rgba(0,0,0,0.75)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 3 },
  mobileFullNextLine: { color: 'rgba(255,255,255,0.62)', fontSize: 13, lineHeight: 17, fontWeight: '500',
    textShadowColor: 'rgba(0,0,0,0.7)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 3 },
  mobileFullErrorRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 2 },
  mobileFullRetryBtn: { paddingHorizontal: 12, paddingVertical: 5, borderRadius: 14, backgroundColor: '#ffffff24' },
  mobileFullRetryText: { color: '#f8f8fa', fontSize: 12.5, fontWeight: '700' }
})
