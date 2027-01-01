import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Animated, BackHandler, Easing, findNodeHandle, FlatList, Image, Keyboard, Modal, Platform, Pressable, RefreshControl, ScrollView,
  StyleSheet, Text, TextInput, TVFocusGuideView, useTVEventHandler, useWindowDimensions, View } from 'react-native'
import { defaultFilters, type DiscoverFilters } from '@siarr/playback/src/discoverFilters'
import type { DiscoverState } from '@siarr/playback/src/useDiscover'
import type { PickItem } from '@siarr/playback/src/seerr'
import { mergeSearch, type Card, type Shelf } from '@siarr/playback/src/library'
import { Action, AvailabilityBadge, Strip, TrailerAction, VoiceSearch, DetailBackdrop, DetailLogo, SceneColours, PinnedRows, type ShelfMemory, PosterEdge, PosterProfile, TvNavigation, directionPressed, interfaceSettings, posterGap, touchColumns, usePosterGridBack } from './Library'
import { SiarrArtImage, SiarrIcon, SiarrLoadingLogo } from './Icons'
import { useSafeInsets } from './useSafeInsets'

const gap = Platform.isTV ? posterGap : 8

function sceneCardFor(item?: PickItem): Card | undefined {
  if (!item) return undefined
  return {
    id: item.key, type: item.kind === 'tv' ? 'Series' : 'Movie', title: item.title, name: item.title,
    backdrop: item.backdrop, poster: item.poster, overview: item.overview, metadata: '',
    genres: item.genres, directors: [], cast: [], studios: [], favorite: false, played: false,
    playable: false, resume: 0, duration: 0, versionCount: 0
  }
}

type ShelfItem = Pick<PickItem, 'key' | 'title' | 'poster' | 'year'> & { status?: string; role?: string; initials?: string }

function Poster({ item, index = 0, width, preferred, open, openItem, focus, focusItem, disabled = false, entryRef, blur, blurIndex, scrollSnapAlign, nextFocusDown, trapLeft = false, trapRight = false }: {
  item: ShelfItem; index?: number; width: number; preferred: boolean
  open?: () => void; openItem?: (item: ShelfItem) => void
  focus?: () => void; focusItem?: (item: ShelfItem, index: number) => void
  disabled?: boolean; entryRef?: (node: View | null) => void
  blur?: () => void; blurIndex?: (index: number) => void
  scrollSnapAlign?: 'start' | 'center' | 'end'; nextFocusDown?: number
  trapLeft?: boolean; trapRight?: boolean
}) {
  const { radius } = React.useContext(PosterProfile)
  const [failed, setFailed] = useState<string>()
  const [focused, setFocused] = useState(false)
  const [selfTag, setSelfTag] = useState<number>()
  const scale = useRef(new Animated.Value(1)).current
  useEffect(() => {
    if (!Platform.isTV) return
    const animation = Animated.timing(scale, { toValue: focused ? 1.05 : 1, duration: 150, easing: Easing.out(Easing.cubic), useNativeDriver: true })
    animation.start()
    return () => animation.stop()
  }, [focused, scale])
  const ref = useRef<View>(null)
  const attach = useCallback((node: View | null) => {
    ref.current = node
    entryRef?.(node)
    if (Platform.isTV && (trapLeft || trapRight)) {
      const tag = node ? findNodeHandle(node) ?? undefined : undefined
      setSelfTag(prev => prev === tag ? prev : tag)
    }
  }, [entryRef, trapLeft, trapRight])
  return <Pressable ref={(entryRef || trapLeft || trapRight) ? attach : ref}
    accessibilityRole="button" accessibilityLabel={[item.title, item.role, item.status].filter(Boolean).join(' · ')}
    disabled={disabled} focusable={!disabled} accessibilityState={{ disabled }}
    scrollSnapAlign={scrollSnapAlign} nextFocusDown={nextFocusDown}
    nextFocusLeft={Platform.isTV && trapLeft ? selfTag : undefined}
    nextFocusRight={Platform.isTV && trapRight ? selfTag : undefined}
    onLayout={() => { if (Platform.isTV && preferred && !disabled) ref.current?.requestTVFocus() }} hasTVPreferredFocus={preferred && !disabled}
    onPress={() => { if (openItem) openItem(item); else open?.() }}
    onFocus={() => { setFocused(true); if (focusItem) focusItem(item, index); else focus?.() }}
    onBlur={() => { setFocused(false); if (blurIndex) blurIndex(index); else blur?.() }}
    style={{ width, height: Math.round(width * 1.5) }}>
    <Animated.View style={[s.poster, { flex: 1, transform: Platform.isTV ? [{ scale }] : [] },
      Platform.isTV ? { borderRadius: radius, borderWidth: 0 } : focused && s.focus]}>
      {item.poster && failed !== item.poster ? <SiarrArtImage style={StyleSheet.absoluteFill} uri={item.poster}
        onError={() => setFailed(item.poster)} /> : <Text style={item.initials ? s.initials : s.fallback} numberOfLines={4}>{item.initials || item.title}</Text>}
      {Platform.isTV ? <AvailabilityBadge status={item.status} />
        : !!item.status && <Text numberOfLines={1} style={s.status}>{item.status}</Text>}
      {Platform.isTV && <PosterEdge radius={radius} focused={focused} />}
    </Animated.View>
  </Pressable>
}
const MemoPoster = React.memo(Poster)

function RelatedShelf<T extends ShelfItem>({ row, width, margin = 28, blocked, restore, open, reveal, consume, onLayout }: {
  row: { id: string; label: string; items: T[] }; width: number; margin?: number; blocked: boolean; restore?: string
  open: (item: T) => void; reveal: () => void; consume: () => void; onLayout: (y: number) => void
}) {
  const list = useRef<FlatList<T>>(null)
  const hidePortraits = row.id === 'people'
  const target = row.items.find(item => row.id + ':' + item.key === restore)
  const [entered, setEntered] = useState(false)
  const [active, setActive] = useState(target?.key ?? row.items[0]?.key)
  const [entry, setEntry] = useState<{ key: string; node: View }>()
  const anchor = !entered && target ? target.key : active
  const register = useCallback((node: View | null) => setEntry(node && anchor ? { key: anchor, node } : undefined), [anchor])
  const height = Math.round(width * 1.5)
  const visible = Math.ceil(useWindowDimensions().width / (width + gap))
  const initial = Math.max(0, Math.min(row.items.findIndex(item => item.key === target?.key), row.items.length - visible))
  useEffect(() => {
    if (blocked || entered || !target) return
    const index = row.items.findIndex(item => item.key === target.key)
    reveal()
    list.current?.scrollToIndex({ index, animated: false, viewPosition: .4 })
    if (entry?.key !== target.key) return
    const frame = requestAnimationFrame(() => {
      if (Platform.isTV) entry.node.requestTVFocus()
      consume()
      setEntered(true)
    })
    return () => cancelAnimationFrame(frame)
  }, [blocked, entered, target?.key, entry, reveal, consume, row.items])
  return <View style={s.relatedShelf} onLayout={event => onLayout(event.nativeEvent.layout.y)}>
    <Text style={s.relatedHeading} accessibilityRole="header">{row.label}</Text>
    <TVFocusGuideView autoFocus trapFocusLeft trapFocusRight destinations={entry ? [entry.node] : undefined}>
      <FlatList ref={list} horizontal data={row.items} keyExtractor={item => item.key}
        accessibilityLabel={row.label} style={[{ height: height + (row.id === 'people' ? 82 : 46), marginHorizontal: -margin }]}
        contentContainerStyle={{ paddingHorizontal: margin }} showsHorizontalScrollIndicator={false}
        initialScrollIndex={initial} initialNumToRender={8} maxToRenderPerBatch={4} windowSize={3}
        removeClippedSubviews={false} keyboardShouldPersistTaps="handled"
        getItemLayout={(_, index) => ({ length: width + gap, offset: (width + gap) * index, index })}
        ItemSeparatorComponent={() => <View style={{ width: gap }} />}
        renderItem={({ item, index }) => <View style={{ width }}>
          <MemoPoster item={hidePortraits ? { ...item, poster: undefined } : item} width={width} disabled={blocked} preferred={!entered && item.key === target?.key}
            trapLeft={Platform.isTV && index === 0} trapRight={Platform.isTV && index === row.items.length - 1}
            entryRef={item.key === anchor ? register : undefined} open={() => { if (!blocked) open(item) }}
            focus={() => {
              consume()
              setEntered(true)
              setActive(item.key)
              reveal()
              list.current?.scrollToIndex({ index, animated: false, viewPosition: .4 })
            }} />
          <Text style={s.relatedTitle} numberOfLines={2}>{row.id === 'people' || item.poster ? item.title : item.year}</Text>
          {!!item.role && <Text style={s.personRole} numberOfLines={2} accessible={false}>{item.role}</Text>}
        </View>} />
    </TVFocusGuideView>
  </View>
}

