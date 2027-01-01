import Discover from './Discover'
import { useDiagnostics } from './useDiagnostics'
import { MpvSurface, mpvAvailable, type MpvControls } from './MpvSurface'
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, AppState, BackHandler, findNodeHandle, NativeModules, PixelRatio, Platform, Pressable, processColor, ScrollView, StyleSheet, Text, View } from 'react-native'
import Video, { BufferingStrategyType, SelectedTrackType, TextTrackType, type TextTracks, type VideoRef } from 'react-native-video'
import type { Stream, TrackSelection, VideoSupport } from '@siarr/playback'
import { subtitleColours } from '@siarr/playback/src/subtitleStyle'
import { captionStyle, videoFit } from '@siarr/playback/src/controls'
import { activeCues, parseWebVtt, type VttCue } from '@siarr/playback/src/webvtt'
import { profileGuides } from '@siarr/playback/src/accounts'
import { useProbe } from '@siarr/playback/src/useProbe'
import { guideOwner, type GuideStore } from '@siarr/playback/src/guideStore'
import { useIptv } from '@siarr/playback/src/useIptv'
import LiveTv from './LiveTv'
import Library, { RowSizeWelcome } from './Library'
import { appleDeviceSettings, deviceSettings, useArtwork } from './useArtwork'
import SignIn from './SignIn'
import PlaybackControls from './PlaybackControls'
import { SiarrLoadingLogo } from './Icons'
import { enterAndroidPiP, isAndroidPiPSupported, isAndroidTablet, SafeInsetsProvider, setAndroidAutoPiP, useImmersivePlayback, usePictureInPicture, useSafeInsets } from './useSafeInsets'

function Button({ text, action, disabled, checked, hint, numberOfLines, preferred }: {
  text: string; action: () => void; disabled: boolean; checked?: boolean; hint?: string; numberOfLines?: number; preferred?: boolean
}) {
  const [focus, setFocus] = useState(false)
  return <Pressable accessibilityRole={checked === undefined ? 'button' : 'switch'}
    accessibilityLabel={checked === undefined ? text : 'Force HLS 1 Mbps'}
    accessibilityHint={hint} accessible focusable={!disabled} hasTVPreferredFocus={preferred && !disabled}
    accessibilityState={{ disabled, checked }} disabled={disabled} onPress={action}
    onFocus={() => setFocus(true)} onBlur={() => setFocus(false)}
    style={[s.control, focus && s.focus]}>
    <Text numberOfLines={numberOfLines} style={[s.text, focus && { color: '#050506' }]}>{text}</Text>
  </Pressable>
}

const canDecode: VideoSupport = async ({ codec, width, height, fps, bitDepth, hdr, dvLevel, overrideDisplay, requireDvConverter, hardwareOnly }) => {
  return NativeModules.SiarrCodecs?.supports(codec, width, height, fps, bitDepth, hdr ?? null,
    dvLevel ?? 0, overrideDisplay === true, requireDvConverter === true, hardwareOnly === true) ?? false
}

const vault = NativeModules.SiarrIptvStorage
const guides = vault && profileGuides(vault)
const guideStore: GuideStore | undefined = (Platform.OS === 'android' || Platform.OS === 'ios') ? NativeModules.SiarrXmltv : undefined
async function removeGuides(profile: string) {
  await Promise.all([guides?.remove(profile), guideStore?.forget(guideOwner(profile, true)),
    guideStore?.forget(guideOwner(profile, false))])
}

export default function App() {
  return <SafeInsetsProvider>
    <View style={s.page}><NativeApp /></View>
  </SafeInsetsProvider>
}