function info(item: PickItem, detail = false, showRating = true) {
  return [item.kind === 'movie' ? 'Movie' : 'Series', item.premiere || (detail && item.kind === 'tv' ? item.yearRange || item.year : item.year),
    detail && item.runtime, showRating && item.rating && '★ ' + item.rating, ...item.genres.slice(0, 2),
    item.status].filter(Boolean).join('  ·  ')
}

type RequestOptions = NonNullable<DiscoverState['options']>

function RequestOptionGroup({ group, blocked, choose, reveal, firstRef }: {
  group: RequestOptions['groups'][number]; blocked: boolean; choose: RequestOptions['choose']
  reveal: () => void; firstRef?: (node: View | null) => void
}) {
  const list = useRef<ScrollView>(null)
  const positions = useRef(new Map<number, number>())
  const selected = group.choices.find(choice => choice.selected)?.id ?? group.choices[0]?.id
  const [entry, setEntry] = useState<View | null>(null)
  const register = useCallback((node: View | null) => { setEntry(node); firstRef?.(node) }, [firstRef])
  const choiceWidth = Math.min(300, Math.max(160, useWindowDimensions().width - 64))
  function scroll(id: number) {
    const x = positions.current.get(id)
    if (x !== undefined) list.current?.scrollTo({ x: Math.max(0, x - 8), animated: false })
  }
  return <View style={s.requestGroup}>
    <Text style={s.meta} accessibilityRole="header">{group.label}</Text>
    <TVFocusGuideView autoFocus trapFocusLeft trapFocusRight destinations={entry ? [entry] : undefined}>
      <ScrollView ref={list} horizontal showsHorizontalScrollIndicator keyboardShouldPersistTaps="handled"
        accessibilityLabel={group.label} contentContainerStyle={s.requestChoices}>
        {group.choices.map(choice => <View key={choice.id} style={{ width: choiceWidth }} onLayout={event => {
          positions.current.set(choice.id, event.nativeEvent.layout.x)
          if (choice.id === selected) scroll(choice.id)
        }}>
          <Action multiline label={(choice.selected ? '✓ ' : '') + choice.label}
            accessibilityLabel={group.label + ' · ' + choice.label} selected={choice.selected} disabled={blocked}
            buttonRef={choice.id === selected ? register : undefined}
            onFocus={() => { reveal(); scroll(choice.id) }} onPress={() => { if (!blocked) choose(group.id, choice.id) }} />
        </View>)}
      </ScrollView>
    </TVFocusGuideView>
  </View>
}

function RequestOptionsPanel({ options, blocked, reveal }: {
  options: RequestOptions; blocked: boolean; reveal: (y: number) => void
}) {
  const top = useRef(0)
  const positions = useRef(new Map<string, number>())
  const first = useRef<View | null>(null)
  const register = useCallback((node: View | null) => { first.current = node }, [])
  function revealGroup(id: string) { reveal(top.current + (positions.current.get(id) ?? 0)) }
  return <View style={s.requestOptions} onLayout={event => { top.current = event.nativeEvent.layout.y }}>
    <View style={s.buttons}>
      <Action label={options.loading ? 'Request options · Loading…' : options.error ? 'Retry request options' : 'Request options'}
        disabled={blocked} onFocus={() => reveal(top.current)} onPress={() => {
          if (blocked || options.loading) return
          if (!options.ready || options.error) options.load()
          else if (options.groups.length) {
            revealGroup(options.groups[0].id)
            if (Platform.isTV) first.current?.requestTVFocus()
          }
        }} />
      {options.loading && <ActivityIndicator color="white" accessibilityLabel="Loading request options" />}
    </View>
    {!!options.error && <Text style={s.copy} accessibilityLiveRegion="polite">{options.error}</Text>}
    {options.ready && (options.groups.length ? options.groups.map((group, index) => <View key={group.id}
      onLayout={event => { positions.current.set(group.id, event.nativeEvent.layout.y) }}>
      <RequestOptionGroup group={group} blocked={blocked || options.loading} choose={options.choose}
        reveal={() => revealGroup(group.id)} firstRef={index === 0 ? register : undefined} />
    </View>) : <Text style={s.meta}>No additional request options</Text>)}
  </View>
}