function NativeApp() {
  const apple = Platform.OS === 'ios'
  const insets = useSafeInsets()
  const name = Platform.OS === 'ios'
    ? (Platform.isTV ? 'Siarr Apple TV' : Platform.isPad ? 'Siarr iPad' : 'Siarr iPhone')
    : (Platform.isTV ? 'Siarr Android TV' : isAndroidTablet() ? 'Siarr Android Tablet' : 'Siarr Android')
  const p = useProbe(name, apple ? 'apple' : 'android', canDecode, vault, removeGuides, apple ? appleDeviceSettings : deviceSettings)
  const tv = useIptv(p.client, guides, vault, null, p.foreground, guideStore, p.foreground, true)
  useEffect(() => p.setLiveActive(tv.mediaActive), [p.setLiveActive, tv.mediaActive])
  const artwork = useArtwork(p, tv.mediaActive)
  const protectedProfile = p.activeUser?.access === 'pin'
  useEffect(() => {
    NativeModules.SiarrPin?.protectWindow(protectedProfile)
    return () => NativeModules.SiarrPin?.protectWindow(false)
  }, [protectedProfile])
  const stream = p.stream
  const diagnostics = useDiagnostics(p.client)
  const log = diagnostics && p.client?.diagnostics
  useEffect(() => {
    if (!stream || !log) return
    log.record('playback')
    log.record(stream.hls ? 'hls' : 'direct')
    return () => log.record('ended')
  }, [log, stream?.playerKey])
  useEffect(() => { log?.record(p.foreground ? 'foreground' : 'background') }, [log, p.foreground])
  useEffect(() => { if (tv.visible) log?.record('live') }, [log, tv.visible])
  useEffect(() => { if (tv.connected) log?.record('guide') }, [log, tv.connected])
  useEffect(() => { if (tv.playing) log?.record('tuning') }, [log, tv.playing?.key])
  useEffect(() => { if (p.discover.visible) log?.record('discover') }, [log, p.discover.visible])
  useEffect(() => { if (p.library.rows.length) log?.record('hub') }, [log, p.library.tab, !!p.library.rows.length])
  const choice = p.versionChoice
  useEffect(() => {
    const update = (state: string) => p.setForeground(state === 'active')
    if (AppState.currentState) update(AppState.currentState)
    const listener = AppState.addEventListener('change', update)
    return () => listener.remove()
  }, [p.setForeground])

  useEffect(() => {
    if (!choice || stream) return
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!p.busy) p.cancelVersion()
      return true
    })
    return () => sub.remove()
  }, [choice, stream, p.busy, p.cancelVersion])

  if (p.restoring) return <View style={[s.page, { justifyContent: 'center', alignItems: 'center' }]}>
    <SiarrLoadingLogo />
  </View>
  if (p.cancelSwitch) return <SignIn account={p} />
  const surface = p.client && p.discover.visible
    ? { id: 'discover' as const, content: <Discover d={p.discover} />, close: p.discover.close }
    : p.client && tv.visible
      ? { id: 'live' as const, channel: tv.grid.details?.channel ?? tv.channels[0], content: <LiveTv tv={tv} bufferSize={p.library.playerSettings.bufferSize} />, close: tv.close, fullscreen: tv.fullscreen }
      : undefined

  const override = stream?.item.playWith
  const player = typeof override === 'object' ? override.external : override ? null : p.episode.playerSettings.externalPlayer
  if (stream?.externalContainer && Platform.isTV && player !== null && NativeModules.SiarrExternalPlayer) {
    return <ExternalPlayer key={stream.playerKey} p={p} stream={stream} player={player} />
  }
  if (stream) return <VodPlayer key={stream.playerKey} p={p} stream={stream} />
  if (p.transitioning) return <PlaybackTransition cancel={p.cancelTransition} />

  if (choice) return <ScrollView style={s.page} contentContainerStyle={[s.content, !Platform.isTV && {
    paddingTop: Math.max(24, insets.top + 16),
    paddingBottom: Math.max(24, insets.bottom + 16),
    paddingLeft: Math.max(20, insets.left + 16),
    paddingRight: Math.max(20, insets.right + 16)
  }]} keyboardShouldPersistTaps="handled">
    <Text style={s.heading} accessibilityRole="header">{choice.item.name}</Text>
    <Text style={s.note}>Choose version</Text>
    {!!p.message && <Text style={s.text}>{p.message}</Text>}
    {choice.versions.map(version => <Button key={version.id} disabled={p.busy}
      preferred={version.id === (choice.lastId ?? choice.versions[0]?.id)}
      text={version.label + (version.id === choice.lastId ? ' · Last played' : '')}
      action={() => { if (!p.busy) void p.play(choice.item, version.id) }} />)}
    <Button text="Cancel" disabled={p.busy} action={() => { if (!p.busy) p.cancelVersion() }} />
    {p.busy && <Text style={s.note}>Connecting…</Text>}
  </ScrollView>

  if (p.client && p.newProfile && Platform.isTV && Platform.OS === 'android') {
    return <RowSizeWelcome library={p.library} done={p.finishSetup} />
  }
  if (p.client) return <Library artwork={artwork} diagnostics={diagnostics} surface={surface} library={p.library} discover={p.discover.showBrowse} linked={p.discover.linked} live={() => tv.open(false)} iptv={tv} liveConfigured={tv.configured} switchAccount={Platform.isTV ? p.chooseProfile : p.switchAccount}
    access={Platform.isTV && deviceSettings.pin && p.canRemember && p.activeUser?.remember !== 'session' ? p.activeUser?.access : undefined}
    approval={p.foreground && p.activeUser ? p.client.quickConnect : undefined}
    portrait={p.activeUser?.portrait}
    server={p.serverName} changeAccess={p.changeAccess} connection={p.discover.connection}
    logout={p.logout} user={p.activeUser?.user ?? p.serverName} busy={p.busy} message={p.storageError || p.message}
    forceHls={p.forceHls} toggleHls={() => p.setForceHls(!p.forceHls)} />

  return <SignIn account={p} />
}