function Title({ d, item }: { d: DiscoverState; item: PickItem }) {
  const { width } = useWindowDimensions()
  const insets = useSafeInsets()
  const panel = useRef<ScrollView>(null)
  const tv = Platform.isTV
  const [facts, setFacts] = useState(false)
  const [requestOpen, setRequestOpen] = useState(false)
  const [overviewOpen, setOverviewOpen] = useState(false)
  const [cancelChooser, setCancelChooser] = useState(false)
  const detailsButton = useRef<View | null>(null)
  const requestButton = useRef<View | null>(null)
  const requestEntry = useRef<View | null>(null)
  const overviewEntry = useRef<View | null>(null)
  const cancelChooserEntry = useRef<View | null>(null)
  const relatedReturn = useRef(d.relatedFocus).current
  const { showCommunityRating, showLogos, backdropStyle, posterSize } = React.useContext(interfaceSettings)
  const [failedLogo, setFailedLogo] = useState<string>()
  const [overviewExpanded, setOverviewExpanded] = useState(false)
  useEffect(() => { setOverviewExpanded(false) }, [item.key])
  const logo = showLogos ? d.local?.logo : undefined
  const relatedRestore = useRef(d.relatedFocus)
  const relatedPositions = useRef(new Map<string, number>())
  const pendingRelated = useRef<string | undefined>(undefined)
  const { visible } = React.useContext(PosterProfile)
  const relatedContent = width - (width < 650 ? 32 : 60)
  const relatedWidth = tv && width >= 650
    ? Math.floor((width - 56 + gap) / visible - gap)
    : Math.max(84, Math.floor(relatedContent / Math.max(2.5, touchColumns(relatedContent, posterSize) + .5)))
  function revealRelated(id: string) {
    const y = relatedPositions.current.get(id)
    if (y === undefined) pendingRelated.current = id
    else { pendingRelated.current = undefined; panel.current?.scrollTo({ y: Math.max(0, y - 12), animated: false }) }
  }
  const seasonTop = useRef(0)
  const positions = useRef(new Map<number, number>())
  const [focusedSeason, setFocusedSeason] = useState<number>()
  const backButton = useRef<View | null>(null)
  const dialogButton = useRef<View | null>(null)
  const cancellationButtons = useRef(new Map<number, View>())
  const cancellationPositions = useRef(new Map<number, number>())
  const cancellationOrigin = useRef<number | undefined>(undefined)
  const wasCancelling = useRef(false)
  const cancellationPending = useRef(false)
  const cancelling = d.cancelling
  const dialogOpen = d.confirm || !!cancelling || requestOpen || overviewOpen || cancelChooser
  useEffect(() => { if (d.submitted || d.cancelled) setRequestOpen(false) }, [d.submitted, d.cancelled])
  useEffect(() => {
    if (requestOpen && d.options && !d.options.ready && !d.options.loading && !d.options.error) d.options.load()
  }, [requestOpen, d.options])
  useEffect(() => { if (d.cancelled) panel.current?.scrollTo({ y: 0, animated: false }) }, [d.cancelled])
  useEffect(() => {
    if (!d.busy) {
      if (cancellationPending.current && cancelling && Platform.isTV) dialogButton.current?.requestTVFocus()
      cancellationPending.current = false
    }
  }, [d.busy, cancelling?.id])
  function restoreCancellationFocus() {
    if (!Platform.isTV || d.busy || cancelling) return
    const origin = cancellationOrigin.current
    const target = !d.cancelled && origin !== undefined ? cancellationButtons.current.get(origin) : undefined
    const button = target ?? backButton.current
    button?.requestTVFocus()
  }
  useEffect(() => {
    if (cancelling) { wasCancelling.current = true; return }
    if (!wasCancelling.current || d.busy || !Platform.isTV) return
    const frame = requestAnimationFrame(() => { restoreCancellationFocus(); wasCancelling.current = false })
    return () => cancelAnimationFrame(frame)
  }, [cancelling?.id, d.busy, d.cancelled])
  function confirmCancellation() {
    if (!cancelling || d.busy || cancellationPending.current) return
    cancellationPending.current = true
    d.cancelRequest()
  }
  const label = d.chosen.length ? 'Request ' + d.chosen.length + (d.chosen.length === 1 ? ' season' : ' seasons') : 'Request'
  const chosen = d.chosen.slice().sort((a, b) => a - b)
  const television = item.kind === 'tv'
  const first = item.seasons.find(s => !s.disabled)
  function revealSeason(number: number) {
    const y = positions.current.get(number)
    if (y !== undefined) panel.current?.scrollTo({ y: Math.max(0, seasonTop.current + y - 24), animated: false })
  }
  const detailScene = React.useMemo(() => d.local ?? sceneCardFor(item), [d.local, item])
  return <>
    {tv ? <>
      <SceneColours item={detailScene} detail headerHeight={64} />
      <DetailBackdrop uri={item.backdrop ?? d.local?.backdrop} headerHeight={64} />
    </> : <>
      {backdropStyle !== 'none' && !!item.backdrop && <Image source={{ uri: item.backdrop }} style={s.scene} accessible={false} />}
      <View style={s.dimmer} />
    </>}
    <ScrollView ref={panel} style={s.fill} contentContainerStyle={[s.detail, tv && s.tvDetail,
      !tv && { paddingTop: Math.max(18, insets.top + 8), paddingBottom: Math.max(32, insets.bottom + 24),
        paddingLeft: Math.max(width < 650 ? 16 : 30, insets.left + 12, insets.right + 12),
        paddingRight: Math.max(width < 650 ? 16 : 30, insets.left + 12, insets.right + 12) }]}
      keyboardShouldPersistTaps="handled">
      {!tv && <View style={s.buttons}><Action label="‹ Back" onPress={d.back}
        buttonRef={node => { backButton.current = node }}
        preferred={d.cancelled || (!relatedReturn && !d.local && (!d.canRequest || (television && !first)))} onFocus={() => panel.current?.scrollTo({ y: 0 })} /></View>}
      {d.cancelled && <Text style={s.copy} accessibilityLiveRegion="polite">Request cancelled</Text>}
      <View style={tv ? s.tvHeadline : s.touchHeadline}>
        {!tv && <Text style={s.kicker}>DISCOVER</Text>}
        {logo && failedLogo !== logo
          ? <DetailLogo key={logo} uri={logo} title={item.title} onError={() => setFailedLogo(logo)} />
          : <Text style={[s.heading, width < 650 && { fontSize: 28 }, tv && s.tvTitle]} accessibilityRole="header"
            numberOfLines={tv ? 2 : undefined}>{item.title}</Text>}
        {tv ? <View style={s.tvMetadata}>
          <Text style={[s.tvMeta, s.genre]}>{item.genres[0] || (television ? 'Series' : 'Movie')}</Text>
          {[item.premiere || (television ? item.yearRange || item.year : item.year), item.runtime, item.status].filter(Boolean).map((value, index) =>
            <Text key={index} style={[s.tvMeta, s.metadataPill]}>{value}</Text>)}
          {showCommunityRating && !!item.rating && <View style={[s.metadataPill, s.ratingPill]}>
            <SiarrIcon name="star" size={11} color="#facc15" />
            <Text style={s.tvMeta}>{item.rating}</Text>
          </View>}
        </View> : <Text style={s.meta}>{info(item, true, showCommunityRating)}</Text>}
        {!television && !!item.tagline && <Text style={[s.tagline, tv && s.tvTagline]}>{item.tagline}</Text>}
        {!tv && !!item.overview ? <Pressable accessibilityRole="button"
          accessibilityLabel={overviewExpanded ? 'Collapse synopsis' : 'Expand synopsis'}
          onPress={() => setOverviewExpanded(v => !v)} style={({ pressed }) => [pressed && { opacity: .8 }]}>
          <Text style={[s.copy, { maxWidth: 760, flexShrink: 0 }]} numberOfLines={overviewExpanded ? undefined : 3}>{item.overview}</Text>
          {(overviewExpanded || item.overview.length > 130) && <Text style={s.synopsisToggle}>{overviewExpanded ? 'Less' : 'More'}</Text>}
        </Pressable> : <Text style={[s.copy, { maxWidth: 760, flexShrink: 0 }, tv && s.tvOverview]} numberOfLines={tv ? 3 : undefined}>{item.overview}</Text>}
      </View>
      {d.busy && (tv ? <View style={{ paddingVertical: 8 }}><SiarrLoadingLogo width={120} height={36} /></View> : <ActivityIndicator color="white" />)}
      {(tv || d.local || !!item.trailers?.length) && <View style={[s.buttons, tv && s.heroActions]}>
        {d.local && <Action hero preferred={!relatedReturn && !d.cancelled} primary vectorIcon="play" label="Open in library"
          disabled={d.busy || dialogOpen} onPress={d.openLocal} />}
        {tv && !d.cancelled && !d.submitted && d.canRequest && <Action hero primary vectorIcon="arrow" label={television ? 'Request' : label}
          buttonRef={node => { requestButton.current = node }}
          preferred={!relatedReturn && !d.local} onPress={() => setRequestOpen(true)}
          disabled={d.busy || dialogOpen} />}
        {tv && !d.cancelled && d.cancellations.length > 0 && <Action hero vectorIcon="eye_off" label="Cancel request"
          preferred={!relatedReturn && !d.local && !d.canRequest}
          disabled={d.busy || dialogOpen} onPress={() => {
            if (d.cancellations.length === 1) d.reviewCancellation(d.cancellations[0].id)
            else setCancelChooser(true)
          }} />}
        {!!item.trailers?.length &&
          <TrailerAction trailers={item.trailers} disabled={d.busy || dialogOpen} />}
        {tv && <Action hero vectorIcon="more" label="More" disabled={d.busy || dialogOpen}
          preferred={!relatedReturn && !d.local && !d.canRequest && !d.cancellations.length}
          onPress={() => setOverviewOpen(true)} />}
      </View>}
      {tv && !!item.genreItems?.length && <View style={s.genreRow}>
        {item.genreItems.slice(0, 8).map(genre => <Action key={genre.id} label={genre.name}
          disabled={d.busy || dialogOpen} onPress={() => d.openDetailGenre(television ? 'tv' : 'movies', genre)} />)}
      </View>}
      {!!d.message && <View style={s.buttons}><Text accessibilityLiveRegion="polite" style={s.copy}>{d.message}</Text>
        <Action label="Refresh title" disabled={d.busy || dialogOpen} onPress={d.retry} /></View>}
      {tv && d.submitted && <Text style={s.copy} accessibilityLiveRegion="polite">Request submitted. Check My requests for updates.</Text>}
      {tv && <View style={s.titleTabs}>
        <Action tab section label="More like this" selected={!facts} disabled={dialogOpen} onPress={() => setFacts(false)}
          onFocus={() => panel.current?.scrollTo({ y: 0, animated: false })} />
        <Action tab section label="Details" selected={facts} disabled={dialogOpen} onPress={() => setFacts(true)}
          buttonRef={node => { detailsButton.current = node }} onFocus={() => panel.current?.scrollTo({ y: 0, animated: false })} />
      </View>}
      {(!tv || facts) && <>
      {tv && <Text style={s.copy}>{item.overview}</Text>}
      {d.options && <RequestOptionsPanel options={d.options} blocked={d.busy || dialogOpen}
        reveal={y => panel.current?.scrollTo({ y: Math.max(0, y - 16), animated: false })} />}
      {!d.cancelled && d.cancellations.length > 0 && <>
        <Text style={s.meta} accessibilityRole="header">Existing requests</Text>
        {d.cancellations.map(request => <View key={request.id} style={s.cancellation}
          onLayout={event => cancellationPositions.current.set(request.id, event.nativeEvent.layout.y)}>
          <Text style={s.copy}>{request.label}</Text>
          <View style={s.buttons}><Action label="Cancel request" accessibilityLabel={'Cancel request · ' + request.label}
            disabled={d.busy || dialogOpen}
            buttonRef={node => { if (node) cancellationButtons.current.set(request.id, node); else cancellationButtons.current.delete(request.id) }}
            onFocus={() => {
              const y = cancellationPositions.current.get(request.id)
              if (y !== undefined) panel.current?.scrollTo({ y: Math.max(0, y - 16), animated: false })
            }} onPress={() => {
              if (d.busy || dialogOpen) return
              cancellationOrigin.current = request.id
              d.reviewCancellation(request.id)
            }} /></View>
        </View>)}
      </>}
      {television && item.seasons.length > 0 && <>
        <Text style={s.meta} accessibilityRole="header">{d.canRequest ? 'Choose seasons' : 'Seasons'}</Text>
        {!!d.bulkLabel && d.canRequest && <View style={s.buttons}>
          <Action multiline label={d.bulkLabel} disabled={d.busy || dialogOpen || d.cancelled} onPress={d.toggleAll} />
        </View>}
        <View style={s.buttons} onLayout={event => { seasonTop.current = event.nativeEvent.layout.y }}>
          {item.seasons.map(season => {
            const blocked = season.disabled || !d.canRequest || d.busy || dialogOpen || d.cancelled
            const text = [season.label, season.episodes, season.status].filter(Boolean).join(' · ')
            return <View key={season.number} style={[s.season, blocked && focusedSeason === season.number && s.focus]}
              accessible={blocked} accessibilityRole="button" accessibilityLabel={text}
              accessibilityState={{ disabled: blocked }} focusable={Platform.isTV && blocked}
              onLayout={event => positions.current.set(season.number, event.nativeEvent.layout.y)}
              onFocus={() => { if (blocked) { setFocusedSeason(season.number); revealSeason(season.number) } }}
              onBlur={() => setFocusedSeason(undefined)}>
              <Action multiline disabled={blocked} selected={d.chosen.includes(season.number)}
                preferred={!relatedReturn && !blocked && !d.local && season === first}
                label={(d.chosen.includes(season.number) ? '✓  ' : '') + text} accessibilityLabel={text}
                onFocus={() => revealSeason(season.number)} onPress={() => d.toggleSeason(season.number)} />
            </View>
          })}
        </View>
      </>}
      {!d.cancelled && (d.submitted ? !tv && <Text style={s.copy} accessibilityLiveRegion="polite">Request submitted. Check My requests for updates.</Text>
        : d.canRequest ? <>
          {!tv && <View style={s.buttons}>
            <Action primary preferred={!relatedReturn && !television && !d.local} label={label} onPress={d.review}
              disabled={d.busy || dialogOpen || (television && !chosen.length)} />
          </View>}
        </> : !d.busy && !d.local && !item.status && !d.message && !d.options &&
          <Text style={s.meta}>Requests are unavailable for this title or account.</Text>)}
      </>}
      {(!tv || !facts) && <>
      {tv && !d.busy && !d.people.length && !d.related.length && <Text style={s.meta}>No related titles to show.</Text>}
      {d.people.length > 0 && <RelatedShelf row={{ id: 'people', label: 'Cast & crew', items: d.people }} width={relatedWidth}
        margin={tv ? 28 : Math.max(width < 650 ? 16 : 30, insets.left + 12, insets.right + 12)}
        blocked={d.busy || dialogOpen} restore={relatedRestore.current} reveal={() => revealRelated('people')}
        consume={() => { relatedRestore.current = undefined }}
        onLayout={y => {
          relatedPositions.current.set('people', y)
          if (pendingRelated.current === 'people') revealRelated('people')
        }} open={person => { if (!d.busy && !dialogOpen) d.openPerson(person) }} />}
      {d.related.map(row => <RelatedShelf key={row.id} row={row} width={relatedWidth}
        margin={tv ? 28 : Math.max(width < 650 ? 16 : 30, insets.left + 12, insets.right + 12)}
        blocked={d.busy || dialogOpen} restore={relatedRestore.current} reveal={() => revealRelated(row.id)}
        consume={() => { relatedRestore.current = undefined }}
        onLayout={y => {
          relatedPositions.current.set(row.id, y)
          if (pendingRelated.current === row.id) revealRelated(row.id)
        }} open={related => { if (!d.busy && !dialogOpen) d.openRelated(row.id, related) }} />)}
      </>}
    </ScrollView>
    <Modal transparent visible={requestOpen && !d.confirm && !cancelling} onRequestClose={() => setRequestOpen(false)}
      onShow={() => { if (tv) requestEntry.current?.requestTVFocus() }}
      onDismiss={() => { if (tv && !d.confirm) requestButton.current?.requestTVFocus() }}>
      <View style={s.shade}>
        <ScrollView style={[s.dialog, { maxWidth: 560 }]} contentContainerStyle={s.dialogContent} keyboardShouldPersistTaps="handled">
          <Text style={s.kicker}>SEERR REQUEST</Text>
          <Text style={s.title}>{item.title}</Text>
          <View style={s.buttons}>
            <Action primary preferred={!television || chosen.length > 0} label={label}
              buttonRef={node => { if (!television || chosen.length > 0) requestEntry.current = node }}
              disabled={d.busy || (television && !chosen.length)}
              onPress={() => { setRequestOpen(false); d.review() }} />
            <Action label="Cancel" disabled={d.busy} onPress={() => setRequestOpen(false)} />
          </View>
          {d.options && <View style={s.requestOptions}>
            {d.options.loading && <ActivityIndicator color="white" accessibilityLabel="Loading request options" />}
            {!!d.options.error && <View style={s.buttons}>
              <Text style={s.copy}>{d.options.error}</Text>
              <Action label="Retry" onPress={d.options.load} />
            </View>}
            {d.options.ready && d.options.groups.map(group => <RequestOptionGroup key={group.id} group={group}
              blocked={d.busy || d.options!.loading} choose={d.options!.choose} reveal={() => {}} />)}
          </View>}
          {television && item.seasons.length > 0 && <>
            <Text style={s.meta} accessibilityRole="header">Choose seasons</Text>
            {!!d.bulkLabel && <View style={s.buttons}>
              <Action multiline label={d.bulkLabel} disabled={d.busy}
                buttonRef={node => { if (chosen.length === 0) requestEntry.current = node }}
                onPress={d.toggleAll} />
            </View>}
            <View style={s.buttons}>
              {item.seasons.map(season => {
                const blocked = season.disabled || !d.canRequest || d.busy
                const text = [season.label, season.episodes, season.status].filter(Boolean).join(' · ')
                return <Action key={season.number} multiline disabled={blocked} selected={d.chosen.includes(season.number)}
                  preferred={!d.bulkLabel && season === first && chosen.length === 0}
                  buttonRef={!d.bulkLabel && season === first && chosen.length === 0 ? node => { requestEntry.current = node } : undefined}
                  label={(d.chosen.includes(season.number) ? '✓  ' : '') + text} accessibilityLabel={text}
                  onPress={() => d.toggleSeason(season.number)} />
              })}
            </View>
            {item.seasons.length > 3 && <View style={s.buttons}>
              <Action primary label={label} disabled={d.busy || !chosen.length}
                onPress={() => { setRequestOpen(false); d.review() }} />
            </View>}
          </>}
        </ScrollView>
      </View>
    </Modal>
    <Modal transparent visible={overviewOpen} onRequestClose={() => setOverviewOpen(false)}
      onShow={() => { if (tv) overviewEntry.current?.requestTVFocus() }}>
      <View style={s.shade}>
        <ScrollView style={s.dialog} contentContainerStyle={s.dialogContent} keyboardShouldPersistTaps="handled">
          <Text style={s.kicker}>DETAILS</Text>
          <Text style={s.title}>{item.title}</Text>
          <Text style={s.meta}>{info(item, true, showCommunityRating)}</Text>
          {!!item.tagline && <Text style={s.tagline}>{item.tagline}</Text>}
          <Text style={s.copy}>{item.overview || 'No description available.'}</Text>
          <View style={s.buttons}>
            <Action preferred label="Close" buttonRef={node => { overviewEntry.current = node }} onPress={() => setOverviewOpen(false)} />
          </View>
        </ScrollView>
      </View>
    </Modal>
    <Modal transparent visible={cancelChooser && !cancelling} onRequestClose={() => setCancelChooser(false)}
      onShow={() => { if (tv) cancelChooserEntry.current?.requestTVFocus() }}>
      <View style={s.shade}>
        <ScrollView style={s.dialog} contentContainerStyle={s.dialogContent} keyboardShouldPersistTaps="handled">
          <Text style={s.kicker}>CANCEL REQUEST</Text>
          <Text style={s.title}>{item.title}</Text>
          {d.cancellations.map((request, idx) => <Action key={request.id} preferred={idx === 0}
            buttonRef={idx === 0 ? node => { cancelChooserEntry.current = node } : undefined}
            label={request.label} onPress={() => { setCancelChooser(false); d.reviewCancellation(request.id) }} />)}
          <Action label="Back" onPress={() => setCancelChooser(false)} />
        </ScrollView>
      </View>
    </Modal>
    <Modal transparent visible={d.confirm || !!cancelling} onRequestClose={() => { if (!cancelling || !d.busy) d.back() }}
      onShow={() => { if (Platform.isTV) dialogButton.current?.requestTVFocus() }}
      onDismiss={() => { if (wasCancelling.current) restoreCancellationFocus() }}>
      <View style={s.shade}>
        <ScrollView style={s.dialog} contentContainerStyle={s.dialogContent} keyboardShouldPersistTaps="handled">
          <Text style={s.kicker}>{cancelling ? 'CANCEL REQUEST' : 'SEERR REQUEST'}</Text>
          <Text style={s.title}>{item.title}</Text>
          {cancelling ? <>
            <Text style={s.copy}>{cancelling.label}</Text>
            {d.busy && <ActivityIndicator color="white" accessibilityLabel="Cancelling request" />}
            {!!d.message && <Text style={s.copy} accessibilityLiveRegion="polite">{d.message}</Text>}
            <View style={s.buttons}>
              <Action preferred label="Keep request" disabled={d.busy} onPress={d.back}
                buttonRef={node => { dialogButton.current = node }} />
              <View style={s.destructive}><Action label="Confirm cancellation" disabled={d.busy} onPress={confirmCancellation} /></View>
            </View>
            {!!d.message && <View style={s.buttons}><Action label="Refresh title" disabled={d.busy} onPress={d.retry} /></View>}
          </> : <>
            <Text style={s.copy}>{television ? 'Seasons ' + chosen.join(', ') : 'Movie'}</Text>
            <Text style={s.copy}>{d.requestSummary}</Text>
            <View style={s.buttons}>
              <Action preferred label="Cancel" onPress={d.back} buttonRef={node => { dialogButton.current = node }} />
              <Action label="Confirm request" onPress={d.submit} disabled={d.busy} />
            </View>
          </>}
        </ScrollView>
      </View>
    </Modal>
  </>
}

type Wall = NonNullable<DiscoverState['wall']>
const sorts = [
  ['popularity', 'Popularity'], ['date', 'Release date'], ['vote_average', 'Rating'], ['title', 'Title']
] as const
const statuses = ['Returning series', 'Planned', 'In production', 'Ended', 'Canceled', 'Pilot']

function sortLabel(filters: DiscoverFilters) {
  return sorts.find(([id]) => id === filters.sort)![1] + (filters.ascending ? ' ↑' : ' ↓')
}

function FilterBar({ wall, onApply, compact = false }: { wall: Wall; onApply: () => void; compact?: boolean }) {
  const [draft, setDraft] = useState<DiscoverFilters>()
  const [group, setGroup] = useState('Sort')
  const button = useRef<View>(null)
  const initial = useRef<View>(null)
  const { locked, filters, kind } = wall
  const tv = kind === 'tv'
  const insets = useSafeInsets()
  const groups = ['Sort', 'Genres', 'Providers', 'Minimum rating', 'Certification', ...(tv ? ['Status'] : [])]
  const count = filters.genre.length - Number(!!locked) + filters.watchProviders.length +
    filters.certification.length + filters.status.length + Number(!!filters.voteAverageGte)

  const summary = [
    locked?.name, sortLabel(filters),
    ...(wall.genres ?? []).filter(g => g.id !== locked?.id && filters.genre.includes(g.id)).map(g => g.name),
    ...(wall.providers ?? []).filter(p => filters.watchProviders.includes(p.id)).map(p => p.name),
    filters.voteAverageGte && filters.voteAverageGte + '+', ...filters.certification,
    ...filters.status.map(id => statuses[id])
  ].filter(Boolean).join('   ·   ')

  function close() {
    setDraft(undefined)
    requestAnimationFrame(() => button.current?.requestTVFocus())
  }
  function choices(value: DiscoverFilters) {
    type Option = { label: string; selected: boolean; next: DiscoverFilters; disabled?: boolean }
    function toggle<T>(list: T[], id: T) {
      return list.includes(id) ? list.filter(n => n !== id) : [...list, id]
    }
    const result: Option[] = []
    if (group === 'Sort') {
      for (const [sort, label] of sorts) {
        for (const ascending of [false, true]) {
          result.push({ label: label + (ascending ? ' ↑' : ' ↓'), selected: sort === value.sort && ascending === value.ascending,
            next: { ...value, sort, ascending } })
        }
      }
    } else if (group === 'Genres' || group === 'Providers') {
      const field = group === 'Genres' ? 'genre' : 'watchProviders'
      const list = field === 'genre' ? wall.genres : wall.providers
      if (!list) return undefined
      for (const { id, name } of list) {
        const selected = value[field].includes(id)
        const fixed = field === 'genre' && id === locked?.id
        result.push({ label: fixed ? name + ' · Current genre' : name, selected,
          disabled: fixed || (!selected && value[field].length >= 30),
          next: { ...value, [field]: toggle(value[field], id) } })
      }
    } else if (group === 'Minimum rating') {
      for (let rating = 0; rating <= 10; rating++) {
        result.push({ label: rating ? rating + ' and above' : 'Any rating',
          selected: (value.voteAverageGte ?? 0) === rating, next: { ...value, voteAverageGte: rating || undefined } })
      }
    } else if (group === 'Certification') {
      for (const label of tv ? ['NR', 'TV-Y', 'TV-Y7', 'TV-G', 'TV-PG', 'TV-14', 'TV-MA'] : ['NR', 'G', 'PG', 'PG-13', 'R', 'NC-17']) {
        result.push({ label, selected: value.certification.includes(label),
          next: { ...value, certification: toggle(value.certification, label) } })
      }
    } else {
      statuses.forEach((label, id) => result.push({ label, selected: value.status.includes(id),
        next: { ...value, status: toggle(value.status, id) } }))
    }
    return result
  }
  const options = draft && choices(draft)
  return <View style={compact ? s.wallFilterBar : s.filterBar}>
    {!compact && <Action label={'Sort & filter' + (count ? ' · ' + count : '')} buttonRef={node => { button.current = node }}
      onPress={() => { setGroup('Sort'); setDraft(filters) }} />}
    <Text numberOfLines={1} style={[compact ? s.wallFilterSummary : s.fill, s.meta]}>{summary}</Text>
    {compact && <Action label={'Sort & filter' + (count ? ' · ' + count : '')} buttonRef={node => { button.current = node }}
      onPress={() => { setGroup('Sort'); setDraft(filters) }} />}
    {draft && <Modal transparent onRequestClose={close} onShow={() => initial.current?.requestTVFocus()}>
      <View style={[s.shade, !Platform.isTV && {
        paddingTop: Math.max(16, insets.top + 8),
        paddingBottom: Math.max(16, insets.bottom + 8),
        paddingHorizontal: Math.max(14, insets.left + 10, insets.right + 10)
      }]}>
        {!Platform.isTV && <Pressable style={StyleSheet.absoluteFill} accessible={false} onPress={close} />}
        <View style={s.filterDialog}>
          <View style={s.buttons}>
            <Text numberOfLines={1} style={[s.fill, s.relatedHeading]}>{locked?.name ?? (tv ? 'Shows' : 'Movies')}</Text>
            <Action label="Reset" onPress={() => setDraft(defaultFilters(locked))} />
            <Action label="Cancel" onPress={close} />
            <Action label="Apply" primary onPress={() => { setDraft(undefined); onApply(); wall.apply(draft) }} />
          </View>
          <View style={s.filterColumns}>
            <ScrollView style={s.filterGroups} contentContainerStyle={s.requestGroup}>
              {groups.map(name => <Action key={name} label={name} selected={group === name} tab
                preferred={name === 'Sort'} buttonRef={name === 'Sort' ? node => { initial.current = node } : undefined}
                onFocus={() => setGroup(name)} onPress={() => setGroup(name)} />)}
            </ScrollView>
            {!options ? <ActivityIndicator style={s.fill} color="white" /> : !options.length ?
              <View style={[s.fill, s.requestGroup]}>
                <Text style={s.meta}>No options available</Text>
                <Action label="Retry" onPress={wall.retryChoices} />
              </View> :
              <FlatList style={s.fill} key={group} data={options} contentContainerStyle={s.requestGroup}
                renderItem={({ item }) => <Action label={(item.selected ? '✓  ' : '') + item.label}
                  selected={item.selected} disabled={item.disabled} onPress={() => setDraft(item.next)} />} />}
          </View>
        </View>
      </View>
    </Modal>}
  </View>
}