function PlaybackTransition({ cancel }: { cancel: () => void }) {
  const [showLogo, setShowLogo] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setShowLogo(true), 250)
    return () => clearTimeout(timer)
  }, [])
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      cancel()
      return true
    })
    return () => sub.remove()
  }, [cancel])
  return <View style={{ flex: 1, backgroundColor: 'black', justifyContent: 'center', alignItems: 'center' }}>
    {showLogo && (Platform.isTV ? <SiarrLoadingLogo /> : <ActivityIndicator color="#f2f2f2" size="large" accessibilityLabel="Loading next episode" />)}
  </View>
}

function ExternalPlayer({ p, stream, player }: { p: ReturnType<typeof useProbe>; stream: Stream; player: string }) {
  const [fallback, setFallback] = useState(false)
  useEffect(() => {
    let active = true
    const bridge = NativeModules.SiarrExternalPlayer
    p.client?.diagnostics.record('external')
    const key = String(stream.playerKey)
    async function launch() {
      const opened = await bridge.open(key, player, stream.nativeSource.uri, stream.nativeSource.headers.Authorization,
        stream.externalContainer, stream.item.name, Math.round(stream.position * 1000), Math.round((stream.item.duration ?? 0) * 1000))
        .catch(() => false)
      if (!active) return
      if (!opened) return setFallback(true)
      p.frameReady()
      stream.playing()
      const position = await bridge.result(key).catch(() => null)
      if (!active) return
      if (typeof position === 'number') stream.progress(position / 1000, false, true)
      void p.finish()
    }
    void launch()
    return () => { active = false; bridge.release(key) }
  }, [stream, player])
  if (fallback) return <VodPlayer p={p} stream={stream} />
  return <View style={s.page}><ActivityIndicator /><Text style={s.note}>Opening external player…</Text></View>
}

function VodPlayer({ p, stream }: { p: ReturnType<typeof useProbe>; stream: Stream }) {
  const host = useRef<View>(null)
  const ref = useRef<VideoRef>(null)
  const mpvControls = useRef<MpvControls | null>(null)
  const insets = useSafeInsets()
  const iosTouch = Platform.OS === 'ios' && !Platform.isTV
  const mobileTouch = !Platform.isTV
  const androidTouch = Platform.OS === 'android' && !Platform.isTV
  useImmersivePlayback(androidTouch)
  useEffect(() => {
    if (Platform.OS === 'ios') void NativeModules.SiarrCodecs?.configureAudioSession?.().catch(() => {})
  }, [stream.playerKey])
  const [mpv, setMpv] = useState(() => !!(Platform.isTV && mpvAvailable && !stream.item.playWith && stream.mpvContainer && p.episode.playerSettings.preferMpv))
  useEffect(() => { p.client?.diagnostics.record(mpv ? 'mpv' : 'media3') }, [mpv, p.client])
  const position = useRef(stream.item.resume)
  const [retryStereo, setRetryStereo] = useState(false)
  const [audioRevision, setAudioRevision] = useState(0)
  const [mpvOutput, setMpvOutput] = useState('')
  const retryPosition = useRef<number | undefined>(undefined)
  const notPlaying = useRef(stream.startPaused)
  const [paused, setPaused] = useState(stream.startPaused)
  const [elapsed, setElapsed] = useState(Math.floor(position.current))
  const [duration, setDuration] = useState(stream.item.duration ?? 0)
  const [ready, setReady] = useState(false)
  const [inset, setInset] = useState(0)
  const { speed, scale } = p.episode
  const [buffered, setBuffered] = useState(0)
  useEffect(() => { setBuffered(0) }, [audioRevision, retryStereo])
  const [buffering, setBuffering] = useState(false)
  const [video, setVideo] = useState<{ width: number; height: number }>()
  const [viewport, setViewport] = useState({ width: 0, height: 0 })
  const fit = videoFit(scale, video, viewport)
  // Android maps resizeMode="none" to fit. Give the native surface its actual pixel size.
  const unscaled = fit === 'none' && video && video.width > 0 && video.height > 0
    ? { width: video.width / PixelRatio.get(), height: video.height / PixelRatio.get() } : undefined
  const resizeMode = fit === 'crop' ? 'cover' : fit === 'fill' ? 'stretch' : 'contain'
  const active = useRef(true)
  useLayoutEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  const inPiP = usePictureInPicture(() => { if (active.current) setPaused(true) })
  useEffect(() => {
    if (!androidTouch) return
    setAndroidAutoPiP(!paused && ready && !mpv, video?.width, video?.height)
    return () => setAndroidAutoPiP(false)
  }, [androidTouch, paused, ready, mpv, video?.width, video?.height])
  const [changingTrack, setChangingTrack] = useState(false)
  const [trackMessage, setTrackMessage] = useState('')
  const trackLock = useRef(false)
  const subtitle = stream.subtitleTracks.find(track => track.index === stream.selection.subtitle)
  const appearance = captionStyle(p.episode.playerSettings, stream.hdrPlayback)
  useEffect(() => {
    if (Platform.OS !== 'android' || !ready || !stream.subtitleUri || stream.loadAss || !viewport.height) return
    const tag = findNodeHandle(host.current)
    if (!tag) return
    const height = PixelRatio.getPixelSizeForLayoutSize(viewport.height)
    const surface = unscaled ? PixelRatio.getPixelSizeForLayoutSize(unscaled.height) : height
    const visible = Math.min(surface, height)
    const size = Math.min(height * appearance.size / 540, visible / 4)
    const padding = Math.max(inset ? inset + 8 : 0, height * appearance.margin / 100)
    const colours = subtitleColours(appearance)
    NativeModules.SiarrCodecs.styleSubtitles(tag, size, padding, processColor(colours.text),
      processColor(colours.background), appearance.edge, processColor(colours.edge),
      appearance.bold, appearance.italic, appearance.backgroundStyle, appearance.outlineWidth)
  }, [ready, stream.subtitleUri, appearance, viewport.height, viewport.width, unscaled?.height, resizeMode, inset])
  const subtitleTitle = 'Siarr WebVTT ' + stream.playerKey + ' ' + subtitle?.index
  const delay = p.episode.subtitleDelay
  const [iosCues, setIosCues] = useState<VttCue[]>([])
  const [captionText, setCaptionText] = useState('')
  const iosCuesRef = useRef<VttCue[]>([])
  iosCuesRef.current = iosCues
  const delayRef = useRef(delay ?? 0)
  delayRef.current = delay ?? 0
  useEffect(() => {
    if (Platform.OS !== 'ios' || !stream.subtitleUri || stream.burn) {
      setIosCues([])
      setCaptionText('')
      return
    }
    const controller = new AbortController()
    void fetch(stream.subtitleUri, { headers: stream.nativeSource.headers, signal: controller.signal })
      .then(res => (res.ok ? res.text() : ''))
      .then(text => {
        if (controller.signal.aborted) return
        const parsed = parseWebVtt(text)
        setIosCues(parsed)
        setCaptionText(activeCues(parsed, position.current, delayRef.current))
      })
      .catch(() => { if (!controller.signal.aborted) { setIosCues([]); setCaptionText('') } })
    return () => controller.abort()
  }, [stream.subtitleUri, stream.burn, stream.nativeSource.headers])
  useEffect(() => {
    if (Platform.OS !== 'ios' || !iosCues.length) return
    setCaptionText(activeCues(iosCues, position.current, delay ?? 0))
  }, [iosCues, delay])
  const [delayError, setDelayError] = useState(false)
  const appliedDelay = useRef(0)
  const assDelay = useRef(delay)
  assDelay.current = delay
  const [assTag, setAssTag] = useState<number>()
  const [assError, setAssError] = useState(false)
  useEffect(() => {
    const tag = findNodeHandle(host.current)
    if (!ready || !stream.loadAss || !tag) return
    const controller = new AbortController()
    const { signal } = controller
    setAssError(false)
    void stream.loadAss(signal).then(async script => {
      if (signal.aborted) return
      const attached = await NativeModules.SiarrAss.attach(tag, script, assDelay.current ?? 0)
      if (signal.aborted) return
      if (attached) setAssTag(tag)
      else setAssError(true)
    }).catch(() => { if (!signal.aborted) setAssError(true) })
    return () => {
      controller.abort()
      NativeModules.SiarrAss.detach(tag)
      setAssTag(undefined)
    }
  }, [stream, ready, retryStereo])
  async function syncDelay() {
    if (!active.current || delay === undefined || delay === appliedDelay.current || Platform.OS !== 'android') return
    if (stream.loadAss && !assTag) return
    appliedDelay.current = delay
    const applied = await (stream.loadAss ? NativeModules.SiarrAss.delay(assTag, delay)
      : NativeModules.SiarrCodecs.setSubtitleDelay(subtitleTitle, delay)).catch(() => false)
    if (active.current && appliedDelay.current === delay) setDelayError(!applied)
  }
  useEffect(() => { if (ready) void syncDelay() }, [ready, delay, assTag])
  const buffer = p.episode.playerSettings.bufferSize
  const source = useMemo(() => {
    const meta = iosTouch ? {
      title: stream.item.name,
      subtitle: stream.versionLabel || undefined,
      imageUri: (stream.item as { poster?: string; backdrop?: string }).poster || (stream.item as { backdrop?: string }).backdrop
    } : undefined
    const video = Platform.OS === 'android' ? { ...stream.nativeSource,
      bufferConfig: { maxHeapAllocationPercent: { Small: .2, Medium: .3, Large: .4 }[buffer] }
    } : meta ? { ...stream.nativeSource, metadata: meta } : stream.nativeSource
    if (Platform.OS !== 'android' || !stream.subtitleUri || !subtitle || stream.loadAss) return video
    const textTracks: TextTracks = [{
      title: subtitleTitle, language: subtitle.language as TextTracks[number]['language'],
      type: TextTrackType.VTT, uri: stream.subtitleUri
    }]
    return { ...video, textTracks }
  }, [stream, subtitle, subtitleTitle, buffer, iosTouch])

  async function changeBoost(db: number) {
    const tag = findNodeHandle(host.current)
    if (!tag || !ready || p.busy || trackLock.current || !active.current) return
    trackLock.current = true
    try {
      const saved = await p.library.savePlayerSettings({ ...p.episode.playerSettings, centreBoostDb: db })
      if (!saved || !active.current) return 'Could not save the audio setting.'
      if (mpv) {
        if ((stream.mpvAudio?.channels ?? 0) < 6) return 'Saved for surround audio. This track has fewer than six channels.'
        const updated = await mpvControls.current?.boost().catch(() => false)
        if (!active.current) return
        if (updated) return 'Centre channel boost updated.'
        // Going to or from Dolby passthrough requires a fresh decoder chain.
        setMpvOutput('')
        setReady(false)
        setAudioRevision(value => value + 1)
        return 'Centre channel boost saved.'
      }
      const result = await NativeModules.SiarrCodecs.centreBoost(tag, db).catch(() => null)
      if (!active.current) return
      if (result === 'restart') {
        // Fallback would pick this same device decoder on restart. Leave the video playing.
        if (db > 0 && p.episode.playerSettings.audioDecoder === 'fallback') {
          return 'Saved. Choose Dynamic or Preferred in Audio output to boost this track.'
        }
        const time = await ref.current?.getCurrentPosition().catch(() => position.current)
        if (!active.current) return
        retryPosition.current = time ?? position.current
        appliedDelay.current = 0
        setReady(false)
        setAudioRevision(value => value + 1)
      } else if (result === 'stereo') return 'Saved for surround audio. This track has fewer than six channels.'
      else if (result !== 'updated') return 'Saved. Live adjustment is unavailable on this track.'
      return 'Centre channel boost updated.'
    } finally { trackLock.current = false }
  }

  async function selectTrack(selection: TrackSelection) {
    if (p.busy || trackLock.current || !active.current) return
    trackLock.current = true
    setChangingTrack(true)
    setTrackMessage('')
    try {
      const time = await ref.current?.getCurrentPosition().catch(() => position.current)
      if (!active.current) return
      position.current = time ?? position.current
      stream.progress(position.current, paused, true)
      await p.selectTrack(selection)
    } catch {
      if (active.current) setTrackMessage('Track change failed. Try again.')
    } finally {
      trackLock.current = false
      setChangingTrack(false)
    }
  }

  return <View ref={host} collapsable={false} style={{ flex: 1, backgroundColor: 'black', overflow: 'hidden', alignItems: 'center', justifyContent: 'center' }}
    onLayout={event => setViewport(event.nativeEvent.layout)}>
    {mpv ? <MpvSurface key={audioRevision} start={position.current} onOutput={setMpvOutput} stream={stream} controls={mpvControls} paused={paused} rate={speed} resizeMode={resizeMode}
      style={unscaled ?? StyleSheet.absoluteFill} buffer={{ Small: 0, Medium: 1, Large: 2 }[buffer]}
      onReady={(length, width, height) => {
        p.frameReady()
        if (width && height) setVideo({ width, height })
        p.episode.loaded(length || duration)
        if (length) setDuration(length)
        setReady(true)
        notPlaying.current = paused
        stream.playing(paused)
      }}
      onProgress={(time, held, ahead, waiting) => {
        setBuffering(waiting)
        setBuffered(Math.floor(ahead))
        const changed = held !== notPlaying.current
        notPlaying.current = held
        position.current = time
        setElapsed(Math.floor(time))
        const jump = p.episode.progress(time, held, changed)
        if (jump !== undefined) mpvControls.current?.seek(jump)
      }}
      onEnd={() => { void p.episode.ended() }}
      onFallback={() => {
        if (stream.requiresMpvAudio) {
          // ExoPlayer would play the file default. Have Jellyfin mux the same track instead.
          void p.finish('mpv')
          return
        }
        retryPosition.current = position.current
        setReady(false)
        setBuffering(false)
        setTrackMessage('MPV unavailable. Continuing in ExoPlayer.')
        p.client?.diagnostics.record('failure')
        setMpv(false)
      }} /> : <Video key={audioRevision * 2 + Number(retryStereo)} ref={ref}
      bufferingStrategy={Platform.OS === 'android' ? BufferingStrategyType.DEPENDING_ON_MEMORY : undefined}
      preferredForwardBufferDuration={Platform.OS === 'ios' ? { Small: 15, Medium: 30, Large: 60 }[buffer] : undefined}
      source={source} rate={speed} resizeMode={resizeMode} paused={paused || (!!stream.fileAudio && !ready)}
      style={unscaled ?? StyleSheet.absoluteFill} controls={false} focusable={false}
      ignoreSilentSwitch="ignore"
      playInBackground={mobileTouch} playWhenInactive={mobileTouch}
      enterPictureInPictureOnLeave={iosTouch}
      showNotificationControls={iosTouch}
      preventsDisplaySleepDuringVideoPlayback
      selectedTextTrack={Platform.OS === 'android' && stream.subtitleUri && !stream.loadAss
        ? { type: SelectedTrackType.TITLE, value: subtitleTitle }
        : { type: SelectedTrackType.DISABLED }}
      onLoad={async ({ duration, naturalSize }) => {
        p.client?.diagnostics.record('loaded')
        // Start paused so the file default cannot be heard or reported while the renderer changes.
        if (stream.fileAudio) {
          const tag = findNodeHandle(host.current)
          const { codec, language, channels, count } = stream.fileAudio
          let selected = false
          for (let attempt = 0; tag && active.current && attempt < 16; attempt++) {
            const result = await NativeModules.SiarrCodecs.selectFileAudio(tag, codec, language, channels, count, attempt === 0)
              .catch(() => null)
            if (result !== 'pending') {
              selected = result === 'selected'
              break
            }
            await new Promise(resolve => setTimeout(resolve, 80))
          }
          if (!active.current) return
          if (!selected) {
            void p.finish('track')
            return
          }
        }
        // Apply the offset before the initial resume seek so earlier cues are buffered too.
        if (stream.imageSubtitle) {
          const tag = findNodeHandle(host.current)
          const { ordinal, count, kind } = stream.imageSubtitle
          const applied = tag && await NativeModules.SiarrCodecs.imageSubtitle(tag, ordinal, count, appearance.imageOpacity, kind)
            .catch(() => false)
          if (!active.current) return
          if (!applied) setTrackMessage('Image subtitles unavailable. Choose Server render in Subtitles.')
        }
        if (delay) await syncDelay()
        if (!active.current) return
        setVideo(naturalSize)
        p.episode.loaded(duration)
        if (Number.isFinite(duration) && duration > 0) setDuration(duration)
        setReady(true)
        position.current = retryPosition.current ?? stream.item.resume
        retryPosition.current = undefined
        if (position.current) ref.current?.seek(position.current)
        if (stream.startPaused) stream.playing(true)
      }}
      onPlaybackStateChanged={async ({ isPlaying }) => {
        if (!active.current || (stream.fileAudio && !ready)) return
        notPlaying.current = !isPlaying
        if (isPlaying) stream.playing()
        else {
          const time = await ref.current?.getCurrentPosition().catch(() => position.current)
          if (!active.current || !notPlaying.current) return
          position.current = time ?? position.current
          stream.progress(position.current, true, true)
        }
      }}
      onBuffer={({ isBuffering }) => { if (active.current) setBuffering(isBuffering) }}
      onProgress={({ currentTime, playableDuration }) => {
        if (!active.current || (stream.fileAudio && !ready)) return
        if (Number.isFinite(playableDuration)) setBuffered(Math.floor(playableDuration))
        position.current = currentTime
        setElapsed(Math.floor(currentTime))
        if (Platform.OS === 'ios' && iosCuesRef.current.length) {
          const nextCue = activeCues(iosCuesRef.current, currentTime, delayRef.current)
          setCaptionText(old => old === nextCue ? old : nextCue)
        }
        const jump = p.episode.progress(currentTime, notPlaying.current)
        if (jump !== undefined) ref.current?.seek(jump)
      }}
      onSeek={({ currentTime }) => {
        if (!active.current || (stream.fileAudio && !ready)) return
        position.current = currentTime
        setElapsed(Math.floor(currentTime))
        if (Platform.OS === 'ios' && iosCuesRef.current.length) {
          const nextCue = activeCues(iosCuesRef.current, currentTime, delayRef.current)
          setCaptionText(old => old === nextCue ? old : nextCue)
        }
        p.episode.progress(currentTime, notPlaying.current, true)
      }}
      onEnd={() => { if (active.current) void p.episode.ended() }}
      onReadyForDisplay={() => { if (active.current) p.frameReady() }}
      onError={({ error }) => {
        p.client?.diagnostics.record('failure')
        if (!active.current) return
        if (Platform.OS === 'ios') {
          const denied = error.domain === 'NSURLErrorDomain' && error.code === -1013
          void p.finish(denied ? 'access' : error.domain === 'NSURLErrorDomain' ? 'network' : 'decode')
          return
        }
        // The native listener remembers the failed output until the route or settings change.
        if (!retryStereo && (error.errorCode === '25001' || error.errorCode === '25002')) {
          if (stream.nativeAc3) {
            void p.finish('audio')
            return
          }
          // An MPV handoff can already have a pending seek before ExoPlayer
          // loads. Only retryStereo determines whether we tried stereo.
          retryPosition.current ??= ready ? position.current : stream.item.resume
          appliedDelay.current = 0
          setReady(false)
          setTrackMessage('Surround output unavailable. Playing in stereo.')
          setRetryStereo(true)
          return
        }
        // RN video 6.20 prefixes Media3 codes with "2" and does not bridge HTTP responseCode.
        const status = 'responseCode' in error && typeof error.responseCode === 'number' ? error.responseCode : undefined
        const access = status === 401 || status === 403 || (status === undefined && error.errorCode === '22004' &&
          /(?:^|\n)Caused by: androidx\.media3\.datasource\.HttpDataSource\$InvalidResponseCodeException: Response code: (401|403)(?:\r?\n|$)/.test(error.errorStackTrace ?? ''))
        if (access) void p.finish('access')
        else if (error.errorCode === '22002') void p.finish('network')
        else if (error.errorCode === '22001' || error.errorCode === '22004' || error.errorCode === '22007') void p.finish('network')
        else void p.finish('decode')
      }} />}
    {Platform.OS === 'ios' && !!captionText && (() => {
      const colours = subtitleColours(appearance)
      const baseHeight = viewport.height || 390
      const fontSize = Math.max(13, Math.min(44, Math.round(baseHeight * appearance.size / 540)))
      const insetDp = inset / PixelRatio.get()
      const bottomMargin = Math.max(insetDp ? insetDp + 10 : insets.bottom + 14, baseHeight * appearance.margin / 100)
      const boxed = appearance.backgroundStyle === 'Boxed'
      const stroke = Math.max(1, (appearance.outlineWidth || 2) / 2)
      const glyph = {
        fontSize, lineHeight: Math.round(fontSize * 1.28),
        fontWeight: appearance.bold ? '700' : '500', fontStyle: appearance.italic ? 'italic' : 'normal'
      } as const
      const outlineOffsets = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]] as const
      return <View pointerEvents="none" style={[s.captionWrap, {
        bottom: bottomMargin,
        left: boxed ? 0 : Math.max(20, insets.left + 14),
        right: boxed ? 0 : Math.max(20, insets.right + 14)
      }]}>
        <View style={[s.captionBox,
          appearance.backgroundStyle !== 'None' && { backgroundColor: colours.background },
          boxed && { width: '100%', maxWidth: '100%', borderRadius: 0 }]}>
          {appearance.edge === 'Outline' && outlineOffsets.map(([dx, dy], idx) =>
            <Text key={idx} accessible={false} style={[s.captionText, glyph, {
              position: 'absolute', left: 10 + dx * stroke, right: 10 - dx * stroke, top: 4 + dy * stroke,
              color: colours.edge
            }]}>{captionText}</Text>)}
          <Text style={[s.captionText, glyph, { color: colours.text },
            appearance.edge === 'Shadow' && {
              textShadowColor: colours.edge, textShadowRadius: 3, textShadowOffset: { width: 1.5, height: 1.5 }
            }]}>{captionText}</Text>
        </View>
      </View>
    })()}
    <PlaybackControls mpv={mpv} mpvOutput={mpvOutput} host={host} changeBoost={changeBoost} stream={stream} videoSize={video} episode={p.episode} ready={ready} busy={p.busy || changingTrack}
      inPiP={inPiP}
      enterPiP={iosTouch ? () => ref.current?.enterPictureInPicture?.()
        : androidTouch && !mpv && isAndroidPiPSupported() ? () => { void enterAndroidPiP(video?.width, video?.height) } : undefined}
      message={trackMessage || (assError ? 'Styled subtitles unavailable. Choose Server render or Plain text.' : delayError ? 'Subtitle delay unavailable for this track.' : p.message)} elapsed={elapsed} duration={duration}
      paused={paused} setPaused={setPaused} selectTrack={selectTrack} onInset={setInset}
      foreground={p.foreground} buffered={buffered} buffering={buffering}
      exit={() => { if (active.current) void p.finish() }} seek={time => {
        if (!active.current) return
        // Repeated remote presses can arrive before the next native progress event.
        setElapsed(Math.floor(time))
        if (mpv) mpvControls.current?.seek(time)
        else ref.current?.seek(time)
      }} />
  </View>
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: '#050506' },
  content: { padding: 40, gap: 12, maxWidth: 800, width: '100%', alignSelf: 'center' },
  heading: { fontSize: 38, fontWeight: '700', color: 'white' },
  note: { fontSize: 16, color: '#f2f2f2', marginBottom: 12 },
  text: { fontSize: 18, color: 'white' },
  control: { backgroundColor: '#242426', padding: 14, fontSize: 18, color: 'white', borderRadius: 25 },
  focus: { backgroundColor: '#f2f2f2' },
  captionWrap: { position: 'absolute', alignItems: 'center', zIndex: 1 },
  captionBox: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 6, maxWidth: '94%' },
  captionText: { textAlign: 'center' }
})