function DiscoverRows({ d, memory, margin, cardWidth, onUp, entryRef, refreshing = false, onRefresh }: {
  d: DiscoverState; memory: ShelfMemory; margin: number; cardWidth: number; onUp: () => void; entryRef?: (node: View | null) => void
  refreshing?: boolean; onRefresh?: () => void
}) {
  const insets = useSafeInsets()
  const { itemsPerRow } = React.useContext(interfaceSettings)
  const picker = useRef<View>(null)
  const rows = React.useMemo(() => {
    function shortcut(id: string, name: string, metadata: string, type: 'Browse' | 'Genre', wide?: string): Card {
      return {
        id, type, title: name, name, wide, backdrop: wide, overview: '', metadata,
        genres: [], directors: [], cast: [], studios: [], favorite: false, played: false,
        playable: false, resume: 0, duration: 0, versionCount: 0
      }
    }
    const result: Shelf[] = []
    for (const feed of d.shelves ?? []) {
      const label = d.sections.find(section => section.id === feed.id)?.label
      if (!label) continue
      const items = mergeSearch([], feed.items.slice(0, itemsPerRow))
      if (feed.failed || feed.more || feed.items.length > itemsPerRow) {
        const name = feed.failed ? 'Retry ' + label : 'View more'
        items.push(shortcut('more:' + feed.id, name, label, 'Browse'))
      }
      if (items.length) result.push({ id: feed.id, label, items })
      if (feed.id !== 'movies' && feed.id !== 'tv') continue
      const genres = d.genres?.[feed.id]
      if (genres?.length) result.push({
        id: 'genres:' + feed.id, label: feed.id === 'tv' ? 'Genres in TV Shows' : 'Genres in Movies', wide: true,
        items: genres.map(({ id, name, backdrop }) => shortcut('genre:' + id, name, label, 'Genre', backdrop))
      })
    }
    return result
  }, [d.shelves, d.sections, d.genres, itemsPerRow])
  function open(card: Card, row?: string) {
    if (row === 'genres:movies' || row === 'genres:tv') {
      const kind = row === 'genres:movies' ? 'movies' : 'tv'
      const choice = d.genres?.[kind]?.find(entry => 'genre:' + entry.id === card.id)
      if (!choice) return
      memory.row = row
      d.openGenre(kind, choice)
      return
    }
    const source = d.shelves?.find(feed => feed.id === row)
    if (!source || (source.failed && d.busy)) return
    memory.row = source.id
    if (card.discovery) d.open(card.discovery)
    else d.expandShelf(source)
  }
  if (!rows.length) return d.busy ? <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>{Platform.isTV ? <SiarrLoadingLogo /> : <ActivityIndicator color="white" size="large" />}</View> :
    <View style={[s.buttons, { paddingHorizontal: margin }]}><Text style={s.meta}>No titles to show.</Text>
      <Action label="Retry" onPress={d.retry} /></View>
  const adapter = {
    open, quickOpen: open, focus: () => {}, selectCard: open, opensPlayer: () => false
  }
  if (!Platform.isTV) {
    return <ScrollView style={s.fill} showsVerticalScrollIndicator
      refreshControl={onRefresh ? <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#f8f8fa" colors={['#f8f8fa']} progressBackgroundColor="#1c1c20" /> : undefined}
      contentContainerStyle={{ paddingHorizontal: margin, paddingTop: 6, paddingBottom: Math.max(24, insets.bottom + 14) }}>
      {rows.map(row => <Strip key={row.id} row={row} library={adapter} busy={false}
        width={cardWidth} bleed bleedInset={margin} />)}
    </ScrollView>
  }
  // Disabling the focused card during a retry sends the D-pad back to the header.
  return <PinnedRows library={{
    tab: 'discover', rows, selectedRow: memory.row, selectedId: memory.row && memory.positions.get(memory.row)?.id,
    ...adapter
  }} active busy={false} reservedHeight={36} onUp={onUp} onFocusChange={() => {}} memory={memory} picker={picker} entryRef={entryRef} />
}

export default function Discover({ d }: { d: DiscoverState }) {
  const { width, height } = useWindowDimensions()
  const tv = Platform.isTV
  const input = useRef<TextInput>(null)
  const searchButton = useRef<View | null>(null)
  const navigation = useRef<ScrollView>(null)
  const memory = useRef<ShelfMemory>({ positions: new Map() }).current
  const chrome = React.useContext(TvNavigation)
  const sectionButton = useRef<View>(null)
  const rowsEntry = useRef<View | null>(null)
  const sectionsFocused = useRef(false)
  useEffect(() => {
    if (!chrome || d.person || d.detail) return
    chrome.register(() => sectionButton.current?.requestTVFocus())
    return () => chrome.register()
  }, [chrome, d.person, d.detail])
  useTVEventHandler(event => {
    if (!sectionsFocused.current || !directionPressed(event.eventKeyAction)) return
    if (event.eventType === 'up') chrome?.header.current?.requestTVFocus()
    else if (event.eventType === 'down') {
      const target = browsing ? rowsEntry.current : (firstResult ?? moreButton)
      target?.requestTVFocus()
    }
  })
  const navPositions = useRef(new Map<string, number>())
  const [editing, setEditing] = useState(false)
  const [pendingQuery, setPendingQuery] = useState<string>()
  const [pulling, setPulling] = useState(false)
  useEffect(() => {
    if (pulling && !d.busy) setPulling(false)
  }, [pulling, d.busy])
  function pullRefresh() {
    if (d.busy || pulling) return
    setPulling(true)
    d.retry()
  }
  const [firstResult, setFirstResult] = useState<View | null>(null)
  const [moreButton, setMoreButton] = useState<View | null>(null)
  const searchState = useRef({ editing, pendingQuery })
  searchState.current = { editing, pendingQuery }
  const [focused, setFocused] = useState<string>()
  const [lastNode, setLastNode] = useState<View | null>(null)
  const [personEntered, setPersonEntered] = useState(false)
  const restoredSelection = useRef(false)
  useEffect(() => { restoredSelection.current = false }, [d.person?.key, d.section, d.selected])
  const [pageStart, setPageStart] = useState<number>()
  const [area, setArea] = useState(0)
  const current = useRef(d)
  current.current = d
  const list = useRef<FlatList<PickItem>>(null)
  const compact = width < 650 || height < 400
  const { showCommunityRating, posterSize } = React.useContext(interfaceSettings)
  const profile = React.useContext(PosterProfile)
  const margin = compact ? 16 : 28
  const columns = tv ? (compact ? Math.max(2, Math.floor(width / 112)) : profile.columns) : touchColumns(width - margin * 2, posterSize)
  const gutterX = tv ? 8 : 0
  const tile = Math.floor((width - margin * 2 - gap * (columns - 1)) / columns)
  const shelfTile = tv ? tile : Math.floor((width - margin * 2) / Math.max(2.5, columns + .5))
  const grid = usePosterGridBack(list, columns, setFirstResult)
  const rowHeight = Math.round(tile * 1.5) + gap
  const person = d.person
  const browsing = !!d.shelves && !person
  const personAnchor = person ? (pageStart === undefined ? d.selected ?? d.items[0]?.key : d.items[pageStart]?.key) : undefined
  const selected = d.items.find(item => item.key === focused) ?? (person ? d.items.find(item => item.key === d.selected) : undefined) ?? d.items[0]
  const wallScene = React.useMemo(() => sceneCardFor(selected), [selected])
  const tvSections = tv
    ? d.sections.filter(section => section.id === 'movies' || section.id === 'tv' || section.id === 'requests')
    : d.sections.filter(section => section.id === 'movies' || section.id === 'tv' || section.id === 'requests' || section.id === 'search')
  const discoverTabActive = browsing || !tvSections.some(section => section.id === d.section)
  const wallHeading = !person && (d.wall?.locked?.name ?? (!tvSections.some(section => section.id === d.section)
    ? d.sections.find(section => section.id === d.section)?.label : undefined))
  const restore = d.items.findIndex(item => item.key === d.selected)
  const discoverCentered = useRef('')
  useEffect(() => {
    if (!tv || browsing || d.detail || person || area <= 0 || restore < 0 || !d.selected) return
    const key = (d.section ?? '') + ':' + d.selected
    if (discoverCentered.current === key) return
    discoverCentered.current = key
    const targetRow = Math.floor(restore / columns)
    if (targetRow <= 0) return
    const totalRows = Math.max(1, Math.ceil(d.items.length / columns))
    const cardH = Math.round(tile * 1.5)
    const contentH = 32 + totalRows * cardH + Math.max(0, totalRows - 1) * gap
    const maxOffset = Math.max(0, contentH - area)
    const offset = Math.max(0, Math.min(maxOffset, 16 + targetRow * (cardH + gap) - (area - cardH) / 2))
    list.current?.scrollToOffset({ offset, animated: false })
    const frame = requestAnimationFrame(() => list.current?.scrollToOffset({ offset, animated: false }))
    const timer = setTimeout(() => list.current?.scrollToOffset({ offset, animated: false }), 80)
    return () => { cancelAnimationFrame(frame); clearTimeout(timer) }
  }, [tv, browsing, !!d.detail, !!person, area, restore, d.selected, d.section, d.items.length, columns, tile])
  const pendingTarget = d.items.length ? firstResult : d.more ? moreButton : null
  useEffect(() => {
    if (!tv || pendingQuery === undefined || editing || d.detail || person ||
      (d.section === 'search' && pendingQuery !== d.query.trim()) || d.busy || area <= 0) return
    if (d.items.length) list.current?.scrollToOffset({ offset: 0, animated: false })
    if (!pendingTarget) return
    const frame = requestAnimationFrame(() => {
      if (searchState.current.pendingQuery !== pendingQuery) return
      pendingTarget.requestTVFocus()
      setPendingQuery(undefined)
    })
    return () => cancelAnimationFrame(frame)
  }, [tv, pendingQuery, pendingTarget, editing, d.detail, person, d.section, d.query, d.busy, d.items, area])
  useTVEventHandler(event => {
    if (pendingQuery !== undefined && ['up', 'down', 'left', 'right', 'longUp', 'longDown', 'longLeft', 'longRight'].includes(event.eventType)) {
      searchState.current.pendingQuery = undefined
      setPendingQuery(undefined)
    }
  })
  function submitSearch(query = d.query.trim()) {
    if (!tv) return
    searchState.current.pendingQuery = query || undefined
    setPendingQuery(query || undefined)
    input.current?.blur()
    Keyboard.dismiss()
    setEditing(false)
  }
  function loadMore() {
    if (d.busy) return
    if (tv && !person && !d.items.length) {
      searchState.current.pendingQuery = d.query.trim()
      setPendingQuery(d.query.trim())
    }
    if (person) { setPageStart(d.items.length); setPersonEntered(false) }
    d.loadMore()
  }
  function maybeLoadMore() {
    if (!d.busy && d.more && !d.message) loadMore()
  }
  // Seerr pages return 20 items (~2-3 rows on TV). Prefetch the next page so walls fill smoothly.
  useEffect(() => {
    if (!tv || browsing || d.detail || person || d.busy || !d.more || d.message) return
    if (d.items.length > 0 && d.items.length < columns * 6) d.loadMore()
  }, [tv, browsing, d.detail, person, d.busy, d.more, d.message, d.items.length, columns])
  useTVEventHandler(event => {
    if (!tv || browsing || d.detail || d.busy || (event.eventKeyAction !== undefined && event.eventKeyAction !== 1)) return
    if (event.eventType === 'fastForward') grid.jump(3, d.items.length, maybeLoadMore)
    else if (event.eventType === 'rewind') grid.jump(-3, d.items.length)
  })
  const pagination = d.more ? (tv && !d.message && d.items.length > 0
    ? <View style={s.autoMore}>{d.busy ? <ActivityIndicator color="white" accessibilityLabel="Loading more titles" /> : <View style={{ height: 24 }} />}</View>
    : <View style={s.buttons}><Action label={d.busy ? 'Loading…' : 'Load more'}
      buttonRef={setMoreButton} onPress={loadMore} disabled={d.busy} /></View>) : null
  const lastTag = tv && lastNode ? findNodeHandle(lastNode) ?? undefined : undefined
  const lastIndex = d.items.length - 1
  const lastRowCount = d.items.length % columns
  const penultimateStart = lastRowCount > 0 && d.items.length > lastRowCount
    ? d.items.length - lastRowCount - columns : -1
  useEffect(() => {
    if (person && !d.detail) { setFocused(undefined); setPersonEntered(false); setPageStart(undefined) }
  }, [person?.key, !!d.detail])
  useEffect(() => {
    if (!person || d.detail || d.busy || personEntered || area <= 0) return
    const index = d.items.findIndex(item => item.key === personAnchor)
    if (index >= 0) list.current?.scrollToIndex({ index: Math.floor(index / columns), animated: false, viewPosition: .4 })
  }, [person?.key, !!d.detail, d.busy, personEntered, area, personAnchor, d.items, columns])
  useEffect(() => {
    const listener = BackHandler.addEventListener('hardwareBackPress', () => {
      if (tv && !current.current.detail && (searchState.current.editing ||
        (current.current.section === 'search' && searchState.current.pendingQuery !== undefined))) {
        searchState.current.pendingQuery = undefined
        setPendingQuery(undefined)
        setEditing(false)
        input.current?.blur()
        Keyboard.dismiss()
        requestAnimationFrame(() => searchButton.current?.requestTVFocus())
      } else {
        if (!current.current.detail && grid.back()) return true
        const state = current.current
        if (tv && chrome && !state.detail && !state.person && !chrome.focused.current && (!!state.shelves || !state.linked)) {
          chrome.header.current?.requestTVFocus()
          return true
        }
        searchState.current.pendingQuery = undefined
        setPendingQuery(undefined)
        state.back()
      }
      return true
    })
    return () => listener.remove()
  }, [tv, grid.back, chrome])

  if (d.detail) return <View style={[s.screen, tv && s.tvScreen]}><Title key={d.detail.key} d={d} item={d.detail} /></View>

  return <View style={[s.screen, tv && s.tvScreen, !browsing && { paddingHorizontal: margin }]} onTouchStart={() => {
    if (tv) { searchState.current.pendingQuery = undefined; setPendingQuery(undefined) }
  }}>
    {tv && !browsing && <SceneColours item={wallScene} headerHeight={64} coloursOnly />}
    <TVFocusGuideView style={[s.header, tv && s.tvHeader, browsing && { paddingHorizontal: margin }, person && s.personHeader]}
      trapFocusUp={!!chrome} trapFocusLeft={tv} trapFocusRight={tv}
      onFocus={() => { sectionsFocused.current = true }} onBlur={() => { sectionsFocused.current = false }}>
      {person && <Action label="‹ Back" onPress={() => { setPendingQuery(undefined); d.back() }} />}
      {person ? <Text style={[s.title, s.fill]} accessibilityRole="header">{person.title}</Text>
        : <ScrollView ref={navigation} horizontal style={s.navScroll} showsHorizontalScrollIndicator={false} contentContainerStyle={s.nav}>
        {d.linked && <Action label="Discover" tab section={tv} selected={discoverTabActive}
          buttonRef={discoverTabActive ? node => { sectionButton.current = node } : undefined}
          onFocus={() => navigation.current?.scrollTo({ x: 0, animated: false })}
          onPress={() => { setPendingQuery(undefined); setEditing(false); d.resumeBrowse() }} />}
        {tvSections.map(section => <View key={section.id} onLayout={event => { navPositions.current.set(section.id, event.nativeEvent.layout.x) }}>
          <Action label={section.label} tab section={tv} selected={!browsing && d.section === section.id}
          buttonRef={!browsing && d.section === section.id ? node => { sectionButton.current = node } : undefined}
            preferred={!browsing && d.section === section.id && !d.selected}
          onFocus={() => navigation.current?.scrollTo({ x: Math.max(0, (navPositions.current.get(section.id) ?? 0) - 24), animated: false })}
          onPress={() => { setPendingQuery(undefined); setEditing(false); setFocused(undefined); d.navigate(section.id) }} />
        </View>)}
      </ScrollView>}
    </TVFocusGuideView>
    {browsing ? <DiscoverRows d={d} memory={memory} margin={margin} cardWidth={shelfTile} onUp={() => sectionButton.current?.requestTVFocus()}
      refreshing={pulling} onRefresh={pullRefresh}
      entryRef={node => { rowsEntry.current = node }} /> : <>
    {!person && d.section === 'search' && (!tv || editing ? <TextInput ref={input} style={s.search} value={d.query}
      onChangeText={value => { setPendingQuery(undefined); d.search(value) }}
      placeholder="Search movies and shows" accessibilityLabel="Search Seerr" placeholderTextColor="#a2a2a8"
      autoFocus={tv || !d.selected} autoCapitalize="none" autoCorrect={false} returnKeyType="search" onSubmitEditing={() => submitSearch()}
      onBlur={() => { if (tv) { Keyboard.dismiss(); setEditing(false) } }} />
      : <View style={s.searchAction}>
        <View style={{ flexShrink: 1 }}>
          <Action label={d.query ? 'Search · ' + d.query : 'Search movies and shows'}
            buttonRef={node => { searchButton.current = node }} onPress={() => { setPendingQuery(undefined); setEditing(true) }} />
        </View>
        <VoiceSearch onResult={query => {
          if (query !== d.query) d.search(query)
          submitSearch(query)
        }} />
      </View>)}
    {tv ? (!compact && (selected || d.wall || wallHeading) && <View style={s.wallHeader}>
      <View style={s.wallSpotlight}>
        {!!wallHeading && <Text style={s.wallHeading} numberOfLines={1}>{wallHeading}</Text>}
        {selected && <>
          <Text numberOfLines={1} style={[s.title, s.tvTitle]}>{selected.title}</Text>
          <View style={s.tvMetadata}>
            <Text style={[s.tvMeta, s.genre]}>{selected.genres[0] || (selected.kind === 'tv' ? 'Series' : 'Movie')}</Text>
            {[selected.premiere || selected.year, selected.status].filter(Boolean).map((value, idx) =>
              <Text key={idx} style={[s.tvMeta, s.metadataPill]}>{value}</Text>)}
            {showCommunityRating && !!selected.rating && <View style={[s.metadataPill, s.ratingPill]}>
              <SiarrIcon name="star" size={11} color="#facc15" />
              <Text style={s.tvMeta}>{selected.rating}</Text>
            </View>}
          </View>
          <View style={s.tvOverviewBox}>
            <Text numberOfLines={3} style={[s.copy, s.tvOverview]}>{selected.overview || ''}</Text>
          </View>
        </>}
      </View>
      {d.wall && <FilterBar key={d.wall.kind} wall={d.wall} compact onApply={() => setFocused(undefined)} />}
    </View>) : (wallHeading || d.wall) && <View style={s.touchWallTop}>
      {!!wallHeading && <Text numberOfLines={1} style={s.title}>{wallHeading}</Text>}
      {d.wall && <FilterBar key={d.wall.kind} wall={d.wall} compact={false} onApply={() => setFocused(undefined)} />}
    </View>}
    {!!d.message && <View style={s.buttons}>
      <Text style={s.copy} accessibilityLiveRegion="polite">{d.message}</Text>
      <Action label="Retry" onPress={d.retry} />
    </View>}
    {d.busy && (!tv ? <ActivityIndicator style={s.loading} color="white" /> : !selected && <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}><SiarrLoadingLogo /></View>)}
    {!d.busy && !d.message && !selected && <Text style={s.meta}>{d.more ? 'No titles on this page. Load more to continue.' : person ? 'No filmography titles to show.'
      : d.section === 'search' && !d.query ? 'Search for a title to request.' : 'No titles to show.'}</Text>}
    <TVFocusGuideView trapFocusDown={tv} trapFocusLeft={tv} trapFocusRight={tv} style={s.fill} onLayout={event => setArea(event.nativeEvent.layout.height)}>
      {area > 0 && !!selected && <FlatList key={(person?.key ?? d.section) + columns} ref={list}
        style={{ height: area, marginHorizontal: -gutterX }}
        contentContainerStyle={tv ? { paddingHorizontal: gutterX, paddingVertical: 16 } : { paddingBottom: 24 }}
        showsVerticalScrollIndicator={!tv} snapToAlignment={tv ? 'item' : undefined}
        refreshControl={!tv ? <RefreshControl refreshing={pulling} onRefresh={pullRefresh} tintColor="#f8f8fa" colors={['#f8f8fa']} progressBackgroundColor="#1c1c20" /> : undefined}
        data={d.items} numColumns={columns} columnWrapperStyle={s.columns} keyExtractor={item => item.key}
        initialScrollIndex={Math.max(0, Math.floor(restore / columns) - 1)} initialNumToRender={5} maxToRenderPerBatch={4} windowSize={5}
        removeClippedSubviews={false}
        getItemLayout={(_, index) => ({ length: rowHeight, offset: rowHeight * index, index })}
        onEndReachedThreshold={1.5} onEndReached={maybeLoadMore}
        renderItem={({ item, index }) => {
          const overhangDown = tv && penultimateStart >= 0 && index >= penultimateStart + lastRowCount && index < penultimateStart + columns ? lastTag : undefined
          const isLeftEdge = tv && index % columns === 0
          const isRightEdge = tv && (index % columns === columns - 1 || index === lastIndex)
          return <MemoPoster item={item} index={index} scrollSnapAlign={tv ? 'center' : undefined} nextFocusDown={overhangDown}
            trapLeft={isLeftEdge} trapRight={isRightEdge}
            preferred={person
              ? !personEntered && !d.busy && item.key === personAnchor : !restoredSelection.current && pendingQuery === undefined && item.key === d.selected} width={tile}
            entryRef={index === 0 ? (node => { grid.attach(node); if (index === lastIndex) setLastNode(node) }) : index === lastIndex ? setLastNode : undefined}
            blur={() => grid.blur(index)}
            open={() => d.open(item)} focus={() => {
              restoredSelection.current = true
              grid.focus(index)
              if (person) setPersonEntered(true)
              setFocused(item.key)
              if (tv && index >= d.items.length - columns * 6) maybeLoadMore()
            }} />
        }}
        ListFooterComponent={pagination} />}
      {!selected && pagination}
    </TVFocusGuideView>
    </>}
  </View>
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#050506' },
  tvScreen: { backgroundColor: 'transparent' },
  fill: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', height: 60, gap: 10, zIndex: 2 },
  tvHeader: { height: 32, marginBottom: 4 },
  navScroll: { flex: 1 },
  personHeader: { height: 'auto', minHeight: 60, paddingVertical: 10, alignItems: 'flex-start' },
  nav: { gap: 5, alignItems: 'center' },
  wallHeader: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, minHeight: 118, paddingTop: 6, paddingBottom: 10 },
  wallSpotlight: { flex: 1, maxWidth: 480, marginRight: 'auto', gap: 5 },
  wallHeading: { fontSize: 12, lineHeight: 15, fontWeight: '700', color: '#ffffff88', textTransform: 'uppercase', letterSpacing: .5 },
  wallFilterBar: { alignSelf: 'flex-end', flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 10, flexShrink: 1, maxWidth: 440 },
  wallFilterSummary: { flexShrink: 1, textAlign: 'right', fontSize: 12 },
  poster: { borderRadius: 8, backgroundColor: '#242429', overflow: 'hidden', justifyContent: 'center',
    borderWidth: 3, borderColor: 'transparent' },
  focus: { borderColor: '#fff' },
  columns: { gap, paddingBottom: gap },
  initials: { textAlign: 'center', fontSize: 30, fontWeight: '700', color: '#b9bdc9' },
  fallback: { color: '#eee', textAlign: 'center', fontSize: 15, fontWeight: '600', padding: 6 },
  status: { position: 'absolute', bottom: 0, width: '100%', color: '#fff', backgroundColor: '#060608cf',
    textAlign: 'center', fontSize: 12, padding: 6 },
  touchWallTop: { gap: 8, marginBottom: 10 },
  preview: { height: 114, gap: 4, maxWidth: 670 },
  relatedShelf: { gap: 10, marginTop: 16 },
  relatedHeading: { color: '#fff', fontSize: 20, fontWeight: '700' },
  relatedTitle: { color: '#eee', fontSize: 13, lineHeight: 18, marginTop: 6 },
  personRole: { color: '#bdbdc8', fontSize: 12, lineHeight: 16, marginTop: 3 },
  title: { color: '#fff', fontSize: 26, fontWeight: '700' },
  heading: { color: '#fff', fontSize: 36, fontWeight: '700' },
  tagline: { color: '#e5e0d8', fontSize: 18, lineHeight: 25, fontStyle: 'italic', maxWidth: 760 },
  meta: { fontSize: 15, color: '#c4c4cb' },
  copy: { fontSize: 16, lineHeight: 21, color: '#eee', flexShrink: 1 },
  synopsisToggle: { color: '#ffffff99', fontSize: 12.5, fontWeight: '600', marginTop: 4 },
  search: { color: '#fff', fontSize: 16, backgroundColor: '#232325', borderRadius: 24, paddingHorizontal: 18,
    minHeight: 42, marginBottom: 10 },
  filterBar: { flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 10 },
  filterDialog: { width: '92%', height: '90%', maxWidth: 640, maxHeight: 390, borderRadius: 18,
    backgroundColor: '#19191b', padding: 20, gap: 16 },
  filterColumns: { flex: 1, flexDirection: 'row', gap: 16 },
  filterGroups: { flexGrow: 0, width: '35%' },
  searchAction: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  autoMore: { alignItems: 'center', justifyContent: 'center', paddingVertical: 14 },
  requestOptions: { gap: 12 },
  requestGroup: { gap: 8 },
  requestChoices: { gap: 8, paddingBottom: 6 },
  season: { maxWidth: '100%', borderRadius: 25, borderWidth: 2, borderColor: 'transparent' },
  cancellation: { maxWidth: 760, gap: 8, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#ffffff22' },
  destructive: { maxWidth: '100%', borderRadius: 25, borderWidth: 1, borderColor: '#c77468', backgroundColor: '#7d302b44' },
  loading: { position: 'absolute', top: 20, right: 18 },
  scene: { ...StyleSheet.absoluteFillObject, height: '100%', width: '100%' },
  dimmer: { ...StyleSheet.absoluteFillObject, backgroundColor: '#040406ab' },
  detail: { padding: 30, paddingBottom: 40, gap: 12 },
  tvDetail: { paddingHorizontal: 28, paddingTop: 18, gap: 10 },
  tvHeadline: { gap: 8, paddingTop: 8, maxWidth: '52%' },
  touchHeadline: { gap: 12 },
  tvTitle: { fontSize: 24, lineHeight: 28, fontWeight: '700' },
  tvMeta: { color: '#efeff1', fontSize: 11.5, lineHeight: 16, fontWeight: '600' },
  tvMetadata: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
  ratingPill: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  genreRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 },
  genre: { color: '#ffffff9a' },
  metadataPill: { borderRadius: 3, backgroundColor: '#ffffff12', paddingHorizontal: 5, paddingVertical: 1 },
  tvTagline: { fontSize: 13, lineHeight: 18 },
  tvOverviewBox: { height: 3 * 16 },
  tvOverview: { fontSize: 12.5, lineHeight: 16, maxWidth: 423, height: 3 * 16 },
  heroActions: { marginTop: 20 },
  titleTabs: { flexDirection: 'row', gap: 0, marginLeft: -10, marginTop: 8, marginBottom: 2 },
  kicker: { color: '#c3c3cc', fontSize: 13, fontWeight: '700', letterSpacing: 2, marginTop: 12 },
  shade: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#0009', padding: 22 },
  dialog: { flexGrow: 0, width: '100%', maxWidth: 510, maxHeight: '90%', borderRadius: 18, backgroundColor: '#19191b' },
  dialogContent: { padding: 22, gap: 16 }
})
