import { navigationAction, navigationMotion, navigationPress, navigationTime, type Diagnostics } from './useDiagnostics'
import type { NavigationPress } from '@siarr/playback/src/diagnostics'
import { mpvAvailable } from './MpvSurface'
import React, { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Animated, AppState, BackHandler, Easing, findNodeHandle, FlatList, I18nManager, Image, Keyboard, Linking, Modal, NativeModules, PixelRatio, Platform, requireNativeComponent, UIManager, type ViewProps,
  Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, ToastAndroid, TVFocusGuideView, TVTextScrollView, useTVEventHandler, useWindowDimensions, View } from 'react-native'
import { scenePalette, scenePreview, useSceneColours, paletteFromPixels, paletteGradient, type SceneSurface } from '@siarr/playback/src/sceneColours'
import { animationLabels, animationModes, clock, durationLabel, defaultPlayerSettings, posterSizes, bufferSizes, segmentLabels, segmentModes, segmentModeLabels, segmentMode, setSegmentMode, videoScales, scaleLabels, oneClickModes, oneClickLabels,
  bitrateLabel, changeBitrate, cycleHistory, mergeSettings, nextUpHelp, settingsTitles, type SettingsSection, type PlayerSettings, type SegmentType, type SegmentMode } from '@siarr/playback/src/controls'
import type { LibraryState } from '@siarr/playback/src/useLibrary'
import type { DiscoverState } from '@siarr/playback/src/useDiscover'
import type { IptvState } from '@siarr/playback/src/useIptv'
import type { AccountInfo, Provider } from '@siarr/playback/src/iptv'
import { orderedLibraries, visibleTab, type Card, type CollectionSort, type Credit, type Shelf, type Tab } from '@siarr/playback/src/library'
import { defaultWallOptions, wallQuickSorts, wallSortLabels, type WallOptions } from '@siarr/playback/src/wall'
import { useWallFacets } from '@siarr/playback/src/useWallFacets'
import type { Access } from '@siarr/playback/src/accounts'
import type { ArtworkState } from './useArtwork'
import { hdrFormats, hdrLabels } from '@siarr/playback/src/videoRange'
import { audioDecoders, audioModes, av1Modes, backdropStyles, cacheSizes, subtitleModes } from '@siarr/playback/src/controls'
import SubtitleEditor from './SubtitleEditor'
import { hasNativeBottomFade, SiarrArtImage, SiarrBottomFade, SiarrFeatheredBackdrop, SiarrIcon, SiarrLoadingLogo, SiarrTrimmedLogo, type IconName } from './Icons'
import { useSafeInsets } from './useSafeInsets'
import { getInstalledAppMeta, useAppUpdater } from './useAppUpdater'

type Props = {
  artwork: ArtworkState
  diagnostics?: Diagnostics
  approval?: import('@siarr/playback').Client['quickConnect']
  server: string
  access?: Access; changeAccess: (mode: Access) => void
  surface?: { id: 'discover' | 'live'; channel?: { logo?: string; brand: string }; content: React.ReactNode; close: () => boolean | void; fullscreen?: boolean }
  library: LibraryState; discover: () => void; linked: boolean; liveConfigured: boolean; live: () => void; iptv?: IptvState; switchAccount: () => void; logout: () => void
  connection: DiscoverState['connection']
  portrait?: string
  user: string; busy: boolean; message: string; forceHls: boolean; toggleHls: () => void
}

const gap = 6
const detailInset = 28
const touch = !Platform.isTV
type CardInfoState = { gridBack?: () => boolean; detailBack?: () => void; active?: () => void; modal: boolean; restore?: () => void }
export const TvNavigation = React.createContext<{
  header: React.RefObject<View | null>
  focused: React.RefObject<boolean>
  register: (selector?: () => void) => void
} | undefined>(undefined)
const CardInfoContext = React.createContext<CardInfoState | undefined>(undefined)

function CardPressable({ buttonRef, onDetails, onQuick, opensPlayer, onPress, onPressIn, onFocus, onBlur, ...props }:
  Omit<React.ComponentProps<typeof Pressable>, 'ref'> & {
    buttonRef?: React.Ref<View>; onDetails?: () => void; onQuick?: () => void; opensPlayer?: boolean
  }) {
  const info = React.useContext(CardInfoContext)
  const details = useRef(onDetails)
  details.current = onDetails
  const showDetails = useRef(() => details.current?.()).current
  const held = useRef(false)
  const node = useRef<View | null>(null)
  function showHeld() {
    if (props.disabled) return
    held.current = true
    if (onQuick) {
      if (info && !touch) info.restore = () => node.current?.requestTVFocus()
      onQuick()
    } else showDetails()
  }
  useEffect(() => () => { if (info?.active === showDetails) info.active = undefined }, [info, showDetails])
  return <Pressable {...props} ref={value => {
    node.current = value
    if (typeof buttonRef === 'function') buttonRef(value)
    else if (buttonRef) buttonRef.current = value
  }}
    accessibilityHint={onDetails ? (opensPlayer ? 'Play. ' : '') + (onQuick ? 'Hold for actions. Press Info for details.' : 'Hold or press Info for details.') : props.accessibilityHint}
    accessibilityActions={onDetails || onQuick ? [...(props.accessibilityActions ?? []), { name: 'longpress', label: onQuick ? 'Open quick menu' : 'Open details' }] : props.accessibilityActions}
    onAccessibilityAction={event => {
      if ((onDetails || onQuick) && event.nativeEvent.actionName === 'longpress') showHeld()
      else props.onAccessibilityAction?.(event)
    }}
    onPressIn={event => { held.current = false; onPressIn?.(event) }}
    onLongPress={onDetails || onQuick ? showHeld : undefined}
    onPress={event => {
      if (!held.current) {
        navigationAction(navigationPress('select'), 'open')
        onPress?.(event)
      }
    }}
    onFocus={event => { if (info) info.active = onDetails ? showDetails : undefined; onFocus?.(event) }}
    onBlur={event => { if (info?.active === showDetails) info.active = undefined; onBlur?.(event) }} />
}

export function touchColumns(width: number, size: PlayerSettings['posterSize'] = 'Medium') {
  const target = size === 'Small'
    ? (width < 680 ? 96 : 118)
    : size === 'Large'
      ? (width < 680 ? 168 : 186)
      : (width < 680 ? 124 : 150)
  return Math.max(2, Math.round(width / target))
}

export const interfaceSettings = React.createContext(defaultPlayerSettings)
const fallbackLanguages: Record<string, string> = {
  profile: 'Jellyfin profile', any: 'Any language', eng: 'English', fra: 'French', deu: 'German', spa: 'Spanish',
  ita: 'Italian', por: 'Portuguese', nld: 'Dutch', dan: 'Danish', fin: 'Finnish', swe: 'Swedish', nor: 'Norwegian',
  pol: 'Polish', ces: 'Czech', tur: 'Turkish', rus: 'Russian', ukr: 'Ukrainian', ara: 'Arabic', hin: 'Hindi',
  jpn: 'Japanese', kor: 'Korean', zho: 'Chinese', yue: 'Cantonese'
}

const notices = {
  audio: 'Media3 audio and FFmpeg', av1: 'AV1 decoder · dav1d', ass: 'ASS / SSA subtitles', hdr: 'HDR and Dolby Vision',
  ffmpeg: 'FFmpeg licensing', apache: 'Apache License 2.0', lgpl: 'GNU LGPL 2.1', gpl: 'GNU GPL 2.0'
}
type Notice = keyof typeof notices

function NoticeReader({ id, close }: { id: Notice; close: () => void }) {
  const [content, setContent] = useState<string>()
  const [height, setHeight] = useState(0)
  const [total, setTotal] = useState(0)
  const [offset, setOffset] = useState(0)
  const scroll = useRef<ScrollView>(null)
  useEffect(() => {
    let active = true
    NativeModules.SiarrCodecs.componentNotice(id).then((text: string | null) => {
      if (active) setContent(text ?? '')
    }).catch(() => { if (active) setContent('') })
    return () => { active = false }
  }, [id])
  const end = Math.max(0, total - height)
  function page(direction: number) {
    const y = Math.min(end, Math.max(0, offset + direction * Math.max(24, height - 32)))
    setOffset(y)
    scroll.current?.scrollTo({ y, animated: false })
  }
  return <View style={[s.accountPanel, s.accountContent, { width: 620, height: '95%' }]}>
    <Text style={s.accountName} accessibilityRole="header">{notices[id]}</Text>
    <ScrollView ref={scroll} style={s.grow} focusable={false} scrollEnabled={false}
      onLayout={event => setHeight(event.nativeEvent.layout.height)} onContentSizeChange={(_, h) => setTotal(h)}>
      <Text style={s.copy}>{content === undefined ? 'Loading…' : content || 'This notice is unavailable in this build.'}</Text>
    </ScrollView>
    <View style={s.settingsRow}>
      <Action label="‹ About" preferred onPress={close} />
      {end > 0 && <>
        <Action label="Page up" disabled={!offset} onPress={() => page(-1)} />
        <Action label="Page down" disabled={offset >= end} onPress={() => page(1)} />
        <Text style={s.hint}>{Math.round((offset + height) * 100 / total)}%</Text>
      </>}
    </View>
  </View>
}

type Approval = NonNullable<Props['approval']>
const approvalMessages = {
  checking: 'Checking Quick Connect…',
  ready: 'Enter the six digits shown on your other device. Only approve a sign-in you started.',
  disabled: 'Quick Connect is disabled on this Jellyfin server.',
  unavailable: 'Could not check Quick Connect. Check your connection and try again.',
  sending: 'Waiting for Jellyfin. Leaving this screen cannot undo a sign-in already approved.',
  approved: 'Sign-in approved. Continue on your other device.',
  invalid: 'That code is invalid or has expired. Check the code on your other device.',
  denied: 'Jellyfin denied approval. Check your account and Quick Connect settings.',
  unknown: 'Approval could not be confirmed. Check the other device before trying again.'
}

function DiagnosticSettings({ info, server, forceHls, toggleHls, close }: {
  info: Diagnostics; server: string; forceHls: boolean; toggleHls: () => void; close: () => void
}) {
  const [report, setReport] = useState<ReturnType<Diagnostics['preview']>>()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])
  async function change(action: 'debug' | 'reports' | 'dismiss') {
    if (busy) return
    setBusy(true)
    setMessage('')
    try { await info.update(action) }
    catch { setMessage('Could not save this setting.') }
    finally { setBusy(false) }
  }
  async function send() {
    if (!report || request.current) return
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setMessage('')
    try {
      const result = await report.send(controller.signal)
      if (controller.signal.aborted) return
      if (result === 'forbidden') {
        setMessage('This Jellyfin server does not allow client log uploads.')
        return
      }
      setReport(undefined)
      if (info.pending) await info.update('dismiss')
      setMessage('Report sent to ' + server + '.')
    } catch {
      if (!controller.signal.aborted) setMessage('Could not confirm delivery. Check your server and try again.')
    } finally {
      request.current = null
      setBusy(false)
    }
  }
  function review() {
    if (busy) return
    setReport(info.preview(info.pending))
    setMessage('')
  }
  return <>
    <Text style={s.accountName} accessibilityRole="header">{report ? 'Review report' : 'App diagnostics'}</Text>
    {!!message && <Text style={s.hint} accessibilityLiveRegion="polite">{message}</Text>}
    {report ? <>
      <Text style={s.hint}>Your signed-in account will send this text to the administrator of {server}.</Text>
      <TVTextScrollView style={{ maxHeight: 220 }}><Text style={s.copy}>{report.body}</Text></TVTextScrollView>
      <Action label="Cancel" preferred disabled={busy} onPress={() => { setReport(undefined); setMessage('') }} />
      <Action label={busy ? 'Sending…' : 'Send to Jellyfin'} disabled={busy} onPress={send} />
    </> : info.pending ? <>
      <Text style={s.copy}>Siarr closed unexpectedly.</Text>
      <Text style={s.hint}>Review the crash summary before deciding whether to send it to {server}.</Text>
      <Action label="Review crash report" preferred onPress={review} disabled={busy} />
      <Action label="Discard report" disabled={busy} onPress={() => void change('dismiss')} />
    </> : <>
      <Action label={'Debug logging · ' + (info.debug ? 'On' : 'Off')} preferred selected={info.debug}
        onPress={() => void change('debug')} />
      <Text style={s.hint}>Include D-pad timings and playback events. Turning this off clears the log.</Text>
      <Action label={'Crash reports · ' + (info.reports ? 'On' : 'Off')} selected={info.reports}
        onPress={() => void change('reports')} />
      <Text style={s.hint}>Offer to review a crash summary next time you open this profile. Nothing is sent automatically.</Text>
      <Action label="Review app log" onPress={review} />
      <Text style={s.settingHint}>Keeps 24 app events and up to 80 debug key timings in memory.</Text>
      <Action label={'Force HLS · ' + (forceHls ? 'On' : 'Off')} selected={forceHls}
        disabled={busy} onPress={toggleHls} />
      <Text style={s.settingHint}>Testing only: forces 1 Mbps HLS transcode for this session.</Text>
    </>}
    {!report && <View style={s.settingsFooter}><Action label="‹ About" onPress={close} /></View>}
  </>
}

function formatLiveOffset(minutes: number) {
  if (minutes === 0) return '0 min'
  const sign = minutes > 0 ? '+' : '−'
  const abs = Math.abs(minutes)
  const h = Math.floor(abs / 60)
  const m = abs % 60
  return sign + (h ? h + 'h' + (m ? ' ' + m + 'm' : '') : m + 'm')
}

function formatLiveAccount(info?: AccountInfo) {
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

function formatPlaylistAge(now: number, time: number) {
  const minutes = Math.floor((now - time) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return minutes + ' min ago'
  if (minutes < 1440) return Math.floor(minutes / 60) + 'h ago'
  return Math.floor(minutes / 1440) + 'd ago'
}

function LiveTvSettings({ tv, close, backRef }: {
  tv: IptvState; close: () => void; backRef: React.MutableRefObject<(() => boolean) | undefined>
}) {
  const [subView, setSubView] = useState<'main' | 'categories' | 'groups' | 'account' | 'disconnect'>('main')
  const [reorderingCats, setReorderingCats] = useState(false)
  const moveButtons = useRef(new Map<string, View>())
  const pendingFocus = useRef<string | undefined>(undefined)

  // Manual XC account form state (only used when !tv.managed)
  const initialDraft = tv.providerDraft()
  const [serverUrl, setServerUrl] = useState(initialDraft?.serverUrl ?? '')
  const [username, setUsername] = useState(initialDraft?.username ?? '')
  const [password, setPassword] = useState(initialDraft?.password ?? '')
  const [streamFormat, setStreamFormat] = useState<Provider['streamFormat']>(initialDraft?.streamFormat ?? 'AUTO')
  const [customEpgUrl, setCustomEpgUrl] = useState(initialDraft?.customEpgUrl ?? '')
  const [remember, setRemember] = useState(!!initialDraft && tv.savedLogin)
  const [savingAccount, setSavingAccount] = useState(false)
  const [accountFailed, setAccountFailed] = useState(false)

  useEffect(() => {
    tv.loadForSettings()
  }, [])

  useEffect(() => {
    if (subView === 'account' && !tv.managed) {
      const draft = tv.providerDraft()
      setServerUrl(draft?.serverUrl ?? '')
      setUsername(draft?.username ?? '')
      setPassword(draft?.password ?? '')
      setStreamFormat(draft?.streamFormat ?? 'AUTO')
      setCustomEpgUrl(draft?.customEpgUrl ?? '')
      setRemember(!!draft && tv.savedLogin)
      setAccountFailed(false)
    }
  }, [subView, tv.managed])

  useEffect(() => {
    backRef.current = () => {
      if (subView === 'main') return false
      setReorderingCats(false)
      setSubView('main')
      return true
    }
    return () => { backRef.current = undefined }
  }, [subView, backRef])

  useEffect(() => {
    const target = pendingFocus.current
    if (!target) return
    const frame = requestAnimationFrame(() => {
      moveButtons.current.get(target)?.requestTVFocus()
      pendingFocus.current = undefined
    })
    return () => cancelAnimationFrame(frame)
  }, [tv.categories, tv.channelGroups])

  const offsetOptions = React.useMemo(() => {
    const list: { value: string; label: string }[] = []
    for (let m = -tv.guideOffsetLimit; m <= tv.guideOffsetLimit; m += 30) {
      list.push({ value: String(m), label: formatLiveOffset(m) })
    }
    return list
  }, [tv.guideOffsetLimit])

  const refreshOptions = [
    { value: '0', label: 'Manual' },
    { value: '6', label: 'Every 6 hours' },
    { value: '12', label: 'Every 12 hours' },
    { value: '24', label: 'Every 24 hours' }
  ] as const

  const managedFormatOptions = [
    { value: 'manager', label: 'Manager' },
    { value: 'AUTO', label: 'Auto' },
    { value: 'TS', label: 'MPEG-TS' },
    { value: 'HLS', label: 'HLS' },
    { value: 'FMP4', label: 'fMP4' }
  ] as const

  const manualFormatOptions = [
    { value: 'AUTO', label: 'Auto' },
    { value: 'TS', label: 'MPEG-TS' },
    { value: 'HLS', label: 'HLS' },
    { value: 'FMP4', label: 'fMP4' }
  ] as const

  const accountSummary = formatLiveAccount(tv.accountInfo)
  const shownCategories = tv.categories.filter(c => !tv.hidden.has(c.id)).length
  const playlistStatus = tv.playlistTime > 0
    ? `Updated ${formatPlaylistAge(tv.grid.currentTime, tv.playlistTime)} · ${tv.channelCount} ${tv.channelCount === 1 ? 'channel' : 'channels'}` +
      (tv.loadingGuide ? ' · Updating guide…'
        : tv.programmeCount !== undefined ? ` · ${tv.programmeCount} ${tv.programmeCount === 1 ? 'programme' : 'programmes'}` : '')
    : tv.busy ? 'Loading Live TV…' : undefined

  function moveItem(kind: 'cat' | 'grp', index: number, delta: number, list: readonly { id: string }[]) {
    const to = index + delta
    if (tv.busy || !list[to]) return
    const id = list[index].id
    pendingFocus.current = `${kind}:${id}:${list[to + delta] ? delta : -delta}`
    if (kind === 'cat') tv.moveCategory(index, delta)
    else tv.moveGroup(index, delta)
  }

  if (subView === 'disconnect') {
    return <>
      <Text style={s.accountName} accessibilityRole="header">Disconnect Live TV?</Text>
      <Text style={s.settingHint}>{tv.savedLogin
        ? 'Disconnects Live TV and forgets saved provider credentials on this device.'
        : 'Disconnects the current Live TV session.'}</Text>
      <View style={s.settingsFooter}>
        <Action label={tv.savedLogin ? 'Disconnect & forget' : 'Disconnect'} primary disabled={tv.busy} onPress={() => {
          tv.disconnect()
          setSubView('main')
        }} />
        <Action label="Cancel" preferred onPress={() => setSubView('main')} />
      </View>
    </>
  }

  if (subView === 'account') {
    if (tv.managed) {
      return <>
        <Text style={s.accountName} accessibilityRole="header">XC Account</Text>
        <Text style={s.copy}>Managed by Siarr Manager</Text>
        {!!accountSummary && <Text style={s.settingHint}>{accountSummary}</Text>}
        {!!playlistStatus && <Text style={s.settingHint}>{playlistStatus}</Text>}
        <Action label={tv.loadingGuide ? 'Syncing…' : 'Sync playlist & EPG'} preferred disabled={tv.busy || tv.loadingGuide} onPress={tv.refresh} />
        <View style={s.settingsFooter}>
          <Action label="‹ Live TV" onPress={() => setSubView('main')} />
        </View>
      </>
    }
    const locked = savingAccount || tv.busy
    const hasExisting = !!tv.providerDraft()
    return <>
      <Text style={s.accountName} accessibilityRole="header">{hasExisting ? 'Edit XC Account' : 'Connect XC Account'}</Text>
      <Text style={s.settingHint}>Enter Xtream provider details.</Text>
      <Text style={s.settingLabel}>Server URL</Text>
      <TextInput style={[s.searchInput, { flex: 0 }]} value={serverUrl} onChangeText={setServerUrl}
        editable={!locked} placeholder="http://provider:port" placeholderTextColor="#999" autoCapitalize="none" autoCorrect={false} />
      <Text style={s.settingLabel}>Username</Text>
      <TextInput style={[s.searchInput, { flex: 0 }]} value={username} onChangeText={setUsername}
        editable={!locked} placeholder="Username" placeholderTextColor="#999" autoCapitalize="none" autoCorrect={false} />
      <Text style={s.settingLabel}>Password</Text>
      <TextInput style={[s.searchInput, { flex: 0 }]} value={password} onChangeText={setPassword}
        editable={!locked} placeholder="Password" placeholderTextColor="#999" secureTextEntry autoCapitalize="none" autoCorrect={false} />
      <SettingDropdown label="Stream format" value={streamFormat} options={manualFormatOptions}
        disabled={locked} onChange={setStreamFormat} />
      <Text style={s.settingLabel}>Custom EPG URL (optional)</Text>
      <TextInput style={[s.searchInput, { flex: 0 }]} value={customEpgUrl} onChangeText={setCustomEpgUrl}
        editable={!locked} placeholder="https://.../epg.xml" placeholderTextColor="#999" autoCapitalize="none" autoCorrect={false} />
      {tv.canRemember && <Action label={(remember ? '✓ ' : '') + 'Remember on this device'} selected={remember}
        disabled={locked} onPress={() => setRemember(v => !v)} />}
      {!!tv.storageNotice && <Text style={s.settingHint}>{tv.storageNotice}</Text>}
      {accountFailed && <Text style={s.copy}>Could not connect. Check server, login and network.</Text>}
      <View style={s.settingsFooter}>
        <Action label={savingAccount ? 'Saving…' : hasExisting ? 'Save & reconnect' : 'Connect'} primary
          disabled={locked || !serverUrl.trim() || !username.trim() || !password}
          onPress={async () => {
            if (locked) return
            Keyboard.dismiss()
            const creds = { serverUrl: serverUrl.trim(), username: username.trim(), password, streamFormat,
              customEpgUrl: customEpgUrl.trim() || undefined }
            if (!hasExisting) {
              setPassword('')
              tv.login(creds, remember)
              setSubView('main')
              return
            }
            setSavingAccount(true)
            setAccountFailed(false)
            const ok = await tv.saveProvider(creds, remember)
            setSavingAccount(false)
            if (ok) { setPassword(''); setSubView('main') } else setAccountFailed(true)
          }} />
        <Action label="‹ Live TV" disabled={savingAccount} onPress={() => setSubView('main')} />
      </View>
    </>
  }

  if (subView === 'categories') {
    return <>
      <Text style={s.accountName} accessibilityRole="header">Manage categories</Text>
      <Text style={s.settingHint}>{shownCategories} of {tv.categories.length} shown · Hidden categories also hide in Favourites.</Text>
      <View style={s.settingsRow}>
        <Action label="Show all" preferred disabled={tv.busy} onPress={() => tv.showCategories(true)} />
        <Action label="Hide all" disabled={tv.busy} onPress={() => tv.showCategories(false)} />
        <Action label="Reset" disabled={tv.busy} onPress={tv.resetGuide} />
      </View>
      {tv.categories.length > 1 && <Action label={reorderingCats ? 'Done reordering' : 'Reorder categories'}
        disabled={tv.busy} onPress={() => setReorderingCats(v => !v)} />}
      {tv.categories.map((cat, index) => {
        const shown = !tv.hidden.has(cat.id)
        const label = cat.label
        if (!reorderingCats) {
          return <Action key={cat.id} label={`${shown ? '✓ ' : ''}${label}${cat.channelCount !== undefined ? ' · ' + cat.channelCount : ''}`}
            accessibilityLabel={'Show ' + cat.label} selected={shown} disabled={tv.busy}
            onPress={() => tv.toggleCategory(cat.id)} />
        }
        return <View key={cat.id} style={s.orderRow}>
          <Text numberOfLines={1} style={[s.copy, s.grow, !shown && s.inactive]}>{index + 1}. {label}</Text>
          {[-1, 1].map(delta => {
            const key = `cat:${cat.id}:${delta}`
            return <Action key={key} label={delta < 0 ? '↑' : '↓'} disabled={tv.busy || !tv.categories[index + delta]}
              accessibilityLabel={'Move ' + cat.label + (delta < 0 ? ' up' : ' down')}
              buttonRef={node => { if (node) moveButtons.current.set(key, node); else moveButtons.current.delete(key) }}
              onPress={() => moveItem('cat', index, delta, tv.categories)} />
          })}
        </View>
      })}
      <View style={s.settingsFooter}>
        <Action label="‹ Live TV" onPress={() => { setReorderingCats(false); setSubView('main') }} />
      </View>
    </>
  }

  if (subView === 'groups') {
    return <>
      <Text style={s.accountName} accessibilityRole="header">Reorder channel groups</Text>
      <Text style={s.settingHint}>Move whole groups without changing their categories.</Text>
      <Action label="Reset group order" preferred disabled={tv.busy} onPress={tv.resetGroups} />
      {tv.channelGroups.map((grp, index) => <View key={grp.id} style={s.orderRow}>
        <Text numberOfLines={1} style={[s.copy, s.grow]}>{index + 1}. {grp.label}</Text>
        {[-1, 1].map(delta => {
          const key = `grp:${grp.id}:${delta}`
          return <Action key={key} label={delta < 0 ? '↑' : '↓'} disabled={tv.busy || !tv.channelGroups[index + delta]}
            accessibilityLabel={'Move ' + grp.label + (delta < 0 ? ' up' : ' down')}
            buttonRef={node => { if (node) moveButtons.current.set(key, node); else moveButtons.current.delete(key) }}
            onPress={() => moveItem('grp', index, delta, tv.channelGroups)} />
        })}
      </View>)}
      <View style={s.settingsFooter}>
        <Action label="‹ Live TV" onPress={() => setSubView('main')} />
      </View>
    </>
  }

  return <>
    <Text style={s.accountName} accessibilityRole="header">Live TV</Text>
    <Text style={s.settingLabel}>XC Account</Text>
    <Action preferred label={tv.managed ? 'Managed by Siarr Manager  ›' : tv.connected ? 'Edit XC Account  ›' : 'Set up XC Account  ›'}
      disabled={tv.busy} onPress={() => setSubView('account')} />
    {!!accountSummary && <Text style={s.settingHint}>{accountSummary}</Text>}
    {!tv.managed && tv.connected && <Action label={tv.savedLogin ? 'Disconnect & forget' : 'Disconnect'}
      disabled={tv.busy} onPress={() => setSubView('disconnect')} />}
    {(tv.connected || tv.categories.length > 0) && <>
      <Text style={s.settingLabel}>Categories</Text>
      <Action label={`Manage categories (${shownCategories}/${tv.categories.length})  ›`} disabled={tv.busy}
        onPress={() => setSubView('categories')} />
      {tv.channelGroups.length > 1 && <Action label="Reorder channel groups  ›" disabled={tv.busy}
        onPress={() => setSubView('groups')} />}
    </>}
    {(tv.connected || tv.configured) && <>
      <Text style={s.settingLabel}>Playlist &amp; EPG</Text>
      <Action label={tv.loadingGuide ? 'Syncing playlist & EPG…' : 'Sync playlist & EPG'}
        disabled={tv.busy || tv.loadingGuide} onPress={tv.refresh} />
      {!!playlistStatus && <Text style={s.settingHint}>{playlistStatus}</Text>}
      <SettingDropdown label="Auto-sync interval" value={String(tv.refreshHours)} options={refreshOptions}
        disabled={tv.busy} onChange={v => tv.setRefreshHours(Number(v))} />
      {tv.managed && <SettingDropdown label="Stream format" value={tv.managedFormat ?? 'manager'} options={managedFormatOptions}
        hint={'Next tune · ' + (tv.nextFormat === 'ts' ? 'MPEG-TS' : tv.nextFormat === 'fmp4' ? 'fMP4' : 'HLS')}
        disabled={tv.busy} onChange={v => tv.setManagedFormat(v === 'manager' ? undefined : v as Provider['streamFormat'])} />}
      <SettingDropdown label="EPG time offset" value={String(tv.offset)} options={offsetOptions}
        disabled={tv.busy} onChange={v => tv.setOffset(Number(v))} />
      <Action label={(tv.showNames ? '✓ ' : '') + 'Show channel names'} accessibilityLabel="Show channel names"
        selected={tv.showNames} disabled={tv.busy} onPress={tv.toggleNames} />
      <Action label={(tv.showLogos ? '✓ ' : '') + 'Show channel logos'} accessibilityLabel="Show channel logos"
        selected={tv.showLogos} disabled={tv.busy} onPress={tv.toggleLogos} />
      <Action label={(tv.showColours ? '✓ ' : '') + 'Show category colours'} accessibilityLabel="Show category colours"
        selected={tv.showColours} disabled={tv.busy} onPress={tv.toggleColours} />
    </>}
    <View style={s.settingsFooter}>
      <Action label="‹ Settings" onPress={close} />
    </View>
  </>
}

function ApproveDevice({ approval, user, server, close }: {
  approval: Approval; user: string; server: string; close: () => void
}) {
  const [stage, setStage] = useState<keyof typeof approvalMessages>('checking')
  const [code, setCode] = useState('')
  const [attempt, retry] = useState(0)
  const request = useRef<AbortController | null>(null)
  const submitting = useRef(false)
  const dismiss = useRef(close)
  dismiss.current = close
  React.useLayoutEffect(() => {
    const controller = new AbortController()
    request.current = controller
    submitting.current = false
    setStage('checking')
    setCode('')
    const leave = () => {
      controller.abort()
      dismiss.current()
    }
    const blur = AppState.addEventListener('blur', leave)
    const state = AppState.addEventListener('change', value => { if (value !== 'active') leave() })
    void approval.check(controller.signal).then(result => {
      if (!controller.signal.aborted) setStage(result)
    })
    return () => {
      controller.abort()
      blur.remove()
      state.remove()
    }
  }, [approval, attempt])

  async function submit() {
    const signal = request.current?.signal
    if (!signal || signal.aborted || submitting.current || code.length !== 6 || AppState.currentState !== 'active') return
    submitting.current = true
    setStage('sending')
    setCode('')
    const result = await approval.approve(code, signal)
    if (!signal.aborted) setStage(result)
  }

  const entering = stage === 'ready'
  const pending = stage === 'sending' || stage === 'checking'
  return <>
    <Text style={s.accountName} accessibilityRole="header">Quick Connect</Text>
    <Text style={s.copy}>{user} · {server}</Text>
    <Text accessibilityLiveRegion="polite" style={s.hint}>{approvalMessages[stage]}</Text>
    {entering && <>
      <View style={s.digits} accessible accessibilityLabel={code.length + ' of 6 digits entered'}>
        {Array.from({ length: 6 }, (_, i) => <Text key={i} style={[s.digit, i === code.length && s.nextDigit]}>{code[i] || '·'}</Text>)}
      </View>
      {[['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9'], ['Clear', '0', 'Delete']].map(row =>
        <View style={s.settingsRow} key={row[0]}>
          {row.map(key => <View key={key} style={s.grow}>
            <Action label={key} preferred={key === '1'} onPress={() => setCode(current =>
              key === 'Clear' ? '' : key === 'Delete' ? current.slice(0, -1) : (current + key).slice(0, 6))} />
          </View>)}
        </View>)}
      <Action primary disabled={code.length !== 6} label="Approve sign-in" onPress={submit} />
    </>}
    {!entering && !pending && stage !== 'approved' &&
      <Action preferred label={stage === 'invalid' ? 'Enter another code' : 'Try again'} onPress={() => retry(n => n + 1)} />}
    <Action preferred={pending || stage === 'approved'} label={stage === 'approved' ? 'Done' : stage === 'sending' ? '‹ Profile' : 'Cancel'}
      onPress={close} />
  </>
}

function LanguageChoices({ source, value, update, saving }: {
  source: LibraryState['trackLanguages']; value: PlayerSettings
  update: (next: Partial<PlayerSettings>) => void; saving: boolean
}) {
  const { height } = useWindowDimensions()
  const [languages, setLanguages] = useState<{ code: string; label: string }[]>()
  const [field, setField] = useState<'audioLanguage' | 'subtitleLanguage'>()
  const [query, setQuery] = useState('')
  const [typing, setTyping] = useState(touch)
  const buttons = useRef<Partial<Record<'audioLanguage' | 'subtitleLanguage', View | null>>>({})
  useEffect(() => {
    const controller = new AbortController()
    setLanguages(undefined)
    source?.load(controller.signal).catch(() => []).then(items => {
      if (!controller.signal.aborted) setLanguages(items)
    })
    return () => controller.abort()
  }, [source])

  const options = new Map((languages?.length ? languages : []).map(item => [item.code, item.label]))
  if (!options.size) for (const [code, name] of Object.entries(fallbackLanguages)) {
    if (code !== 'profile' && code !== 'any') options.set(code, name)
  }
  const name = (code: string) => options.get(code) ?? fallbackLanguages[code] ?? code.toUpperCase()
  function profileLabel(key: 'audioLanguage' | 'subtitleLanguage') {
    const code = key === 'audioLanguage' ? source?.profile.audio : source?.profile.subtitle
    return 'Jellyfin profile' + (code ? ' · ' + name(code) : '')
  }
  function close() {
    setField(undefined)
    setQuery('')
    setTyping(touch)
    if (!touch && field) requestAnimationFrame(() => buttons.current[field]?.requestTVFocus())
  }
  const current = field && value[field]
  const filter = query.trim().toLowerCase()
  const matches = [...options.keys()].filter(code => name(code).toLowerCase().includes(filter) || code.includes(filter))
  if (filter) matches.sort((a, b) => Number(name(b).toLowerCase().startsWith(filter)) - Number(name(a).toLowerCase().startsWith(filter)))
  const list = filter ? matches : [...new Set(['profile', 'any', ...(current ? [current] : []), ...matches])]
  return <>
    {(['audioLanguage', 'subtitleLanguage'] as const).map(key => {
      const label = key === 'audioLanguage' ? 'Audio' : 'Subtitle'
      const choice = value[key] === 'profile' ? profileLabel(key) : name(value[key])
      return <Action key={key} label={label + ' · ' + choice + '  ›'} multiline disabled={saving}
        buttonRef={node => { buttons.current[key] = node }} preferred={key === 'audioLanguage'}
        accessibilityLabel={label + ' language · ' + choice} onPress={() => setField(key)} />
    })}
    {field && <Modal transparent onRequestClose={close}>
      <View style={s.modalShade}>
        <View style={[s.accountPanel, s.accountContent, { height: Math.max(230, (height - 44) * .95), width: 390 }]}>
          <Text style={s.accountName}>{field === 'audioLanguage' ? 'Audio' : 'Subtitle'} language</Text>
          {typing ? <TextInput style={[s.searchInput, { flex: 0 }]} placeholder="Filter languages" placeholderTextColor="#bbb"
            value={query} onChangeText={setQuery} accessibilityLabel="Filter languages" autoFocus={!touch}
            autoCorrect={false} autoCapitalize="none" returnKeyType="search"
            onSubmitEditing={() => setTyping(touch)} onBlur={() => setTyping(touch)} />
            : <Action label={query || 'Filter languages'} onPress={() => setTyping(true)} />}
          {languages?.length === 0 && <Text style={s.hint}>Jellyfin languages unavailable. Showing common languages.</Text>}
          {!languages && <Text style={s.hint}>Loading Jellyfin languages…</Text>}
          <FlatList key={filter} style={{ flexGrow: 1, flexShrink: 1 }} contentContainerStyle={{ gap: 5 }} data={list} keyExtractor={code => code} keyboardShouldPersistTaps="handled"
            ListEmptyComponent={<Text style={s.hint}>No matching languages</Text>}
            renderItem={({ item: code, index }) => {
              const selected = current === code
              const label = code === 'profile' ? profileLabel(field) : name(code)
              return <Action label={(selected ? '✓  ' : '') + label} accessibilityLabel={label}
                preferred={!typing && (filter ? index === 0 : selected)} selected={selected}
                onPress={() => { update({ [field]: code }); close() }} />
            }} />
          <Action label="Cancel" onPress={close} />
        </View>
      </View>
    </Modal>}
  </>
}

const supportsExternal = Platform.OS === 'android' && Platform.isTV && Number(Platform.Version) >= 26 &&
  !!NativeModules.SiarrExternalPlayer

function PlayerChoice({ selected, preferMpv, saving, update }: {
  selected: string | null; preferMpv: boolean; saving: boolean; update: (app: string | null, mpv?: boolean) => void
}) {
  const [apps, setApps] = useState<{ id: string; name: string }[]>([])
  useEffect(() => {
    NativeModules.SiarrExternalPlayer.players().then(setApps).catch(() => {})
  }, [])
  const external = selected !== null
  const mpv = mpvAvailable && preferMpv && !external
  const current = external ? 'external' : mpv ? 'mpv' : 'exo'
  const options = [
    { value: 'exo' as const, label: 'ExoPlayer' },
    ...(mpvAvailable ? [{ value: 'mpv' as const, label: 'Prefer MPV' }] : []),
    { value: 'external' as const, label: 'External player' }
  ]
  const appOptions = [{ value: '', label: 'System default' }, ...apps.map(app => ({ value: app.id, label: app.name }))]
  const selectedApp = selected && apps.some(app => app.id === selected) ? selected : ''
  return <>
    <SettingDropdown label="Video player" value={current} options={options} preferred disabled={saving}
      hint={mpv ? 'MPV for direct playback; ExoPlayer handles HDR and conversions.'
        : external ? 'External app handles direct playback; Siarr handles conversions.' : undefined}
      onChange={mode => update(mode === 'external' ? selected ?? '' : null, mode === 'mpv')} />
    {external && (apps.length > 0
      ? <SettingDropdown label="External app" value={selectedApp} options={appOptions} disabled={saving} onChange={id => update(id)} />
      : <Text style={s.settingHint}>No compatible player found. Siarr will use ExoPlayer.</Text>)}
  </>
}

function HdrSettings({ value, update, saving }: {
  value: PlayerSettings; update: (next: Partial<PlayerSettings>) => void; saving: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const custom = hdrFormats.filter(format => value.hdrOverrides[format]).length
  const modeOptions = [
    { value: 'auto' as const, label: custom ? 'Per format' : 'Automatic' },
    { value: 'sdr' as const, label: 'Convert to SDR' }
  ]
  const overrideOptions = [
    { value: 'auto' as const, label: 'Auto' },
    { value: 'enable' as const, label: 'Enable' },
    { value: 'disable' as const, label: 'Disable' }
  ]
  return <>
    <SettingDropdown label="HDR playback" value={value.convertHdr ? 'sdr' : 'auto'} options={modeOptions} disabled={saving}
      hint={value.convertHdr ? 'Converts all HDR to SDR on the server.' : 'Checks TV and decoder support automatically.'}
      onChange={mode => update({ convertHdr: mode === 'sdr' })} />
    {!value.convertHdr && <>
      <Action label={expanded ? 'Hide HDR formats' : 'HDR formats' + (custom ? ' · ' + custom + ' changed' : '') + ' ▸'}
        accessibilityLabel="HDR formats" disabled={saving} onPress={() => setExpanded(!expanded)} />
      {expanded && <View style={s.collapsibleBody}>
        <Text style={s.settingHint}>Enable skips the display check; Disable requests SDR.</Text>
        {hdrFormats.map(format => <SettingDropdown key={format} label={hdrLabels[format]}
          value={value.hdrOverrides[format] ?? 'auto'} options={overrideOptions} disabled={saving}
          onChange={mode => update({ hdrOverrides: { ...value.hdrOverrides, [format]: mode === 'auto' ? undefined : mode } })} />)}
        <Text style={s.settingLabel}>Experimental Dolby Vision</Text>
        {([
          ['convertDv7', 'Convert profile 7 to 8.1', 'Removes enhancement layer for profile 8 TVs.'],
          ['preferDv', 'Prefer Dolby Vision over HDR10+', 'Hides HDR10+ metadata when both exist.'],
          ['allowInvalidDv', 'Try files marked invalid', 'Try direct playback despite invalid colour metadata.']
        ] as const).map(([key, label, hint]) =>
          <Action key={key} label={(value[key] ? '✓ ' : '') + label} description={hint} multiline
            accessibilityLabel={label} selected={value[key]} disabled={saving}
            onPress={() => update({ [key]: !value[key] })} />)}
      </View>}
    </>}
  </>
}

// Directional handoffs must all use the same edge. Otherwise the newly focused
// row can process the release of the press that brought focus to it.
export function directionPressed(edge?: number) {
  return edge == null || edge === (Platform.OS === 'android' && Platform.isTV ? 0 : 1)
}

function useRemoteSteps(enabled: boolean, onKey: (key: string, repeat: boolean) => void, onRelease?: () => void) {
  const step = useRef(onKey)
  step.current = onKey
  // react-native-tvos emits a pair of long-direction edges, not a stream of repeats.
  const held = useRef<ReturnType<typeof setInterval> | undefined>(undefined)
  function stopRepeat() {
    if (held.current === undefined) return
    clearInterval(held.current)
    held.current = undefined
    onRelease?.()
  }
  useEffect(() => {
    if (!enabled) return
    const blur = AppState.addEventListener('blur', stopRepeat)
    const pause = AppState.addEventListener('change', stopRepeat)
    return () => { blur.remove(); pause.remove(); stopRepeat() }
  }, [enabled])
  useTVEventHandler(({ eventType: key, eventKeyAction: edge }) => {
    if (!enabled) return
    if (/^long(Left|Right|Up|Down)$/.test(key)) {
      stopRepeat()
      if (edge === 0) {
        const direction = key.slice(4).toLowerCase()
        step.current(direction, true)
        held.current = setInterval(() => step.current(direction, true), 115)
      }
    } else if (/^(left|right|up|down)$/.test(key) ? directionPressed(edge) : edge == null || edge === 1) {
      stopRepeat()
      step.current(key, false)
    }
  })
}

const androidTV = Platform.isTV && Platform.OS === 'android'

function SettingSlider({ label, value, min, max, step = 1, text, disabled, preferred, ticks, onFocus, onChange }: {
  label: string; value: number; min: number; max: number; step?: number; text: string
  disabled: boolean; preferred?: boolean; ticks?: number; onFocus?: () => void; onChange: (value: number) => void
}) {
  const [focused, setFocused] = useState(false)
  const current = useRef(value)
  current.current = value
  const trackWidth = useRef(0)
  function adjust(direction: number) {
    const next = Math.max(min, Math.min(max, current.current + step * direction))
    if (disabled || current.current === next) return
    current.current = next
    onChange(next)
  }
  function setFromX(x: number) {
    if (disabled || trackWidth.current <= 0 || max <= min) return
    const ratio = Math.max(0, Math.min(1, x / trackWidth.current))
    const raw = min + ratio * (max - min)
    const snapped = Math.max(min, Math.min(max, min + Math.round((raw - min) / step) * step))
    if (snapped === current.current) return
    current.current = snapped
    onChange(snapped)
  }
  useRemoteSteps(focused && !disabled, key => {
    if (key === 'left' || key === 'right') adjust(key === 'left' ? -1 : 1)
  })
  const colour = focused ? '#19191b' : '#f8f8fa'
  const pct = max > min ? (value - min) * 100 / (max - min) : 0
  if (touch) {
    return <View style={[s.slider, disabled && s.disabled]}>
      <View style={s.bingeRow}>
        <Text style={[s.copy, s.grow, { color: colour }]}>{label}</Text>
        <View style={s.touchStepper}>
          <Pressable accessibilityRole="button" accessibilityLabel={'Decrease ' + label} disabled={disabled || value <= min}
            onPress={() => adjust(-1)} style={[s.touchStepBtn, (disabled || value <= min) && s.disabled]}>
            <Text style={s.touchStepText}>−</Text>
          </Pressable>
          <Text style={[s.sliderValue, { color: colour, minWidth: 44, textAlign: 'center' }]}>{text}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={'Increase ' + label} disabled={disabled || value >= max}
            onPress={() => adjust(1)} style={[s.touchStepBtn, (disabled || value >= max) && s.disabled]}>
            <Text style={s.touchStepText}>+</Text>
          </Pressable>
        </View>
      </View>
      <View accessible accessibilityRole="adjustable" accessibilityLabel={label}
        accessibilityValue={{ min, max, now: value, text }}
        onLayout={e => { trackWidth.current = e.nativeEvent.layout.width }}
        onStartShouldSetResponder={() => !disabled}
        onMoveShouldSetResponder={() => !disabled}
        onResponderGrant={e => setFromX(e.nativeEvent.locationX)}
        onResponderMove={e => setFromX(e.nativeEvent.locationX)}
        style={[s.sliderTrackWrap, { height: 24 }]}>
        <View pointerEvents="none" style={[s.sliderTrack, { height: 4, backgroundColor: '#ffffff30' }]}>
          <View style={{ height: '100%', backgroundColor: colour, width: `${pct}%` }} />
        </View>
        {!!ticks && ticks > 1 && <View pointerEvents="none" style={s.sliderTicks}>
          {Array.from({ length: ticks }, (_, index) => {
            const active = index / (ticks - 1) <= pct / 100 + 0.001
            return <View key={index} style={[s.sliderTick, { width: 8, height: 8, borderRadius: 4, backgroundColor: active ? colour : '#ffffff55' }]} />
          })}
        </View>}
        <View pointerEvents="none" style={[s.sliderThumb, { left: `${pct}%` }]} />
      </View>
    </View>
  }
  return <TVFocusGuideView trapFocusLeft trapFocusRight>
    <Pressable accessible focusable={!disabled} disabled={disabled} hasTVPreferredFocus={!touch && preferred && !disabled}
      onFocus={() => { setFocused(true); onFocus?.() }} onBlur={() => setFocused(false)}
      accessibilityRole="adjustable" accessibilityLabel={label} accessibilityValue={{ min, max, now: value, text }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={({ nativeEvent }) => {
        if (nativeEvent.actionName === 'increment') adjust(1)
        if (nativeEvent.actionName === 'decrement') adjust(-1)
      }}
      style={[s.slider, focused && s.focus, disabled && s.disabled]}>
      <View style={s.bingeRow}>
        <Text style={[s.copy, s.grow, { color: colour }]}>{label}</Text>
        <Text style={[s.sliderValue, { color: colour }]}>{value > min ? '‹  ' : ''}{text}{value < max ? '  ›' : ''}</Text>
      </View>
      <View style={s.sliderTrackWrap}>
        <View style={[s.sliderTrack, { backgroundColor: focused ? '#19191b30' : '#ffffff30' }]}>
          <View style={{ height: '100%', backgroundColor: colour, width: `${pct}%` }} />
        </View>
        {!!ticks && ticks > 1 && <View pointerEvents="none" style={s.sliderTicks}>
          {Array.from({ length: ticks }, (_, index) => {
            const active = index / (ticks - 1) <= pct / 100 + 0.001
            return <View key={index} style={[s.sliderTick, { backgroundColor: active ? colour : (focused ? '#19191b55' : '#ffffff55') }]} />
          })}
        </View>}
      </View>
    </Pressable>
  </TVFocusGuideView>
}

function SettingDropdown<T extends string>({ label, value, options, disabled, preferred, onChange, hint }: {
  label: string; value: T; options: readonly { value: T; label: string; description?: string }[]
  disabled: boolean; preferred?: boolean; onChange: (value: T) => void; hint?: string
}) {
  const [open, setOpen] = useState(false)
  const [focused, setFocused] = useState(false)
  const insets = useSafeInsets()
  const { width } = useWindowDimensions()
  const phone = touch && width < 680
  const trigger = useRef<View | null>(null)
  const current = options.find(option => option.value === value)
  function close() {
    setOpen(false)
    if (!touch) requestAnimationFrame(() => trigger.current?.requestTVFocus())
  }
  const colour = focused ? '#19191b' : '#f8f8fa'
  return <>
    <Pressable ref={trigger} accessible accessibilityRole="button"
      accessibilityLabel={label + ': ' + (current?.label ?? value)}
      accessibilityState={{ disabled, expanded: open }}
      disabled={disabled} focusable={!disabled} hasTVPreferredFocus={!touch && preferred && !disabled}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      onPress={() => setOpen(true)}
      style={[s.dropdown, focused && s.focus, disabled && s.disabled]}>
      <Text numberOfLines={1} style={[s.copy, s.grow, { color: colour }]}>{label}</Text>
      <Text numberOfLines={1} style={[s.dropdownValue, { color: colour }]}>{current?.label ?? value}  ▾</Text>
    </Pressable>
    {!!hint && <Text style={s.settingHint}>{hint}</Text>}
    {open && <Modal transparent onRequestClose={close}>
      <View style={[s.modalShade, touch && {
        alignItems: phone ? 'center' : 'flex-end',
        paddingTop: Math.max(22, insets.top + 12), paddingBottom: Math.max(22, insets.bottom + 12),
        paddingHorizontal: Math.max(14, insets.left + 12)
      }]}>
        {touch && <Pressable style={StyleSheet.absoluteFill} accessible={false} onPress={close} />}
        <View style={[s.accountPanel, s.accountContent, { maxHeight: '85%' },
          touch && { width: Math.min(400, width - Math.max(28, insets.left + insets.right + 24)) }]}>
          <Text accessibilityRole="header" style={s.accountName}>{label}</Text>
          <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ gap: 5 }} keyboardShouldPersistTaps="handled">
            {options.map(option => <Action key={option.value} multiline={!!option.description}
              label={(option.value === value ? '✓ ' : '') + option.label}
              description={option.description}
              accessibilityLabel={option.label} selected={option.value === value}
              preferred={option.value === value} disabled={disabled}
              onPress={() => { onChange(option.value); close() }} />)}
          </ScrollView>
          <Action label="Cancel" onPress={close} />
        </View>
      </View>
    </Modal>}
  </>
}

function CollapsibleSection({ label, summary, disabled, children }: {
  label: string; summary?: string; disabled?: boolean; children: React.ReactNode
}) {
  const [expanded, setExpanded] = useState(false)
  const [focused, setFocused] = useState(false)
  const colour = focused ? '#19191b' : '#f8f8fa'
  return <>
    <Pressable accessible accessibilityRole="button" accessibilityLabel={label}
      accessibilityState={{ disabled, expanded }} disabled={disabled} focusable={!disabled}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      onPress={() => setExpanded(v => !v)}
      style={[s.dropdown, focused && s.focus, disabled && s.disabled]}>
      <Text numberOfLines={1} style={[s.copy, s.grow, { color: colour }]}>{label}</Text>
      <Text numberOfLines={1} style={[s.dropdownValue, { color: colour }]}>
        {summary ? summary + '  ' : ''}{expanded ? '▾' : '▸'}
      </Text>
    </Pressable>
    {expanded && <View style={s.collapsibleBody}>{children}</View>}
  </>
}

const modeLabels = { default: 'Default', smart: 'Smart', forced: 'Forced only', always: 'Always', none: 'Off' }

function ExtraSettings({ section, value, initial, update, saving, artwork, trackLanguages, openSubtitles, openAudio }: {
  trackLanguages?: LibraryState['trackLanguages']
  section: SettingsSection; value: PlayerSettings; initial: PlayerSettings
  update: (next: Partial<PlayerSettings>) => void; saving: boolean; artwork: ArtworkState
  openSubtitles?: () => void; openAudio?: () => void
}) {
  const [confirm, setConfirm] = useState(false)
  const [audio, setAudio] = useState<{ systemAc3: boolean; localAc3: boolean }>()
  useEffect(() => {
    if (section !== 'audio' || !NativeModules.SiarrCodecs?.audioCapabilities) return
    let active = true
    void NativeModules.SiarrCodecs.audioCapabilities().then((result: typeof audio) => {
      if (active) setAudio(result)
    }).catch(() => {})
    return () => { active = false }
  }, [section])
  function choices<T extends string | number>(list: readonly T[], labels: Record<T, string>, current: T,
    choose: (v: T) => void, entry?: T) {
    return <View style={s.settingsRow}>
      {list.map(key => <Action key={key} label={(current === key ? '✓ ' : '') + labels[key]}
        accessibilityLabel={labels[key]} selected={current === key} preferred={entry === key}
        disabled={saving} onPress={() => choose(key)} />)}
    </View>
  }
  function adjust(label: string, n: number, min: number, max: number, choose: (n: number) => void, unit = '') {
    if (androidTV || touch) return <SettingSlider label={label} value={n} min={min} max={max} text={n + unit}
      disabled={saving} onChange={choose} />
    return <View style={[s.settingsRow, { alignItems: 'center' }]}>
      <Text style={[s.copy, { flex: 1 }]}>{label} · {n}{unit}</Text>
      <Action label="−" accessibilityLabel={'Decrease ' + label} disabled={saving || n <= min} onPress={() => choose(n - 1)} />
      <Action label="+" accessibilityLabel={'Increase ' + label} disabled={saving || n >= max} onPress={() => choose(n + 1)} />
    </View>
  }
  if (section === 'appearance') {
    const backdropLabels: Record<typeof backdropStyles[number], string> = {
      dynamic: 'Artwork colours', image: 'Backdrop', none: 'Plain'
    }
    return <>
      {adjust('Items per row', value.itemsPerRow, 5, 50, itemsPerRow => update({ itemsPerRow }))}
      <Text style={s.settingHint}>Server layout can override per row.</Text>
      <SettingDropdown label="Background" value={value.backdropStyle}
        options={backdropStyles.map(style => ({ value: style, label: backdropLabels[style] }))}
        hint="Used on movie and series views." disabled={saving}
        onChange={backdropStyle => update({ backdropStyle })} />
      <SettingDropdown label="Animations" value={value.animations}
        options={animationModes.map(mode => ({ value: mode, label: animationLabels[mode] }))}
        hint={value.animations === 'off' ? 'Instant snap with no slide or fade transitions.'
          : 'Smooth glides with lightweight focus transitions.'}
        disabled={saving} onChange={animations => update({ animations })} />
      <CollapsibleSection label="Show" disabled={saving}>
        {([['showLogos', 'Show title logos'], ['showCertificate', 'Age ratings'], ['showCommunityRating', 'Community ratings'],
          ['showCriticRating', 'Critic ratings'], ['showClock', 'Show clock']] as const).map(([key, label]) =>
            <Action key={key} label={(value[key] ? '✓ ' : '') + label} accessibilityLabel={label}
              selected={value[key]} disabled={saving} onPress={() => update({ [key]: !value[key] })} />)}
        {androidTV && <Action label={(value.showVoiceSearch ? '✓ ' : '') + 'Show voice search'}
          accessibilityLabel="Show voice search" selected={value.showVoiceSearch} disabled={saving}
          onPress={() => update({ showVoiceSearch: !value.showVoiceSearch })} />}
      </CollapsibleSection>
    </>
  }
  const preferMpv = mpvAvailable && value.preferMpv && value.externalPlayer === null
  if (section === 'audio') {
    const audioLabels: Record<typeof audioModes[number], string> = { auto: 'Automatic', stereo: 'Stereo', ac3: 'AC-3 5.1' }
    const decoderLabels: Record<typeof audioDecoders[number], string> = { dynamic: 'Dynamic', fallback: 'Fallback', preferred: 'Preferred', disabled: 'Off' }
    return <>
      <SettingDropdown label="Audio output" value={value.audioOutput} preferred
        options={audioModes.map(mode => ({ value: mode, label: audioLabels[mode] }))}
        disabled={saving} onChange={audioOutput => update({ audioOutput })}
        hint={value.audioOutput === 'stereo' ? 'Downmix surround to stereo.'
          : value.audioOutput === 'auto' ? 'Match connected audio device.'
          : preferMpv ? 'MPV encodes 5.1 to AC-3; other surround uses ExoPlayer.'
          : value.audioDecoder === 'disabled' ? 'Pass Dolby Digital through.'
          : audio?.localAc3 === false ? 'Local AC-3 encoding unavailable in this build.'
          : 'Encode surround audio to AC-3 5.1 on-device.'} />
      {audio && value.audioOutput !== 'stereo' && <Text style={s.settingHint}>
        {audio.systemAc3 ? 'Device AC-3: Supported' : 'Device AC-3: Not reported'}
        {!preferMpv && value.audioDecoder !== 'disabled' && value.audioOutput === 'auto' &&
          (audio.localAc3 ? ' · Local AC-3: Ready' : ' · Local AC-3: Unavailable')}
      </Text>}
      <SettingDropdown label={mpvAvailable ? 'ExoPlayer FFmpeg decoder' : 'FFmpeg audio decoder'} value={value.audioDecoder}
        options={audioDecoders.map(decoder => ({ value: decoder, label: decoderLabels[decoder] }))}
        disabled={saving} onChange={audioDecoder => update({ audioDecoder })}
        hint={{
          dynamic: 'Recommended. Uses FFmpeg when needed or processing audio.',
          fallback: 'Device first; FFmpeg only as fallback.',
          preferred: 'FFmpeg first; Dolby Digital can pass through.',
          disabled: preferMpv ? 'ExoPlayer uses device decoders only.' : 'Device decoders only (local AC-3 & boost off).'
        }[value.audioDecoder]} />
      {(preferMpv || value.audioDecoder !== 'disabled') && <>
        {adjust('Centre channel boost', value.centreBoostDb, 0, 12, centreBoostDb => update({ centreBoostDb }), ' dB')}
        <Text style={s.settingHint}>Boosts dialogue on decoded surround tracks.</Text>
      </>}
    </>
  }
  const profileMode = trackLanguages
    ? modeLabels[trackLanguages.profile.mode as keyof typeof modeLabels] : undefined
  if (section === 'languages') {
    const subModeLabels: Record<typeof subtitleModes[number], string> = {
      ...modeLabels, profile: profileMode ? 'Jellyfin profile · ' + profileMode : 'Jellyfin profile'
    }
    const assOptions = [
      { value: 'libass' as const, label: 'libass' },
      { value: 'plain' as const, label: 'Plain text' },
      { value: 'server' as const, label: 'Server render' }
    ]
    return <>
      <LanguageChoices source={trackLanguages} value={value} update={update} saving={saving} />
      <SettingDropdown label="Subtitle mode" value={value.subtitleMode}
        options={subtitleModes.map(mode => ({ value: mode, label: subModeLabels[mode] }))}
        disabled={saving} onChange={subtitleMode => update({ subtitleMode })} />
      {!!NativeModules.SiarrAss && <SettingDropdown label="Styled subtitles (ASS / SSA)" value={value.assMode}
        options={assOptions} disabled={saving} onChange={assMode => update({ assMode })}
        hint={{
          libass: 'On-device styled rendering.',
          plain: 'Plain subtitle style without script positioning.',
          server: 'Server-burned styling (transcodes video).'
        }[value.assMode]} />}
      {openSubtitles && <Action label="Subtitle appearance ▸" disabled={saving} onPress={openSubtitles} />}
      {openAudio && Platform.OS === 'android' && <Action label="Audio output ▸" disabled={saving} onPress={openAudio} />}
    </>
  }
  if (section === 'cache') {
    const stats = artwork.stats
    const mb = (n: number) => n > 0 && n < 1048576 ? Math.ceil(n / 1024) + ' KB' : (n / 1048576).toFixed(1) + ' MB'
    return <>
      {(androidTV || touch) ? <SettingSlider label="Device storage limit" value={value.imageCacheMB}
        text={value.imageCacheMB + ' MB'} min={25} max={2000} step={25} preferred disabled={saving}
        onChange={imageCacheMB => update({ imageCacheMB })} /> : <>
        <Text style={s.settingLabel}>Device storage limit</Text>
        {choices(cacheSizes, { 100: '100 MB', 250: '250 MB', 500: '500 MB', 750: '750 MB', 1000: '1 GB',
          1500: '1.5 GB', 2000: '2 GB' }, value.imageCacheMB, imageCacheMB => update({ imageCacheMB }), initial.imageCacheMB)}
      </>}
      {stats && <Text style={s.settingHint}>{mb(stats.used)} used · {value.imageCacheMB === initial.imageCacheMB
        ? mb(stats.remaining) + ' free'
        : stats.used > value.imageCacheMB * 1048576 ? 'Will trim on save.' : 'Applies on save.'}</Text>}
      <Text style={s.settingLabel}>Rolling cache · 12 months</Text>
      <Text style={s.settingHint}>Protects recent releases, favourites, Continue Watching and Next Up.</Text>
      {stats && <Text style={s.settingHint}>
        Account: {stats.images} images ({mb(stats.bytes)}){'\n'}
        Rolling: {stats.rollingImages} ({mb(stats.rollingBytes)}) · Regular: {stats.images - stats.rollingImages} ({mb(stats.bytes - stats.rollingBytes)})
      </Text>}
      <Text style={s.settingHint} accessibilityLiveRegion="polite">{artwork.message || (artwork.available
        ? 'Auto-caches on unmetered networks.' : 'Save account to enable caching.')}</Text>
      <Action label="Pre-cache key artwork" disabled={!artwork.available || artwork.clearing || artwork.updating || saving}
        onPress={() => { setConfirm(false); artwork.warm() }} />
      <Action label={confirm ? 'Confirm clear for this account' : 'Clear image cache'} disabled={!artwork.available || artwork.clearing || saving}
        onPress={() => { if (confirm) void artwork.clear(); setConfirm(!confirm) }} />
      {confirm && <Action label="Keep images" onPress={() => setConfirm(false)} />}
    </>
  }
  return null
}

const NativeScene = (Platform.OS === 'android' || Platform.OS === 'ios') && UIManager.getViewManagerConfig?.('SiarrScene')
  ? requireNativeComponent<ViewProps & { palette: number[]; animate?: boolean }>('SiarrScene') : undefined

function ChannelScene({ logo, brand }: { logo?: string; brand?: string }) {
  const settings = React.useContext(interfaceSettings)
  const [palette, setPalette] = useState<number[]>([])
  useEffect(() => {
    let current = true
    const timer = setTimeout(async () => {
      const paletteBridge = NativeModules.SiarrPalette ?? NativeModules.SiarrArtwork
      const samples: number[] | null = logo && paletteBridge?.logoPixels
        ? await paletteBridge.logoPixels(logo).catch(() => null) : null
      if (!current) return
      // Keep the previous colours while the next logo loads. Missing logos use the guide tint.
      const colours = samples?.length ? samples : [parseInt(brand?.slice(1) || '283d55', 16)]
      const pixels = new Uint8ClampedArray(colours.length * 4)
      colours.forEach((rgb, i) => pixels.set([rgb >> 16, rgb >> 8 & 255, rgb & 255, 255], i * 4))
      setPalette(paletteFromPixels(pixels))
    }, 90)
    return () => {
      current = false
      clearTimeout(timer)
      ;(NativeModules.SiarrPalette ?? NativeModules.SiarrArtwork)?.cancelLogoPixels?.()
    }
  }, [logo, brand])
  return <View style={StyleSheet.absoluteFill} pointerEvents="none">
    {NativeScene ? <NativeScene style={StyleSheet.absoluteFill} palette={palette} animate={settings.animations !== 'off'} /> :
      <View style={[StyleSheet.absoluteFill, { experimental_backgroundImage: paletteGradient(palette) || undefined }]} />}
    {!touch && <View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.44)' }]} />}
  </View>
}

function SceneLayers({ item, surface, animate }: { item?: Card; surface: SceneSurface; animate: boolean }) {
  const { previous, current } = useSceneColours(item, surface)
  const fade = useRef(new Animated.Value(1)).current
  React.useLayoutEffect(() => {
    if (!previous || !animate) { fade.setValue(1); return }
    fade.setValue(0)
    const transition = Animated.timing(fade, { toValue: 1, duration: 600, useNativeDriver: true })
    transition.start()
    return () => transition.stop()
  }, [fade, previous, current, animate])
  return <>
    {animate && !!previous && <View style={[StyleSheet.absoluteFill, { backgroundColor: '#020203', experimental_backgroundImage: previous }]} />}
    <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: '#020203', experimental_backgroundImage: current || undefined, opacity: fade }]} />
  </>
}

const backdropPalettes = new Map<string, number[]>()

export function SceneColours({ item, detail = false, surface, headerHeight = 0, coloursOnly = false, noImage = false }: {
  item?: Card; detail?: boolean; surface?: SceneSurface; headerHeight?: number; coloursOnly?: boolean; noImage?: boolean
}) {
  const settings = React.useContext(interfaceSettings)
  const activeSurface: SceneSurface = surface ?? (detail ? 'detail' : 'wall')
  const isDetail = activeSurface === 'detail'
  const backdropStyle = coloursOnly ? 'dynamic' : settings.backdropStyle
  const hash = NativeScene && backdropStyle === 'dynamic' ? scenePreview(item, activeSurface) : undefined
  // Use BlurHash directly with zero network downloads; only fall back to sampling the backdrop image
  // on Android when no BlurHash is provided at all (e.g. Discover TMDB cards).
  const backdropUri = Platform.OS === 'android' && NativeScene && backdropStyle === 'dynamic' && !hash ? item?.backdrop : undefined
  const [settled, setSettled] = useState<{ hash?: string; uri?: string }>(() => ({ hash, uri: backdropUri }))
  useEffect(() => {
    if (!NativeScene || backdropStyle !== 'dynamic') return
    if (isDetail) { setSettled({ hash, uri: backdropUri }); return }
    const timer = setTimeout(() => setSettled({ hash, uri: backdropUri }), 300)
    return () => clearTimeout(timer)
  }, [hash, backdropUri, isDetail, backdropStyle])
  const [sampled, setSampled] = useState<{ uri: string; palette: number[] }>()
  useEffect(() => {
    const uri = settled.uri
    if (Platform.OS !== 'android' || !NativeScene || backdropStyle !== 'dynamic' || !uri) return
    const cached = backdropPalettes.get(uri)
    if (cached) {
      setSampled(old => old?.uri === uri ? old : { uri, palette: cached })
      return
    }
    const bridge = NativeModules.SiarrArtwork
    if (!bridge?.scenePixels) return
    let active = true
    void bridge.scenePixels(uri).then((pixels: number[] | null) => {
      if (!active || !pixels?.length) return
      const bytes = new Uint8ClampedArray(pixels.length * 4)
      for (let i = 0; i < pixels.length; i++) {
        bytes[i * 4] = pixels[i] >> 16 & 255
        bytes[i * 4 + 1] = pixels[i] >> 8 & 255
        bytes[i * 4 + 2] = pixels[i] & 255
        bytes[i * 4 + 3] = 255
      }
      const next = paletteFromPixels(bytes)
      if (!next.length) return
      if (backdropPalettes.size >= 50) backdropPalettes.delete(backdropPalettes.keys().next().value!)
      backdropPalettes.set(uri, next)
      setSampled({ uri, palette: next })
    }).catch(() => {})
    return () => { active = false; bridge.cancelScenePixels?.() }
  }, [settled.uri, backdropStyle])
  const palette = React.useMemo(() => {
    if (settled.uri) {
      const cached = backdropPalettes.get(settled.uri) ?? (sampled?.uri === settled.uri ? sampled.palette : undefined)
      if (cached?.length) return cached
    }
    return scenePalette(settled.hash)
  }, [settled.uri, settled.hash, sampled])
  if (backdropStyle === 'none') return null
  if (backdropStyle === 'image') return isDetail || noImage || !item?.backdrop ? null :
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { top: -headerHeight }]}>
      <SiarrFeatheredBackdrop uri={item.backdrop} dim={0.55} style={s.tvBackdrop} />
    </View>
  const animate = settings.animations !== 'off'
  return <View pointerEvents="none" style={[StyleSheet.absoluteFill, { top: -headerHeight }, !touch && isDetail && s.detailTone]}>
    {NativeScene
      ? <NativeScene style={StyleSheet.absoluteFill} palette={palette} animate={animate} />
      : <SceneLayers item={item} surface={activeSurface} animate={animate} />}
  </View>
}
const radius = 7
function peekWidth(viewport: number, count: number) {
  return Math.max(1, (viewport - gap * Math.floor(count)) / count)
}

const posterProfiles = {
  Small: { columns: 9, visible: 8.25, episodes: 6.25, radius: 6 },
  Medium: { columns: 7, visible: 7.25, episodes: 5.25, radius: 7 },
  Large: { columns: 6, visible: 6.25, episodes: 4.25, radius: 8 }
}
type RowSize = PlayerSettings['posterSize']

const rowSizeSteps = [...posterSizes].reverse() as readonly RowSize[]

function RowSizePicker({ rows, size, disabled, choose, reveal }: {
  rows: Shelf[]; size: RowSize; initial?: RowSize; disabled: boolean; choose: (size: RowSize) => void; chooseOnFocus?: boolean
  reveal?: () => void
}) {
  const [width, setWidth] = useState(0)
  const profile = posterProfiles[size]
  const { width: screen } = useWindowDimensions()
  const scale = width / Math.max(1, screen - detailInset)
  const poster = peekWidth(screen - detailInset, profile.visible) * scale
  const cards = rows.find(row => row.items.length && !row.wide)?.items ?? rows[0]?.items
  const colours = ['#496576', '#8e654c', '#565371', '#43605c', '#775464', '#5e6f88', '#866e55']
  const stepIndex = Math.max(0, rowSizeSteps.indexOf(size))
  return <>
    <View accessible={false} importantForAccessibility="no-hide-descendants" onLayout={e => setWidth(e.nativeEvent.layout.width)}
      style={{ flexDirection: 'row', overflow: 'hidden', alignItems: 'center', height: width * .24, gap: gap * scale }}>
      {width > 0 && colours.map((backgroundColor, index) => {
        const card = cards?.[index]
        const uri = index ? card?.poster : thumbnail(card)
        const borderRadius = Math.max(3, profile.radius * scale)
        return <View key={index} style={{ width: index ? poster : poster * 8 / 3, height: poster * 1.5,
          borderRadius, overflow: 'hidden', backgroundColor }}>
          {uri && <SiarrArtImage uri={uri} resizeMode="cover" style={StyleSheet.absoluteFill} />}
          {!index && <View style={[StyleSheet.absoluteFill, { borderRadius, borderWidth: 2, borderColor: 'white' }]} />}
        </View>
      })}
    </View>
    <SettingSlider label="Row size" value={stepIndex} min={0} max={rowSizeSteps.length - 1} step={1} ticks={rowSizeSteps.length}
      text={size} preferred disabled={disabled} onFocus={reveal} onChange={index => choose(rowSizeSteps[index])} />
    <Text style={s.settingHint}>{touch
      ? `${touchColumns(screen - (screen < 680 ? 32 : detailInset * 2), size)} posters across`
      : `${profile.columns} posters · ${Math.floor(profile.episodes)} episodes across`}</Text>
  </>
}

export function RowSizeWelcome({ library, done }: { library: LibraryState; done: () => void }) {
  const [size, setSize] = useState<RowSize>('Large')
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!saving) done()
      return true
    })
    return () => back.remove()
  }, [saving, done])
  async function save() {
    if (saving) return
    setSaving(true)
    if (await library.savePlayerSettings({ ...library.playerSettings, posterSize: size })) return done()
    setSaving(false)
    setFailed(true)
  }
  return <View style={[s.screen, { justifyContent: 'center', alignItems: 'center', padding: 16 }]}>
    <SceneColours item={library.rows[0]?.items[0]} />
    <ScrollView style={[s.accountPanel, { width: 496 }]} contentContainerStyle={s.accountContent}>
      <Text accessibilityRole="header" style={s.accountName}>Choose your row size</Text>
      <RowSizePicker rows={library.rows} size={size} initial="Large" disabled={saving} choose={setSize} chooseOnFocus />
      <Text style={s.hint}>You can change this later in Interface.</Text>
      {failed && <Text style={s.hint}>Could not save your choice. Try again or skip setup.</Text>}
      <Action label="Continue" primary disabled={saving} onPress={() => void save()} />
      <Action label="Skip" disabled={saving} onPress={done} />
    </ScrollView>
  </View>
}

export const PosterProfile = React.createContext(posterProfiles[defaultPlayerSettings.posterSize])
export { gap as posterGap }
const outline = 4 / PixelRatio.get()

export function PosterEdge({ radius, focused }: { radius: number; focused: boolean }) {
  return <View pointerEvents="none" style={[s.edge, { borderRadius: radius }, focused && s.edgeFocused]} />
}

export function Action({ label, onPress, onHold, disabled = false, selected = false, preferred = false, primary = false,
  tab = false, hero = false, section = false, menuItem = false, buttonRef, restoreAt, icon, vectorIcon, portrait, onFocus, multiline = false, accessibilityLabel = label, description }: {
  label: string; onPress: () => void; onHold?: () => void; disabled?: boolean; selected?: boolean; preferred?: boolean
  primary?: boolean; tab?: boolean; hero?: boolean; section?: boolean; menuItem?: boolean; buttonRef?: (node: View | null) => void; icon?: string; vectorIcon?: IconName; onFocus?: () => void
  multiline?: boolean; accessibilityLabel?: string; portrait?: string; description?: string
  restoreAt?: (y: number) => void
}) {
  const [focused, setFocused] = useState(false)
  const [failedPortrait, setFailedPortrait] = useState<string>()
  const showPortrait = portrait && portrait !== failedPortrait
  const outlined = hero && !touch
  const underlined = section && !touch
  const ink = focused && !outlined
  const Button = onHold ? CardPressable : Pressable
  return <Button {...(onHold ? { buttonRef, onQuick: onHold } : { ref: buttonRef })} onLayout={restoreAt && (event => restoreAt(event.nativeEvent.layout.y))}
    accessible accessibilityRole={tab ? 'tab' : 'button'}
    accessibilityLabel={accessibilityLabel} accessibilityHint={onHold ? 'Hold for actions.' : description} accessibilityState={{ disabled, selected }}
    disabled={disabled} focusable={!disabled} hasTVPreferredFocus={!touch && preferred && !disabled}
    onPress={() => { navigationAction(navigationPress('select'), 'activate'); onPress() }}
    onFocus={() => { setFocused(true); onFocus?.() }} onBlur={() => setFocused(false)}
    style={[s.action, !!description && s.describedAction, tab && s.tab, selected && !underlined && s.selected, primary && s.primary,
      outlined && s.heroButton, underlined && s.sectionTab, menuItem && s.menuItem,
    !!showPortrait && s.portraitAction,
      focused && (outlined ? s.heroFocus : s.focus), disabled && s.disabled]}>
    {!!showPortrait && <Image source={{ uri: portrait }} accessible={false} style={s.creditPhoto}
      onError={() => setFailedPortrait(portrait)} />}
    <View style={vectorIcon ? s.iconLabelRow : undefined}>
      {!!vectorIcon && <SiarrIcon name={vectorIcon} size={outlined ? 12 : 13} color={ink ? '#111' : '#f8f8fa'} />}
      <Text numberOfLines={multiline ? undefined : 1} style={[s.actionText, multiline && s.optionText, (!!showPortrait || !!vectorIcon) && { flexShrink: 1, width: 'auto' }, outlined && s.heroText, underlined && s.sectionText,
        tab && !selected && !focused && s.inactive, ink && s.ink]}>
        {!vectorIcon && icon ? icon + '  ' : ''}{label}
      </Text>
    </View>
    {!!description && <Text style={[s.hint, s.actionHint, focused && s.ink]}>{description}</Text>}
    {underlined && selected && !focused && <View style={[s.underline, s.shortLine]} />}
  </Button>
}

export function VoiceSearch({ onResult, disabled }: { onResult: (query: string) => void; disabled?: boolean }) {
  const { showVoiceSearch } = React.useContext(interfaceSettings)
  const [available, setAvailable] = useState(false)
  const button = useRef<View | null>(null)
  const listening = useRef(false)
  const voice = androidTV && showVoiceSearch ? NativeModules.SiarrVoiceSearch : undefined
  useEffect(() => {
    if (!voice) return
    let active = true
    voice.available().then((supported: boolean) => { if (active) setAvailable(supported) }).catch(() => {})
    return () => { active = false }
  }, [voice])
  if (!voice || !available) return null
  async function listen() {
    if (listening.current) return
    listening.current = true
    try {
      const query: string | null = await voice.listen()
      if (query && button.current) onResult(query)
    } catch {
      if (button.current) ToastAndroid.show('Voice search unavailable. Try typing instead.', ToastAndroid.LONG)
    } finally {
      listening.current = false
      button.current?.requestTVFocus()
    }
  }
  return <Action label="Voice search" buttonRef={node => { button.current = node }} disabled={disabled} onPress={listen} />
}

export function TrailerAction({ trailers = [], library, disabled, onFocus }: {
  trailers?: Card['remoteTrailers']; library?: Pick<LibraryState, 'localTrailers' | 'playExtra'>; disabled: boolean; onFocus?: () => void
}) {
  const insets = useSafeInsets()
  const [dialog, setDialog] = useState<'choose' | 'unavailable'>()
  const button = useRef<View | null>(null)
  const opening = useRef(false)
  const choices = [
    ...(library ? library.localTrailers.map(card => ({
      key: card.id, name: card.name, source: 'Jellyfin', open: () => { close(); library.playExtra(card) }
    })) : []),
    ...trailers.map(({ name, url }) => ({ key: url, name, source: 'YouTube', open: () => void play(url) }))
  ]
  if (!choices.length) return null
  const multiple = choices.length > 1
  function close() {
    setDialog(undefined)
    requestAnimationFrame(() => button.current?.requestTVFocus())
  }
  async function play(url: string) {
    if (opening.current) return
    opening.current = true
    try {
      await Linking.openURL(url)
      close()
    } catch {
      setDialog('unavailable')
    } finally {
      opening.current = false
    }
  }
  return <>
    <Action hero vectorIcon="trailer" label={multiple ? 'Trailers' : 'Trailer'} disabled={disabled}
      buttonRef={node => { button.current = node }} onFocus={onFocus}
      onPress={() => multiple ? setDialog('choose') : choices[0].open()} />
    {dialog && <Modal transparent onRequestClose={close}>
      <View style={[s.modalShade, s.playbackShade, touch && {
        paddingTop: Math.max(22, insets.top + 12), paddingBottom: Math.max(22, insets.bottom + 12),
        paddingHorizontal: Math.max(16, insets.left + 12, insets.right + 12)
      }]}>
        {touch && <Pressable style={StyleSheet.absoluteFill} accessible={false} onPress={close} />}
        <ScrollView style={[s.playbackPanel, s.playbackOptions, { padding: 0 }]} contentContainerStyle={[s.playbackOptionContent, { padding: 20 }]}>
          <Text style={s.accountName} accessibilityRole="header">{dialog === 'choose' ? 'Trailers' : 'Trailer unavailable'}</Text>
          {dialog === 'choose' ? choices.map(({ key, name, source, open }, index) =>
            <Action multiline key={key} label={name} description={source} preferred={index === 0} onPress={open} />)
            : <Text style={s.copy}>{touch ? 'This device' : 'This TV'} couldn’t open the trailer. Check that YouTube or a web browser is installed.</Text>}
          <Action label="Back" preferred={dialog === 'unavailable'} onPress={close} />
        </ScrollView>
      </View>
    </Modal>}
  </>
}

function Time() {
  const [now, setNow] = useState(new Date())
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 15000)
    return () => clearInterval(timer)
  }, [])
  return <Text style={s.time}>{now.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</Text>
}

function Metadata({ item, compact = false, hub = false }: { item: Card; compact?: boolean; hub?: boolean }) {
  const settings = React.useContext(interfaceSettings)
  const pill = !touch
  const value = pill ? s.pill : s.meta
  return <View style={[s.metadata, pill && s.compactMetadata, hub && s.hubMetadataRow]}>
    {hub ? !!item.genres[0] && <Text style={s.hubGenre} numberOfLines={1}>{item.genres[0]}</Text>
      : <Text style={s.genre}>{item.genres[0] || item.type}</Text>}
    {settings.showCertificate && !!item.certificate && <Text style={pill ? s.pill : s.certificate}>{item.certificate}</Text>}
    {!!(item.premiere || item.year) && <Text style={value}>{item.premiere || item.year}</Text>}
    {!hub && !!item.runtime && <Text style={value}>{compact && item.remaining || item.runtime}</Text>}
    {item.seasonCount != null && <Text style={value}>{item.seasonCount} {item.seasonCount === 1 ? 'season' : 'seasons'}</Text>}
    {settings.showCommunityRating && !!item.rating && <View style={[s.ratingPill, pill && s.pillRow]}>
      <SiarrIcon name="star" size={11} color="#facc15" />
      <Text style={pill ? s.pillText : s.meta}>{item.rating.toFixed(1)}</Text>
    </View>}
    {settings.showCriticRating && item.criticRating != null && <View style={[s.ratingPill, pill && s.pillRow]}>
      <SiarrIcon name={item.criticRating >= 60 ? 'rt_fresh' : 'rt_rotten'} size={11} tint={false} />
      <Text style={pill ? s.pillText : s.meta}>{item.criticRating}%</Text>
    </View>}
    {compact && !!item.discovery?.status && <Text style={value}>{item.discovery.status}</Text>}
    {!compact && (item.versionCount ?? 1) > 1 && <Text style={value}>{item.versionCount} versions</Text>}
  </View>
}

const HubSummary = React.memo(function HubSummary({ item, source, active }: { item: Card; source: LibraryState['spotlight']; active?: boolean }) {
  const id = item.type === 'Episode' && !item.genres.some(g => g.trim()) ? item.seriesId : undefined
  const facts = id ? source?.cached(id) : undefined
  const [, refresh] = React.useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    if (!id || !source || !active || facts) return
    const controller = new AbortController()
    const { signal } = controller
    void source.load(id, signal).then(() => {
      if (!signal.aborted && source.cached(id)) refresh()
    }).catch(() => {})
    return () => controller.abort()
  }, [source, id, active, facts])
  const runtime = item.resume > 0 && item.duration != null && item.duration > item.resume
    ? durationLabel(Math.floor((item.duration - item.resume) / 60)) : item.runtime
  const display = { ...item, runtime, genres: facts?.genres ?? item.genres, certificate: item.certificate?.trim() || facts?.certificate }
  return <View style={s.hubSummary}>
    <Metadata item={display} compact hub />
    <View style={s.hubCopy}>
      {!!item.episodeHeading && <Text style={[s.spotlightCopy, s.episode]} numberOfLines={1}>{item.episodeHeading}</Text>}
      <Text style={s.spotlightCopy} numberOfLines={item.episodeHeading ? 2 : 3}>{item.overview || item.tagline || ''}</Text>
    </View>
  </View>
})

// Lightweight instant text slot (Animations 'On' uses smooth glides with clean instant text swaps).
function CrossfadeBox<T>({ item, placeholderStyle, render }: {
  itemKey?: string; item?: T; duration?: number; placeholderStyle?: object; render: (item: T) => React.ReactNode
}) {
  return <View pointerEvents="none">
    {item ? render(item) : <View style={placeholderStyle ?? s.hubSummary} />}
  </View>
}

function Summary({ item, expanded = false, spotlight = false }: { item: Card; expanded?: boolean; spotlight?: boolean }) {
  const [touchExpanded, setTouchExpanded] = useState(false)
  useEffect(() => { setTouchExpanded(false) }, [item.id])
  const heading = item.episodeHeading || (item.episode && [item.episode, shortTitle(item)].join(' '))
  const body = item.overview || item.tagline || ''
  const canToggle = touch && !spotlight && body.length > 0
  const isExpanded = canToggle ? touchExpanded : expanded
  const showToggleHint = canToggle && (touchExpanded || body.length > 120)
  const copyStyle = [s.overview, isExpanded && s.fullOverview, spotlight && !touch && s.spotlightCopy]
  return <View style={[s.summary, spotlight && !touch && s.spotlightSummary]}>
    <Metadata item={item} compact={spotlight} hub={spotlight && touch} />
    {spotlight && !item.remaining && item.played && <Text style={s.meta}>✓ Watched</Text>}
    {canToggle ? <Pressable accessibilityRole="button"
      accessibilityLabel={isExpanded ? 'Collapse synopsis' : 'Expand synopsis'}
      onPress={() => setTouchExpanded(v => !v)}
      style={({ pressed }) => [pressed && { opacity: .8 }]}>
      <View>
        {!!heading && <Text style={[...copyStyle, s.episode]} numberOfLines={1}>{heading}</Text>}
        <Text style={copyStyle} numberOfLines={isExpanded ? undefined : heading ? 2 : 3}>
          {body}
        </Text>
      </View>
      {showToggleHint && <Text style={s.synopsisToggle}>{isExpanded ? 'Less' : 'More'}</Text>}
    </Pressable> : <View style={!isExpanded && spotlight ? (touch ? s.touchSpotlightCopyBox : s.tvSpotlightCopyBox) : undefined}>
      {!!heading && <Text style={[...copyStyle, s.episode]} numberOfLines={1}>{heading}</Text>}
      <Text style={copyStyle} numberOfLines={isExpanded ? undefined : heading ? 2 : 3}>
        {body}
      </Text>
    </View>}
  </View>
}

// Personal Siarr's two-part emphasized curve for vertical glides and fast-launch horizontal curve.
const startCurve = Easing.bezier(.3, 0, .8, .15)
const endCurve = Easing.bezier(.05, .7, .1, 1)
function emphasized(t: number) {
  return t <= 1 / 6 ? .4 * startCurve(6 * t) : .4 + .6 * endCurve((6 * t - 1) / 5)
}
const horizontalMotion = Easing.bezier(.16, .84, .24, 1)
function thumbnail(item?: Card) {
  return item?.wide || item?.backdrop || item?.poster
}
function useWarmThumbnails(active: boolean, left?: string, right?: string, above?: string, below?: string) {
  useEffect(() => {
    if (!NativeModules.SiarrArtwork?.thumbnails) return
    const urls = active ? [right, left, below, above].filter(Boolean) : []
    NativeModules.SiarrArtwork.thumbnails(urls)
  }, [active, left, right, above, below])
  useEffect(() => () => {
    NativeModules.SiarrArtwork?.thumbnails?.([])
  }, [])
}

export function AvailabilityBadge({ status }: { status?: string }) {
  if (!status) return null
  if (status === 'Available') {
    return <View pointerEvents="none" style={[s.availBadge, { backgroundColor: '#22c55e' }]}>
      <SiarrIcon name="check" size={11} color="#fff" />
    </View>
  }
  if (status === 'Partially available') {
    return <View pointerEvents="none" style={[s.availBadge, { backgroundColor: '#16a34a' }]}>
      <Text style={s.availDash}>–</Text>
    </View>
  }
  if (status === 'Pending' || status === 'Processing' || status === 'Requested' || status === '4K requested') {
    return <View pointerEvents="none" style={[s.availBadge, { backgroundColor: '#eab308' }]}>
      <SiarrIcon name="clock" size={11} color="#111" />
    </View>
  }
  return null
}

const Art = React.memo(function Art({ item, wide = false, focused = false, episodeCard = false, spotlight = false, showCaption = true }: {
  item: Card; wide?: boolean; focused?: boolean; episodeCard?: boolean; spotlight?: boolean; showCaption?: boolean
}) {
  const [failed, setFailed] = useState<string>()
  const corners = { borderRadius: React.useContext(PosterProfile).radius }
  const src = wide ? thumbnail(item) : item.poster
  const fallback = wide ? item.seriesThumb : undefined
  const art = failed !== src ? src : fallback ?? (spotlight && item.poster !== src ? item.poster : undefined)
  const tvEpisode = !touch && episodeCard
  const caption = showCaption && (wide || (touch && (item.type === 'Season' || item.type === 'Episode')))
  const progress = item.duration && item.resume > 0 ? Math.min(100, item.resume / item.duration * 100) : 0
  const partial = progress > 0 && progress < 100
  const overlayTime = wide && caption && !episodeCard && item.type !== 'Genre' && item.type !== 'Browse'
    ? (item.resume > 0 && item.duration != null && item.duration > item.resume
        ? durationLabel(Math.ceil((item.duration - item.resume) / 60))
        : (item.remaining ? item.remaining.replace(/\s+left$/i, '') : '') || item.runtime || '')
    : ''
  const titleLabel = spotlight ? item.title || item.name
    : touch || item.type === 'Episode' ? [item.episode, item.name].filter(Boolean).join('  ')
    : item.title || item.name
  if (item.type === 'Browse') return <View style={[s.cover, corners, s.moreCard]}>
    <SiarrIcon name="arrow" size={34} color="white" />
    <PosterEdge radius={corners.borderRadius} focused={focused} />
  </View>
  return <View style={[s.cover, corners]}>
    {art && spotlight && art !== item.poster && !!item.poster && <SiarrArtImage uri={item.poster}
      style={StyleSheet.absoluteFill} resizeMode="cover" />}
    {art ? <SiarrArtImage uri={art} style={StyleSheet.absoluteFill} resizeMode="cover"
      onError={() => { if (art === src) setFailed(art) }} /> : !caption &&
      <Text style={s.noArt} numberOfLines={4}>{item.name}</Text>}
    {episodeCard ? <View style={[s.thumbnailShade, s.episodeCaption]}>
      {!!item.episode && <Text numberOfLines={1} style={s.episodeCode}>{tvEpisode ? item.episodeCode ?? item.episode : item.episode}</Text>}
      <Text numberOfLines={1} style={s.episodeTitle}>{shortTitle(item)}</Text>
    </View> : caption && <View style={[s.thumbnailShade, progress > 0 && s.thumbnailShadeProgress]}>
      {overlayTime ? <View style={s.thumbTitleRow}>
        <Text numberOfLines={1} style={[s.thumbTitle, s.thumbTitleFlex]}>{titleLabel}</Text>
        <Text numberOfLines={1} style={s.thumbTime}>{overlayTime}</Text>
      </View> : <Text numberOfLines={2} style={s.thumbTitle}>{titleLabel}</Text>}
    </View>}
    {item.discovery && <AvailabilityBadge status={item.discovery.status} />}
    {item.favorite && <View pointerEvents="none" style={s.savedBadge}><SiarrIcon name="heart" size={14} color="#ff4444" /></View>}
    {!spotlight && !episodeCard && (item.versionCount ?? 1) > 1 && <Text pointerEvents="none" style={[s.versionBadge, item.favorite && { left: 24 }]}>{item.versionCount}</Text>}
    {item.played && !(tvEpisode && partial) && <View pointerEvents="none" style={s.playedBadge}><SiarrIcon name="check" size={11} color="#f2f2f2" /></View>}
    {(tvEpisode ? partial : progress > 0) && <View style={s.progress}><View style={[s.progressFill, { width: (progress + '%') as `${number}%` }]} /></View>}
    <PosterEdge radius={corners.borderRadius} focused={focused} />
  </View>
})

function spoken(item: Card) {
  if (item.discovery) return [item.name, 'Discover', item.discovery.kind === 'tv' ? 'Series' : 'Movie',
    item.discovery.year, item.discovery.status].filter(Boolean).join(' · ')
  const status = item.resume > 0 ? ' · Resume at ' + clock(item.resume) : item.played ? ' · Played' : ''
  return item.name + ' · ' + item.type + status + (item.favorite ? ' · Saved' : '')
}

// Keep the slot and scroll offsets fixed while the focused artwork grows into the gutter.
const focusScale = 1.05
function shelfGutters(width: number, height: number) {
  const x = Math.ceil(width * (focusScale - 1) / 2) + 4
  const y = Math.ceil(height * (focusScale - 1) / 2) + 4
  return {
    style: { height: height + 2 * y, marginHorizontal: -x, marginVertical: -y },
    contentContainerStyle: { paddingHorizontal: x, paddingVertical: y }
  }
}

function ShelfArt({ item, wide, focused, showCaption = true }: {
  item: Card; wide: boolean; focused: boolean; showCaption?: boolean
}) {
  const scale = useRef(new Animated.Value(1)).current
  const previous = useRef(false)
  useEffect(() => {
    if (previous.current === focused) return
    previous.current = focused
    const animation = Animated.timing(scale, { toValue: focused ? focusScale : 1, duration: 150,
      easing: Easing.out(Easing.cubic), useNativeDriver: true })
    animation.start()
    return () => animation.stop()
  }, [focused, scale])
  return <Animated.View style={{ flex: 1, transform: [{ scale }] }}>
    <Art item={item} wide={wide} focused={focused} showCaption={showCaption} />
  </Animated.View>
}

const Tile = React.memo(function Tile({
  item, index = 0, width, height, preferred, busy,
  onFocus, onPress, spotlight, onDetails, onQuick,
  onFocusItem, onBlurIndex, onPressItem, onDetailsItem, onQuickItem,
  opensPlayer, entryRef, onBlur, shelf, wallCard,
  nextFocusUp, nextFocusDown, nextFocusLeft, nextFocusRight,
  trapLeft = false, trapRight = false,
  scrollSnapAlign, showCaption = true
}: {
  item: Card; index?: number; width: number; height: number; preferred: boolean; busy: boolean
  onFocus?: () => void; onPress?: () => void
  onFocusItem?: (item: Card, index: number) => void; onBlurIndex?: (index: number) => void
  onPressItem?: (item: Card) => void; onDetailsItem?: (item: Card) => void; onQuickItem?: (item: Card) => void
  spotlight?: boolean; onDetails?: () => void; onQuick?: () => void; opensPlayer?: boolean
  entryRef?: (node: View | null) => void; onBlur?: () => void; shelf?: boolean; wallCard?: boolean
  nextFocusUp?: number; nextFocusDown?: number; nextFocusLeft?: number; nextFocusRight?: number
  trapLeft?: boolean; trapRight?: boolean
  scrollSnapAlign?: 'start' | 'center' | 'end'; showCaption?: boolean
}) {
  const [focused, setFocused] = useState(false)
  const [selfTag, setSelfTag] = useState<number>()
  const button = useRef<View>(null)
  const handlePress = React.useCallback(() => {
    if (onPressItem) onPressItem(item)
    else onPress?.()
  }, [onPressItem, onPress, item])
  const hasDetails = !!(onDetailsItem || onDetails)
  const hasQuick = !item.discovery && !item.explore && !!(onQuickItem || onQuick)
  const handleDetails = React.useCallback(() => {
    if (onDetailsItem) onDetailsItem(item)
    else onDetails?.()
  }, [onDetailsItem, onDetails, item])
  const handleQuick = React.useCallback(() => {
    if (onQuickItem) onQuickItem(item)
    else onQuick?.()
  }, [onQuickItem, onQuick, item])

  if (touch) return <CardPressable accessibilityRole="button" accessibilityLabel={spoken(item)}
    onDetails={hasDetails ? handleDetails : undefined} onQuick={hasQuick ? handleQuick : undefined} opensPlayer={opensPlayer}
    disabled={busy} onPress={handlePress} style={({ pressed }) => ({ width, opacity: pressed ? .7 : 1 })}>
    <View style={{ height }}><Art item={item} wide={width > height} spotlight={spotlight} showCaption={showCaption} /></View>
    {spotlight && <Summary item={item} spotlight />}
  </CardPressable>

  const resolvedLeft = trapLeft ? (nextFocusLeft ?? selfTag) : nextFocusLeft
  const resolvedRight = trapRight ? (nextFocusRight ?? selfTag) : nextFocusRight
  return <CardPressable buttonRef={node => {
      button.current = node
      entryRef?.(node)
      if (trapLeft || trapRight) {
        const tag = node ? findNodeHandle(node) ?? undefined : undefined
        setSelfTag(prev => prev === tag ? prev : tag)
      }
    }} accessible accessibilityRole="button" accessibilityLabel={spoken(item)}
    onDetails={hasDetails ? handleDetails : undefined} onQuick={hasQuick ? handleQuick : undefined} opensPlayer={opensPlayer}
    nextFocusUp={nextFocusUp} nextFocusDown={nextFocusDown} nextFocusLeft={resolvedLeft} nextFocusRight={resolvedRight}
    scrollSnapAlign={scrollSnapAlign} onLayout={() => { if (preferred && !busy) button.current?.requestTVFocus() }}
    disabled={busy} focusable={!busy} hasTVPreferredFocus={preferred && !busy} onPress={handlePress}
    onFocus={() => {
      setFocused(true)
      if (onFocusItem) onFocusItem(item, index)
      else onFocus?.()
    }}
    onBlur={() => {
      setFocused(false)
      if (onBlurIndex) onBlurIndex(index)
      else onBlur?.()
    }}
    style={{ width, height }}>
    {wallCard ? <View style={{ flex: 1, transform: focused ? [{ scale: 1.04 }] : undefined }}>
        <Art item={item} wide={width > height} focused={focused} showCaption={showCaption} />
      </View>
      : shelf ? <ShelfArt item={item} wide={width > height} focused={focused} showCaption={showCaption} />
      : <Art item={item} wide={width > height} focused={focused} showCaption={showCaption} />}
  </CardPressable>
})

// As in the personal Modern layout, the wide thumbnail keeps native focus.
// Only the visible posters and the next row are mounted, even on large servers.
function RowPicker({ rows, selected, entry, onSelect, onDown, onUp, onFocusChange, busy }: {
  rows: Shelf[]; selected: string; entry: React.RefObject<View | null>; busy: boolean
  onSelect: (row: Shelf) => void; onDown: () => void; onUp: () => void; onFocusChange: (focused: boolean) => void
}) {
  const strip = useRef<ScrollView>(null)
  const offsets = useRef(new Map<string, number>())
  const [focus, setFocus] = useState<string>()
  function reveal(id: string) {
    const x = offsets.current.get(id)
    if (x != null) strip.current?.scrollTo({ x: Math.max(0, x - (detailInset - 4)), animated: true })
  }
  useEffect(() => { if (!focus) reveal(selected) }, [selected, focus])
  useTVEventHandler(({ eventType, eventKeyAction }) => {
    if (!focus || busy || !directionPressed(eventKeyAction)) return
    if (eventType === 'up') onUp()
    if (eventType === 'down') onDown()
  })
  return <TVFocusGuideView trapFocusUp trapFocusDown trapFocusLeft trapFocusRight style={s.rowPicker}>
    <ScrollView horizontal ref={strip} showsHorizontalScrollIndicator={false} contentContainerStyle={s.pickerContent}>
      {rows.map(row => {
        const isFocused = focus === row.id
        const isSelected = selected === row.id
        return <Pressable key={row.id} ref={isSelected ? entry : undefined} disabled={busy}
          accessibilityRole="tab" accessibilityLabel={row.label} accessibilityState={{ selected: isSelected }}
          onLayout={event => {
            offsets.current.set(row.id, event.nativeEvent.layout.x)
            if (isSelected && !focus) reveal(row.id)
          }}
          onFocus={() => { setFocus(row.id); onFocusChange(true); reveal(row.id) }}
          onBlur={() => { setFocus(undefined); onFocusChange(false) }}
          onPress={() => onSelect(row)} style={[s.rowTab, isFocused && s.focus]}>
          <Text numberOfLines={1} style={[s.actionText, s.sectionText, !isSelected && !isFocused && s.inactive, isFocused && s.ink]}>{row.label}</Text>
          {isSelected && !isFocused && <View style={[s.underline, s.shortLine]} />}
        </Pressable>
      })}
    </ScrollView>
  </TVFocusGuideView>
}

export type ShelfMemory = { row?: string; positions: Map<string, { id: string; column: number }> }

const hubSummaryHeight = 12 + 18 + 8 + 3 * 14
const normalMoveMs = 185
const rapidMoveMs = 75
const rapidWindowMs = 550
const minStepIntervalMs = 55
type RowActions = Partial<Pick<LibraryState, 'spotlight'>> & Pick<LibraryState, 'rows' | 'selectedRow' | 'selectedId' | 'tab' | 'focus' | 'selectCard' | 'open' | 'quickOpen' | 'opensPlayer'>

type HorizontalStep = {
  seq: number
  rowId: string
  fromIndex: number
  toIndex: number
  fromItem: Card
  toItem: Card
  direction: number
  duration: number
  progress: Animated.Value
  trace?: NavigationPress
}

type VerticalStep = {
  seq: number
  from: number
  to: number
  duration: number
  trace?: NavigationPress
}

const rowPoolLimit = 8
const rowPoolOffsets = [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6, 7, -7]

// Persistent monotonic horizontal rail per row: cards stay at fixed index coordinates
// while railX glides directly to -itemIndex * pitch, avoiding Fabric mount-vs-transform jumps.
const PinnedRowLayer = React.memo(function PinnedRowLayer({
  owner, rowPosition, isActive, rowY, stride, portrait, wide, cardHeight, count,
  focused, summaryActive, busy, itemIndex, horizontalStep, profileRadius, spotlight,
  onOpen, onQuick, opensPlayer, stripRef
}: {
  owner: Shelf; rowPosition: number; isActive: boolean; rowY: Animated.Value; stride: number
  portrait: number; wide: number; cardHeight: number; count: number
  focused: boolean; summaryActive: boolean; busy: boolean; itemIndex: number
  horizontalStep?: HorizontalStep; profileRadius: number; spotlight: RowActions['spotlight']
  onOpen: (card: Card, owner: Shelf, details?: boolean) => void
  onQuick: (card: Card, owner: Shelf) => void
  opensPlayer: (card: Card) => boolean
  stripRef: React.RefObject<View | null>
}) {
  const cardWidth = owner.wide ? wide : portrait
  const pitch = cardWidth + gap
  const rtl = I18nManager.isRTL ? -1 : 1
  const extra = owner.wide ? 0 : wide - portrait
  const lead = owner.items[itemIndex]
  const full = lead.type !== 'Browse'
  const railX = useRef(new Animated.Value(-itemIndex * pitch * rtl)).current
  const browseExpand = useRef(new Animated.Value(full ? 1 : 0)).current
  const running = useRef<Animated.CompositeAnimation | undefined>(undefined)
  const lastSeq = useRef(0)
  const synced = useRef({ index: itemIndex, pitch, rtl, full })
  const [settledSeq, setSettledSeq] = useState(0)

  const activeStep = horizontalStep && horizontalStep.seq !== settledSeq && horizontalStep.toIndex === itemIndex
    ? horizontalStep : undefined

  useEffect(() => () => { running.current?.stop() }, [])

  React.useLayoutEffect(() => {
    const targetX = -itemIndex * pitch * rtl
    const targetBrowse = full ? 1 : 0
    const step = horizontalStep && horizontalStep.seq !== lastSeq.current && horizontalStep.toIndex === itemIndex
      ? horizontalStep : undefined
    if (!step) {
      if (synced.current.pitch !== pitch || synced.current.rtl !== rtl || synced.current.index !== itemIndex) {
        running.current?.stop()
        running.current = undefined
        railX.setValue(targetX)
        browseExpand.setValue(targetBrowse)
      } else if (synced.current.full !== full) {
        browseExpand.setValue(targetBrowse)
      }
      synced.current = { index: itemIndex, pitch, rtl, full }
      return
    }
    lastSeq.current = step.seq
    synced.current = { index: itemIndex, pitch, rtl, full }
    running.current?.stop()
    if (step.duration <= 0) {
      running.current = undefined
      railX.setValue(targetX)
      step.progress.setValue(1)
      browseExpand.setValue(targetBrowse)
      setSettledSeq(step.seq)
      return
    }
    const animations: Animated.CompositeAnimation[] = [
      Animated.timing(railX, { toValue: targetX, duration: step.duration, easing: horizontalMotion, useNativeDriver: true }),
      Animated.timing(step.progress, { toValue: 1, duration: step.duration, easing: Easing.linear, useNativeDriver: true })
    ]
    if ((step.fromItem.type !== 'Browse') !== full) {
      animations.push(Animated.timing(browseExpand, { toValue: targetBrowse, duration: step.duration, easing: horizontalMotion, useNativeDriver: true }))
    } else {
      browseExpand.setValue(targetBrowse)
    }
    const motion = Animated.parallel(animations)
    running.current = motion
    navigationMotion(step.trace, stripRef.current, pitch)
    motion.start(({ finished }) => {
      if (running.current !== motion) return
      running.current = undefined
      if (finished && step.trace) step.trace.end = navigationTime()
      setSettledSeq(step.seq)
    })
  }, [itemIndex, pitch, rtl, full, horizontalStep, railX, browseExpand, stripRef])

  const rowOpacity = React.useMemo(() => rowY.interpolate({
    inputRange: [
      -(rowPosition + 1) * stride,
      -(rowPosition + .96) * stride,
      -rowPosition * stride,
      -(rowPosition - 1) * stride,
      -(rowPosition - 1.96) * stride,
      -(rowPosition - 2) * stride
    ],
    outputRange: [0, .25, 1, .25, .25, 0],
    extrapolate: 'clamp'
  }), [rowY, rowPosition, stride])

  const centerY = -rowPosition * stride
  const halfBand = .5 * stride
  const rowExpand = React.useMemo(() => rowY.interpolate({
    inputRange: [centerY - halfBand - .5, centerY - halfBand + .5, centerY + halfBand - .5, centerY + halfBand + .5],
    outputRange: [0, 1, 1, 0],
    extrapolate: 'clamp'
  }), [rowY, centerY, halfBand])

  const rightX = React.useMemo(() => {
    if (owner.wide || extra <= 0) return railX
    const expandOffset = Animated.multiply(rowExpand, browseExpand).interpolate({
      inputRange: [0, 1], outputRange: [0, extra * rtl]
    })
    return Animated.add(railX, expandOffset)
  }, [owner.wide, extra, rtl, railX, rowExpand, browseExpand])

  // Fast opaque cut at ~16% of step duration (~29ms normal / ~12ms rapid) so Left/Right responds immediately.
  const outgoingThumbAlpha = React.useMemo(() => activeStep?.progress.interpolate({
    inputRange: [0, .15, .17, 1], outputRange: [1, 1, 0, 0], extrapolate: 'clamp'
  }), [activeStep?.progress])
  const incomingCutAlpha = React.useMemo(() => activeStep?.progress.interpolate({
    inputRange: [0, .15, .17, 1], outputRange: [0, 0, 1, 1], extrapolate: 'clamp'
  }), [activeStep?.progress])
  // Dissolve the retreating duplicate portrait sliver cleanly right as the wide spotlight flips.
  const incomingSliverAlpha = React.useMemo(() => activeStep?.progress.interpolate({
    inputRange: [0, .14, .28, 1], outputRange: [1, 1, 0, 0], extrapolate: 'clamp'
  }), [activeStep?.progress])
  // Smoothly fade the row spotlight summary out/in during vertical row transitions (avoids 1px cut flash).
  const summaryRowOpacity = React.useMemo(() => rowY.interpolate({
    inputRange: [
      -(rowPosition + .45) * stride,
      -rowPosition * stride,
      -(rowPosition - .45) * stride
    ],
    outputRange: [0, 1, 0],
    extrapolate: 'clamp'
  }), [rowY, rowPosition, stride])

  const previous = activeStep?.fromItem
  const previousFull = previous ? previous.type !== 'Browse' : full
  const historyStart = Math.max(0, itemIndex - 2)
  const historyEnd = itemIndex
  const rightStart = Math.max(0, itemIndex - 1)
  const rightEnd = Math.min(owner.items.length - 1, itemIndex + count + 1)

  return <Animated.View pointerEvents={isActive ? 'box-none' : 'none'}
    importantForAccessibility={isActive ? 'auto' : 'no-hide-descendants'}
    style={{ position: 'absolute', left: 0, right: 0, top: rowPosition * stride, opacity: rowOpacity }}>
    <Text style={[s.pinnedTitle, { marginStart: detailInset }]} accessibilityRole="header">{owner.label}</Text>
    <View style={{ height: cardHeight }}>
      <View pointerEvents="none" style={[s.historyBleed, { start: 0, width: detailInset, height: cardHeight }]}>
        <Animated.View style={{ height: cardHeight, transform: [{ translateX: railX }] }}>
          {owner.items.slice(historyStart, historyEnd + 1).map((card, offset) => {
            const k = historyStart + offset
            return <View key={card.id} style={{ position: 'absolute', start: detailInset + k * pitch, width: cardWidth, height: cardHeight, opacity: .5 }}>
              <Art item={card} wide={owner.wide} />
            </View>
          })}
        </Animated.View>
      </View>
      <View style={{ position: 'absolute', start: detailInset + cardWidth + gap, end: 0, top: 0, height: cardHeight, overflow: 'hidden', zIndex: 1 }}>
        <Animated.View ref={isActive ? stripRef : undefined} style={{ height: cardHeight, transform: [{ translateX: rightX }] }}>
          {owner.items.slice(rightStart, rightEnd + 1).map((card, offset) => {
            const k = rightStart + offset
            const retreatingLead = !!activeStep && activeStep.direction === 1 && k === itemIndex
            const hiddenBehindSpotlight = k < itemIndex || (k === itemIndex && !retreatingLead && (full || owner.wide))
            return <Animated.View key={card.id} pointerEvents={k > itemIndex ? 'auto' : 'none'}
              style={{
                position: 'absolute', start: (k - 1) * pitch, width: cardWidth, height: cardHeight,
                opacity: retreatingLead ? incomingSliverAlpha : hiddenBehindSpotlight ? 0 : 1
              }}>
              <CardPressable focusable={false} disabled={busy || k <= itemIndex}
                onDetails={() => onOpen(card, owner, true)} opensPlayer={opensPlayer(card)}
                onQuick={card.explore ? undefined : () => onQuick(card, owner)}
                onPress={() => onOpen(card, owner)} style={{ width: cardWidth, height: cardHeight }}>
                <Art item={card} wide={owner.wide} />
              </CardPressable>
            </Animated.View>
          })}
        </Animated.View>
      </View>
      <View accessible={false} pointerEvents="none" style={{ position: 'absolute', start: detailInset, top: 0, width: full || previousFull ? wide : cardWidth, height: cardHeight, zIndex: 2 }}>
        {!owner.wide && <View style={{ position: 'absolute', start: 0, top: 0, width: cardWidth, height: cardHeight }}>
          <Art item={lead} />
        </View>}
        {(previous && previous.id !== lead.id ? [lead, previous] : [lead]).map((card, layer) => {
          const cardFull = card.type !== 'Browse'
          const isOutgoing = layer > 0
          if (!cardFull && !owner.wide) {
            if (!isOutgoing) return null
            return <Animated.View key={card.id} style={{
              position: 'absolute', start: 0, top: 0, width: cardWidth, height: cardHeight,
              opacity: outgoingThumbAlpha
            }}>
              <Art item={card} />
            </Animated.View>
          }
          const layerOpacity = isOutgoing
            ? outgoingThumbAlpha
            : owner.wide ? 1 : (previous && !previousFull && incomingCutAlpha ? incomingCutAlpha : rowExpand)
          return <Animated.View key={card.id} style={{
            position: 'absolute', start: 0, top: 0, width: wide, height: cardHeight,
            opacity: layerOpacity
          }}>
            <Art item={card} wide spotlight={cardFull} />
          </Animated.View>
        })}
        {focused && isActive && (full && !owner.wide ? <>
          <Animated.View pointerEvents="none" style={{
            position: 'absolute', start: 0, top: 0, width: cardWidth, height: cardHeight,
            opacity: Animated.subtract(1, rowExpand)
          }}>
            <View style={[s.edge, { borderRadius: profileRadius }, s.edgeFocused]} />
          </Animated.View>
          <Animated.View pointerEvents="none" style={{
            position: 'absolute', start: 0, top: 0, width: wide, height: cardHeight,
            opacity: rowExpand
          }}>
            <View style={[s.edge, { borderRadius: profileRadius }, s.edgeFocused]} />
          </Animated.View>
        </> : <View pointerEvents="none" style={{
          position: 'absolute', start: 0, top: 0, width: full || owner.wide ? wide : cardWidth, height: cardHeight
        }}>
          <View style={[s.edge, { borderRadius: profileRadius }, s.edgeFocused]} />
        </View>)}
      </View>
    </View>
    <Animated.View style={{ marginStart: detailInset, opacity: summaryRowOpacity }}>
      <CrossfadeBox itemKey={full ? lead.id : undefined} item={full ? lead : undefined}
        duration={horizontalStep?.duration ?? normalMoveMs}
        render={card => <HubSummary item={card} source={spotlight} active={summaryActive} />} />
    </Animated.View>
  </Animated.View>
})

export function PinnedRows({ library: l, busy, active, onUp, onFocusChange, memory, picker, reservedHeight = 0, entryRef }: {
  library: RowActions; busy: boolean; active: boolean; onUp: () => void
  onFocusChange: (focused: boolean) => void; memory: ShelfMemory
  picker: React.RefObject<View | null>; reservedHeight?: number; entryRef?: (node: View | null) => void
}) {
  const { width, height } = useWindowDimensions()
  const animMode = React.useContext(interfaceSettings).animations
  const { positions } = memory
  const returning = l.selectedRow === 'hub-selector' || (!l.selectedRow && !!memory.row)
  const [rowId, setRowId] = useState(returning ? memory.row : l.selectedRow)
  const [focused, setFocused] = useState(false)
  const [current, setCurrent] = useState(returning && rowId ? positions.get(rowId)?.id : l.selectedId)
  const button = useRef<View>(null)
  const lastMove = useRef({ time: 0, axis: 0 })
  const verticalStrip = useRef<View>(null)
  const horizontalStrip = useRef<View>(null)
  const stepSeq = useRef(0)
  const verticalSeq = useRef(0)
  const lastVerticalSeq = useRef(0)
  const [horizontalStep, setHorizontalStep] = useState<HorizontalStep>()
  const [verticalStep, setVerticalStep] = useState<VerticalStep>()
  const [settledVerticalSeq, setSettledVerticalSeq] = useState(0)
  const verticalRunning = useRef<Animated.CompositeAnimation | undefined>(undefined)
  const queued = useRef<{ key: string; repeat: boolean; trace?: NavigationPress } | undefined>(undefined)
  const queueTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  function clearQueue() {
    queued.current = undefined
    if (queueTimer.current !== undefined) {
      clearTimeout(queueTimer.current)
      queueTimer.current = undefined
    }
  }
  useEffect(() => {
    if (!active || !focused || busy) clearQueue()
  }, [active, focused, busy])
  useEffect(() => () => {
    clearQueue()
    verticalRunning.current?.stop()
  }, [])
  const entering = useRef(l.selectedRow !== 'hub-selector')
  const rowIndex = Math.max(0, l.rows.findIndex(r => r.id === rowId))
  const row = l.rows[rowIndex]
  const next = l.rows[rowIndex + 1]
  function remember(owner: Shelf, card: Card) {
    positions.set(owner.id, { id: card.id, column: owner.items.indexOf(card) })
  }
  function retainedIndex(owner: Shelf, id?: string) {
    const saved = positions.get(owner.id)
    const wanted = id ?? saved?.id
    const found = owner.items.findIndex(card => card.id === wanted)
    if (found >= 0) return found
    // A refresh can remove a title. Keep its neighbour under the remote, never jump to View more.
    const last = owner.items.length - (owner.items.at(-1)?.type === 'Browse' ? 2 : 1)
    return Math.max(0, Math.min(saved?.column ?? 0, last))
  }
  const index = retainedIndex(row, row.id === rowId ? current : undefined)
  const item = row.items[index]
  const activeTarget = useRef({ row, item })
  activeTarget.current = { row, item }
  // Rebind the pinned button when its cached card or entire row disappeared.
  React.useLayoutEffect(() => {
    if (!focused || !active) return
    remember(row, item)
    if (rowId === row.id && current === item.id) return
    memory.row = row.id
    setRowId(row.id)
    setCurrent(item.id)
    l.focus(item, row.id, true)
  }, [focused, active, row.id, item.id, index, rowId, current])
  const showPicker = l.tab === 'home' && !reservedHeight && l.rows.length > 1
  const profile = React.useContext(PosterProfile)
  // Match the selected poster count, leaving room for the header, picker, title and summary on short screens.
  const maxHeight = height - 64 - (reservedHeight || 32) - 32 - hubSummaryHeight - 28
  const portrait = Math.min(peekWidth(width - 28, profile.visible), Math.max(1, maxHeight) / 1.5)
  const cardHeight = portrait * 1.5
  const wide = cardHeight * 16 / 9
  const cardWidth = row.wide ? wide : portrait
  const count = Math.ceil(width / (portrait + gap))
  const previousRow = l.rows[rowIndex - 1]
  const nextIndex = next ? retainedIndex(next) : 0
  useWarmThumbnails(active && !busy, thumbnail(row.items[index - 1]), thumbnail(row.items[index + 1]),
    previousRow && thumbnail(previousRow.items[retainedIndex(previousRow)]), thumbnail(next?.items[nextIndex]))
  const stride = cardHeight + 32 + hubSummaryHeight + 28
  const rowY = useRef(new Animated.Value(-rowIndex * stride)).current
  const syncedRow = useRef({ index: rowIndex, stride })
  const verticalMoving = !!verticalStep && verticalStep.seq !== settledVerticalSeq && verticalStep.to === rowIndex
  React.useLayoutEffect(() => {
    const targetY = -rowIndex * stride
    const step = verticalStep && verticalStep.seq !== lastVerticalSeq.current && verticalStep.to === rowIndex
      ? verticalStep : undefined
    const strideChanged = syncedRow.current.stride !== stride
    const indexChanged = syncedRow.current.index !== rowIndex
    if (!step) {
      if (strideChanged || indexChanged) {
        verticalRunning.current?.stop()
        verticalRunning.current = undefined
        rowY.setValue(targetY)
        if (verticalStep) setSettledVerticalSeq(verticalStep.seq)
      }
      syncedRow.current = { index: rowIndex, stride }
      return
    }
    lastVerticalSeq.current = step.seq
    syncedRow.current = { index: rowIndex, stride }
    if (step.duration <= 0 || strideChanged || Math.abs(step.to - step.from) !== 1) {
      verticalRunning.current?.stop()
      verticalRunning.current = undefined
      rowY.setValue(targetY)
      setSettledVerticalSeq(step.seq)
      return
    }
    verticalRunning.current?.stop()
    const motion = Animated.timing(rowY, { toValue: targetY, duration: step.duration, easing: emphasized, useNativeDriver: true })
    verticalRunning.current = motion
    navigationMotion(step.trace, verticalStrip.current, stride)
    motion.start(({ finished }) => {
      if (verticalRunning.current !== motion) return
      verticalRunning.current = undefined
      if (finished && step.trace) step.trace.end = navigationTime()
      setSettledVerticalSeq(step.seq)
    })
  }, [rowIndex, stride, rowY, verticalStep])
  const expanded = item.type !== 'Browse'
  function move(target: Shelf, position: number, direction: number, repeat: boolean, trace?: NavigationPress) {
    const selected = target.items[position]
    if (!selected || (target.id === row.id && selected.id === item.id)) return
    navigationAction(trace, direction ? 'item' : 'row')
    memory.row = target.id
    remember(target, selected)
    l.focus(selected, target.id)
    setRowId(target.id)
    setCurrent(selected.id)
    const now = Date.now()
    const targetRowIndex = l.rows.indexOf(target)
    const axis = direction || (targetRowIndex > rowIndex ? 2 : -2)
    const rapid = repeat || (axis === lastMove.current.axis && now - lastMove.current.time <= rapidWindowMs)
    lastMove.current = { time: now, axis }
    const duration = animMode === 'off' ? 0 : rapid ? rapidMoveMs : normalMoveMs
    if (direction) {
      const seq = ++stepSeq.current
      setHorizontalStep({
        seq, rowId: target.id, fromIndex: index, toIndex: position,
        fromItem: item, toItem: selected, direction, duration,
        progress: new Animated.Value(0), trace
      })
    } else {
      activeTarget.current = { row: target, item: selected }
      setHorizontalStep(undefined)
      const seq = ++verticalSeq.current
      setVerticalStep({ seq, from: rowIndex, to: targetRowIndex, duration, trace })
    }
  }

  const step = useRef<(key: string, repeat: boolean, trace?: NavigationPress) => void>(() => {})
  step.current = (key, repeat, trace) => {
    if (!active || busy || !focused) return
    const elapsed = Date.now() - lastMove.current.time
    if (['left', 'right', 'up', 'down'].includes(key) && elapsed < minStepIntervalMs) {
      if (!repeat || !queued.current) {
        if (queued.current?.trace) queued.current.trace.action = 'replaced'
        if (trace) trace.queued = navigationTime()
        queued.current = { key, repeat, trace }
        if (queueTimer.current === undefined) {
          queueTimer.current = setTimeout(() => {
            queueTimer.current = undefined
            const pending = queued.current
            queued.current = undefined
            if (pending) step.current(pending.key, pending.repeat, pending.trace)
          }, Math.max(1, minStepIntervalMs - elapsed))
        }
      }
      return
    }
    if (key === 'up' && !rowIndex) return showPicker ? picker.current?.requestTVFocus() : onUp()
    if (key === 'up' || key === 'down') {
      const target = l.rows[rowIndex + (key === 'up' ? -1 : 1)]
      if (target) move(target, retainedIndex(target), 0, repeat, trace)
      else if (trace) trace.action = 'edge'
    } else if (key === 'left' || key === 'right') {
      const direction = key === 'left' ? -1 : 1
      if (trace && !row.items[index + direction]) trace.action = 'edge'
      move(row, index + direction, direction, repeat, trace)
    }
  }
  useRemoteSteps(active && focused && !busy, (key, repeat) => {
    if (key === 'play' || key === 'playPause') {
      if (item.playable && !item.explore && !item.discovery) l.selectCard(item, row.id, true)
    } else step.current(key, repeat, repeat ? undefined : navigationPress(key))
  }, () => {
    // Releasing a held direction cancels its pending repeat, not a deliberate second tap.
    if (queued.current?.repeat) clearQueue()
  })
  const libraryRef = useRef(l)
  libraryRef.current = l
  const open = React.useCallback((card: Card, owner: Shelf, details = false) => {
    remember(owner, card)
    if (details) libraryRef.current.open(card, owner.id)
    else libraryRef.current.selectCard(card, owner.id)
  }, [positions])
  const quick = React.useCallback((card: Card, owner: Shelf) => {
    remember(owner, card)
    libraryRef.current.quickOpen(card, owner.id)
  }, [positions])
  const opensPlayer = React.useCallback((card: Card) => libraryRef.current.opensPlayer(card), [])

  // Pre-mount nearby rows one-by-one while idle so Up/Down glides never stall Fabric
  // mounting or unmounting a full row of posters mid-animation.
  const [mountedIds, setMountedIds] = useState<string[]>(() => {
    const ids: string[] = []
    for (let r = Math.max(0, rowIndex - 1); r <= Math.min(l.rows.length - 1, rowIndex + 2); r++) {
      if (l.rows[r]?.items.length) ids.push(l.rows[r].id)
    }
    return ids
  })
  useEffect(() => {
    if (!active || busy || verticalMoving) return
    const valid = new Set(l.rows.filter(r => r.items.length > 0).map(r => r.id))
    const currentIds = mountedIds.filter(id => valid.has(id))
    const currentSet = new Set(currentIds)
    const targetIds: string[] = []
    for (const offset of rowPoolOffsets) {
      if (targetIds.length >= rowPoolLimit) break
      const idx = rowIndex + offset
      if (idx < 0 || idx >= l.rows.length) continue
      const candidate = l.rows[idx]
      if (candidate?.items.length) targetIds.push(candidate.id)
    }
    const targetSet = new Set(targetIds)
    const nextToAdd = targetIds.find(id => !currentSet.has(id))
    const needsPrune = currentIds.some(id => !targetSet.has(id)) || currentIds.length !== mountedIds.length
    if (!nextToAdd && !needsPrune) return
    const timer = setTimeout(() => {
      setMountedIds(prev => {
        const kept = prev.filter(id => valid.has(id))
        if (nextToAdd) {
          if (!kept.includes(nextToAdd)) kept.push(nextToAdd)
          if (kept.length > rowPoolLimit) {
            const indexById = new Map(l.rows.map((r, i) => [r.id, i]))
            let drop = -1
            let farthest = -1
            for (let i = 0; i < kept.length; i++) {
              if (targetSet.has(kept[i])) continue
              const distance = Math.abs((indexById.get(kept[i]) ?? 0) - rowIndex)
              if (distance > farthest) { farthest = distance; drop = i }
            }
            if (drop >= 0) kept.splice(drop, 1)
          }
          return kept
        }
        return kept.filter(id => targetSet.has(id))
      })
    }, 220)
    return () => clearTimeout(timer)
  }, [active, busy, verticalMoving, rowIndex, index, l.rows, mountedIds])

  const mountedRows: number[] = []
  const indexById = new Map(l.rows.map((r, i) => [r.id, i]))
  for (const id of mountedIds) {
    const idx = indexById.get(id)
    if (idx !== undefined && l.rows[idx]?.items.length) mountedRows.push(idx)
  }
  const required = verticalMoving
    ? [rowIndex - 1, rowIndex, rowIndex + 1, ...(verticalStep ? [verticalStep.from] : [])]
    : [rowIndex - 1, rowIndex, rowIndex + 1]
  for (const r of required) {
    if (r >= 0 && r < l.rows.length && l.rows[r]?.items.length && !mountedRows.includes(r)) {
      mountedRows.push(r)
    }
  }
  mountedRows.sort((a, b) => a - b)

  const [sceneItem, setSceneItem] = useState(item)
  useEffect(() => {
    const timer = setTimeout(() => {
      setSceneItem(prev => prev.id === item.id ? prev : item)
    }, 90)
    return () => clearTimeout(timer)
  }, [item])

  return <View style={[s.home, !showPicker && { paddingTop: reservedHeight ? 0 : 29 }]}>
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { zIndex: -1 }]}>
      <SceneColours item={sceneItem} surface="hub" headerHeight={64 + reservedHeight} coloursOnly />
    </View>
    {showPicker && <RowPicker rows={l.rows} selected={row.id} entry={picker} busy={busy || !active}
      onFocusChange={onFocusChange} onUp={onUp} onDown={() => button.current?.requestTVFocus()}
      onSelect={target => {
        move(target, retainedIndex(target), 0, false)
        requestAnimationFrame(() => button.current?.requestTVFocus())
      }} />}
    <View style={[s.window, { marginStart: -detailInset }]}>
      <Animated.View ref={verticalStrip} style={{ flex: 1, transform: [{ translateY: rowY }] }}>
        {mountedRows.map(r => {
          const owner = l.rows[r]
          if (!owner?.items.length) return null
          const isRowActive = r === rowIndex
          const start = isRowActive ? index : retainedIndex(owner)
          return <PinnedRowLayer key={owner.id} owner={owner} rowPosition={r} isActive={isRowActive}
            rowY={rowY} stride={stride} portrait={portrait} wide={wide} cardHeight={cardHeight} count={count}
            focused={isRowActive && focused} summaryActive={active && isRowActive && !verticalMoving} busy={busy} itemIndex={start}
            horizontalStep={horizontalStep?.rowId === owner.id ? horizontalStep : undefined}
            profileRadius={profile.radius} spotlight={l.spotlight}
            onOpen={open} onQuick={quick} opensPlayer={opensPlayer} stripRef={horizontalStrip} />
        })}
      </Animated.View>
      {/* The remote stays anchored while the keyed rows move underneath it. */}
      <TVFocusGuideView trapFocusUp trapFocusDown trapFocusLeft trapFocusRight
        style={{ position: 'absolute', top: 32, start: detailInset, width: expanded ? wide : cardWidth, height: cardHeight }}>
        <CardPressable buttonRef={node => { button.current = node; entryRef?.(node) }} accessible accessibilityRole="button" accessibilityLabel={spoken(item)}
          onDetails={() => open(item, row, true)} opensPlayer={l.opensPlayer(item)}
          onQuick={item.explore ? undefined : () => { remember(row, item); l.quickOpen(item, row.id) }}
          focusable={!busy} disabled={busy} hasTVPreferredFocus={!busy && active && entering.current}
          onLayout={() => { if (active && !busy && entering.current) button.current?.requestTVFocus() }}
          onFocus={() => {
            const automatic = entering.current && !l.selectedRow
            entering.current = false
            const target = activeTarget.current
            setFocused(true); onFocusChange(true)
            memory.row = target.row.id
            remember(target.row, target.item)
            l.focus(target.item, target.row.id, automatic)
          }}
          onBlur={() => { setFocused(false); onFocusChange(false) }}
          onPress={() => open(item, row)} style={{ width: expanded ? wide : cardWidth, height: cardHeight }} />
      </TVFocusGuideView>
    </View>
  </View>
}

function ProfileAvatarButton({ user, portrait, busy, onPress, buttonRef, utilityFocused, active = false, size }: {
  user: string; portrait?: string; busy: boolean; onPress: () => void
  buttonRef?: (node: View | null) => void; utilityFocused?: React.RefObject<boolean>
  active?: boolean; size?: number
}) {
  const [focus, setFocus] = useState(false)
  const [imgFailed, setImgFailed] = useState(false)
  useEffect(() => { setImgFailed(false) }, [portrait])
  const dim = size ?? (touch ? 38 : 26)
  const showPhoto = !!portrait && !imgFailed
  return <Pressable ref={buttonRef} accessibilityRole="button"
    accessibilityLabel={'Profile: ' + user} accessibilityState={{ disabled: busy }}
    disabled={busy} onPress={onPress}
    onFocus={() => { setFocus(true); if (utilityFocused) utilityFocused.current = true }}
    onBlur={() => { setFocus(false); if (utilityFocused) utilityFocused.current = false }}
    style={({ pressed }) => [
      s.avatarBtn,
      { width: dim, height: dim, borderRadius: dim / 2 },
      active && s.avatarBtnActive,
      focus && (showPhoto ? s.avatarPhotoFocus : s.focus),
      touch && pressed && { opacity: .75 }
    ]}>
    {showPhoto ? (
      <Image source={{ uri: portrait }} resizeMode="cover" onError={() => setImgFailed(true)}
        style={{ width: dim - (focus ? 4 : 0), height: dim - (focus ? 4 : 0), borderRadius: dim / 2 }} />
    ) : (
      <SiarrIcon name="user" size={Math.round(dim * 0.54)} color={focus ? '#111' : '#f8f8fa'} />
    )}
  </Pressable>
}

function AccountClock({ user, portrait, busy, onPress, onProfilePress, buttonRef, profileRef, compact, utilityFocused, showClock, refreshing, hasUpdate = false }: {
  showClock: boolean
  refreshing: boolean
  hasUpdate?: boolean
  utilityFocused: React.RefObject<boolean>
  user: string; portrait?: string; busy: boolean; onPress: () => void; onProfilePress: () => void
  buttonRef: (node: View | null) => void; profileRef: (node: View | null) => void; compact: boolean
}) {
  const [focus, setFocus] = useState(false)
  const showPill = !compact && (!touch || showClock)
  return <View style={s.headerRightBlock}>
    {!touch && <View style={s.refreshSlot}>
      {refreshing && <ActivityIndicator accessibilityLabel="Refreshing rows" size="small" color="#fff" style={s.refreshIcon} />}
    </View>}
    <View style={showPill && [s.clock, (!showClock || compact) && s.clockIconOnly]}>
      {showClock && !compact && <Time />}
      <Pressable ref={buttonRef} accessibilityRole="button"
        accessibilityLabel={'Settings' + (hasUpdate ? ', update available' : '')}
        disabled={busy}
        onPress={onPress} onFocus={() => { setFocus(true); utilityFocused.current = true }} onBlur={() => { setFocus(false); utilityFocused.current = false }}
        style={[s.gear, showPill && { backgroundColor: 'transparent' }, focus && (touch ? s.focus : s.gearFocus)]}>
        <SiarrIcon name="settings" size={touch ? 18 : 14} color={touch && focus ? '#111' : 'white'} />
        {hasUpdate && <View pointerEvents="none" style={s.updateDot} />}
      </Pressable>
    </View>
    <ProfileAvatarButton user={user} portrait={portrait} busy={busy} onPress={onProfilePress}
      buttonRef={profileRef} utilityFocused={utilityFocused} size={touch ? 38 : 26} />
  </View>
}

export function Strip({ row, library: l, busy, width, restore, onFocus, spotlight, onRestore, onPress, onNearEnd,
  bleed = true, bleedInset = detailInset, dimUntilFocused = false }: {
  row: Shelf; library: Pick<LibraryState, 'open' | 'opensPlayer' | 'quickOpen' | 'focus' | 'selectCard'>; busy: boolean; width: number; restore?: string; onFocus?: (item: Card) => void
  spotlight?: boolean; onRestore?: (y: number) => void; onPress?: (item: Card) => void; onNearEnd?: () => void
  bleed?: boolean; bleedInset?: number; dimUntilFocused?: boolean
}) {
  const viewport = useWindowDimensions().width
  const profile = React.useContext(PosterProfile)
  const extras = !touch && row.id === 'extras'
  if (extras) width = peekWidth(viewport - detailInset, profile.episodes)
  let height = Math.round(width * (extras ? 9 / 16 : 1.5))
  if (!extras && (row.wide || spotlight)) {
    const maxWide = Math.max(180, viewport - bleedInset * 2 - 24)
    width = Math.min(Math.round(height * 16 / 9), maxWide)
    if (touch && row.wide && !spotlight) height = Math.round(width * 9 / 16)
  }
  const visible = Math.ceil(viewport / (width + gap))
  const initial = Math.max(0, Math.min(row.items.findIndex(item => item.id === restore), row.items.length - visible))
  const list = useRef<FlatList<Card>>(null)
  const restoreRow = useRef(onRestore)
  const [rowFocused, setRowFocused] = useState(false)
  const blurTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const rowOpacity = useRef(new Animated.Value(dimUntilFocused ? .3 : 1)).current
  useEffect(() => () => { clearTimeout(blurTimer.current) }, [])
  useEffect(() => {
    if (!dimUntilFocused) { rowOpacity.setValue(1); return }
    const motion = Animated.timing(rowOpacity, {
      toValue: rowFocused ? 1 : .3, duration: rowFocused ? 160 : 180, useNativeDriver: true
    })
    motion.start()
    return () => motion.stop()
  }, [dimUntilFocused, rowFocused, rowOpacity])
  const gutters = !touch ? shelfGutters(width, height) : undefined
  const listProps = touch
    ? bleed
      ? {
          style: [spotlight ? { flexGrow: 0 } : { height }, { marginHorizontal: -bleedInset }],
          contentContainerStyle: { paddingHorizontal: bleedInset }
        }
      : { style: spotlight ? { flexGrow: 0 } : { height } }
    : bleed
      ? {
          style: { height: gutters!.style.height, marginHorizontal: -bleedInset, marginVertical: gutters!.style.marginVertical },
          contentContainerStyle: { paddingHorizontal: bleedInset, paddingVertical: gutters!.contentContainerStyle.paddingVertical }
        }
      : gutters
  return <Animated.View style={[s.rail, dimUntilFocused && { opacity: rowOpacity }]} onLayout={onRestore && (event => {
    restoreRow.current?.(event.nativeEvent.layout.y)
    restoreRow.current = undefined
  })}>
    {!!row.label && <Text style={s.rowTitle} accessibilityRole="header">{row.label}</Text>}
    <TVFocusGuideView trapFocusLeft={!touch} trapFocusRight={!touch}>
      <FlatList ref={list} horizontal data={row.items} keyExtractor={item => item.id}
        showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
        {...listProps}
        initialNumToRender={8} maxToRenderPerBatch={4} windowSize={3} removeClippedSubviews={false}
        initialScrollIndex={initial} getItemLayout={(_, index) => ({ length: width + gap, offset: (width + gap) * index, index })}
        ItemSeparatorComponent={Spacer}
        onEndReachedThreshold={0.4}
        onEndReached={onNearEnd}
        renderItem={({ item, index }) => <Tile shelf item={item} index={index} width={width} height={height} busy={busy} spotlight={spotlight} showCaption={!extras}
          trapLeft={!touch && index === 0} trapRight={!touch && index === row.items.length - 1}
          onDetails={onPress ? undefined : () => l.open(item, row.id)} opensPlayer={!onPress && l.opensPlayer(item)}
          onQuick={onPress || item.explore ? undefined : () => l.quickOpen(item, row.id)}
          preferred={restore === item.id} onFocus={() => {
            clearTimeout(blurTimer.current)
            setRowFocused(true)
            l.focus(item, row.id)
            onFocus?.(item)
            list.current?.scrollToIndex({ index, animated: !touch, viewPosition: 0.4 })
            if (onNearEnd && index >= row.items.length - 3) onNearEnd()
          }} onBlur={() => {
            clearTimeout(blurTimer.current)
            blurTimer.current = setTimeout(() => setRowFocused(false), 60)
          }} onPress={() => onPress ? onPress(item) : l.selectCard(item, row.id)} />} />
    </TVFocusGuideView>
  </Animated.View>
}

function Spacer() { return <View style={{ width: gap, height: gap }} /> }

function More({ library: l, onLoad, automatic = false }: { library: LibraryState; onLoad?: () => void; automatic?: boolean }) {
  const loading = l.loading || l.searchDiscovery?.loading
  if (!l.more) return null
  if (automatic && !touch && !l.error) {
    return <View style={s.more}>
      {loading ? <ActivityIndicator color="white" accessibilityLabel="Loading more titles" /> : <View style={{ height: 24 }} />}
    </View>
  }
  return <View style={s.more}>
    <Action label={loading ? 'Loading…' : 'Load more'} onPress={() => {
      if (loading) return
      onLoad?.()
      l.loadMore()
    }} />
  </View>
}

export function DetailBackdrop({ uri, dim = 0.45, headerHeight = 0 }: { uri?: string; dim?: number; headerHeight?: number }) {
  const { backdropStyle } = React.useContext(interfaceSettings)
  if (!uri || backdropStyle === 'none') return null
  return <SiarrFeatheredBackdrop uri={uri} dim={dim} style={[s.tvBackdrop, headerHeight ? { top: -headerHeight } : undefined]} />
}

export function DetailLogo({ uri, title, onError }: { uri: string; title: string; onError: () => void }) {
  return <SiarrTrimmedLogo uri={uri} title={title} width={240} height={36} align="start" onError={onError} />
}

type WallFocusStore = {
  get: () => Card | undefined
  set: (next: Card) => void
  subscribe: (fn: () => void) => () => void
}
function useWallFocusStore(initial?: Card): WallFocusStore {
  const current = useRef<Card | undefined>(initial)
  const listeners = useRef(new Set<() => void>())
  return React.useMemo(() => ({
    get: () => current.current,
    set: (next: Card) => {
      if (current.current === next) return
      current.current = next
      for (const fn of listeners.current) fn()
    },
    subscribe: (fn: () => void) => {
      listeners.current.add(fn)
      return () => { listeners.current.delete(fn) }
    }
  }), [])
}
function useWallFocusItem(store: WallFocusStore, items: readonly Card[], fallback?: Card, allowAny = false): Card | undefined {
  const focused = React.useSyncExternalStore(store.subscribe, store.get, store.get)
  return focused && (allowAny || items.includes(focused)) ? focused : (fallback && (allowAny || items.includes(fallback)) ? fallback : items[0])
}

function WallSpotlight({ item, heading }: { item: Card; heading?: string }) {
  const settings = React.useContext(interfaceSettings)
  const [failed, setFailed] = useState<string>()
  // Debounce Priority.HIGH logo downloads during fast wall scrolling so poster tiles stay fast.
  const [settledLogo, setSettledLogo] = useState<string | undefined>(item.logo)
  useEffect(() => {
    if (!settings.showLogos || !item.logo) { setSettledLogo(undefined); return }
    const timer = setTimeout(() => setSettledLogo(item.logo), 220)
    return () => clearTimeout(timer)
  }, [settings.showLogos, item.logo])
  const showLogo = settings.showLogos && !!item.logo && settledLogo === item.logo && failed !== item.logo
  return <View style={s.wallSpotlight}>
    {!!heading && <Text style={s.wallHeading} numberOfLines={1}>{heading}</Text>}
    <View style={s.wallTitleSlot}>
      {showLogo
        ? <SiarrTrimmedLogo key={item.logo} uri={item.logo!} title={item.title} width={220} height={32} align="start" onError={() => setFailed(item.logo)} />
        : <Text style={[s.title, !touch && s.tvTitle]} numberOfLines={1}>{item.title}</Text>}
    </View>
    <View style={s.hubFacts}>
      <Metadata item={item} compact />
    </View>
    <View style={s.tvSpotlightCopyBox}>
      <Text numberOfLines={3} style={[s.overview, s.spotlightCopy]}>{item.overview || item.tagline || ''}</Text>
    </View>
  </View>
}

function LiveSceneColours({ store, fallback, useStore, detail = false, surface, coloursOnly = false }: {
  store: WallFocusStore; fallback?: Card; useStore: boolean; detail?: boolean; surface?: SceneSurface; coloursOnly?: boolean
}) {
  const stored = React.useSyncExternalStore(store.subscribe, store.get, store.get)
  return <SceneColours item={useStore && stored ? stored : fallback} detail={detail} surface={surface} coloursOnly={coloursOnly} />
}

function WallPlaceholderGrid({ width, columns, rows = 3 }: { width: number; columns: number; rows?: number }) {
  const profile = React.useContext(PosterProfile)
  const w = Math.floor((width - gap * (columns - 1)) / columns)
  const h = Math.round(w * 1.5)
  const radius = profile.radius
  return <View pointerEvents="none" style={{ gap, paddingTop: touch ? 8 : 16 }}>
    {Array.from({ length: rows }, (_, r) => (
      <View key={r} style={s.grid}>
        {Array.from({ length: columns }, (_, c) => (
          <View key={c} style={{ width: w, height: h, borderRadius: radius, backgroundColor: '#1a1a1f' }} />
        ))}
      </View>
    ))}
  </View>
}

function LiveWallSpotlight({ store, items, fallback, heading, allowAny = false }: {
  store: WallFocusStore; items: readonly Card[]; fallback?: Card; heading?: string; allowAny?: boolean
}) {
  const active = useWallFocusItem(store, items, fallback, allowAny)
  return active ? <WallSpotlight item={active} heading={heading} /> : null
}

const alphabet = '#ABCDEFGHIJKLMNOPQRSTUVWXYZ'
const letterHeight = 16

function AlphabetRail({ item, choose, busy, entryRef }: {
  item: Card; choose: (letter: string) => void; busy: boolean; entryRef?: (node: View | null) => void
}) {
  const [height, setHeight] = useState(0)
  const [entry, setEntry] = useState<View | null>(null)
  useEffect(() => {
    entryRef?.(entry)
    return () => entryRef?.(null)
  }, [entry, entryRef])
  const first = (item.sortName || item.title).trim().toUpperCase().charAt(0)
  const current = Math.max(0, alphabet.indexOf(first))
  const cell = height > 0 ? Math.max(11, Math.min(18, Math.floor((height - 26) / alphabet.length))) : letterHeight
  const fontSize = Math.max(9, Math.min(11, cell - 4))
  return <TVFocusGuideView destinations={entry ? [entry] : undefined} trapFocusRight style={s.alphabetRail}
    onLayout={event => setHeight(event.nativeEvent.layout.height)}>
    <View style={s.alphabetList}>
      {Array.from(alphabet, (letter, index) =>
        <Pressable key={letter} ref={index === current ? setEntry : undefined} accessibilityRole="button" accessibilityLabel={'Jump to ' + letter}
          accessibilityState={{ selected: index === current }} disabled={busy} onPress={() => choose(letter)}
          style={({ focused }) => [s.letter, { height: cell, width: Math.max(cell, 22), borderRadius: cell / 2 }, index === current && s.selected, focused && s.focus]}>
          {({ focused }) => <Text style={[s.letterText, { fontSize, lineHeight: cell }, index !== current && s.inactive, focused && s.ink]}>{letter}</Text>}
        </Pressable>)}
    </View>
  </TVFocusGuideView>
}

function LiveAlphabetRail({ store, items, fallback, choose, busy, entryRef, allowAny = false }: {
  store: WallFocusStore; items: readonly Card[]; fallback?: Card; choose: (letter: string) => void; busy: boolean
  entryRef?: (node: View | null) => void; allowAny?: boolean
}) {
  const active = useWallFocusItem(store, items, fallback, allowAny)
  return active ? <AlphabetRail item={active} choose={choose} busy={busy} entryRef={entryRef} /> : null
}

// CardGrid in personal Siarr animates nearby jumps and skips the intervening
// rows for long jumps. FlatList may have recycled the first cell by then.
export function usePosterGridBack<T>(list: React.RefObject<FlatList<T> | null>, columns: number,
  entry?: (node: View | null) => void) {
  const focused = useRef(-1)
  const first = useRef<View | null>(null)
  const pending = useRef(false)
  const attach = React.useCallback((node: View | null) => {
    first.current = node
    entry?.(node)
    if (node && pending.current) requestAnimationFrame(() => {
      if (pending.current && first.current === node) {
        pending.current = false
        node.requestTVFocus()
      }
    })
  }, [entry])
  const back = React.useCallback(() => {
    if (touch || !list.current || focused.current < columns) return false
    pending.current = !first.current
    list.current.scrollToOffset({ offset: 0, animated: focused.current < columns * 6 })
    first.current?.requestTVFocus()
    return true
  }, [list, columns])
  const jump = React.useCallback((deltaRows: number, totalItems: number, onEnd?: () => void, onStart?: () => void) => {
    if (touch || !list.current || focused.current < 0 || !totalItems) return
    const currentRow = Math.floor(focused.current / columns)
    const maxRow = Math.floor(Math.max(0, totalItems - 1) / columns)
    if (deltaRows < 0 && currentRow === 0) { onStart?.(); return }
    const targetRow = Math.max(0, Math.min(maxRow, currentRow + deltaRows))
    list.current.scrollToIndex({ index: targetRow, animated: true, viewPosition: 0.5 })
    if (deltaRows > 0 && targetRow >= maxRow - 4) onEnd?.()
  }, [list, columns])
  return { attach, back, jump, focus(index: number) { focused.current = index },
    blur(index: number) { if (focused.current === index) focused.current = -1 } }
}

function WallSortBar({ options, disabled, entry, restore }: {
  options: NonNullable<LibraryState['wallOptions']>; disabled: boolean; entry: (node: View | null) => void; restore?: string
}) {
  const { value } = options
  const choices = wallQuickSorts(options.sorts)
  const selected = choices.find(choice => choice.sort === value.sort &&
    (choice.sort === 'Random' || choice.descending === value.descending))
  return <View style={s.wallSortBar}>
    {choices.map(choice => <Pressable key={choice.sort} ref={choice === (selected ?? choices[0]) ? entry : undefined}
      accessibilityRole="button" accessibilityLabel={choice.label} accessibilityState={{ selected: choice === selected }}
      disabled={disabled} hasTVPreferredFocus={!disabled && choice.sort === restore}
      onPress={() => {
        if (choice !== selected) options.apply({ ...value, sort: choice.sort, descending: choice.descending }, true)
      }}
      style={({ focused }) => [s.wallSortChoice, choice === selected && s.selected, focused && s.focus]}>
      {({ focused }) => <Text style={[s.wallSortText, choice !== selected && s.inactive, focused && s.ink]}>{choice.label}</Text>}
    </Pressable>)}
  </View>
}

function Wall({ l, busy, width, onFocus, highlight, sortEntry, controls, refreshing = false, onRefresh }: {
  l: LibraryState; busy: boolean; width: number; onFocus: (item: Card) => void; highlight?: Card; sortEntry?: number; controls?: React.ReactNode
  refreshing?: boolean; onRefresh?: () => void
}) {
  const row = l.rows[0]
  const profile = React.useContext(PosterProfile)
  const { posterSize } = React.useContext(interfaceSettings)
  const columns = touch ? touchColumns(width, posterSize) : width < 650 ? Math.max(2, Math.floor(width / 112)) : profile.columns
  const list = useRef<FlatList<number | Card>>(null)
  const grid = usePosterGridBack(list, columns)
  const info = React.useContext(CardInfoContext)
  useEffect(() => {
    if (!info || touch) return
    info.gridBack = grid.back
    return () => { info.gridBack = undefined }
  }, [info, grid.back])
  const libraryWall = !touch && l.wallOptions
  const sparse = l.wallOptions?.sparse
  const showSpotlight = !touch && (!!l.wallOptions || l.expanded)
  const rail = libraryWall && libraryWall.alphabet
  const railReserve = !touch && rail ? 46 : 0
  const fallbackItem = sparse
    ? (highlight ?? sparse.itemAt(0) ?? row.items[0])
    : (highlight && row.items.includes(highlight) ? highlight : row.items[0])
  const focusStore = useWallFocusStore(fallbackItem)
  const gutterX = touch ? 0 : 8
  const gutterY = touch ? 0 : 16
  const w = Math.floor((width - railReserve - gap * (columns - 1)) / columns)
  const h = Math.round(w * 1.5)
  const [height, setHeight] = useState(0)
  const [lastNode, setLastNode] = useState<View | null>(null)
  const [railNode, setRailNode] = useState<View | null>(null)
  const lastTag = !touch && lastNode ? findNodeHandle(lastNode) ?? undefined : undefined
  const railTag = !touch && rail && railNode ? findNodeHandle(railNode) ?? undefined : undefined
  const totalCount = sparse ? sparse.total : row.items.length
  const slots = React.useMemo<Array<number | Card>>(
    () => sparse ? Array.from({ length: sparse.total }, (_, i) => i) : row.items,
    [sparse?.total, row.items]
  )
  const lastIndex = totalCount - 1
  const lastRowCount = totalCount % columns
  const penultimateStart = lastRowCount > 0 && totalCount > lastRowCount
    ? totalCount - lastRowCount - columns : -1
  const restore = useRef(l.selectedId ?? (l.expanded ? row.items[0]?.id : undefined))
  const restoredCenterDone = useRef(false)
  const restoredTargetRow = useRef<number | undefined>(undefined)
  const lastJumpKey = useRef(0)
  const pendingFocusIdx = useRef<number | undefined>(undefined)
  const focusedPlaceholderIdx = useRef<number | undefined>(undefined)
  const lastScrollRow = useRef(-1)
  // A Jellyfin page can insert cards before the existing Discover matches.
  const previous = useRef<Set<string> | undefined>(undefined)
  const before = previous.current
  const loading = l.loading || l.searchDiscovery?.loading
  // A second response can replace the entire FlatList row, including its focus.
  const added = !sparse && !loading && before ? row.items.find(item => !before.has(item.id)) : undefined
  useEffect(() => {
    if (loading) return
    if (!added) previous.current = undefined
  }, [loading, added])
  const index = sparse
    ? (restore.current ? Math.max(0, sparse.indexOf(restore.current)) : 0)
    : Math.max(0, row.items.findIndex(i => i.id === restore.current))

  const centerRowOffset = React.useCallback((rowIdx: number) => {
    if (height <= 0) return 0
    const totalRows = Math.max(1, Math.ceil(totalCount / columns))
    const contentH = gutterY * 2 + totalRows * h + Math.max(0, totalRows - 1) * gap
    const maxOffset = Math.max(0, contentH - height)
    const rowTop = gutterY + rowIdx * (h + gap)
    return Math.max(0, Math.min(maxOffset, rowTop - (height - h) / 2))
  }, [height, totalCount, columns, gutterY, h])

  // Re-center the restored card's row vertically when returning via Back from Movie/Series detail.
  useEffect(() => {
    if (touch || height <= 0 || restoredCenterDone.current || !restore.current || index <= 0) return
    restoredCenterDone.current = true
    const targetRow = Math.floor(index / columns)
    if (targetRow <= 0) return
    restoredTargetRow.current = targetRow
    const offset = centerRowOffset(targetRow)
    list.current?.scrollToOffset({ offset, animated: false })
    const frame = requestAnimationFrame(() => {
      if (restoredTargetRow.current === targetRow) {
        list.current?.scrollToOffset({ offset, animated: false })
      }
    })
    const timer = setTimeout(() => {
      if (restoredTargetRow.current === targetRow) {
        list.current?.scrollToOffset({ offset, animated: false })
        restoredTargetRow.current = undefined
      }
    }, 80)
    return () => { cancelAnimationFrame(frame); clearTimeout(timer) }
  }, [height, index, columns, centerRowOffset])

  const stateRef = useRef({ l, row, columns, loading, onFocus, sparse })
  stateRef.current = { l, row, columns, loading, onFocus, sparse }
  const sceneTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => { clearTimeout(sceneTimer.current) }, [])

  const maybeLoadMore = React.useCallback(() => {
    const cur = stateRef.current
    if (cur.sparse) return
    if (cur.l.more && !cur.loading && !cur.l.error) cur.l.loadMore()
  }, [])

  // Pre-warm page 2 right after initial wall paint so scrolling down never stalls on the first page boundary.
  useEffect(() => {
    if (sparse) {
      if (sparse.total > sparse.pageSize) {
        const timer = setTimeout(() => sparse.ensureIndex(0), 160)
        return () => clearTimeout(timer)
      }
      return
    }
    if (touch || !l.more || loading || l.error || row.items.length === 0 || row.items.length > 100) return
    const timer = setTimeout(maybeLoadMore, 160)
    return () => clearTimeout(timer)
  }, [sparse?.total, sparse?.pageSize, row.items.length, l.more, loading, l.error, maybeLoadMore])

  // Sparse A-Z jump: scroll directly to target row in the full 0..total grid and focus target slot.
  useEffect(() => {
    const jump = sparse?.jumpTarget
    if (!sparse || !jump || jump.key === lastJumpKey.current) return
    lastJumpKey.current = jump.key
    pendingFocusIdx.current = jump.index
    restore.current = undefined
    const targetRow = Math.floor(Math.max(0, Math.min(sparse.total - 1, jump.index)) / columns)
    list.current?.scrollToIndex({ index: targetRow, animated: false, viewPosition: 0.5 })
    sparse.ensureIndex(jump.index)
    const hit = sparse.itemAt(jump.index)
    if (hit) {
      focusStore.set(hit)
      stateRef.current.l.focus(hit, stateRef.current.row.id)
      stateRef.current.onFocus(hit)
    }
  }, [sparse?.jumpTarget?.key, sparse?.jumpTarget?.index, sparse?.total, columns, focusStore])

  // If the user is focused on an unloaded placeholder slot and its page finishes loading, promote focus to the real card.
  useEffect(() => {
    if (!sparse) return
    const slot = focusedPlaceholderIdx.current
    if (slot === undefined) return
    const card = sparse.itemAt(slot)
    if (!card) return
    focusedPlaceholderIdx.current = undefined
    pendingFocusIdx.current = slot
    focusStore.set(card)
    stateRef.current.l.focus(card, stateRef.current.row.id)
    stateRef.current.onFocus(card)
  }, [sparse?.version, focusStore])

  const handleTileFocus = React.useCallback((focusedCard: Card, idx: number) => {
    const wasRestoring = restore.current === focusedCard.id
    previous.current = undefined
    restore.current = undefined
    focusedPlaceholderIdx.current = undefined
    if (pendingFocusIdx.current === idx) pendingFocusIdx.current = undefined
    grid.focus(idx)
    if (wasRestoring && !touch && height > 0) {
      const targetRow = Math.floor(idx / stateRef.current.columns)
      if (targetRow > 0) {
        const offset = centerRowOffset(targetRow)
        requestAnimationFrame(() => list.current?.scrollToOffset({ offset, animated: false }))
      }
    } else if (restoredTargetRow.current !== undefined && Math.floor(idx / stateRef.current.columns) !== restoredTargetRow.current) {
      restoredTargetRow.current = undefined
    }
    focusStore.set(focusedCard)
    const cur = stateRef.current
    cur.l.focus(focusedCard, cur.row.id)
    clearTimeout(sceneTimer.current)
    sceneTimer.current = setTimeout(() => {
      stateRef.current.onFocus(focusedCard)
    }, 120)
    if (cur.sparse) cur.sparse.ensureIndex(idx)
    else if (idx >= cur.row.items.length - cur.columns * 6) maybeLoadMore()
  }, [grid, focusStore, maybeLoadMore])

  const handlePlaceholderFocus = React.useCallback((idx: number) => {
    focusedPlaceholderIdx.current = idx
    if (pendingFocusIdx.current === idx) pendingFocusIdx.current = undefined
    grid.focus(idx)
    stateRef.current.sparse?.ensureIndex(idx)
  }, [grid])

  const handleTileBlur = React.useCallback((idx: number) => {
    if (focusedPlaceholderIdx.current === idx) focusedPlaceholderIdx.current = undefined
    grid.blur(idx)
  }, [grid])

  const handleTilePress = React.useCallback((card: Card) => {
    if (touch) Keyboard.dismiss()
    const cur = stateRef.current
    cur.l.selectCard(card, cur.row.id)
  }, [])

  const handleTileDetails = React.useCallback((card: Card) => {
    if (touch) Keyboard.dismiss()
    const cur = stateRef.current
    cur.l.open(card, cur.row.id)
  }, [])

  const handleTileQuick = React.useCallback((card: Card) => {
    if (touch) Keyboard.dismiss()
    const cur = stateRef.current
    cur.l.quickOpen(card, cur.row.id)
  }, [])

  useTVEventHandler(event => {
    if (touch || busy || (event.eventKeyAction !== undefined && event.eventKeyAction !== 1)) return
    if (event.eventType === 'fastForward') {
      grid.jump(3, totalCount, sparse ? undefined : maybeLoadMore)
      if (sparse) sparse.ensureIndex(Math.min(totalCount - 1, Math.max(0, lastScrollRow.current + 3) * columns))
    } else if (event.eventType === 'rewind') {
      grid.jump(-3, totalCount, undefined, rail ? rail.previous : undefined)
      if (sparse) sparse.ensureIndex(Math.max(0, (lastScrollRow.current - 3) * columns))
    }
  })
  return <View style={s.grow}>
    {showSpotlight ? <View style={s.wallHeader}>
      <LiveWallSpotlight store={focusStore} items={row.items} fallback={fallbackItem} heading={!libraryWall ? row.label : undefined} allowAny={!!sparse} />
      <View style={s.wallSideControls}>
        {controls}
        {rail && rail.previous && <Action label="Previous titles" disabled={busy} onPress={rail.previous} />}
      </View>
    </View> : <View style={s.touchWallHeader}>
      {!!row.label && <Text style={[s.rowTitle, { marginBottom: 0 }]}>{row.label}</Text>}
      {controls}
    </View>}
    <View style={s.wallBody}>
      <TVFocusGuideView autoFocus={!!rail} trapFocusDown={!touch} trapFocusLeft={!touch} trapFocusRight={!touch && !rail}
        style={s.grow} onLayout={event => setHeight(event.nativeEvent.layout.height)}>
        {height > 0 && <FlatList ref={list} key={columns} style={touch ? s.grow : { height, marginHorizontal: -gutterX }} numColumns={columns}
          contentContainerStyle={touch ? { paddingBottom: 24 } : { paddingHorizontal: gutterX, paddingVertical: gutterY }}
          showsVerticalScrollIndicator={touch} snapToAlignment={!touch ? 'item' : undefined}
          refreshControl={touch && onRefresh ? <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#f8f8fa" colors={['#f8f8fa']} progressBackgroundColor="#1c1c20" /> : undefined}
          data={slots} extraData={sparse?.version}
          keyExtractor={item => typeof item === 'number' ? 'slot:' + item : item.id}
          columnWrapperStyle={s.grid}
          keyboardShouldPersistTaps={touch ? 'handled' : undefined} keyboardDismissMode={touch ? 'on-drag' : undefined}
          initialScrollIndex={Math.max(0, Math.floor(index / columns) - 1)} initialNumToRender={5} maxToRenderPerBatch={4} updateCellsBatchingPeriod={16} windowSize={5}
          removeClippedSubviews={false}
          getItemLayout={(_, i) => ({ length: h + gap, offset: (h + gap) * i, index: i })}
          onScroll={sparse ? ({ nativeEvent }) => {
            const topRow = Math.max(0, Math.floor(nativeEvent.contentOffset.y / Math.max(1, h + gap)))
            if (topRow !== lastScrollRow.current) {
              lastScrollRow.current = topRow
              sparse.ensureIndex(topRow * columns)
            }
          } : undefined}
          scrollEventThrottle={sparse ? 120 : undefined}
          onEndReachedThreshold={1.5} onEndReached={sparse ? undefined : maybeLoadMore}
          ItemSeparatorComponent={Spacer} ListFooterComponent={sparse ? null : l.more && !touch && !l.error
            ? <View style={{ marginTop: gap }}><WallPlaceholderGrid width={width - railReserve} columns={columns} rows={1} /></View>
            : <More library={l} automatic onLoad={() => {
                if (!touch) previous.current = new Set(row.items.map(item => item.id))
              }} />}
          renderItem={({ item: entry, index: idx }) => {
            const card = typeof entry === 'number' ? sparse?.itemAt(entry) : entry
            const overhangDown = !touch && penultimateStart >= 0 && idx >= penultimateStart + lastRowCount && idx < penultimateStart + columns ? lastTag : undefined
            const isLeftEdge = !touch && idx % columns === 0
            const isRightEdge = !touch && (idx % columns === columns - 1 || idx === lastIndex)
            const wantsFocus = pendingFocusIdx.current === idx
            const attachEntry = (node: View | null) => {
              if (idx === 0) grid.attach(node)
              if (idx === lastIndex) setLastNode(node)
              if (node && pendingFocusIdx.current === idx) {
                requestAnimationFrame(() => {
                  if (pendingFocusIdx.current === idx) {
                    pendingFocusIdx.current = undefined
                    node.requestTVFocus()
                  }
                })
              }
            }
            if (!card) {
              return <Pressable ref={wantsFocus || idx === 0 || idx === lastIndex ? attachEntry : undefined}
                focusable={!touch}
                nextFocusUp={idx < columns ? sortEntry : undefined}
                nextFocusDown={overhangDown}
                nextFocusRight={isRightEdge && rail ? railTag : undefined}
                onFocus={() => handlePlaceholderFocus(idx)}
                onBlur={() => handleTileBlur(idx)}
                style={({ focused }) => [
                  { width: w, height: h, borderRadius: profile.radius, backgroundColor: '#1a1a1f' },
                  !touch && focused && { borderWidth: 3, borderColor: '#f8f8fa' }
                ]} />
            }
            return <Tile wallCard={!touch} scrollSnapAlign={!touch ? 'center' : undefined} item={card} index={idx} width={w} height={h} busy={busy}
              preferred={wantsFocus || card.id === (added?.id ?? restore.current)}
              nextFocusUp={idx < columns ? sortEntry : undefined}
              nextFocusDown={overhangDown}
              nextFocusRight={isRightEdge && rail ? railTag : undefined}
              trapLeft={isLeftEdge}
              trapRight={isRightEdge}
              entryRef={wantsFocus || idx === 0 || idx === lastIndex ? attachEntry : undefined}
              onBlurIndex={handleTileBlur}
              onDetailsItem={handleTileDetails}
              opensPlayer={l.opensPlayer(card)}
              onQuickItem={card.explore ? undefined : handleTileQuick}
              onFocusItem={handleTileFocus}
              onPressItem={handleTilePress} />
          }} />}
      </TVFocusGuideView>
      {rail && <LiveAlphabetRail store={focusStore} items={row.items} fallback={fallbackItem} choose={rail.choose} busy={busy} entryRef={setRailNode} allowAny={!!sparse} />}
    </View>
  </View>
}

function GenreCreditWall({ l, credit, items, busy }: { l: LibraryState; credit: Credit; items: Card[]; busy: boolean }) {
  const { width } = useWindowDimensions()
  const profile = React.useContext(PosterProfile)
  const columns = width < 650 ? Math.max(2, Math.floor(width / 112)) : profile.columns
  const list = useRef<FlatList<Card>>(null)
  const grid = usePosterGridBack(list, columns)
  const info = React.useContext(CardInfoContext)
  useEffect(() => {
    if (!info || touch) return
    info.gridBack = grid.back
    return () => { info.gridBack = undefined }
  }, [info, grid.back])
  const focusStore = useWallFocusStore(items[0])
  const gutterX = 8
  const w = Math.floor((width - detailInset * 2 - gap * (columns - 1)) / columns)
  const h = Math.round(w * 1.5)
  const [height, setHeight] = useState(0)
  const [lastNode, setLastNode] = useState<View | null>(null)
  const lastTag = lastNode ? findNodeHandle(lastNode) ?? undefined : undefined
  const lastIndex = items.length - 1
  const lastRowCount = items.length % columns
  const penultimateStart = lastRowCount > 0 && items.length > lastRowCount
    ? items.length - lastRowCount - columns : -1
  const stateRef = useRef({ l, items, columns })
  stateRef.current = { l, items, columns }
  const maybeLoadMore = React.useCallback(() => {
    const cur = stateRef.current
    if (cur.l.more && !cur.l.loading && !cur.l.error) cur.l.loadMore()
  }, [])
  const handleFocus = React.useCallback((card: Card, idx: number) => {
    grid.focus(idx)
    focusStore.set(card)
    const cur = stateRef.current
    cur.l.focus(card, 'credits')
    if (idx >= cur.items.length - cur.columns * 6) maybeLoadMore()
  }, [grid, focusStore, maybeLoadMore])
  const handleBlur = React.useCallback((idx: number) => { grid.blur(idx) }, [grid])
  const handlePress = React.useCallback((card: Card) => { stateRef.current.l.selectCard(card, 'credits') }, [])
  const handleDetails = React.useCallback((card: Card) => { stateRef.current.l.open(card, 'credits') }, [])
  const handleQuick = React.useCallback((card: Card) => { stateRef.current.l.quickOpen(card, 'credits') }, [])
  useTVEventHandler(event => {
    if (touch || busy || (event.eventKeyAction !== undefined && event.eventKeyAction !== 1)) return
    if (event.eventType === 'fastForward') grid.jump(3, items.length, maybeLoadMore)
    else if (event.eventType === 'rewind') grid.jump(-3, items.length)
  })
  return <View style={[s.grow, { paddingHorizontal: detailInset }]}>
    <View style={s.wallHeader}>
      {items.length > 0 ? <LiveWallSpotlight store={focusStore} items={items} fallback={items[0]} heading={credit.name} />
        : <Text accessibilityRole="header" style={s.rowTitle}>{credit.name}</Text>}
      <Action label="Return to Details" disabled={busy} onPress={l.back} />
    </View>
    {l.loading && !items.length && <View style={s.empty}><SiarrLoadingLogo /></View>}
    {!l.loading && !items.length && !l.error && <Text style={s.hint}>No matching titles</Text>}
    {items.length > 0 && <TVFocusGuideView trapFocusDown trapFocusLeft trapFocusRight style={s.grow} onLayout={event => setHeight(event.nativeEvent.layout.height)}>
      {height > 0 && <FlatList ref={list} key={columns} style={{ height, marginHorizontal: -gutterX }}
        contentContainerStyle={{ paddingHorizontal: gutterX, paddingVertical: 16 }} numColumns={columns}
        showsVerticalScrollIndicator={false} snapToAlignment="item"
        data={items} keyExtractor={item => item.id} columnWrapperStyle={s.grid}
        initialNumToRender={5} maxToRenderPerBatch={4} updateCellsBatchingPeriod={16} windowSize={5} removeClippedSubviews={false}
        getItemLayout={(_, i) => ({ length: h + gap, offset: (h + gap) * i, index: i })}
        onEndReachedThreshold={1.5} onEndReached={maybeLoadMore}
        ItemSeparatorComponent={Spacer} ListFooterComponent={<More library={l} automatic />}
        renderItem={({ item, index }) => {
          const overhangDown = penultimateStart >= 0 && index >= penultimateStart + lastRowCount && index < penultimateStart + columns ? lastTag : undefined
          const isLeftEdge = index % columns === 0
          const isRightEdge = index % columns === columns - 1 || index === lastIndex
          return <Tile wallCard scrollSnapAlign="center" item={item} index={index} width={w} height={h} busy={busy}
            preferred={index === 0 && l.selectedRow !== 'credits'}
            nextFocusDown={overhangDown}
            trapLeft={isLeftEdge} trapRight={isRightEdge}
            entryRef={index === 0 ? (node => { grid.attach(node); if (index === lastIndex) setLastNode(node) }) : index === lastIndex ? setLastNode : undefined}
            onBlurIndex={handleBlur}
            onDetailsItem={handleDetails} opensPlayer={l.opensPlayer(item)}
            onQuickItem={item.explore ? undefined : handleQuick}
            onFocusItem={handleFocus}
            onPressItem={handlePress} />
        }} />}
    </TVFocusGuideView>}
  </View>
}

const collectionSorts: { value: CollectionSort; label: string }[] = [
  { value: 'PremiereDate', label: 'Release date' },
  { value: 'SortName', label: 'Name' },
  { value: 'CommunityRating', label: 'Rating' },
  { value: 'DateCreated', label: 'Date added' }
]
const collectionFilters: { value: 'any' | 'unwatched' | 'watched'; label: string }[] = [
  { value: 'any', label: 'All' },
  { value: 'unwatched', label: 'Unwatched' },
  { value: 'watched', label: 'Watched' }
]

function CollectionDetail({ l, item, busy, compact, cardWidth, onFocusItem }: {
  l: LibraryState; item: Card; busy: boolean; compact: boolean; cardWidth: number
  onFocusItem: (card?: Card) => void
}) {
  const { width } = useWindowDimensions()
  const profile = React.useContext(PosterProfile)
  const { posterSize } = React.useContext(interfaceSettings)
  const columns = touch ? touchColumns(width - detailInset * 2, posterSize) : width < 650 ? Math.max(2, Math.floor(width / 112)) : profile.columns
  const list = useRef<FlatList<Card>>(null)
  const grid = usePosterGridBack(list, columns)
  const info = React.useContext(CardInfoContext)
  useEffect(() => {
    if (!info || touch) return
    info.gridBack = grid.back
    return () => { info.gridBack = undefined }
  }, [info, grid.back])
  const [logoFailed, setLogoFailed] = useState(false)
  const [focusedItem, setFocusedItem] = useState<Card>()
  const [itemsFocused, setItemsFocused] = useState(false)
  const [actionEntry, setActionEntry] = useState<View | null>(null)
  const moreButton = useRef<View>(null)
  const opts = l.collectionOptions
  const sortLabel = collectionSorts.find(c => c.value === opts.sort)?.label ?? 'Release date'
  const filterLabel = collectionFilters.find(c => c.value === opts.played)?.label ?? 'All'
  const items = l.children
  const gutterX = touch ? 0 : 8
  const w = Math.floor((width - detailInset * 2 - gap * (columns - 1)) / columns)
  const h = Math.round(w * 1.5)
  const [height, setHeight] = useState(0)
  const [lastNode, setLastNode] = useState<View | null>(null)
  const lastTag = !touch && lastNode ? findNodeHandle(lastNode) ?? undefined : undefined
  const lastIndex = items.length - 1
  const lastRowCount = items.length % columns
  const penultimateStart = lastRowCount > 0 && items.length > lastRowCount
    ? items.length - lastRowCount - columns : -1

  function focusHeader() {
    setItemsFocused(false)
    setFocusedItem(undefined)
    onFocusItem(undefined)
  }
  function focusCard(card: Card) {
    setItemsFocused(true)
    setFocusedItem(card)
    onFocusItem(card)
  }
  function maybeLoadMore() {
    if (l.more && !l.loading && !l.error) l.loadMore()
  }
  useTVEventHandler(event => {
    if (touch || busy || opts.grouped || (event.eventKeyAction !== undefined && event.eventKeyAction !== 1)) return
    if (event.eventType === 'fastForward') grid.jump(3, items.length, maybeLoadMore)
    else if (event.eventType === 'rewind') grid.jump(-3, items.length)
  })
  const groupedRows = React.useMemo<Shelf[]>(() => {
    if (!opts.grouped) return []
    const buckets: { id: string; label: string; types: Card['type'][] }[] = [
      { id: 'collection-movies', label: 'Movies', types: ['Movie'] },
      { id: 'collection-series', label: 'TV Shows', types: ['Series'] },
      { id: 'collection-episodes', label: 'Episodes', types: ['Episode'] },
      { id: 'collection-videos', label: 'Videos', types: ['Video'] }
    ]
    return buckets.map(bucket => ({
      id: bucket.id, label: bucket.label,
      items: items.filter(c => bucket.types.includes(c.type))
    })).filter(row => row.items.length > 0)
  }, [opts.grouped, items])

  const actionTag = !touch && actionEntry ? findNodeHandle(actionEntry) ?? undefined : undefined
  const activeSpotlight = !touch && itemsFocused && focusedItem ? focusedItem : undefined
  const countLabel = items.length ? items.length + (l.more ? '+' : '') + (items.length === 1 ? ' item' : ' items') : undefined

  return <View style={[s.grow, { paddingHorizontal: touch && compact ? 16 : detailInset, gap: 10 }]}>
    <View style={s.collectionHeader}>
      {activeSpotlight ? <WallSpotlight item={activeSpotlight} heading={item.title} /> : <View style={s.headline}>
        {l.playerSettings.showLogos && item.logo && !logoFailed
          ? <DetailLogo uri={item.logo} title={item.title} onError={() => setLogoFailed(true)} />
          : <Text accessibilityRole="header" style={[s.title, !touch && s.tvTitle, compact && s.compactTitle]} numberOfLines={2}>{item.title}</Text>}
        {!!countLabel && <Text style={s.meta}>{countLabel}</Text>}
        <Summary item={item} spotlight={!touch} />
      </View>}
    </View>
    <View style={s.collectionBar}>
      <View style={[s.actions, !touch && s.heroActions]}>
        <Action hero primary preferred={!itemsFocused && l.selectedRow !== 'children'} disabled={busy || !items.length}
          buttonRef={setActionEntry} vectorIcon="play" label="Play"
          onFocus={focusHeader} onPress={() => l.playCollection(item.id, false)} />
        <Action hero disabled={busy || !items.length} vectorIcon="shuffle" label="Shuffle"
          onFocus={focusHeader} onPress={() => l.playCollection(item.id, true)} />
        <Action hero vectorIcon="heart" label={item.favorite ? 'Saved' : 'Save'} selected={item.favorite}
          disabled={busy} onFocus={focusHeader} onPress={() => l.toggleSaved()} />
        <Action hero vectorIcon="more" label="More" buttonRef={node => { moreButton.current = node }}
          disabled={busy} onFocus={focusHeader} onPress={() => {
            if (info) info.restore = () => moreButton.current?.requestTVFocus()
            l.quickOpen(item, 'title-actions')
          }} />
      </View>
      <View style={s.wallControlRow}>
        <Action label={'Sort · ' + sortLabel + (opts.descending ? ' ↓' : ' ↑')} disabled={busy}
          onFocus={focusHeader} onPress={() => {
            const idx = collectionSorts.findIndex(c => c.value === opts.sort)
            const next = collectionSorts[(idx + 1) % collectionSorts.length].value
            l.setCollectionOptions({ sort: next })
          }} />
        <Action label={opts.descending ? 'Desc' : 'Asc'} disabled={busy}
          onFocus={focusHeader} onPress={() => l.setCollectionOptions({ descending: !opts.descending })} />
        <Action label={'Filter · ' + filterLabel} selected={opts.played !== 'any'} disabled={busy}
          onFocus={focusHeader} onPress={() => {
            const idx = collectionFilters.findIndex(c => c.value === opts.played)
            l.setCollectionOptions({ played: collectionFilters[(idx + 1) % collectionFilters.length].value })
          }} />
        <Action label={opts.grouped ? 'View · By type' : 'View · Grid'} selected={opts.grouped} disabled={busy}
          onFocus={focusHeader} onPress={() => l.setCollectionOptions({ grouped: !opts.grouped })} />
      </View>
    </View>
    {l.loading && !items.length ? <View style={s.empty}>
      {touch ? <ActivityIndicator color="white" /> : <SiarrLoadingLogo />}
    </View> : !items.length ? <Text style={s.hint}>No matching titles in this collection.</Text>
      : opts.grouped ? <ScrollView style={s.grow} showsVerticalScrollIndicator={touch}>
        {groupedRows.map(row => <Strip key={row.id} row={row} library={l} busy={busy} width={cardWidth}
          onFocus={focusCard} onNearEnd={maybeLoadMore} />)}
        <More library={l} automatic />
      </ScrollView> : <TVFocusGuideView trapFocusDown={!touch} trapFocusLeft={!touch} trapFocusRight={!touch} style={s.grow} onLayout={event => setHeight(event.nativeEvent.layout.height)}>
        {height > 0 && <FlatList ref={list} key={columns} style={touch ? s.grow : { height, marginHorizontal: -gutterX }}
          contentContainerStyle={touch ? undefined : { paddingHorizontal: gutterX, paddingVertical: 16 }}
          showsVerticalScrollIndicator={touch} snapToAlignment={!touch ? 'item' : undefined}
          numColumns={columns} data={items} keyExtractor={card => card.id} columnWrapperStyle={s.grid}
          initialNumToRender={5} maxToRenderPerBatch={4} updateCellsBatchingPeriod={16} windowSize={5} removeClippedSubviews={false}
          getItemLayout={(_, i) => ({ length: h + gap, offset: (h + gap) * i, index: i })}
          onEndReachedThreshold={1.5} onEndReached={maybeLoadMore}
          ItemSeparatorComponent={Spacer} ListFooterComponent={<More library={l} automatic />}
          renderItem={({ item: card, index }) => {
            const overhangDown = !touch && penultimateStart >= 0 && index >= penultimateStart + lastRowCount && index < penultimateStart + columns ? lastTag : undefined
            const isLeftEdge = !touch && index % columns === 0
            const isRightEdge = !touch && (index % columns === columns - 1 || index === lastIndex)
            return <Tile wallCard={!touch} scrollSnapAlign={!touch ? 'center' : undefined} item={card} index={index} width={w} height={h} busy={busy}
              preferred={l.selectedRow === 'children' && l.selectedId === card.id}
              nextFocusUp={index < columns ? actionTag : undefined}
              nextFocusDown={overhangDown}
              trapLeft={isLeftEdge} trapRight={isRightEdge}
              entryRef={index === 0 ? (node => { grid.attach(node); if (index === lastIndex) setLastNode(node) }) : index === lastIndex ? setLastNode : undefined}
              onBlur={() => grid.blur(index)}
              onDetails={() => l.open(card, 'children')} opensPlayer={l.opensPlayer(card)}
              onQuick={card.explore ? undefined : () => l.quickOpen(card, 'children')}
              onFocus={() => {
                grid.focus(index)
                focusCard(card)
                l.focus(card, 'children')
                if (index >= items.length - columns * 6) maybeLoadMore()
              }}
              onPress={() => l.selectCard(card, 'children')} />
          }} />}
      </TVFocusGuideView>}
  </View>
}

function shortTitle(item: Card) {
  return item.itemName || item.name.split(' · ').pop() || item.title
}

function WallFacetList({ facets, restore, onSelect, onBack }: {
  facets: ReturnType<typeof useWallFacets>; restore?: string; onSelect: (id: string) => void; onBack: () => void
}) {
  type Entry = ReturnType<typeof useWallFacets>['entries'][number]
  const list = useRef<FlatList<Entry>>(null)
  const [listHeight, setListHeight] = useState(0)
  const [entry, setEntry] = useState<View | null>(null)
  const focused = useRef(false)
  const indices = React.useMemo(() => new Map(facets.entries.map((item, index) => [item.id, index])), [facets.entries])
  const target = restore && indices.has(restore) ? restore : facets.entries[0]?.id
  useEffect(() => {
    if (restore && indices.has(restore)) list.current?.scrollToIndex({ index: indices.get(restore)!, animated: false, viewPosition: .4 })
  }, [restore, indices])
  useEffect(() => {
    if (touch || !entry || facets.loading || facets.failed || focused.current) return
    const frame = requestAnimationFrame(() => { focused.current = true; entry.requestTVFocus() })
    return () => cancelAnimationFrame(frame)
  }, [entry, facets.loading, facets.failed])
  return <View style={s.modalShade}>
    <View style={[s.accountPanel, s.facetPanel]}>
      <Text accessibilityRole="header" style={s.accountName}>{facets.title}</Text>
      {facets.loading && <ActivityIndicator color="white" accessibilityLabel="Loading filters" />}
      {facets.failed && <>
        <Text style={s.hint}>Could not load filters.</Text>
        <Action label="Retry" preferred onPress={facets.retry} />
      </>}
      <View style={s.grow} onLayout={event => setListHeight(event.nativeEvent.layout.height)}>
        {listHeight > 0 && <FlatList ref={list} data={facets.entries} keyExtractor={item => item.id} style={{ height: listHeight }}
        keyboardShouldPersistTaps="handled" removeClippedSubviews={false}
        initialNumToRender={12} maxToRenderPerBatch={8} windowSize={3}
        ItemSeparatorComponent={() => <View style={{ height: 6 }} />}
        onScrollToIndexFailed={info => list.current?.scrollToOffset({
          offset: info.index * (info.averageItemLength || (touch ? 54 : 40)), animated: false
        })}
        ListEmptyComponent={!facets.loading && !facets.failed ? <Text style={s.hint}>No options available.</Text> : null}
        renderItem={({ item, index }) => <Action multiline label={(item.selected ? '✓ ' : '') + item.label}
          accessibilityLabel={item.label} selected={item.selected} disabled={facets.loading || facets.failed}
          preferred={!focused.current && item.id === target} buttonRef={item.id === target ? setEntry : undefined}
          onFocus={() => list.current?.scrollToIndex({ index, animated: false, viewPosition: .4 })}
          onPress={() => onSelect(item.id)} />} />}
      </View>
      {facets.screen === 'choices' && <Action label="Clear selection" disabled={facets.loading || facets.failed} onPress={facets.clear} />}
      <Action label={facets.screen === 'choices' ? 'Done' : '‹ Sort & filter'}
        preferred={!facets.entries.length && !facets.failed} onPress={onBack} />
    </View>
  </View>
}

function WallSettings({ options, draft, setDraft, onApply, onCancel, backRef }: {
  options: NonNullable<LibraryState['wallOptions']>; draft: WallOptions; setDraft: (value: WallOptions) => void
  onApply: () => void; onCancel: () => void; backRef: { current: (() => void) | undefined }
}) {
  const facets = useWallFacets(options, draft, setDraft)
  const value = draft
  const onChange = setDraft
  const sorts = options.sorts
  const category = useRef<string | undefined>(undefined)
  const returnMore = useRef(false)
  const [moreButton, setMoreButton] = useState<View | null>(null)
  const back = () => { if (facets.screen === 'main') onCancel(); else facets.back() }
  React.useLayoutEffect(() => {
    backRef.current = back
    return () => { if (backRef.current === back) backRef.current = undefined }
  }, [backRef, back])
  useEffect(() => {
    if (touch || facets.screen !== 'main' || !returnMore.current || !moreButton) return
    const frame = requestAnimationFrame(() => moreButton.requestTVFocus())
    return () => cancelAnimationFrame(frame)
  }, [facets.screen, moreButton])
  const played = ['any', 'watched', 'unwatched'] as const
  const playedLabels = { any: 'Any', watched: 'Watched', unwatched: 'Unwatched' }
  if (facets.screen !== 'main') return <WallFacetList key={facets.screen} facets={facets}
    restore={facets.screen === 'categories' ? category.current : undefined}
    onBack={back} onSelect={id => {
      if (facets.screen === 'categories') category.current = id
      facets.select(id)
    }} />
  return <View style={s.modalShade}>
    <ScrollView style={s.accountPanel} contentContainerStyle={[s.accountContent, s.settingsContent]} keyboardShouldPersistTaps="handled">
      <Text accessibilityRole="header" style={s.accountName}>Sort &amp; filter</Text>
      <Action multiline preferred={!returnMore.current} label={'Sort · ' + wallSortLabels[value.sort] + ' ▸'} disabled={!sorts.length}
        onPress={() => { if (sorts.length) onChange({ ...value, sort: sorts[(sorts.indexOf(value.sort) + 1) % sorts.length] }) }} />
      <Action label={'Order · ' + (value.sort === 'Random' ? 'Random' : value.descending ? 'Descending' : 'Ascending')}
        disabled={value.sort === 'Random'} onPress={() => onChange({ ...value, descending: !value.descending })} />
      {options.hideWatched ? <Text style={s.hint}>Hide watched is on for all libraries. Turn it off on the poster wall to use this wall’s watched filter.</Text>
        : <Action label={'Watched state · ' + playedLabels[value.played] + ' ▸'}
          onPress={() => onChange({ ...value, played: played[(played.indexOf(value.played) + 1) % played.length] })} />}
      <Action label={(value.favorites ? '✓ ' : '') + 'Favourites only'} selected={value.favorites}
        onPress={() => onChange({ ...value, favorites: !value.favorites })} />
      <Action label={'More filters' + (facets.count ? ' · ' + facets.count : '')} preferred={returnMore.current}
        buttonRef={setMoreButton} onPress={() => { returnMore.current = true; facets.open() }} />
      <Text style={s.copy}>Minimum rating · {value.rating ? value.rating + '/10' : 'Any'}</Text>
      <View style={s.settingsRow}>
        <Action label="−1" accessibilityLabel="Decrease minimum rating by 1" disabled={value.rating <= 0}
          onPress={() => onChange({ ...value, rating: Math.max(0, value.rating - 1) })} />
        <Action label="+1" accessibilityLabel="Increase minimum rating by 1" disabled={value.rating >= 10}
          onPress={() => onChange({ ...value, rating: Math.min(10, value.rating + 1) })} />
      </View>
      <Action label="Apply" primary onPress={onApply} />
      <Action label="Reset defaults" onPress={() => onChange(options.hideWatched ? { ...defaultWallOptions, played: value.played } : { ...defaultWallOptions })} />
      <Action label="Cancel" onPress={onCancel} />
    </ScrollView>
  </View>
}

function HubSelector({ l, busy, inset, entryRef, onDown, onUp }: {
  onUp: () => void
  l: LibraryState; busy: boolean; inset: number; entryRef: (node: View | null) => void; onDown?: () => void
}) {
  const strip = useRef<ScrollView>(null)
  const [visibleWidth, setVisibleWidth] = useState(useWindowDimensions().width - inset * 2)
  const offsets = useRef(new Map<string, number>())
  const [entry, setEntry] = useState<View | null>(null)
  const [focused, setFocused] = useState(false)
  const restore = l.selectedRow === 'hub-selector' && l.hubOptions.some(option => option.id === l.selectedId) ? l.selectedId : undefined
  const target = restore ?? l.hubSelection
  useEffect(() => {
    entryRef(entry)
    return () => entryRef(null)
  }, [entry, entryRef])
  function reveal(id: string, animated: boolean) {
    const x = offsets.current.get(id)
    if (x !== undefined) strip.current?.scrollTo({ x: Math.max(0, x - visibleWidth / 3), animated })
  }
  useEffect(() => {
    reveal(target, false)
    if (!touch && !busy && restore) entry?.requestTVFocus()
  }, [entry, target, restore, busy, visibleWidth])
  useTVEventHandler(event => {
    if (busy || !focused || !directionPressed(event.eventKeyAction)) return
    if (event.eventType === 'down') onDown?.()
    if (event.eventType === 'up') onUp()
  })
  return <TVFocusGuideView trapFocusUp={!touch} trapFocusDown={!!onDown} trapFocusLeft={!touch} trapFocusRight={!touch} destinations={entry ? [entry] : undefined} style={[s.hubSelector, touch && inset > 0 && { paddingHorizontal: inset }]}
    onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}>
    <ScrollView ref={strip} horizontal style={s.hubScroll} contentContainerStyle={[s.hubOptions, !touch && inset > 0 && { paddingLeft: Math.max(0, inset - 8), paddingRight: inset }]}
      onLayout={event => setVisibleWidth(event.nativeEvent.layout.width)}
      accessibilityLabel="Library and genres" showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled">
      {l.hubOptions.map(option => <View key={option.id} onLayout={event => {
        offsets.current.set(option.id, event.nativeEvent.layout.x)
        if (option.id === target) reveal(target, false)
      }}>
        <Action tab section label={(touch && option.id === l.hubSelection ? '✓ ' : '') + option.label} accessibilityLabel={option.label}
          selected={option.id === l.hubSelection} disabled={busy}
          preferred={option.id === restore || (!l.rows.length && l.selectedRow !== 'wall-controls' && option.id === l.hubSelection)}
          buttonRef={option.id === target ? setEntry : undefined}
          onFocus={() => reveal(option.id, true)} onPress={() => l.selectHub(option.id)} />
      </View>)}
    </ScrollView>
  </TVFocusGuideView>
}

function SeasonTabs({ l, busy, selected, restore, onSelect, onFocus, activeButton }: {
  activeButton: React.RefObject<View | null>
  l: LibraryState; busy: boolean; selected: boolean; restore?: string; onSelect: (id: string, enter?: boolean) => void
  onFocus?: () => void
}) {
  const strip = useRef<ScrollView>(null)
  const offsets = useRef(new Map<string, number>())
  const active = l.episodeScope
  const [entry, setEntry] = useState<View | null>(null)
  const register = React.useCallback((node: View | null) => {
    activeButton.current = node
    setEntry(node)
  }, [activeButton])
  function reveal(id: string, animated: boolean) {
    const x = offsets.current.get(id)
    if (x !== undefined) strip.current?.scrollTo({ x: Math.max(0, x - 24), animated })
  }
  useEffect(() => { if (active) reveal(active, false) }, [active])

  return <TVFocusGuideView trapFocusLeft={!touch} trapFocusRight={!touch} style={[s.seasonStrip, !touch && { marginHorizontal: -detailInset }]} destinations={entry ? [entry] : undefined}>
    <ScrollView ref={strip} horizontal contentContainerStyle={[s.seasonChoices, !touch && { paddingLeft: Math.max(0, detailInset - 8), paddingRight: detailInset }]}
      accessibilityLabel="Seasons" showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled">
      {l.episodeScopes.map(season => <View key={season.id} onLayout={event => {
        offsets.current.set(season.id, event.nativeEvent.layout.x)
        if (active === season.id) reveal(season.id, false)
      }}>
        <Action tab section label={season.label} selected={selected && active === season.id}
          buttonRef={!touch && active === season.id ? register : undefined}
          preferred={season.id === restore} disabled={busy} onFocus={() => { reveal(season.id, true); onFocus?.() }}
          onHold={touch ? undefined : () => l.quickScope(season.id)}
          onPress={() => onSelect(season.id, true)} />
      </View>)}
    </ScrollView>
  </TVFocusGuideView>
}

type EpisodeRailProps = {
  onUp?: () => void
  l: LibraryState; busy: boolean; restore?: string; onEnter: () => void
}

function EpisodeRail(props: EpisodeRailProps) {
  return touch ? <TouchEpisodes {...props} /> : <TvEpisodes {...props} />
}

function TvEpisodes({ l, busy, restore, onEnter, onUp }: EpisodeRailProps) {
  const info = React.useContext(CardInfoContext)
  const { episodes, radius } = React.useContext(PosterProfile)
  const button = useRef<View>(null)
  const [focused, setFocused] = useState(false)
  const [available, setAvailable] = useState(0)
  const count = available < 640 ? 3.25 : episodes
  const width = peekWidth(available - detailInset, count)
  const height = Math.round(width * 9 / 16)
  const pitch = width + gap
  const wanted = restore ?? l.detail?.episodeId ?? l.focusedEpisode?.id
  const found = l.children.findIndex(card => card.id === wanted)
  const index = Math.max(0, found)
  const requested = useRef<number | undefined>(undefined)
  const stalled = !l.loading && l.more && requested.current === l.children.length
  const waiting = !!wanted && found < 0 && l.more && !l.error && !stalled
  const item = waiting ? undefined : l.children[index]
  const selected = l.episodePlayTarget
  const preferred = !!item && !!restore && !busy
  const visible = Math.ceil(count)
  const rtl = I18nManager.isRTL ? -1 : 1
  // Several remote key events may arrive before React commits the next thumbnail.
  const destination = useRef(index)
  const railX = useRef(new Animated.Value(-index * pitch * rtl)).current
  const running = useRef<Animated.CompositeAnimation | undefined>(undefined)
  const synced = useRef({ index, pitch, rtl })
  const episodeStrip = useRef<View>(null)
  const episodeTrace = useRef<NavigationPress | undefined>(undefined)
  const lastStep = useRef({ direction: 0, time: 0, duration: normalMoveMs })

  // Next Up can be beyond the first page. Never focus the pilot while waiting for it.
  useEffect(() => {
    if (!l.more) { requested.current = undefined; return }
    if (l.loading || busy || l.error || stalled) return
    if (!waiting && index + visible < l.children.length) return
    requested.current = l.children.length
    l.loadMore()
  }, [index, visible, waiting, stalled, l.children.length, l.more, l.loading, l.error, busy])

  useEffect(() => () => { running.current?.stop() }, [])

  useEffect(() => {
    if (preferred && available) button.current?.requestTVFocus()
  }, [preferred, available, item?.id])
  React.useLayoutEffect(() => {
    const targetX = -index * pitch * rtl
    const delta = index - synced.current.index
    const geomChanged = synced.current.pitch !== pitch || synced.current.rtl !== rtl
    synced.current = { index, pitch, rtl }
    destination.current = index
    const trace = episodeTrace.current
    episodeTrace.current = undefined
    if (geomChanged || !focused || Math.abs(delta) !== 1) {
      running.current?.stop()
      running.current = undefined
      railX.setValue(targetX)
      return
    }
    running.current?.stop()
    const animation = Animated.timing(railX, { toValue: targetX, duration: lastStep.current.duration,
      easing: horizontalMotion, useNativeDriver: true })
    running.current = animation
    navigationMotion(trace, episodeStrip.current, pitch)
    animation.start(({ finished }) => {
      if (running.current !== animation) return
      running.current = undefined
      if (finished && trace) trace.end = navigationTime()
    })
  }, [index, focused, pitch, rtl, railX])
  useRemoteSteps(focused && !busy && !l.quick, (key, repeat) => {
    if (!item || info?.modal) return
    if (key === 'up') return onUp?.()
    if (key === 'play' || key === 'playPause') return l.selectCard(item, 'children', true)
    if (key !== 'left' && key !== 'right') return
    const direction = (key === 'right') !== I18nManager.isRTL ? 1 : -1
    const next = l.children[destination.current + direction]
    if (!next) return
    episodeTrace.current = repeat ? undefined : navigationPress(key)
    navigationAction(episodeTrace.current, 'episode')
    destination.current += direction
    const time = Date.now()
    const rapid = repeat || (lastStep.current.direction === direction && time - lastStep.current.time <= rapidWindowMs)
    lastStep.current = { time, direction, duration: rapid ? rapidMoveMs : normalMoveMs }
    l.focus(next, 'children')
  })

  const first = Math.max(0, index - 2)
  const last = Math.min(l.children.length - 1, index + visible + 1)
  return <View style={{ marginHorizontal: -detailInset }} onLayout={event => setAvailable(event.nativeEvent.layout.width)}>
    {item && available > 0 ? <TVFocusGuideView trapFocusUp={!!onUp} trapFocusLeft trapFocusRight
      style={{ height, overflow: 'hidden' }}>
      <Animated.View ref={episodeStrip} style={{ height, transform: [{ translateX: railX }] }}>
        {l.children.slice(first, last + 1).map((card, offset) => {
          const k = first + offset
          return <CardPressable key={card.id}
            accessible={false} focusable={false} disabled={busy} onDetails={() => l.open(card, 'children')}
            onQuick={() => l.quickOpen(card, 'children')} onPress={() => l.selectCard(card, 'children', true)}
            style={{ position: 'absolute', start: detailInset + k * pitch, width, height, opacity: focused || card.id === item.id ? 1 : .4 }}>
            <Art item={card.id === selected?.id ? selected : card} wide episodeCard />
          </CardPressable>
        })}
      </Animated.View>
      <CardPressable buttonRef={button} accessible accessibilityRole="button" opensPlayer={item.playable}
        accessibilityLabel={[item.episode, spoken(item.id === selected?.id ? selected : item), item.runtime].filter(Boolean).join(' · ')}
        onDetails={() => l.open(item, 'children')} onQuick={() => l.quickOpen(item, 'children')}
        disabled={busy} focusable={!busy} hasTVPreferredFocus={preferred}
        onFocus={() => { setFocused(true); onEnter(); l.focus(item, 'children') }}
        onBlur={() => setFocused(false)} onPress={() => l.selectCard(item, 'children', true)}
        style={{ position: 'absolute', start: detailInset, width, height }}>
        {focused && <PosterEdge radius={radius} focused />}
      </CardPressable>
    </TVFocusGuideView> : <View style={[s.episodeEmpty, { height: available ? height : undefined }]}>
      {l.loading || waiting ? <ActivityIndicator color="white" accessibilityLabel="Loading episodes" /> :
        !l.error && <Text style={s.hint}>No episodes available</Text>}
    </View>}
    <View style={[s.episodePreview, { marginStart: detailInset }]}>
      <CrossfadeBox itemKey={item?.id} item={item} duration={lastStep.current.duration}
        placeholderStyle={{ height: touch ? 88 : 64 }}
        render={ep => <View style={{ gap: 4 }}>
          <View style={s.hubFacts}>
            {(ep.premiere || ep.runtime) && <View style={[s.metadata, s.compactMetadata]}>
              {!!ep.premiere && <Text style={s.pill}>{ep.premiere}</Text>}
              {!!ep.runtime && <Text style={s.pill}>{ep.runtime}</Text>}
            </View>}
          </View>
          <View style={s.tvSpotlightCopyBox}>
            <Text style={[s.overview, s.spotlightCopy]} numberOfLines={3}>{ep.overview || ''}</Text>
          </View>
        </View>} />
      {(!!l.error || stalled) && <More library={l} />}
    </View>
  </View>
}

function TouchEpisodes({ l, busy }: EpisodeRailProps) {
  const { width: screenWidth } = useWindowDimensions()
  const compact = screenWidth < 680
  const thumbWidth = compact ? 132 : 196
  const thumbHeight = Math.round(thumbWidth * 9 / 16)
  const target = l.playTarget

  return <View style={s.touchEpisodeList}>
    {l.children.length === 0 ? <View style={s.episodeEmpty}>
      {l.loading ? <ActivityIndicator color="white" accessibilityLabel="Loading episodes" /> :
        !l.error && <Text style={s.hint}>No episodes available</Text>}
    </View> : l.children.map(item => {
      const progress = item.duration && item.resume > 0 ? Math.min(100, item.resume / item.duration * 100) : 0
      const meta = [item.premiere, item.runtime,
        item.resume > 0 ? 'Resume at ' + clock(item.resume) : item.played && 'Played'].filter(Boolean).join(' · ')
      const isNext = item.id === target?.id
      return <View key={item.id} style={[s.touchEpisodeRow, isNext && s.touchEpisodeCurrent]}>
        <Pressable accessible accessibilityRole="button" disabled={busy}
          accessibilityLabel={[item.episode, spoken(item), item.runtime].filter(Boolean).join(' · ')}
          onPress={() => l.selectCard(item, 'children', true)}
          onLongPress={item.explore ? undefined : () => l.quickOpen(item, 'children')}
          style={({ pressed }) => [s.touchEpisodeMain, pressed && { opacity: 0.72 }]}>
          <View style={[s.touchEpisodeThumb, { width: thumbWidth, height: thumbHeight }]}>
            {!!(thumbnail(item) || item.seriesThumb) && <SiarrArtImage uri={(thumbnail(item) || item.seriesThumb)!} style={StyleSheet.absoluteFill} resizeMode="cover" />}
            <View pointerEvents="none" style={s.touchEpisodePlayBadge}>
              <SiarrIcon name="play" size={14} color="#f8f8fa" />
            </View>
            {item.played && !(progress > 0 && progress < 100) && <View pointerEvents="none" style={s.playedBadge}>
              <SiarrIcon name="check" size={11} color="#f2f2f2" />
            </View>}
            {progress > 0 && <View style={s.progress}><View style={[s.progressFill, { width: (progress + '%') as `${number}%` }]} /></View>}
          </View>
          <View style={s.touchEpisodeInfo}>
            <Text style={s.touchEpisodeTitle} numberOfLines={2}>
              {[item.episode, shortTitle(item)].filter(Boolean).join(' · ')}
            </Text>
            {!!meta && <Text style={s.touchEpisodeMeta} numberOfLines={1}>{meta}</Text>}
            {!!item.overview && <Text style={s.touchEpisodeOverview} numberOfLines={compact ? 2 : 3}>{item.overview}</Text>}
          </View>
        </Pressable>
        {!item.explore && <Pressable accessibilityRole="button" accessibilityLabel={'More options for ' + shortTitle(item)}
          disabled={busy} onPress={() => l.quickOpen(item, 'children')}
          style={({ pressed }) => [s.touchEpisodeMore, pressed && { opacity: 0.65 }]}>
          <SiarrIcon name="more" size={18} color="#d6d6dc" />
        </Pressable>}
      </View>
    })}
    <More library={l} />
  </View>
}

function QuickMenu({ quick, library: l }: { quick: NonNullable<LibraryState['quick']>; library: LibraryState }) {
  const info = React.useContext(CardInfoContext)
  const insets = useSafeInsets()
  const { width } = useWindowDimensions()
  const phone = touch && width < 680
  const [trailerMode, setTrailerMode] = useState<'choose' | 'unavailable'>()
  const openingTrailer = useRef(false)
  const [active, setActive] = useState(() => {
    if (quick.warning || quick.mediaInfo) return quick.actions.length
    const playIdx = quick.compact ? quick.actions.findIndex(action => action.role === 'play') : -1
    if (playIdx >= 0) return playIdx
    return Math.max(0, quick.actions.findIndex(action => action.selected && !quick.compact))
  })
  const [entry, setEntry] = useState<View | null>(null)
  const compact = quick.compact === true && !trailerMode && !quick.mediaInfo
  const target = Math.min(active, compact ? Math.max(0, quick.actions.length - 1) : quick.actions.length)
  useEffect(() => {
    if (!trailerMode) return
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setTrailerMode(undefined)
      return true
    })
    return () => sub.remove()
  }, [trailerMode])

  useEffect(() => {
    if (touch || quick.busy || !entry) return
    const frame = requestAnimationFrame(() => entry.requestTVFocus())
    return () => cancelAnimationFrame(frame)
  }, [entry, quick.busy, trailerMode])

  async function openTrailerUrl(url: string) {
    if (openingTrailer.current) return
    openingTrailer.current = true
    try {
      await Linking.openURL(url)
      setTrailerMode(undefined)
      quick.close()
    } catch {
      setTrailerMode('unavailable')
    } finally {
      openingTrailer.current = false
    }
  }

  function launchTrailers() {
    const choices = quick.trailers ?? []
    if (!choices.length) return
    if (choices.length > 1) { setTrailerMode('choose'); return }
    const only = choices[0]
    if (only.open) only.open()
    else if (only.url) void openTrailerUrl(only.url)
  }

  if (trailerMode) {
    const choices = quick.trailers ?? []
    return <View style={[s.modalShade, s.centerMenu, touch && {
      paddingTop: Math.max(22, insets.top + 12), paddingBottom: Math.max(22, insets.bottom + 12)
    }]}>
      {touch && <Pressable style={StyleSheet.absoluteFill} accessible={false} onPress={() => setTrailerMode(undefined)} />}
      <View style={[s.accountPanel, s.quickPanel, { width: phone ? Math.min(400, width - 28) : 340, backgroundColor: '#080809', borderRadius: 12 }]}>
        <Text accessibilityRole="header" style={[s.accountName, s.quickTitle]}>
          {trailerMode === 'choose' ? 'Trailers' : 'Trailer unavailable'}
        </Text>
        <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ gap: 6 }} keyboardShouldPersistTaps="handled">
          {trailerMode === 'choose' ? choices.map((choice, index) => <Action key={choice.key} menuItem={!touch} multiline
            label={choice.name} description={choice.source} preferred={index === 0}
            buttonRef={index === 0 ? setEntry : undefined}
            onPress={() => { if (choice.open) { setTrailerMode(undefined); choice.open() } else if (choice.url) void openTrailerUrl(choice.url) }} />)
            : <Text style={s.copy}>Couldn’t open the trailer. Check that YouTube or a web browser is installed.</Text>}
        </ScrollView>
        <Action menuItem={!touch} label="Back" preferred={trailerMode === 'unavailable'}
          buttonRef={trailerMode === 'unavailable' ? setEntry : undefined}
          onPress={() => setTrailerMode(undefined)} />
      </View>
    </View>
  }

  const detailHasMetadata = !!l.detail && (
    (l.detail.credits?.some(c => c.kind === 'Cast' || c.kind === 'Director' || c.kind === 'Genre' || c.kind === 'Studio') ?? false) ||
    l.people.some(row => row.credits.length > 0) ||
    l.genreCredits.length > 0 ||
    l.detail.genres.length > 0 ||
    l.detail.studios.length > 0
  )
  const showDetailsInMenu = compact && !!l.detail && l.detail.type !== 'BoxSet' && (
    quick.item.id === l.detail.id ||
    (l.detail.type !== 'Movie' && l.focusedEpisode?.id === quick.item.id)
  ) && (l.playbackMenus.length > 0 || !!l.videoSpec || detailHasMetadata)
  const hasInlinePlaybackControls = showDetailsInMenu && (l.playbackMenus.length > 0 || !!l.videoSpec)
  const icons: Record<string, IconName> = {
    play: 'play', restart: 'restart', shuffle: 'shuffle', trailer: 'trailer', save: 'heart',
    details: 'arrow', info: 'info', seen: 'eye', unseen: 'eye_off'
  }
  const buttons = quick.actions.map((action, index) => {
    const vectorIcon = compact && action.role ? icons[action.role] : undefined
    const label = compact ? action.compactLabel ?? action.label : action.label
    const isMark = action.role === 'seen' || action.role === 'unseen'
    const run = action.role === 'trailer' && quick.trailers?.length ? launchTrailers : action.run
    return <Action key={index + ':' + action.label} menuItem={!touch} multiline={!compact}
      label={action.selected && !isMark ? '✓ ' + label : label} vectorIcon={vectorIcon}
      accessibilityLabel={action.label} selected={action.selected} disabled={quick.busy} preferred={target === index}
      buttonRef={target === index ? setEntry : undefined} onFocus={() => setActive(index)} onPress={run} />
  })

  function pairedRows(indices: number[]) {
    const rows: number[][] = []
    for (let i = 0; i < indices.length; i += 2) rows.push(indices.slice(i, i + 2))
    return rows.map(pair => <View key={pair.join(':')} style={s.settingsRow}>
      {pair.map(idx => <View key={idx} style={s.grow}>{buttons[idx]}</View>)}
    </View>)
  }

  const inlineReplacedRoles = hasInlinePlaybackControls ? new Set(['Version', 'Audio', 'Subtitles']) : undefined
  const sections: { heading?: string; indices: number[] }[] = compact ? [
    { indices: quick.actions.flatMap((a, i) => !a.section || a.section === 'top' ? [i] : []) },
    { heading: 'Mark as', indices: quick.actions.flatMap((a, i) => a.section === 'mark' ? [i] : []) },
    { heading: 'Select', indices: quick.actions.flatMap((a, i) => a.section === 'select' && (!a.role || !inlineReplacedRoles?.has(a.role)) ? [i] : []) },
    { indices: quick.actions.flatMap((a, i) => a.section === 'bottom' ? [i] : []) }
  ] : []

  if (quick.mediaInfo) {
    return <View style={[s.modalShade, s.centerMenu, touch && {
      paddingTop: Math.max(22, insets.top + 12), paddingBottom: Math.max(22, insets.bottom + 12),
      paddingHorizontal: Math.max(14, insets.left + 12)
    }]}>
      {touch && <Pressable style={StyleSheet.absoluteFill} accessible={false} onPress={quick.close} />}
      <View style={[s.accountPanel, s.quickPanel, s.mediaInfoPanel]}>
        <Text accessibilityRole="header" style={[s.accountName, s.quickTitle]}>Media info</Text>
        <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ gap: 10 }} keyboardShouldPersistTaps="handled">
          {quick.mediaInfo.map((section, idx) => <View key={idx} style={s.mediaInfoCard}>
            <View style={s.mediaInfoHeader}>
              <Text style={[s.copy, s.grow, { fontWeight: '700', color: '#f8f8fa' }]}>{section.title}</Text>
              {quick.mediaInfo!.length > 1 && section.selected && <Text style={s.mediaInfoBadge}>Active</Text>}
            </View>
            {section.fields.map((field, fIdx) => <View key={fIdx} style={s.mediaInfoRow}>
              <Text style={s.mediaInfoLabel}>{field.label}</Text>
              <Text style={s.mediaInfoValue}>{field.value}</Text>
            </View>)}
          </View>)}
        </ScrollView>
        <Action menuItem={!touch} label={quick.cancelLabel} disabled={quick.busy} preferred
          buttonRef={setEntry} onPress={quick.close} />
      </View>
    </View>
  }

  const twoCol = showDetailsInMenu && !phone
  const detailsBody = showDetailsInMenu && l.detail ? <>
    <Text style={s.menuHeading}>Details</Text>
    {hasInlinePlaybackControls && <DetailPlaybackControls
      key={l.detail.type !== 'Movie' ? l.detail.id + ':' + (l.season?.id ?? '') + ':' + (l.focusedEpisode?.id ?? '') : l.detail.id}
      l={l} busy={quick.busy} />}
    <TvDetailMetadata l={l} item={l.detail} busy={quick.busy} onBrowse={credit => {
      if (info) info.restore = undefined
      quick.close()
      l.browseCredit(credit)
    }} />
  </> : null

  return <View style={[s.modalShade, s.centerMenu, touch && {
    paddingTop: Math.max(22, insets.top + 12), paddingBottom: Math.max(22, insets.bottom + 12),
    paddingHorizontal: Math.max(14, insets.left + 12)
  }]}>
    {touch && <Pressable style={StyleSheet.absoluteFill} accessible={false} onPress={quick.close} />}
    <View style={[s.accountPanel, s.quickPanel, s.tvMenu,
      touch && { width: phone ? Math.min(420, width - 24) : 340, backgroundColor: '#121215', borderWidth: 1, borderColor: '#ffffff18' },
      twoCol && s.tvMenuTwoCol,
      !touch && quick.cancelLabel === 'Back' && { width: 320 }]}>
      {(!compact || touch) && <View style={s.quickHeaderRow}>
        <Text accessibilityRole="header" numberOfLines={2} style={[s.accountName, s.quickTitle, s.grow, { marginBottom: 0 }]}>
          {quick.item.type === 'Episode' && quick.item.episode ? [quick.item.episode, shortTitle(quick.item)].join(' · ') : quick.item.name}
        </Text>
        {touch && <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={quick.close} style={s.quickCloseBtn}>
          <Text style={s.quickCloseText}>✕</Text>
        </Pressable>}
      </View>}
      {twoCol && detailsBody ? <View style={s.tvMenuColumns}>
        <ScrollView style={s.tvMenuDetailsCol} contentContainerStyle={{ gap: 10 }} keyboardShouldPersistTaps="handled">
          {detailsBody}
        </ScrollView>
        <ScrollView style={s.tvMenuActionsCol} contentContainerStyle={{ gap: 6 }} keyboardShouldPersistTaps="handled">
          {!!quick.hint && <Text accessibilityLiveRegion="polite" style={s.copy}>{quick.hint}</Text>}
          {!!quick.warning && <Text style={s.copy}>{quick.warning}</Text>}
          {sections.map((section, idx) => section.indices.length > 0 && <View key={idx} style={{ gap: 6 }}>
            {!!section.heading && <Text style={s.menuHeading}>{section.heading}</Text>}
            {pairedRows(section.indices)}
          </View>)}
        </ScrollView>
      </View> : <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ gap: 8 }} keyboardShouldPersistTaps="handled">
        {!!quick.hint && <Text accessibilityLiveRegion="polite" style={s.copy}>{quick.hint}</Text>}
        {!!quick.warning && <Text style={s.copy}>{quick.warning}</Text>}
        {compact ? sections.map((section, idx) => section.indices.length > 0 && <View key={idx} style={{ gap: 6 }}>
          {!!section.heading && <Text style={s.menuHeading}>{section.heading}</Text>}
          {pairedRows(section.indices)}
        </View>) : buttons}
        {phone && detailsBody && <View style={s.touchMenuDetails}>{detailsBody}</View>}
      </ScrollView>}
      {quick.busy && <ActivityIndicator color="white" accessibilityLabel="Working" />}
      {!!quick.error && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={s.copy}>{quick.error}</Text>}
      {!compact && <Action menuItem={!touch} label={quick.cancelLabel} disabled={quick.busy} preferred={target === quick.actions.length}
        buttonRef={target === quick.actions.length ? setEntry : undefined}
        onFocus={() => setActive(quick.actions.length)} onPress={quick.close} />}
    </View>
  </View>
}

function compactTrackLabel(label: string) {
  return label
    .replace(/^Auto · /, '')
    .replace(/\s*(?:·|-)\s*Default\b/gi, '')
    .replace(/\bSUBRIP\b/gi, 'SRT')
    .replace(/\s+-\s+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

function TvPlaybackSelector({ icon, label, accessibilityLabel, preferred, disabled, buttonRef, onPress }: {
  icon: IconName; label: string; accessibilityLabel: string; preferred?: boolean; disabled?: boolean
  buttonRef?: (node: View | null) => void; onPress: () => void
}) {
  const [focused, setFocused] = useState(false)
  const fg = focused ? '#111' : '#f8f8fa'
  return <Pressable ref={buttonRef} accessible accessibilityRole="button" accessibilityLabel={accessibilityLabel}
    accessibilityState={{ disabled }} disabled={disabled} focusable={!disabled}
    hasTVPreferredFocus={preferred && !disabled} onPress={onPress}
    onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    style={[s.tvSelectorBtn, focused && s.focus, disabled && s.disabled]}>
    <SiarrIcon name={icon} size={11} color={fg} />
    <Text numberOfLines={1} style={[s.tvSelectorText, focused && s.ink]}>{label}</Text>
    <Text style={[s.tvSelectorCaret, focused && s.ink]}>▾</Text>
  </Pressable>
}

function DetailPlaybackControls({ l, busy, enter }: { l: LibraryState; busy: boolean; enter?: boolean }) {
  const cardInfo = React.useContext(CardInfoContext)
  type Kind = LibraryState['playbackMenus'][number]['kind'] | 'Video'
  const [kind, setKind] = useState<Kind>()
  const triggers = useRef(new Map<Kind, View>())
  const returning = useRef<Kind | undefined>(undefined)
  const entry = useRef<View | null>(null)
  const options = useRef<ScrollView>(null)
  const hasVersionMenu = l.playbackMenus.some(choice => choice.kind === 'Version')
  const controls: { kind: Kind; label: string; display: string; options: { value: string; label: string; selected: boolean }[] }[] = [
    ...(!hasVersionMenu && l.videoSpec ? [{
      kind: 'Video' as const, label: l.videoSpec, display: l.videoSpec,
      options: [{ value: 'single', label: l.sourceLabel || l.videoSpec, selected: true }]
    }] : []),
    ...l.playbackMenus.map(choice => ({
      ...choice,
      display: choice.kind === 'Version' && l.videoSpec ? l.videoSpec : compactTrackLabel(choice.label)
    }))
  ]
  const menu = controls.find(candidate => candidate.kind === kind)
  useEffect(() => {
    if (cardInfo) cardInfo.modal = !!menu
    return () => { if (cardInfo) cardInfo.modal = false }
  }, [cardInfo, menu])
  const initial = menu?.options.findIndex(option => option.selected) ?? -1
  function restoreFocus() {
    if (!touch && !busy && returning.current) triggers.current.get(returning.current)?.requestTVFocus()
  }
  function close() {
    returning.current = kind
    setKind(undefined)
  }
  useEffect(() => {
    if (kind || busy || !returning.current) return
    const frame = requestAnimationFrame(restoreFocus)
    return () => cancelAnimationFrame(frame)
  }, [kind, busy])
  const firstEnabled = controls.find(option => option.options.length)
  const kindIcon: Record<Kind, IconName> = { Video: 'video', Version: 'video', Audio: 'volume', Subtitles: 'captions' }
  return <>
    <View style={[s.playbackControls, !touch && s.tvPlaybackControls]}>
      {controls.map(choice => <View key={choice.kind} style={[s.playbackSelector, !touch && s.tvPlaybackSelector]}>
        <TvPlaybackSelector icon={kindIcon[choice.kind]} label={choice.display}
          accessibilityLabel={choice.kind + ' · ' + choice.label} preferred={enter && choice === firstEnabled}
          disabled={busy || !choice.options.length}
          buttonRef={node => { if (node) triggers.current.set(choice.kind, node); else triggers.current.delete(choice.kind) }}
          onPress={() => { returning.current = undefined; setKind(choice.kind) }} />
      </View>)}
    </View>
    <Modal transparent visible={!!menu} onRequestClose={close} onDismiss={restoreFocus}
      onShow={() => { if (!touch) entry.current?.requestTVFocus() }}>
      <View style={[s.modalShade, s.playbackShade]}>
        {touch && <Pressable style={StyleSheet.absoluteFill} accessible={false} onPress={close} />}
        <View style={s.playbackPanel}>
          <Text accessibilityRole="header" style={s.tagline}>{menu?.kind === 'Video' ? 'Version' : menu?.kind}</Text>
          <ScrollView ref={options} style={s.playbackOptions} contentContainerStyle={s.playbackOptionContent}
            keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator>
            {menu?.options.map((option, index) => <View key={option.value} onLayout={event => {
              if (index === Math.max(0, initial)) options.current?.scrollTo({ y: Math.max(0, event.nativeEvent.layout.y - 12), animated: false })
            }}>
              <Action multiline label={option.label} selected={option.selected} disabled={busy}
                preferred={index === Math.max(0, initial)} icon={option.selected ? '✓' : undefined}
                buttonRef={index === Math.max(0, initial) ? node => { entry.current = node } : undefined}
                onPress={() => { if (menu.kind !== 'Video') l.choosePlayback(menu.kind, option.value); close() }} />
            </View>)}
          </ScrollView>
          <Action label="Close" onPress={close} />
        </View>
      </View>
    </Modal>
  </>
}

function TvMetadataEntry({ credit, comma, busy, preferred, buttonRef, onPress }: {
  credit: Credit; comma: boolean; busy: boolean; preferred?: boolean
  buttonRef?: (node: View | null) => void; onPress: () => void
}) {
  const [focused, setFocused] = useState(false)
  return <Pressable ref={buttonRef} accessible accessibilityRole="button" accessibilityLabel={credit.name}
    disabled={busy} focusable={!busy} hasTVPreferredFocus={preferred && !busy}
    onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} onPress={onPress}>
    <Text style={[s.tvMetaEntry, focused && s.tvMetaEntryFocused]}>{credit.name}{comma ? ',' : ''}</Text>
  </Pressable>
}

function TvDetailMetadata({ l, item, busy, restore, onBrowse }: {
  l: LibraryState; item: Card; busy: boolean; restore?: string; onBrowse?: (credit: Credit) => void
}) {
  const browse = onBrowse ?? (credit => l.browseCredit(credit))
  const [entry, setEntry] = useState<View | null>(null)
  useEffect(() => {
    if (!busy && restore) entry?.requestTVFocus()
  }, [entry, restore, busy])
  const people: Credit[] = []
  const seenPeople = new Set<string>()
  const rawPeople: Credit[] = [
    ...(item.credits?.filter(c => c.kind === 'Cast' || c.kind === 'Director') ?? []),
    ...l.people.flatMap(row => row.credits)
  ]
  for (const credit of rawPeople) {
    const name = credit.name?.trim()
    if (!name) continue
    const key = credit.id || name.toLowerCase()
    if (seenPeople.has(key)) continue
    seenPeople.add(key)
    people.push(credit)
    if (people.length >= 8) break
  }
  const genreCredits: Credit[] = []
  const seenGenres = new Set<string>()
  const rawGenres: Credit[] = [
    ...(item.credits?.filter(c => c.kind === 'Genre') ?? []),
    ...l.genreCredits
  ]
  for (const credit of rawGenres) {
    const name = credit.name?.trim()
    if (!name) continue
    const key = credit.id || name.toLowerCase()
    if (seenGenres.has(key)) continue
    seenGenres.add(key)
    genreCredits.push(credit)
    if (genreCredits.length >= 8) break
  }
  const fallbackGenres = genreCredits.length ? [] : item.genres.filter(Boolean).slice(0, 8)
  const studios = Array.from(new Set([
    ...item.studios,
    ...(item.credits?.filter(c => c.kind === 'Studio').map(c => c.name) ?? [])
  ].map(name => name.trim()).filter(Boolean))).slice(0, 8)

  return <View style={s.tvMetaBlock}>
    {people.length > 0 && <View style={s.tvMetaRow}>
      <Text style={s.tvMetaLabel}>Cast &amp; Crew:</Text>
      {people.map((credit, index) => {
        const key = credit.kind + ':' + (credit.id ?? credit.name)
        const comma = index < people.length - 1
        return credit.id
          ? <TvMetadataEntry key={key + ':' + index} credit={credit} comma={comma} busy={busy}
              preferred={restore === key} buttonRef={restore === key ? setEntry : undefined}
              onPress={() => browse(credit)} />
          : <Text key={key + ':' + index} style={s.tvMetaEntry}>{credit.name}{comma ? ',' : ''}</Text>
      })}
    </View>}
    {(genreCredits.length > 0 || fallbackGenres.length > 0) && <View style={s.tvMetaRow}>
      <Text style={s.tvMetaLabel}>Genres:</Text>
      {genreCredits.length > 0 ? genreCredits.map((credit, index) => {
        const key = credit.kind + ':' + (credit.id ?? credit.name)
        const comma = index < genreCredits.length - 1
        return credit.id
          ? <TvMetadataEntry key={key + ':' + index} credit={credit} comma={comma} busy={busy}
              preferred={restore === key} buttonRef={restore === key ? setEntry : undefined}
              onPress={() => browse(credit)} />
          : <Text key={key + ':' + index} style={s.tvMetaEntry}>{credit.name}{comma ? ',' : ''}</Text>
      }) : <Text style={s.tvMetaPlain}>{fallbackGenres.join(', ')}</Text>}
    </View>}
    {studios.length > 0 && <View style={s.tvMetaRow}>
      <Text style={s.tvMetaLabel}>Studios:</Text>
      <Text style={s.tvMetaPlain}>{studios.join(', ')}</Text>
    </View>}
  </View>
}

function CreditLinks({ l, credits, busy, restore }: { l: LibraryState; credits: Credit[]; busy: boolean; restore?: string }) {
  const [entry, setEntry] = useState<View | null>(null)
  useEffect(() => {
    if (!touch && !busy && restore) entry?.requestTVFocus()
  }, [entry, restore, busy])
  return <View style={s.creditLinks}>{credits.map((credit, index) => {
    const id = credit.kind + ':' + credit.id
    const label = [credit.name, credit.role].filter(Boolean).join(' · ')
    return credit.id ? <View key={id + ':' + index} style={{ maxWidth: '100%' }}>
      <Action label={label} multiline={!!credit.role} disabled={busy}
        preferred={restore === id} buttonRef={restore === id ? setEntry : undefined}
        onPress={() => l.browseCredit(credit)} />
    </View>
      : <Text key={id + ':' + index} style={s.copy}>{label}</Text>
  })}</View>
}

function MovieCredits({ l, item, busy, restore }: { l: LibraryState; item: Card; busy: boolean; restore?: string }) {
  return <>{(['Genre', 'Director', 'Cast', 'Studio'] as const).map(kind => {
    const credits = item.credits?.filter(credit => credit.kind === kind) ?? []
    if (!credits.length) return null
    return <View style={s.credit} key={kind}>
      <Text style={s.creditLabel}>{kind === 'Genre' ? 'Genres' : kind}</Text>
      <CreditLinks l={l} credits={credits} busy={busy} restore={restore} />
    </View>
  })}</>
}

function PeopleCredits({ l, busy, restore }: { l: LibraryState; busy: boolean; restore?: string }) {
  const restoringRow = l.people.findIndex(row => row.credits.some(credit => credit.id && credit.kind + ':' + credit.id === restore))
  return <>
    {l.peopleLoading && <Text style={s.hint} accessibilityLiveRegion="polite">Loading episode credits…</Text>}
    {l.people.map((row, index) => row.credits.length > 0 && <View key={row.label} style={{ gap: 6 }}>
      <Text style={s.copy} accessibilityRole="header">{row.label}</Text>
      <CreditLinks l={l} credits={row.credits} busy={busy} restore={index === restoringRow ? restore : undefined} />
    </View>)}
  </>
}

function Person({ l, person, busy, compact, cardWidth }: {
  l: LibraryState; person: NonNullable<LibraryState['person']>; busy: boolean; compact: boolean; cardWidth: number
}) {
  const panel = useRef<ScrollView>(null)
  const offsets = useRef(new Map<string, number>())
  const [target, setTarget] = useState<{ row: string; id?: string; index?: number } | undefined>(
    l.selectedRow?.startsWith('person-') ? { row: l.selectedRow, id: l.selectedId } : undefined)
  const focusedRow = useRef<string | undefined>(undefined)
  const [entered, setEntered] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [bioFocused, setBioFocused] = useState(false)
  const [portraitFailed, setPortraitFailed] = useState(false)
  const rows = person.rows.filter(row => row.items.length || row.loading || row.error || row.more)
  const firstMediaRow = !touch ? rows.find(row => row.items.length > 0) : undefined
  const pending = rows.find(row => row.id === target?.row)
  const anchor = target?.index === undefined
    ? (target ?? (!entered && firstMediaRow ? { row: firstMediaRow.id, id: firstMediaRow.items[0].id } : undefined))
    : { row: target.row, id: pending?.items[target.index]?.id }
  function reveal(row: string, animated = false) {
    const y = offsets.current.get(row)
    if (y !== undefined) panel.current?.scrollTo({ y, animated })
  }
  function showHeader() {
    // Android can focus the header before the returning title has mounted.
    if (pending?.loading) return
    setTarget(undefined)
    focusedRow.current = undefined
    setEntered(true)
    panel.current?.scrollTo({ y: 0, animated: false })
  }
  function enterRow(row: string, animated = false) {
    setTarget(undefined)
    focusedRow.current = row
    setEntered(true)
    reveal(row, animated)
  }
  return <ScrollView ref={panel} style={s.grow} contentContainerStyle={[s.detail, s.personContent,
    touch && compact && { paddingHorizontal: 16 }]} showsVerticalScrollIndicator={touch}>
    <View style={s.personHeader}>
      <View style={[s.personPortrait, compact && { width: 84, height: 126 }]}>
        {person.portrait && !portraitFailed ? <SiarrArtImage uri={person.portrait} resizeMode="cover"
          style={StyleSheet.absoluteFill} onError={() => setPortraitFailed(true)} />
          : <Text style={s.noArt}>{person.name}</Text>}
      </View>
      <View style={[s.grow, { gap: 6 }]}>
        <Text accessibilityRole="header" style={[s.title, compact && s.compactTitle]}>{person.name}</Text>
        {person.facts.map((fact, index) => <Text key={index} style={s.copy}>{fact}</Text>)}
        <View style={s.actions}>
          <Action label="Back to Details" preferred={!entered && !anchor?.id} disabled={busy} onPress={l.back}
            onFocus={showHeader} />
          {person.favorite !== undefined && <Action icon={person.favorite ? '♥' : '♡'}
            label={person.saving ? 'Saving…' : person.favorite ? 'Saved' : 'Save'}
            accessibilityLabel={(person.favorite ? 'Remove ' : 'Save ') + person.name + (person.favorite ? ' from Saved' : '')}
            selected={person.favorite} disabled={busy} onPress={person.toggleFavorite}
            onFocus={showHeader} />}
        </View>
      </View>
    </View>
    {person.loading && <ActivityIndicator color="white" accessibilityLabel="Loading person details" />}
    {!!person.error && <View style={s.notice} accessibilityLiveRegion="polite">
      <Text style={[s.copy, s.grow]}>{person.error}</Text>
      <Action label="Retry" accessibilityLabel="Retry person details" disabled={busy || person.loading} onPress={l.refresh} onFocus={showHeader} />
    </View>}
    {!!person.biography && <View style={s.facts}>
      {expanded ? touch ? <ScrollView style={s.personBiography} nestedScrollEnabled accessibilityLabel={'Biography of ' + person.name}>
        <Text style={s.personBioText}>{person.biography}</Text>
      </ScrollView> : <TVTextScrollView style={[s.personBiography, bioFocused && s.personBioFocused]}
        accessibilityLabel={'Biography of ' + person.name} onFocus={() => { showHeader(); setBioFocused(true) }} onBlur={() => setBioFocused(false)}>
        <Text style={s.personBioText}>{person.biography}</Text>
      </TVTextScrollView> : <Text style={s.personBioText} numberOfLines={4}>{person.biography}</Text>}
      <Action label={expanded ? 'Collapse biography' : 'Read biography'} disabled={busy}
        onFocus={showHeader} onPress={() => setExpanded(value => !value)} />
    </View>}
    {rows.map(row => <View key={row.id} onLayout={event => {
      offsets.current.set(row.id, event.nativeEvent.layout.y)
      if (focusedRow.current === row.id || row.id === anchor?.row) reveal(row.id)
    }}>
      {row.items.length ? <Strip key={row.id} row={row} library={l} busy={busy} width={cardWidth}
        restore={row.id === anchor?.row ? anchor.id : undefined}
        onNearEnd={() => {
          if (row.more && !row.loading && !row.error && row.id !== 'person-Discover') row.loadMore()
        }}
        onFocus={() => enterRow(row.id)} />
        : <Text style={s.rowTitle} accessibilityRole="header">{row.label}</Text>}
      {row.loading && <ActivityIndicator color="white" accessibilityLabel={'Loading ' + row.label} />}
      {!!row.error && <Text style={s.copy} accessibilityLiveRegion="polite">{row.error}</Text>}
      {(!!row.error || (row.more && (touch || row.id === 'person-Discover'))) && <View style={s.more}>
        <Action label={row.id === 'person-Discover' && row.more ? 'View all in Discover'
          : (row.error ? 'Retry ' : row.loading ? 'Loading ' : 'Load more ') + row.label}
          disabled={busy} onPress={() => {
            if (row.loading) return
            if (!touch && !(row.id === 'person-Discover' && row.more)) setTarget({ row: row.id, index: row.items.length })
            row.loadMore()
          }} onFocus={row.id === 'person-Discover' && row.more ? undefined : () => enterRow(row.id, true)} />
      </View>}
    </View>)}
    {!person.loading && !person.error && !rows.length && <Text style={s.hint}>No titles available for this person.</Text>}
  </ScrollView>
}

function Detail({ l, item, busy, compact, cardWidth }: {
  l: LibraryState; item: Card; busy: boolean; compact: boolean; cardWidth: number
}) {
  const { width: winWidth, height: winHeight } = useWindowDimensions()
  const insets = useSafeInsets()
  const [facts, setFacts] = useState(touch && l.selectedRow === 'credit-link')
  const [restoreCredit, setRestoreCredit] = useState(touch && l.selectedRow === 'credit-link')
  const [extras, setExtras] = useState(touch && l.selectedRow === 'extras')
  const [logoFailed, setLogoFailed] = useState(false)
  const [heroFailed, setHeroFailed] = useState<string>()
  const restore = useRef(l.selectedId === item.id ? undefined : l.selectedId)
  const panel = useRef<ScrollView>(null)
  const movie = item.type === 'Movie'
  const credit = l.credit
  const moreButton = useRef<View>(null)
  const scopeButton = useRef<View>(null)
  const info = React.useContext(CardInfoContext)
  const children = movie ? credit ? l.children : l.similar : l.children
  const series = item.type === 'Series'
  const episodic = series || item.type === 'Season'
  const peopleMedia = episodic || item.type === 'Episode'
  const lowerTabs = !touch && episodic
  const tvMovieTabs = !touch && movie
  const rowFrames = useRef<Record<string, { y: number; height: number }>>({})
  const panelY = useRef(new Animated.Value(0)).current
  const panelAnim = useRef<Animated.CompositeAnimation | undefined>(undefined)
  const panelPos = useRef(0)
  const viewportH = useRef(0)
  const contentH = useRef(0)
  const pendingReveal = useRef<{ id: string; animated: boolean } | undefined>(undefined)
  const [inPanel, setInPanel] = useState(false)
  const viewport = useWindowDimensions().height - 64
  useEffect(() => () => { panelAnim.current?.stop() }, [])
  function scrollPanelTo(y: number, animated = true) {
    if (touch) {
      panel.current?.scrollTo({ y, animated })
      return
    }
    const max = viewportH.current > 0 && contentH.current > 0
      ? Math.max(0, contentH.current - viewportH.current)
      : Math.max(0, y)
    const clamped = Math.max(0, Math.min(max, y))
    if (Math.abs(clamped - panelPos.current) < 0.5) return
    panelPos.current = clamped
    panelAnim.current?.stop()
    if (!animated) {
      panelY.setValue(-clamped)
      return
    }
    const anim = Animated.timing(panelY, {
      toValue: -clamped, duration: normalMoveMs, easing: emphasized, useNativeDriver: true
    })
    panelAnim.current = anim
    anim.start(({ finished }) => { if (finished && panelAnim.current === anim) panelAnim.current = undefined })
  }
  function revealRow(id: string, animated = true) {
    const frame = rowFrames.current[id]
    if (!frame || (!touch && (viewportH.current <= 0 || contentH.current <= 0))) {
      pendingReveal.current = { id, animated }
      return
    }
    pendingReveal.current = undefined
    const vh = viewportH.current || viewport
    const targetY = Math.min(frame.y - 16, Math.max(0, frame.y + frame.height + 16 - vh))
    scrollPanelTo(targetY, animated)
  }
  function flushPendingReveal() {
    const next = pendingReveal.current
    if (next && rowFrames.current[next.id] && viewportH.current > 0 && contentH.current > 0) {
      revealRow(next.id, next.animated)
    }
  }
  useEffect(() => {
    if (!touch) scrollPanelTo(0, false)
  }, [credit])
  const showSeasons = series && l.episodeScopes.length > 0
  const label = movie ? 'More like this' : episodic ? 'Episodes' : 'In this collection'
  const showFacts = !credit && !extras && (touch
    ? (item.type === 'Episode' || (!movie && !episodic && !children.length && !l.loading))
    : (!movie && !episodic && item.type === 'Episode'))
  const target = l.playTarget
  const playLabel = target && (touch && episodic && target.episode
    ? (target.resume > 0 ? 'Continue ' + target.episode : 'Play ' + target.episode)
    : target.resume > 0 ? (touch ? 'Resume · ' + clock(target.resume) : 'Continue') : 'Play')
  const detailPad = touch ? Math.max(compact ? 16 : detailInset, insets.left + 12, insets.right + 12) : detailInset
  // A season change can replace the play target. Keep focus on the chip that initiated it.
  const [entered, setEntered] = useState(false)
  // OK can arrive before the preview timer or while the chosen season is loading.
  const [episodeReturn, setEpisodeReturn] = useState<string | true>()
  const preferred = !restore.current && !entered && !credit && (touch ? l.selectedRow !== 'credit-link' : l.selectedRow !== 'credit-link' || episodic)
  useEffect(() => {
    if (!touch && movie && !credit && l.selectedRow === 'credit-link') {
      const frame = requestAnimationFrame(() => moreButton.current?.requestTVFocus())
      return () => cancelAnimationFrame(frame)
    }
  }, [movie, credit, l.selectedRow])
  useEffect(() => {
    if (!info || !lowerTabs || credit || !inPanel) return
    info.detailBack = () => {
      setInPanel(false)
      setEpisodeReturn(l.focusedEpisode?.id ?? l.children[0]?.id)
      scrollPanelTo(0, true)
    }
    return () => { info.detailBack = undefined }
  }, [info, lowerTabs, credit, inPanel, l.focusedEpisode?.id, l.children])
  const creditRows = [
    ['Genres', item.genres.join('  ·  ')], ['Director', item.directors.join(', ')],
    ['Cast', item.cast.join(', ')], ['Studio', item.studios.join(', ')]
  ]
  useEffect(() => {
    if (touch && (movie || peopleMedia) && !credit && l.selectedRow === 'credit-link') {
      setFacts(true)
      setExtras(false)
      setRestoreCredit(true)
    }
  }, [movie, peopleMedia, credit, l.selectedRow, l.selectedId])
  const episodes = episodic && <EpisodeRail key={l.episodeScope ?? item.id} l={l} busy={busy}
      onUp={showSeasons && l.episodeScope ? () => scopeButton.current?.requestTVFocus() : undefined}
      restore={episodeReturn === true ? l.focusedEpisode?.id ?? l.children[0]?.id : episodeReturn ?? (!entered && l.selectedRow === 'children' ? restore.current
        : preferred ? l.focusedEpisode?.id ?? l.playTarget?.id ?? l.children[0]?.id : undefined)}
      onEnter={() => {
        if (lowerTabs) {
          setInPanel(false)
          scrollPanelTo(0, true)
        }
        setEpisodeReturn(undefined); restore.current = undefined; setEntered(true)
      }} />
  if (!touch && credit?.kind === 'Genre') {
    return <GenreCreditWall l={l} credit={credit} items={children} busy={busy} />
  }
  const scrollTop = !touch ? () => scrollPanelTo(0, true) : undefined
  const showHeroActions = !episodic || touch
  const showMoreAction = movie || peopleMedia
  const primaryHeroThumb = (item.wide && item.wide !== item.poster ? item.wide : undefined)
    || item.seriesThumb || item.backdrop || item.poster
  const fallbackHeroThumb = item.backdrop && item.backdrop !== primaryHeroThumb ? item.backdrop : item.poster
  const touchHeroUri = heroFailed === primaryHeroThumb ? fallbackHeroThumb : primaryHeroThumb
  const showTouchHero = touch && !credit && (movie || episodic || item.type === 'Episode') && !!touchHeroUri && heroFailed !== touchHeroUri
  const touchHeroHeight = showTouchHero ? Math.min(Math.round(winWidth * 9 / 16), Math.round(winHeight * 0.46)) : 0
  const detailContent = <>
    {showTouchHero ? <>
      <View style={[s.touchHeroWrap, { height: touchHeroHeight, marginHorizontal: -detailPad }]}>
        <SiarrBottomFade style={StyleSheet.absoluteFill}>
          <SiarrArtImage uri={touchHeroUri!} style={StyleSheet.absoluteFill} resizeMode="cover"
            onError={() => setHeroFailed(touchHeroUri)} />
        </SiarrBottomFade>
        <View pointerEvents="none" style={hasNativeBottomFade ? s.touchHeroTitleScrim : s.touchHeroFade} />
        <View pointerEvents="none" style={[s.touchHeroTitleWrap, { left: detailPad, right: detailPad }]}>
          <Text accessibilityRole="header" style={[s.touchHeroTitle, !compact && s.touchHeroTitleWide]} numberOfLines={2}>
            {item.title}
          </Text>
          {item.type === 'Season' && item.name !== item.title && (
            <Text style={s.tagline} numberOfLines={1}>{shortTitle(item)}</Text>
          )}
        </View>
      </View>
      <View style={s.touchBelowHero}>
        <Summary item={item} expanded={false} spotlight={false} />
      </View>
    </> : <View style={[s.headline, touch && { paddingTop: 52 }]}>
      {!touch && l.playerSettings.showLogos && item.logo && !logoFailed
        ? <DetailLogo uri={item.logo} title={item.title} onError={() => setLogoFailed(true)} />
        : <Text accessibilityRole="header" style={[s.title, !touch && s.tvTitle, compact && s.compactTitle]} numberOfLines={touch ? undefined : 2}>{item.title}</Text>}
      {item.type === 'Season' && (item.name !== item.title || (!touch && l.playerSettings.showLogos && item.logo && !logoFailed)) &&
        <Text style={s.tagline}>{shortTitle(item)}</Text>}
      <Summary item={item} expanded={false} spotlight={!touch} />
    </View>}
    {showHeroActions && <View style={[s.actions, !touch && s.heroActions]}>
      {playLabel && <Action hero primary preferred={preferred} disabled={busy}
        vectorIcon="play" label={playLabel} onFocus={scrollTop} onPress={() => l.play()} />}
      {target && target.resume > 0 && <Action hero vectorIcon="restart" label="Restart"
        disabled={busy} onFocus={scrollTop} onPress={() => l.play(true)} />}
      {movie && <TrailerAction key={item.id} trailers={item.remoteTrailers} library={l} disabled={busy} onFocus={scrollTop} />}
      {showMoreAction ? <Action hero vectorIcon="more" label="More"
        buttonRef={node => { moreButton.current = node }}
        preferred={(!target && preferred) || (movie && l.selectedRow === 'credit-link')} disabled={busy} onFocus={scrollTop}
        onPress={() => {
          if (info && !touch) info.restore = () => moreButton.current?.requestTVFocus()
          l.quickOpen(item, 'title-actions')
        }} /> : <>
      <Action label={item.favorite ? 'Saved' : 'Save'} icon={item.favorite ? '♥' : '♡'} selected={item.favorite}
        preferred={!target && preferred} disabled={busy} onPress={() => l.toggleSaved()} />
      {item.playable && <Action label={item.played ? 'Mark unplayed' : 'Mark played'} icon="✓" selected={item.played}
        disabled={busy} onPress={() => l.togglePlayed()} />}
      </>}
    </View>}
    {(tvMovieTabs || (touch && movie)) && !credit && l.extras.length > 0 && <View style={s.tvLowerRows}
      onLayout={event => { rowFrames.current.extras = { y: event.nativeEvent.layout.y, height: event.nativeEvent.layout.height }; flushPendingReveal() }}>
      <Strip row={{ id: 'extras', items: l.extras, label: 'Extras' }}
        library={l} width={cardWidth} bleedInset={detailPad} busy={busy} dimUntilFocused={!touch} onPress={l.playExtra}
        onFocus={() => { setInPanel(true); revealRow('extras') }}
        restore={l.selectedRow === 'extras' ? restore.current : undefined} />
    </View>}
    {item.type !== 'Episode' && !credit && !tvMovieTabs && !(touch && movie) && (!lowerTabs || showSeasons) && (!touch || showSeasons || children.length > 0) && <View style={[s.tabs, !touch && showSeasons && { marginLeft: 0 }, touch && !showSeasons && s.wrap, episodic && s.episodeTabs]}>
      {showSeasons ? <SeasonTabs l={l} activeButton={scopeButton} busy={busy} selected={lowerTabs || (!facts && !extras)}
        restore={!entered && l.selectedRow === 'seasons' ? restore.current : undefined}
        onFocus={scrollTop}
        onSelect={(id, enter) => {
          setRestoreCredit(false)
          restore.current = undefined
          setEntered(true)
          setFacts(false)
          setExtras(false)
          if (id !== l.episodeScope) {
            setEpisodeReturn(enter && !touch ? true : undefined)
            l.selectEpisodeScope(id)
          } else if (lowerTabs || facts || extras) setEpisodeReturn(l.focusedEpisode?.id ?? (enter && !touch ? true : undefined))
        }} /> : (!touch && (movie || episodic || children.length > 0)) &&
        <Action tab section selected={!showFacts && !extras && !credit} label={label} onPress={() => {
          setRestoreCredit(false)
          if (episodic) {
            restore.current = undefined
            setEpisodeReturn(l.focusedEpisode?.id)
          }
          if (movie) l.browseCredit()
          setExtras(false)
          setFacts(false)
        }}
          onFocus={() => panel.current?.scrollTo({ y: 0 })} />}
    </View>}
    {lowerTabs && !credit && <>
      {episodes}
      {l.extras.length > 0 && <View style={s.tvLowerRows}
        onLayout={event => { rowFrames.current.extras = { y: event.nativeEvent.layout.y, height: event.nativeEvent.layout.height }; flushPendingReveal() }}>
        <Strip row={{ id: 'extras', items: l.extras, label: 'Extras' }}
          library={l} width={cardWidth} bleedInset={detailPad} busy={busy} dimUntilFocused onPress={l.playExtra}
          onFocus={() => { setInPanel(true); revealRow('extras') }}
          restore={l.selectedRow === 'extras' ? restore.current : undefined} />
      </View>}
    </>}
    {credit ? <View>
      <View style={s.creditResults}>
        <Text accessibilityRole="header" style={s.rowTitle}>{credit.kind} · {credit.name}</Text>
        <Action label={touch ? '‹ Back' : 'Return to Details'} disabled={busy} onPress={l.back} />
      </View>
      {l.loading && <ActivityIndicator color="white" accessibilityLabel="Loading credit results" />}
      {children.length > 0 ? <Strip key={'credits:' + credit.kind + ':' + credit.id}
        row={{ id: 'credits', items: children, label: '' }} library={l} width={cardWidth} bleedInset={detailPad} busy={busy}
        restore={l.selectedRow === 'credits' ? restore.current : children[0]?.id}
        onFocus={() => { restore.current = undefined }} />
        : !l.loading && !l.error && <Text style={s.hint}>No matching titles</Text>}
      <More library={l} />
    </View> : !lowerTabs && extras ? <Strip row={{ id: 'extras', items: l.extras, label: '' }}
      library={l} width={cardWidth} bleedInset={detailPad} busy={busy} restore={restore.current} onPress={l.playExtra} />
      : showFacts ? <View style={[s.facts, lowerTabs && { minHeight: viewport - 76 }]}
        onFocus={() => { setInPanel(true) }}>
      {(movie || peopleMedia) && (l.playbackMenus.length > 0 || !!l.videoSpec) && <DetailPlaybackControls
        key={episodic ? item.id + ':' + (l.season?.id ?? '') + ':' + (l.focusedEpisode?.id ?? '') : item.id}
        l={l} busy={busy} />}
      <TvDetailMetadata l={l} item={item} busy={busy} restore={restoreCredit ? l.selectedId : undefined} />
    </View> : episodic ? !lowerTabs && <>
      {episodes}
      {touch && l.extras.length > 0 && <View style={s.tvLowerRows}>
        <Strip row={{ id: 'extras', items: l.extras, label: 'Extras' }}
          library={l} width={cardWidth} bleedInset={detailPad} busy={busy} onPress={l.playExtra} />
      </View>}
    </>
      : children.length > 0 && <View style={(tvMovieTabs || (touch && movie)) ? s.tvLowerRows : undefined}
        onLayout={tvMovieTabs ? event => { rowFrames.current.similar = { y: event.nativeEvent.layout.y, height: event.nativeEvent.layout.height }; flushPendingReveal() } : undefined}>
      <Strip row={{ id: movie ? 'similar' : 'children', items: children, label: (tvMovieTabs || (touch && movie)) ? 'More like this' : '' }}
        library={l} width={cardWidth} bleedInset={detailPad} busy={busy} dimUntilFocused={tvMovieTabs}
        restore={!movie || l.selectedRow === 'similar' ? restore.current : undefined}
        onFocus={() => { restore.current = undefined; setInPanel(true); if (tvMovieTabs) revealRow('similar') }} />
      <More library={l} />
    </View>}
    {episodic && !credit && (lowerTabs || !extras) && !showFacts && l.similar.length > 0 &&
      <View style={lowerTabs || touch ? s.tvLowerRows : undefined} onLayout={lowerTabs ? event => { rowFrames.current.similar = { y: event.nativeEvent.layout.y, height: event.nativeEvent.layout.height }; flushPendingReveal() } : undefined}>
        <Strip row={{ id: 'similar', label: 'More like this', items: l.similar }}
          library={l} width={cardWidth} bleedInset={detailPad} busy={busy} dimUntilFocused={lowerTabs}
          restore={l.selectedRow === 'similar' ? restore.current : undefined}
          onRestore={l.selectedRow === 'similar' ? y => { if (touch) scrollPanelTo(y, false); else revealRow('similar', false) } : undefined}
          onFocus={() => { restore.current = undefined; setEntered(true); setInPanel(true); if (lowerTabs) revealRow('similar') }} />
      </View>}
    {touch && movie && !credit && !extras && !showFacts && !l.similar.length &&
      !l.loading && !l.relatedLoading && !l.error && <Text style={s.hint}>No related titles</Text>}
  </>
  if (touch) {
    return <View style={[s.grow, { paddingTop: insets.top }]}>
      <ScrollView ref={panel} style={s.grow} contentContainerStyle={[s.detail,
        { paddingLeft: detailPad, paddingRight: detailPad, paddingBottom: Math.max(40, insets.bottom + 28) }]}
        showsVerticalScrollIndicator>{detailContent}</ScrollView>
    </View>
  }
  return <View style={[s.grow, { overflow: 'hidden' }]}
    onLayout={event => { viewportH.current = event.nativeEvent.layout.height; flushPendingReveal() }}>
    <Animated.View style={[s.detail, { transform: [{ translateY: panelY }] }]}
      onLayout={event => { contentH.current = event.nativeEvent.layout.height; flushPendingReveal() }}>
      {detailContent}
    </Animated.View>
  </View>
}

function LibraryPreferences({ views, draft, saving, update }: {
  views: Tab[]; draft: PlayerSettings; saving: boolean; update: (next: Partial<PlayerSettings>) => void
}) {
  const [editing, setEditing] = useState(false)
  const tabs = orderedLibraries(views, draft.libraryOrder)
  const pending = useRef<string | undefined>(undefined)
  const buttons = useRef(new Map<string, View>())
  useEffect(() => {
    const target = pending.current
    if (!target) return
    const frame = requestAnimationFrame(() => {
      buttons.current.get(target)?.requestTVFocus()
      pending.current = undefined
    })
    return () => cancelAnimationFrame(frame)
  }, [draft.libraryOrder])

  function move(index: number, direction: number) {
    const to = index + direction
    if (saving || !tabs[to]) return
    const order = tabs.map(tab => tab.id)
    const [id] = order.splice(index, 1)
    order.splice(to, 0, id)
    pending.current = id + ':' + (tabs[to + direction] ? direction : -direction)
    update({ libraryOrder: order })
  }

  if (!tabs.length) return null
  return <CollapsibleSection label="Libraries" disabled={saving}>
    <Text style={s.settingHint}>{editing ? 'Order also applies to My Stuff.'
      : 'Hidden tabs stay in Home and Search.'}</Text>
    {tabs.length > 1 && <Action label={editing ? 'Done reordering' : 'Reorder libraries'}
      disabled={saving} onPress={() => setEditing(value => !value)} />}
    {tabs.map((tab, index) => {
      const shown = visibleTab(tab, draft)
      if (!editing) return <Action key={tab.id} label={(shown ? '✓ ' : '') + tab.label} selected={shown}
        accessibilityLabel={'Show ' + tab.label} disabled={saving} onPress={() =>
          update({ libraryVisibility: { ...draft.libraryVisibility, [tab.id]: !shown } })} />
      return <View key={tab.id} style={s.orderRow}>
        <Text numberOfLines={1} style={[s.copy, s.grow, !shown && s.inactive]}>{index + 1}. {tab.label}</Text>
        {[-1, 1].map(direction => {
          const key = tab.id + ':' + direction
          return <Action key={key} label={direction < 0 ? '↑' : '↓'} disabled={saving || !tabs[index + direction]}
            accessibilityLabel={'Move ' + tab.label + (direction < 0 ? ' up' : ' down')}
            buttonRef={node => { if (node) buttons.current.set(key, node); else buttons.current.delete(key) }}
            onPress={() => move(index, direction)} />
        })}
      </View>
    })}
    {editing && <Action label="Use server order" selected={!draft.libraryOrder.length} disabled={saving}
      onPress={() => update({ libraryOrder: [] })} />}
  </CollapsibleSection>
}

export default function Library({ artwork, diagnostics, approval, portrait, server, access, changeAccess, library: l, surface, discover: showDiscover, linked, connection, live: showLive, iptv, liveConfigured, switchAccount, logout, user, busy, message, forceHls, toggleHls }: Props) {
  const { width: windowWidth, height } = useWindowDimensions()
  const [available, setAvailable] = useState(windowWidth)
  const width = touch ? available : windowWidth
  const compact = width < 680
  const inset = compact ? 16 : detailInset
  const profile = posterProfiles[l.playerSettings.posterSize]
  const contentWidth = width - inset * 2
  // Leave a partial card visible to suggest swiping. Even a wide thumbnail must fit in split view.
  const cardWidth = touch ? Math.floor(contentWidth / Math.max(2.5, touchColumns(contentWidth, l.playerSettings.posterSize) + .5))
    : peekWidth(contentWidth, compact ? 3.3 : profile.visible)
  const shelves = useRef<ScrollView>(null)
  const [menu, setMenu] = useState(false)
  const [menuMode, setMenuMode] = useState<'settings' | 'profile'>('settings')
  const [wallDraft, setWallDraft] = useState<WallOptions>()
  const wallBack = useRef<(() => void) | undefined>(undefined)
  const [wallButton, setWallButton] = useState<View | null>(null)
  const [sortEntry, setSortEntry] = useState<View | null>(null)
  const restoreWallFocus = useRef(false)
  useEffect(() => {
    if (touch || wallDraft || busy || !wallButton || !restoreWallFocus.current) return
    const frame = requestAnimationFrame(() => wallButton.requestTVFocus())
    return () => cancelAnimationFrame(frame)
  }, [wallDraft, busy, wallButton])
  const [settingsDraft, setSettingsDraft] = useState<PlayerSettings>()
  const [editingHdr, setEditingHdr] = useState(false)
  const [settingsSaving, setSettingsSaving] = useState(false)
  const [settingsError, setSettingsError] = useState('')
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('player')
  const [settingsParent, setSettingsParent] = useState<'languages' | undefined>(undefined)
  const parentDraftRef = useRef<PlayerSettings | undefined>(undefined)
  const [noticeId, setNoticeId] = useState<Notice>()
  const [lastNotice, setLastNotice] = useState<Notice>('audio')
  type StatusPanel = 'aboutMenu' | 'layout' | 'connection' | 'access' | 'approve' | 'about' | 'diagnostics' | 'liveTv'
  const [settingsReturn, setSettingsReturn] = useState<SettingsSection | StatusPanel>()
  const [statusPanel, setStatusPanel] = useState<StatusPanel>()
  const [statusParent, setStatusParent] = useState<'aboutMenu' | undefined>(undefined)
  const liveTvBack = useRef<(() => boolean) | undefined>(undefined)
  useEffect(() => {
    if (!diagnostics?.prompt || menu || busy || surface) return
    diagnostics.prompted()
    setMenuMode('settings')
    setStatusParent('aboutMenu')
    setStatusPanel('diagnostics')
    setMenu(true)
  }, [diagnostics?.prompt, menu, busy, surface])
  useEffect(() => {
    if (!approval && statusPanel === 'approve') closeStatus()
  }, [approval, statusPanel])
  const statusView = statusPanel === 'connection' ? {
    title: 'Seerr connection', refreshing: connection.checking, pendingLabel: 'Checking…', actionLabel: 'Check connection',
    check: connection.check,
    fields: [
      { label: 'Status', value: connection.status },
      ...(connection.features ? [{ label: 'Discover features', value: connection.features }] : [])
    ],
    message: connection.message
  } : {
    title: 'Managed layout', refreshing: l.layoutStatus.refreshing, pendingLabel: 'Refreshing…', actionLabel: 'Refresh layout',
    check: l.refresh, fields: l.layoutStatus.fields, message: l.layoutStatus.message
  }
  const [layoutFieldFocus, setLayoutFieldFocus] = useState<number>()
  const [layoutRefreshButton, setLayoutRefreshButton] = useState<View | null>(null)
  const restoreLayoutRefresh = useRef(false)
  const accountScroll = useRef<ScrollView>(null)
  const accountEntry = useRef<View | null>(null)
  function accountFocus(section: typeof settingsReturn) {
    if (touch || settingsReturn !== section) return {}
    // Android ignores preferred focus below the scroll viewport on remount.
    return {
      preferred: true,
      buttonRef: (node: View | null) => { accountEntry.current = node },
      restoreAt: (y: number) => {
        const entry = accountEntry.current
        accountScroll.current?.scrollTo({ y: Math.max(0, y - 180), animated: false })
        requestAnimationFrame(() => {
          if (entry && entry === accountEntry.current) entry.requestTVFocus()
        })
      }
    }
  }
  const layoutOffsets = useRef(new Map<number, number>())
  useEffect(() => {
    if (touch || !statusPanel || statusView.refreshing || !restoreLayoutRefresh.current || !layoutRefreshButton) return
    const frame = requestAnimationFrame(() => layoutRefreshButton.requestTVFocus())
    return () => cancelAnimationFrame(frame)
  }, [statusPanel, statusView.refreshing, layoutRefreshButton])
  const settingsPending = useRef(false)
  const [editing, setEditing] = useState(false)
  const accountButton = useRef<View>(null)
  const profileButton = useRef<View>(null)
  const searchButton = useRef<View>(null)
  const homeButton = useRef<View>(null)
  const hubButton = useRef<View>(null)
  const hubContent = useRef<View>(null)
  const rowPicker = useRef<View>(null)
  const homeFocused = useRef(false)
  const headerFocused = useRef(false)
  const surfaceButton = useRef<View>(null)
  const [selector, setSelector] = useState<() => void>()
  const navigation = React.useMemo(() => ({
    header: surfaceButton, focused: headerFocused,
    register: (target?: () => void) => setSelector(() => target)
  }), [])
  const utilityFocused = useRef(false)
  const shelvesByTab = React.useMemo(() => new Map<string, ShelfMemory>(), [user, server])
  const shelfMemory = shelvesByTab.get(l.tab) ?? { positions: new Map() }
  if (!shelvesByTab.has(l.tab)) shelvesByTab.set(l.tab, shelfMemory)
  const updater = useAppUpdater(!busy)
  const toastedVersion = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (Platform.OS === 'android' && updater.hasUnskippedUpdate && updater.release && toastedVersion.current !== updater.release.version) {
      toastedVersion.current = updater.release.version
      ToastAndroid.show(`Siarr ${updater.release.version} is available in Settings → About → About Siarr`, ToastAndroid.LONG)
    }
  }, [updater.hasUnskippedUpdate, updater.release])
  const input = useRef<TextInput>(null)
  const cardInfo = useRef<CardInfoState>({ modal: false })
  useTVEventHandler(event => {
    if (surface || event.eventType !== 'info' || (event.eventKeyAction != null && event.eventKeyAction !== 1) ||
      busy || menu || wallDraft || l.quick || editing || input.current?.isFocused() || cardInfo.current.modal) return
    cardInfo.current.active?.()
  })
  const restoreSearch = useRef(false)
  const wasMenu = useRef(menu)
  const current = useRef({ l, menu, editing, wallDraft, busy, surface })
  current.current = { l, menu, editing, wallDraft, busy, surface }
  const quickWasOpen = useRef(false)
  const restoreQuickPending = useRef(false)
  // Updating a season refreshes the episode rail and its focus guide.
  const refreshingScope = l.selectedRow === 'seasons' && (l.loading || l.updating)
  useEffect(() => {
    if (l.quick) { quickWasOpen.current = true; return }
    if (quickWasOpen.current) { quickWasOpen.current = false; restoreQuickPending.current = true }
    if (!touch && !busy && !refreshingScope && restoreQuickPending.current) {
      const frame = requestAnimationFrame(() => {
        restoreQuickPending.current = false
        if (l.savedSearch && !l.rows.length) requestHome()
        else restoreQuickCard()
      })
      return () => cancelAnimationFrame(frame)
    }
  }, [l.quick, busy, refreshingScope])
  function restoreQuickCard() {
    const state = current.current
    if (touch || state.l.quick || state.busy || state.menu || state.wallDraft) return
    const restore = cardInfo.current.restore
    cardInfo.current.restore = undefined
    restore?.()
  }
  const detail = surface ? undefined : l.detail
  const home = !surface && !detail && l.shelves
  const showHub = !surface && !detail && !menu && l.hubOptions.length > 0
  const showWallOptions = !surface && !detail && !menu && l.wallOptions
  useEffect(() => { if (wallDraft && !showWallOptions) setWallDraft(undefined) }, [wallDraft, showWallOptions])
  const hubHeight = showHub ? (touch ? 52 : 32) : 0
  const search = !surface && !detail && l.tab === 'search'
  const tvSearchRows = !touch && search ? (l.searchRows ?? []) : undefined
  const tvSearchPinned = !touch && search && !compact && height - 110 >= 360
  const searchTabEntry = useRef<View | null>(null)
  const pinned = home && Platform.isTV && !compact && height - hubHeight >= 360
  const directDown = !touch && (surface ? !!selector : showHub || (pinned && l.rows.length > 0) || (tvSearchPinned && (!!searchTabEntry.current || (tvSearchRows?.length ?? 0) > 0)))
  useTVEventHandler(event => {
    if (!headerFocused.current || !directDown || busy || menu || wallDraft || l.quick || editing ||
        event.eventType !== 'down' || !directionPressed(event.eventKeyAction)) return
    if (surface) return selector?.()
    const target = tvSearchPinned ? (searchTabEntry.current ?? hubContent.current)
      : showHub ? hubButton.current : rowPicker.current ?? hubContent.current
    target?.requestTVFocus()
  })
  const [highlight, setHighlight] = useState<Card>()
  const wallSceneStore = useWallFocusStore()
  const focusedPoster = !touch && l.wallOptions && l.rows[0]?.items.find(item => item.id === l.selectedId)
  // selectedId is a snapshot from the last library render. Focus can move between renders.
  const scene = detail ?? (highlight && l.rows.some(row => row.items.includes(highlight))
    ? highlight : focusedPoster || l.rows[0]?.items[0])
  const savedSearch = !surface ? l.savedSearch : undefined
  const searchText = savedSearch?.query ?? l.query
  const notice = l.person ? message : l.error || message
  const insets = useSafeInsets()
  const phone = touch && width < 680
  const tabs = l.tabs.filter(tab => tab.id !== 'search' && tab.id !== 'saved' && visibleTab(tab, l.playerSettings))
  const saved = l.tabs.find(tab => tab.id === 'saved')
  if (saved) tabs.push(saved)
  const libraryTabs = tabs.filter(tab => tab.id !== 'home' && tab.id !== 'saved')
  const phoneLibraryChoices = [{ id: 'home', label: 'Home' }, ...libraryTabs]
  const lastLibrary = useRef<string>('home')
  if (l.tab === 'home' || libraryTabs.some(tab => tab.id === l.tab)) lastLibrary.current = l.tab
  const [libraryPickerOpen, setLibraryPickerOpen] = useState(false)
  const [categoryPickerOpen, setCategoryPickerOpen] = useState(false)
  const [pulling, setPulling] = useState(false)
  useEffect(() => {
    if (pulling && !l.hubRefreshing && !l.loading) setPulling(false)
  }, [pulling, l.hubRefreshing, l.loading])
  function pullRefresh() {
    if (busy || pulling) return
    setPulling(true)
    l.refresh()
  }
  useEffect(() => {
    setLibraryPickerOpen(false)
    setCategoryPickerOpen(false)
  }, [l.tab, surface?.id, detail?.id])
  const hideChromeForDetail = touch && !surface && !!detail && !l.person
  const hidePhoneHeader = phone && surface?.id === 'live'
  const activeHeaderTitle = surface?.id === 'discover' ? 'Discover'
    : surface?.id === 'live' ? 'Live TV'
    : search ? 'Search'
    : l.person ? l.person.name
    : l.tab === 'saved' ? 'My Stuff'
    : l.tab === 'home' ? 'Home'
    : l.tabs.find(tab => tab.id === l.tab)?.label ?? 'siarr'
  const showPhoneLibraryPicker = phone && !surface && !detail && !l.person && !search && l.tab !== 'saved' && (!l.expanded || showHub)
  const showBottomBar = phone && !surface?.fullscreen && !detail && !l.person
  const touchSearchRows = React.useMemo<Shelf[]>(() => {
    if (!touch || !search || !l.query.trim()) return []
    return l.searchRows ?? []
  }, [search, l.query, l.searchRows])
  const activeHubOption = l.hubOptions.find(option => option.id === l.hubSelection)
  const categoryFiltered = l.hubSelection !== 'hub'
  const categoryLabel = !categoryFiltered ? 'Categories'
    : l.hubSelection === 'all' ? 'All ' + activeHeaderTitle
    : activeHubOption?.label ?? 'Categories'
  function requestHome() {
    homeButton.current?.requestTVFocus()
  }
  function closeWallSettings() {
    restoreWallFocus.current = true
    setWallDraft(undefined)
  }
  function backWallSettings() {
    if (wallBack.current) wallBack.current()
    else closeWallSettings()
  }
  function finishSearch(restore = false) {
    restoreSearch.current = restore
    Keyboard.dismiss()
    input.current?.blur()
    setEditing(false)
  }
  function closeSettings() {
    if (settingsPending.current) return
    setSettingsError('')
    if (settingsParent) {
      const parent = settingsParent
      setSettingsParent(undefined)
      setSettingsSection(parent)
      setSettingsDraft(parentDraftRef.current ?? { ...l.playerSettings, autoSkip: [...l.playerSettings.autoSkip], skipOff: [...l.playerSettings.skipOff], subtitles: { ...l.playerSettings.subtitles } })
      parentDraftRef.current = undefined
      setSettingsReturn(undefined)
      return
    }
    setSettingsDraft(undefined)
    setSettingsReturn(settingsSection)
  }
  function closeStatus() {
    if (noticeId) { setNoticeId(undefined); return }
    if (statusPanel === 'liveTv' && liveTvBack.current?.()) return
    restoreLayoutRefresh.current = false
    if (statusParent) {
      const parent = statusParent
      setStatusParent(undefined)
      setSettingsReturn(statusPanel)
      setStatusPanel(parent)
      return
    }
    setStatusPanel(undefined)
    setSettingsReturn(statusPanel)
  }
  function openSettings(section: SettingsSection, fromParent?: 'languages') {
    if (section === 'appearance' || section === 'cache') artwork.refresh()
    setEditingHdr(false)
    if (fromParent && settingsDraft) {
      parentDraftRef.current = settingsDraft
      setSettingsParent(fromParent)
    } else {
      parentDraftRef.current = undefined
      setSettingsParent(undefined)
    }
    setSettingsSection(section)
    setSettingsError('')
    setSettingsReturn(undefined)
    setSettingsDraft({ ...l.playerSettings, autoSkip: [...l.playerSettings.autoSkip], skipOff: [...l.playerSettings.skipOff], subtitles: { ...l.playerSettings.subtitles } })
  }
  function resetSettings() {
    setSettingsDraft(value => {
      if (!value) return
      if (settingsSection !== 'subtitles') return mergeSettings(settingsSection, value, l.playerDefaults)
      return { ...value, [editingHdr ? 'hdrSubtitles' : 'subtitles']: { ...defaultPlayerSettings.subtitles } }
    })
    setSettingsError('')
  }
  async function saveSettings() {
    if (!settingsDraft || settingsPending.current) return
    settingsPending.current = true
    setSettingsSaving(true)
    setSettingsError('')
    const merged = mergeSettings(settingsSection, l.playerSettings, settingsDraft)
    let saved = false
    try { saved = await l.savePlayerSettings(merged) } catch { /* Keep the draft available for retry. */ }
    settingsPending.current = false
    setSettingsSaving(false)
    if (saved) {
      if (settingsParent && parentDraftRef.current) {
        parentDraftRef.current = mergeSettings(settingsSection, parentDraftRef.current, merged)
      }
      const active = l.tabs.find(tab => tab.id === l.tab)
      if (settingsSection === 'appearance' && active && !visibleTab(active, settingsDraft)) l.navigate('home')
      closeSettings()
    }
    else setSettingsError('Could not save settings. Please try again.')
  }

  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      const state = current.current
      if (state.surface) return false
      navigationAction(navigationPress('back'), 'back')
      if (state.l.quick) { state.l.quick.close(); return true }
      if (state.wallDraft) { backWallSettings(); return true }
      if (state.menu) { setMenu(false); return true }
      if (state.editing) { restoreSearch.current = true; Keyboard.dismiss(); input.current?.blur(); setEditing(false); return true }
      if (state.l.detail && !state.l.person && cardInfo.current.detailBack) { cardInfo.current.detailBack(); return true }
      if (!state.l.person && !state.l.detail && cardInfo.current.gridBack?.()) return true
      if (state.l.person || state.l.detail || state.l.expanded) { state.l.back(); return true }
      if (state.l.savedSearch?.query) { state.l.savedSearch.change(''); return true }
      if (!touch && !headerFocused.current) {
        if (state.l.tab === 'search') searchButton.current?.requestTVFocus()
        else requestHome()
        return true
      }
      if (!touch && utilityFocused.current) {
        if (state.l.tab === 'search') searchButton.current?.requestTVFocus()
        else requestHome()
        return true
      }
      if (state.l.tab !== 'home') { state.l.navigate('home'); return true }
      return false
    })
    const keyboard = Keyboard.addListener('keyboardDidHide', () => {
      if (current.current.editing && input.current?.isFocused()) restoreSearch.current = true
      setEditing(false)
    })
    return () => { back.remove(); keyboard.remove() }
  }, [])

  useEffect(() => {
    if (!touch && !editing && restoreSearch.current) {
      restoreSearch.current = false
      const target = search ? (searchTabEntry.current ?? searchButton.current) : searchButton.current
      target?.requestTVFocus()
    }
  }, [editing, search])

  useEffect(() => {
    if (!touch && wasMenu.current && !menu) {
      (menuMode === 'profile' ? profileButton.current : accountButton.current)?.requestTVFocus()
    }
    wasMenu.current = menu
  }, [menu, menuMode])


  function live() {
    if (surface?.id !== 'live' && surface?.close() !== false) showLive()
  }
  function discover() {
    if (surface?.close() !== false) showDiscover()
  }
  function navigate(id: string) {
    if (surface?.close() === false) return
    finishSearch()
    if (surface) return l.navigate(id)
    if (!touch && id === 'home' && l.tab === id && !detail && !l.expanded) {
      if (!l.loading && !l.layoutStatus.refreshing) l.refresh()
      hubContent.current?.requestTVFocus()
    } else l.navigate(id)
  }
  const [collectionFocus, setCollectionFocus] = useState<Card>()
  const searchIncludeEntry = useRef<View | null>(null)
  useEffect(() => { setCollectionFocus(undefined) }, [detail?.id])
  const detailScene = detail?.type === 'BoxSet' && collectionFocus ? collectionFocus : scene
  const mediaDetail = !!detail && !l.credit && (
    detail.type === 'Movie' || detail.type === 'Series' || detail.type === 'Season' || detail.type === 'Episode'
  )
  return <CardInfoContext.Provider value={cardInfo.current}><PosterProfile.Provider value={profile}>
    <interfaceSettings.Provider value={l.playerSettings}>
    <View style={s.screen} onLayout={touch ? event => setAvailable(event.nativeEvent.layout.width) : undefined}>
    <View collapsable={false} style={s.grow} pointerEvents={wallDraft || l.quick ? 'none' : 'auto'}
      importantForAccessibility={wallDraft || l.quick ? 'no-hide-descendants' : 'auto'}>
    {!touch && surface?.id === 'live' && !surface.fullscreen && <ChannelScene logo={surface.channel?.logo} brand={surface.channel?.brand} />}
    {!surface && !pinned && !(tvSearchPinned && (tvSearchRows?.length ?? 0) > 0) &&
      <LiveSceneColours key={detail?.id ?? l.tab} store={wallSceneStore} fallback={detailScene}
        useStore={!touch && !mediaDetail && !home && !pinned && !tvSearchPinned && !l.person && l.rows.length > 0}
        detail={mediaDetail} surface={mediaDetail ? 'detail' : home ? 'hub' : 'wall'} coloursOnly={!touch && !mediaDetail} />}
    {!touch && <DetailBackdrop dim={0.45} uri={mediaDetail ? detail?.backdrop : undefined} />}
    {!surface?.fullscreen && !hideChromeForDetail && !hidePhoneHeader && (phone ? <View style={[s.phoneHeader, {
      paddingTop: insets.top + 6, paddingLeft: Math.max(16, insets.left + 12), paddingRight: Math.max(16, insets.right + 12)
    }]}>
      {((l.expanded && !showHub) || l.person) ? <Pressable accessibilityRole="button" accessibilityLabel="Back" disabled={busy}
        onPress={l.back} style={s.phoneBackBtn}>
        <Text style={s.phoneBackText}>‹ Back</Text>
      </Pressable> : showPhoneLibraryPicker ? <Pressable accessibilityRole="button"
        accessibilityLabel={'Choose library, current ' + activeHeaderTitle}
        accessibilityState={{ expanded: libraryPickerOpen, disabled: busy }}
        disabled={busy} onPress={() => setLibraryPickerOpen(true)}
        style={({ pressed }) => [s.phonePickerTrigger, pressed && { opacity: .7 }]}>
        <Text numberOfLines={1} style={s.phonePickerTitle}>{activeHeaderTitle}</Text>
        <SiarrIcon name="chevron_down" size={18} color="#ffffffd8" style={{ marginTop: 2 }} />
      </Pressable> : <Text numberOfLines={1} style={s.phoneTitle}>
        {activeHeaderTitle}
      </Text>}
      {showHub && <View style={s.phoneHeaderActions}>
        {categoryFiltered && <Pressable accessibilityRole="button" accessibilityLabel="Clear category"
          disabled={busy} onPress={() => l.selectHub('hub')}
          style={({ pressed }) => [s.phoneCategoryClear, pressed && { opacity: .7 }]}>
          <Text style={s.phoneCategoryClearText}>✕</Text>
        </Pressable>}
        <Pressable accessibilityRole="button"
          accessibilityLabel={'Categories, current ' + categoryLabel}
          accessibilityState={{ expanded: categoryPickerOpen, selected: categoryFiltered, disabled: busy }}
          disabled={busy} onPress={() => setCategoryPickerOpen(true)}
          style={({ pressed }) => [s.phoneCategoryPill, categoryFiltered && s.phoneCategoryPillActive, pressed && { opacity: .75 }]}>
          <Text numberOfLines={1} style={s.phoneCategoryText}>{categoryLabel}</Text>
          <SiarrIcon name="chevron_down" size={15} color="#ffffffd8" style={{ marginTop: 1 }} />
        </Pressable>
      </View>}
    </View> : <TVFocusGuideView style={[s.header, touch ? {
      paddingTop: insets.top + 4, height: 58 + insets.top,
      paddingLeft: Math.max(16, insets.left + 12), paddingRight: Math.max(16, insets.right + 12)
    } : { paddingHorizontal: inset - 4, height: compact ? 56 : 64 }]}
          trapFocusDown={directDown} onFocus={() => { headerFocused.current = true }} onBlur={() => { headerFocused.current = false }}>
      {touch && (!!detail || l.expanded || l.person) &&
        <Action label="‹ Back" onPress={detail || l.expanded || l.person ? l.back : () => navigate('home')} disabled={busy} />}
      {savedSearch && editing ? <TextInput ref={input} autoFocus style={[s.searchPill, s.savedInput]}
        accessibilityLabel="Search My Stuff"
        placeholder="Search My Stuff" placeholderTextColor="#cccccc"
        autoCapitalize="none" autoCorrect={false} returnKeyType="search"
        value={savedSearch.query}
        onChangeText={savedSearch.change}
        onSubmitEditing={() => finishSearch(true)} onBlur={() => setEditing(false)} />
        : (!touch || !detail) && <Pressable ref={searchButton}
        accessibilityRole="button" accessibilityLabel="Search" disabled={busy}
        onFocus={() => { utilityFocused.current = true }} onBlur={() => { utilityFocused.current = false }}
        onPress={() => {
          if (!touch) {
            if ((l.searchType ?? 'all') !== 'all') l.search(l.query, 'all')
            if (!search) {
              navigate('search')
              requestAnimationFrame(() => searchTabEntry.current?.requestTVFocus())
            } else {
              setEditing(true)
            }
          } else if (search) input.current?.focus()
          else { navigate('search'); setEditing(true) }
        }}
        style={({ focused }) => [s.searchIconBtn, search && s.selected, focused && s.focus]}>
        {({ focused }) => <SiarrIcon name="search" size={touch ? 18 : 14} color={focused ? '#111' : '#ffffffbb'} />}
      </Pressable>}
      {!touch && liveConfigured && <Action label="Live TV" tab selected={surface?.id === 'live'} buttonRef={surface?.id === 'live' ? node => { surfaceButton.current = node } : undefined} disabled={busy} onPress={() => { finishSearch(); live() }} />}
      <View style={s.grow}>
        <ScrollView horizontal style={{ height: touch ? 44 : 26 }} showsHorizontalScrollIndicator={false}
          contentContainerStyle={s.navigation} keyboardShouldPersistTaps="handled">
          {tabs.map(tab => <Action key={tab.id} label={tab.id === 'saved' ? 'My Stuff' : tab.label} tab selected={!surface && l.tab === tab.id}
            buttonRef={tab.id === l.tab ? node => { homeButton.current = node } : undefined}
            disabled={busy} preferred={!editing && !surface && !detail && !showHub && !l.rows.length && l.tab === tab.id}
            onPress={() => navigate(tab.id)} />)}
          {linked && <Action label="Discover" tab selected={surface?.id === 'discover'} buttonRef={surface?.id === 'discover' ? node => { surfaceButton.current = node } : undefined} disabled={busy} onPress={() => { finishSearch(); discover() }} />}
          {touch && liveConfigured && <Action label="Live TV" tab selected={surface?.id === 'live'} disabled={busy} onPress={() => { finishSearch(); live() }} />}
        </ScrollView>
      </View>
      <AccountClock refreshing={!surface && l.hubRefreshing} hasUpdate={updater.hasUnskippedUpdate} showClock={l.playerSettings.showClock} utilityFocused={utilityFocused} user={user} portrait={portrait} compact={touch && compact} busy={busy}
        buttonRef={node => { accountButton.current = node }}
        profileRef={node => { profileButton.current = node }}
        onPress={() => { finishSearch(); setMenuMode('settings'); setStatusPanel(undefined); setStatusParent(undefined); setSettingsDraft(undefined); setSettingsParent(undefined); setSettingsReturn(undefined); setMenu(true) }}
        onProfilePress={() => { finishSearch(); setMenuMode('profile'); setStatusPanel(undefined); setStatusParent(undefined); setSettingsDraft(undefined); setSettingsParent(undefined); setSettingsReturn(undefined); setMenu(true) }} />
    </TVFocusGuideView>)}
    {hideChromeForDetail && <Pressable accessibilityRole="button" accessibilityLabel="Back" disabled={busy}
      onPress={l.back} style={[s.floatingBack, { top: insets.top + 10, left: Math.max(14, insets.left + 12) }]}>
      <Text style={s.floatingBackText}>‹ Back</Text>
    </Pressable>}

    {surface ? <TvNavigation.Provider value={navigation}>{surface.content}</TvNavigation.Provider> : <>
    {showHub && !phone && <View style={[s.hubControls, touch && { paddingHorizontal: inset }]}>
      <View style={s.grow}>
        <HubSelector l={l} onUp={requestHome} busy={busy || !!wallDraft || !!l.quick} inset={touch ? 0 : inset} entryRef={node => { hubButton.current = node }}
          onDown={pinned ? () => hubContent.current?.requestTVFocus() : undefined} />
      </View>
    </View>}

    {search && touch && <View style={[s.search, { marginHorizontal: inset }]}>
      <TextInput ref={input} autoFocus={editing} showSoftInputOnFocus style={s.searchInput}
        onFocus={() => setEditing(true)}
        accessibilityLabel="Search your library" value={l.query} onChangeText={l.search}
        placeholder="Movies, shows and episodes" placeholderTextColor="#a4a4ab" autoCapitalize="none"
        autoCorrect={false} returnKeyType="search" onSubmitEditing={() => finishSearch(true)}
        onBlur={() => { Keyboard.dismiss(); setEditing(false) }} />
      {!!l.query && <Action label="Clear" disabled={busy} onPress={() => l.search('')} />}
    </View>}
    {search && !touch && <TVFocusGuideView trapFocusLeft trapFocusRight style={[s.tvSearchBar, { marginHorizontal: inset }]}>
      {editing ? <TextInput ref={input} autoFocus style={s.tvSearchPageInput}
        accessibilityLabel="Search your library" value={l.query}
        onChangeText={q => l.search(q, 'all')}
        placeholder="Movies, shows and episodes" placeholderTextColor="#a4a4ab"
        autoCapitalize="none" autoCorrect={false} returnKeyType="search"
        onSubmitEditing={() => finishSearch(true)} onBlur={() => setEditing(false)} />
        : <Pressable ref={node => { searchTabEntry.current = node }}
        accessibilityRole="search"
        accessibilityLabel={l.query ? 'Search: ' + l.query : 'Search movies, shows and episodes'}
        disabled={busy} focusable={!busy}
        hasTVPreferredFocus={!l.selectedRow}
        onPress={() => setEditing(true)}
        style={({ focused }) => [s.tvSearchFieldBtn, focused && s.focus]}>
        {({ focused }) => <>
          <SiarrIcon name="search" size={14} color={focused ? '#111' : '#ffffffbb'} />
          <Text numberOfLines={1} style={[s.tvSearchFieldText, !l.query && (focused ? { color: '#444' } : s.inactive), focused && s.ink]}>
            {l.query || 'Movies, shows and episodes'}
          </Text>
        </>}
      </Pressable>}
      <View style={s.discoveryActions}>
        <VoiceSearch disabled={busy} onResult={query => { if (query !== l.query) l.search(query, 'all') }} />
        {!!l.query && <Action label="Clear" disabled={busy} onPress={() => l.search('', 'all')} />}
      </View>
    </TVFocusGuideView>}
    {search && (l.searchLibraries.length > 0 || !!l.searchDiscovery) && <TVFocusGuideView trapFocusLeft={!touch} trapFocusRight={!touch} style={[s.searchIncludeRow, { marginHorizontal: inset }]}>
      <Text style={s.searchIncludeLabel}>Include</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.grow}
        contentContainerStyle={s.searchIncludePills} keyboardShouldPersistTaps="handled">
        {l.searchLibraries.map((lib, libIdx) => <Pressable key={lib.id}
          ref={libIdx === 0 ? node => { searchIncludeEntry.current = node } : undefined}
          accessibilityRole="button"
          accessibilityLabel={'Include ' + lib.label + ', ' + (lib.enabled ? 'on' : 'off')}
          accessibilityState={{ selected: lib.enabled, disabled: busy }}
          disabled={busy} focusable={!busy}
          onPress={() => l.toggleSearchLibrary(lib.id)}
          style={({ focused }) => [s.searchIncludePill, lib.enabled && s.searchIncludePillOn, focused && s.focus, busy && s.disabled]}>
          {({ focused }) => <Text numberOfLines={1} style={[s.searchIncludeText, !lib.enabled && s.inactive, focused && s.ink]}>
            {(lib.enabled ? '✓ ' : '') + lib.label}
          </Text>}
        </Pressable>)}
        {l.searchDiscovery && <Pressable
          ref={l.searchLibraries.length === 0 ? node => { searchIncludeEntry.current = node } : undefined}
          accessibilityRole="button"
          accessibilityLabel={'Include Discover, ' + (l.searchDiscovery.enabled ? 'on' : 'off') + (l.searchDiscovery.saving ? ', saving' : '')}
          accessibilityState={{ selected: l.searchDiscovery.enabled, disabled: busy || l.searchDiscovery.saving }}
          disabled={busy || l.searchDiscovery.saving} focusable={!busy && !l.searchDiscovery.saving}
          onPress={l.searchDiscovery.toggle}
          style={({ focused }) => [s.searchIncludePill, l.searchDiscovery!.enabled && s.searchIncludePillOn, focused && s.focus, (busy || l.searchDiscovery!.saving) && s.disabled]}>
          {({ focused }) => <Text numberOfLines={1} style={[s.searchIncludeText, !l.searchDiscovery!.enabled && s.inactive, focused && s.ink]}>
            {(l.searchDiscovery!.enabled ? '✓ ' : '') + 'Discover' + (l.searchDiscovery!.saving ? '…' : '')}
          </Text>}
        </Pressable>}
      </ScrollView>
    </TVFocusGuideView>}
    {search && l.searchDiscovery && (!!l.searchDiscovery.error || l.searchDiscovery.loading) && <View style={[s.discoverySearch, { marginHorizontal: inset }]}>
      {l.searchDiscovery.loading && <Text style={s.hint} accessibilityLiveRegion="polite">Searching Discover…</Text>}
      {!!l.searchDiscovery.error && <View style={s.notice} accessibilityLiveRegion="polite">
        <Text style={[s.copy, s.grow]} numberOfLines={2}>Discover: {l.searchDiscovery.error}</Text>
        <Action label="Retry" accessibilityLabel="Retry Discover search" disabled={l.searchDiscovery.loading} onPress={l.searchDiscovery.retry} />
      </View>}
    </View>}

    {!!notice && <View style={[s.notice, { marginHorizontal: inset }]} accessibilityLiveRegion="polite">
      <Text style={[s.copy, s.grow]} numberOfLines={2}>{notice}</Text>
      {!!l.error && <Action label="Retry" onPress={l.refresh} />}
    </View>}
    {l.person ? <Person key={l.person.id} l={l} person={l.person} compact={compact} busy={busy} cardWidth={cardWidth} />
      : detail?.type === 'BoxSet' && !l.credit ? <CollectionDetail key={detail.id} l={l} item={detail} compact={compact}
          busy={busy || menu || !!wallDraft} cardWidth={cardWidth} onFocusItem={setCollectionFocus} />
      : detail ? <Detail key={detail.id} l={l} item={detail} compact={compact} busy={busy || menu || !!wallDraft} cardWidth={cardWidth} />
      : tvSearchPinned && tvSearchRows && tvSearchRows.length > 0 ?
        <PinnedRows key={'search:' + (l.query.trim() ? 'q' : 'idle') + ':' + (l.searchType ?? 'all')}
          library={{ ...l, rows: tvSearchRows }} busy={busy || editing} active={!menu && !wallDraft && !l.quick && !editing}
          onUp={() => (searchIncludeEntry.current ?? searchTabEntry.current ?? searchButton.current)?.requestTVFocus()} memory={shelfMemory} picker={rowPicker}
          reservedHeight={l.searchLibraries.length > 0 || !!l.searchDiscovery ? 82 : 46} entryRef={node => { hubContent.current = node }}
          onFocusChange={value => { homeFocused.current = value }} />
      : l.rows.length === 0 ? (l.loading && (l.wallOptions || l.expanded) ? <View style={[s.grow, { marginHorizontal: inset }]}>
        {!touch && <View style={s.wallHeader}>
          <View style={s.wallSpotlight} />
          <View style={s.wallSideControls}>
            {showWallOptions && <View style={s.wallControlRow}>
              {!compact && <WallSortBar options={showWallOptions} entry={setSortEntry} disabled={busy} />}
            </View>}
          </View>
        </View>}
        <WallPlaceholderGrid width={contentWidth}
          columns={touch ? touchColumns(contentWidth, l.playerSettings.posterSize) : contentWidth < 650 ? Math.max(2, Math.floor(contentWidth / 112)) : profile.columns}
          rows={3} />
      </View> : <View style={s.empty}>
        {l.loading || (search && l.searchDiscovery?.loading)
          ? (touch ? <ActivityIndicator color="white" accessibilityLabel={search ? 'Loading search results' : 'Loading titles'} /> : <SiarrLoadingLogo />) : <>
          <Text style={s.emptyTitle}>{savedSearch?.query.trim() ? 'No matching favourites' : l.tab === 'saved' ? 'Your saved collection starts here'
            : search ? l.query ? 'No matching titles' : 'Search your library' : 'No titles to show'}</Text>
          <Text style={s.hint}>{savedSearch?.query.trim() ? 'Press Back to show all favourites.' : l.tab === 'saved' ? 'Open a movie or show and select Save.' :
            search ? (l.searchLibraries.length > 0 && l.searchLibraries.every(lib => !lib.enabled) && !l.searchDiscovery?.enabled
              ? 'Enable at least one library or Discover above.' : 'Try a film, series or episode name.')
              : l.wallOptions?.hideWatched ? 'Turn off Hide watched or adjust your filters.'
              : 'Check your libraries or refresh from Settings.'}</Text>
        </>}
        <More library={l} />
      </View>) : pinned ?
        <PinnedRows key={l.tab} library={l} busy={busy || editing} active={!menu && !wallDraft && !l.quick && !editing}
          onUp={showHub ? () => hubButton.current?.requestTVFocus() : requestHome} memory={shelfMemory} picker={rowPicker}
          reservedHeight={hubHeight} entryRef={node => { hubContent.current = node }}
          onFocusChange={value => { homeFocused.current = value }} />
        : <View style={[s.grow, !home && !touchSearchRows.length && { marginHorizontal: inset }]}>
          {home ? <ScrollView key={touch ? l.tab : undefined} ref={shelves} showsVerticalScrollIndicator={touch}
            refreshControl={touch ? <RefreshControl refreshing={pulling} onRefresh={pullRefresh} tintColor="#f8f8fa" colors={['#f8f8fa']} progressBackgroundColor="#1c1c20" /> : undefined}
            contentContainerStyle={touch ? { paddingHorizontal: inset, paddingBottom: showBottomBar ? 16 : Math.max(20, insets.bottom + 12) } : { paddingHorizontal: inset }}>
            {l.rows.map((row, index) => <Strip key={row.id} row={row} library={l} busy={busy} width={cardWidth}
              bleedInset={inset}
              spotlight={touch && index === 0}
              onRestore={touch && row.id === l.selectedRow ? y => shelves.current?.scrollTo({ y, animated: false }) : undefined}
              onFocus={setHighlight} restore={row.id === l.selectedRow ? l.selectedId : undefined} />)}
          </ScrollView> : touchSearchRows.length > 0 ? <ScrollView showsVerticalScrollIndicator keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            contentContainerStyle={{ paddingHorizontal: inset, paddingTop: 4, paddingBottom: showBottomBar ? 16 : Math.max(20, insets.bottom + 12) }}>
            {touchSearchRows.map(row => <Strip key={row.id} row={row} library={l} busy={busy} width={cardWidth}
              bleedInset={inset}
              onNearEnd={l.more ? l.loadMore : undefined}
              onFocus={setHighlight} restore={row.id === l.selectedRow ? l.selectedId : undefined} />)}
            <More library={l} />
          </ScrollView> : <Wall key={search ? 'search:' + l.searchType : l.hubOptions.length ? l.tab + ':' + l.hubSelection + ':' + (l.wallOptions?.alphabet?.key ?? 0) : l.tab}
            l={l} highlight={scene} onFocus={touch ? setHighlight : wallSceneStore.set} busy={busy} width={contentWidth}
            refreshing={pulling} onRefresh={!search ? pullRefresh : undefined}
            sortEntry={sortEntry ? findNodeHandle(sortEntry) ?? undefined : undefined}
            controls={showWallOptions ? <View style={[s.wallControlRow, touch && s.touchWallControls]}>
              {(!compact || touch) && <WallSortBar options={showWallOptions} entry={setSortEntry}
                restore={l.selectedRow === 'wall-controls' ? l.selectedId : undefined} disabled={busy} />}
              <Pressable accessibilityRole="button"
                accessibilityLabel={'Hide watched: ' + (showWallOptions.hideWatched ? 'On' : 'Off')}
                accessibilityState={{ selected: showWallOptions.hideWatched, disabled: busy }}
                disabled={busy} focusable={!busy}
                hasTVPreferredFocus={!touch && l.selectedRow === 'wall-controls' && l.selectedId === 'hide-watched'}
                onPress={showWallOptions.toggleHideWatched}
                style={({ focused }) => [s.wallPillBtn, showWallOptions.hideWatched && s.selected, focused && s.focus, busy && s.disabled]}>
                {({ focused }) => <Text style={[s.wallSortText, focused && s.ink]}>
                  {'Hide watched: ' + (showWallOptions.hideWatched ? 'On' : 'Off')}
                </Text>}
              </Pressable>
            </View> : undefined} />}
        </View>}
    {touch && busy && <ActivityIndicator color="white" style={[s.spinner, { top: insets.top + 16 }]} />}
      </>}
    </View>
    {showBottomBar && <View style={[s.bottomBar, {
      paddingBottom: Platform.OS === 'ios' ? (insets.bottom > 0 ? Math.max(4, insets.bottom - 14) : 6) : Math.max(6, insets.bottom),
      paddingLeft: Math.max(6, insets.left), paddingRight: Math.max(6, insets.right)
    }]}>
      {([
        {
          id: 'libraries', label: 'Library', icon: 'video' as IconName,
          active: !surface && !search && !menu && (l.tab === 'home' || libraryTabs.some(t => t.id === l.tab)),
          onPress: () => navigate(lastLibrary.current)
        },
        ...(liveConfigured ? [{
          id: 'live', label: 'Live TV', icon: 'tv' as IconName,
          active: !menu && surface?.id === 'live',
          onPress: () => { finishSearch(); live() }
        }] : []),
        ...(saved ? [{
          id: 'saved', label: 'Saved', icon: 'heart' as IconName,
          active: !surface && !menu && l.tab === 'saved', onPress: () => navigate('saved')
        }] : []),
        ...(linked ? [{
          id: 'discover', label: 'Discover', icon: 'star' as IconName,
          active: !menu && surface?.id === 'discover', onPress: () => { finishSearch(); discover() }
        }] : []),
        {
          id: 'search', label: 'Search', icon: 'search' as IconName,
          active: !surface && !menu && search,
          onPress: () => {
            if (surface?.close() === false) return
            if (!search) navigate('search')
            if (!l.query) setEditing(true)
          }
        },
        {
          id: 'settings', label: 'Settings', icon: 'settings' as IconName,
          active: menu,
          badge: (!surface && l.hubRefreshing) || updater.hasUnskippedUpdate,
          onPress: () => {
            finishSearch()
            setMenuMode('settings')
            setStatusPanel(undefined)
            setStatusParent(undefined)
            setSettingsDraft(undefined)
            setSettingsParent(undefined)
            setSettingsReturn(undefined)
            setMenu(true)
          }
        }
      ] as Array<{ id: string; label: string; icon: IconName; active: boolean; badge?: boolean; onPress: () => void }>).map(entry => (
        <Pressable key={entry.id} ref={entry.id === 'settings' ? node => { accountButton.current = node } : undefined}
          accessibilityRole="tab" accessibilityLabel={entry.label}
          accessibilityState={{ selected: entry.active }} disabled={busy} onPress={entry.onPress}
          style={s.bottomTab}>
          <View style={s.bottomTabIconWrap}>
            <SiarrIcon name={entry.icon} size={18} color={entry.active ? '#f8f8fa' : '#ffffff72'} />
            {entry.badge && <View style={s.bottomTabDot} />}
          </View>
          <Text numberOfLines={1} style={[s.bottomTabLabel, entry.active && s.bottomTabLabelActive]}>{entry.label}</Text>
        </Pressable>
      ))}
    </View>}
    {phone && libraryPickerOpen && <Modal transparent animationType="fade" onRequestClose={() => setLibraryPickerOpen(false)}>
      <View style={[s.phoneSheetShade, { paddingTop: insets.top + 16, paddingBottom: Math.max(24, insets.bottom + 16) }]}>
        <Pressable style={StyleSheet.absoluteFill} accessible={false} onPress={() => setLibraryPickerOpen(false)} />
        <View style={[s.accountPanel, s.accountContent, { width: Math.min(360, width - 32), maxHeight: '78%' }]}>
          <Text accessibilityRole="header" style={s.accountName}>Library</Text>
          <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ gap: 6 }} keyboardShouldPersistTaps="handled">
            {phoneLibraryChoices.map(choice => {
              const active = l.tab === choice.id
              return <Action key={choice.id} label={(active ? '✓ ' : '') + choice.label}
                accessibilityLabel={choice.label} selected={active} disabled={busy}
                onPress={() => { setLibraryPickerOpen(false); navigate(choice.id) }} />
            })}
          </ScrollView>
          <Action label="Cancel" onPress={() => setLibraryPickerOpen(false)} />
        </View>
      </View>
    </Modal>}
    {phone && categoryPickerOpen && showHub && <Modal transparent animationType="fade" onRequestClose={() => setCategoryPickerOpen(false)}>
      <View style={[s.phoneCategoryModal, { paddingTop: insets.top + 24, paddingBottom: Math.max(28, insets.bottom + 20) }]}>
        <Pressable style={StyleSheet.absoluteFill} accessible={false} onPress={() => setCategoryPickerOpen(false)} />
        <Text accessibilityRole="header" style={s.phoneCategoryModalTitle}>Categories</Text>
        <ScrollView style={s.phoneCategoryScroll} contentContainerStyle={s.phoneCategoryList} showsVerticalScrollIndicator={false}>
          {l.hubOptions.map(option => {
            const active = l.hubSelection === option.id
            const label = option.id === 'hub' ? 'Featured'
              : option.id === 'all' ? 'All ' + activeHeaderTitle
              : option.label
            return <Pressable key={option.id} accessibilityRole="button"
              accessibilityLabel={label} accessibilityState={{ selected: active, disabled: busy }}
              disabled={busy} onPress={() => { setCategoryPickerOpen(false); l.selectHub(option.id) }}
              style={({ pressed }) => [s.phoneCategoryItem, pressed && { opacity: .65 }]}>
              <Text style={[s.phoneCategoryItemText, active && s.phoneCategoryItemActive]}>
                {active ? '✓  ' + label : label}
              </Text>
            </Pressable>
          })}
        </ScrollView>
        <Pressable accessibilityRole="button" accessibilityLabel="Close categories"
          onPress={() => setCategoryPickerOpen(false)}
          style={({ pressed }) => [s.phoneCategoryClose, pressed && { opacity: .75 }]}>
          <Text style={s.phoneCategoryCloseText}>✕</Text>
        </Pressable>
      </View>
    </Modal>}
    {l.quick && (touch ? <Modal transparent onRequestClose={l.quick.close}>
      <QuickMenu key={l.quick.warning || l.quick.hint} quick={l.quick} library={l} />
    </Modal> : <TVFocusGuideView trapFocusUp trapFocusDown trapFocusLeft trapFocusRight style={StyleSheet.absoluteFillObject}>
      <QuickMenu key={l.quick.item.name + (l.quick.compact ? ':compact' : '') + (l.quick.warning || l.quick.hint)} quick={l.quick} library={l} />
    </TVFocusGuideView>)}
    {!!wallDraft && <Modal transparent onRequestClose={backWallSettings} onDismiss={() => {
      if (!touch && restoreWallFocus.current) wallButton?.requestTVFocus()
    }}>
      {l.wallOptions ? <WallSettings options={l.wallOptions} draft={wallDraft} setDraft={setWallDraft} backRef={wallBack}
        onCancel={closeWallSettings} onApply={() => {
          if (l.wallOptions) { l.wallOptions.apply(wallDraft); closeWallSettings() }
        }} /> : <View style={s.modalShade}><Action label="Cancel" preferred onPress={closeWallSettings} /></View>}
    </Modal>}
    <Modal transparent visible={menu} onRequestClose={() => statusPanel ? closeStatus() : settingsDraft ? editingHdr ? setEditingHdr(false) : closeSettings() : setMenu(false)}>
      <View style={[s.modalShade, touch && {
        alignItems: phone ? 'center' : 'flex-end',
        paddingTop: Math.max(22, insets.top + 12), paddingBottom: Math.max(22, insets.bottom + 12),
        paddingHorizontal: Math.max(14, insets.left + 12)
      }]}>
        {touch && <Pressable style={StyleSheet.absoluteFill} accessible={false}
          onPress={() => statusPanel ? closeStatus() : settingsDraft ? editingHdr ? setEditingHdr(false) : closeSettings() : setMenu(false)} />}
        {noticeId ? <NoticeReader id={noticeId} close={closeStatus} />
          : !statusPanel && settingsDraft && settingsSection === 'subtitles' ? <SubtitleEditor
          value={editingHdr ? settingsDraft.hdrSubtitles : settingsDraft.subtitles}
          editingHdr={editingHdr} editHdr={setEditingHdr} separate={settingsDraft.separateHdrSubtitles}
          overrideHdr={hdrFormats.some(format => settingsDraft.hdrOverrides[format] === 'enable')}
          toggleSeparate={() => setSettingsDraft(value => value && ({ ...value, separateHdrSubtitles: !value.separateHdrSubtitles }))}
          saving={settingsSaving} error={settingsError} action={Action}
          onChange={style => setSettingsDraft(value => value && ({ ...value, [editingHdr ? 'hdrSubtitles' : 'subtitles']: style }))}
          onSave={saveSettings} onReset={resetSettings} onCancel={closeSettings} />
          : <ScrollView ref={accountScroll} key={menuMode + ':' + (statusPanel ?? (settingsDraft ? settingsSection : 'root'))}
          style={[s.accountPanel, touch && { width: Math.min(420, width - Math.max(28, insets.left + insets.right + 24)) },
            !touch && !!settingsDraft && settingsSection === 'languages' && { width: 364 }]}
          contentContainerStyle={[s.accountContent, (settingsDraft || statusPanel) && s.settingsContent]} keyboardShouldPersistTaps="handled">
          {statusPanel === 'diagnostics' && diagnostics ? <DiagnosticSettings info={diagnostics} server={server} forceHls={forceHls} toggleHls={toggleHls} close={closeStatus} />
          : statusPanel === 'liveTv' && iptv ? <LiveTvSettings tv={iptv} close={closeStatus} backRef={liveTvBack} />
          : statusPanel === 'aboutMenu' ? <>
            <Text style={s.accountName} accessibilityRole="header">About</Text>
            <Action label={updater.hasUnskippedUpdate ? 'About Siarr · Update available' : 'About Siarr'}
              {...accountFocus('about')} preferred={!settingsReturn || settingsReturn === 'about'} disabled={busy}
              onPress={() => { setSettingsReturn(undefined); setLayoutFieldFocus(undefined); setStatusParent('aboutMenu'); setStatusPanel('about') }} />
            <Action label="Seerr connection" {...accountFocus('connection')} disabled={busy}
              onPress={() => { setSettingsReturn(undefined); setLayoutFieldFocus(undefined); setStatusParent('aboutMenu'); setStatusPanel('connection') }} />
            {diagnostics && <Action label="App diagnostics" {...accountFocus('diagnostics')} disabled={busy}
              onPress={() => { setSettingsReturn(undefined); setStatusParent('aboutMenu'); setStatusPanel('diagnostics') }} />}
            <Action label="‹ Settings" onPress={closeStatus} />
          </> : statusPanel === 'about' ? (() => {
            const meta = getInstalledAppMeta()
            const downloading = updater.phase === 'downloading'
            const checking = updater.phase === 'checking'
            const installing = updater.phase === 'installing'
            const rel = updater.release
            const hasNew = !!rel && (updater.phase === 'available' || downloading || updater.phase === 'permission-required' || installing)
            return <>
              <Text style={s.accountName} accessibilityRole="header">About Siarr</Text>
              <Text style={s.copy}>Version {meta.versionName} · Build {meta.versionCode}</Text>
              <Text style={s.hint}>{meta.applicationId}</Text>
              {Platform.OS === 'android' && <>
                <Text style={s.copy}>{mpvAvailable ? 'Media3 and MPV' : 'Media3 playback'}</Text>
                {mpvAvailable && <Text style={s.hint}>Includes MPV runtime with FFmpeg software decoding fallback.</Text>}
              </>}

              <Text style={s.settingLabel}>Software updates</Text>
              <Text style={s.settingHint}>
                {checking ? 'Checking GitHub Releases…'
                  : downloading ? `Downloading Siarr ${rel?.version ?? ''}${updater.progressPct >= 0 ? ` · ${updater.progressPct}%` : '…'}`
                  : updater.phase === 'permission-required' ? 'Grant "Install unknown apps" permission to finish installing the downloaded update.'
                  : hasNew ? `Update available · Siarr ${rel.version}`
                  : updater.phase === 'up-to-date' ? 'Siarr is up to date.'
                  : updater.phase === 'no-releases' ? 'No public GitHub Releases published yet.'
                  : 'Checks github.com/GOvEy1nw/siarr for new releases.'}
              </Text>
              {!!updater.error && <Text accessibilityLiveRegion="polite" style={s.copy}>{updater.error}</Text>}

              {hasNew && rel && <>
                {rel.notes.length > 0 && <View style={s.mediaInfoCard}>
                  <Text style={s.settingLabel}>{rel.name}</Text>
                  {rel.notes.map((line, i) => <Text key={i} style={s.settingHint}>{line}</Text>)}
                </View>}
                {updater.phase === 'permission-required' && Platform.OS === 'android' && (
                  <Action primary preferred label="Install downloaded update" disabled={installing}
                    onPress={updater.installPendingAndroid} />
                )}
                {updater.canSelfInstallAndroid && updater.phase !== 'permission-required' && (
                  <Action primary preferred
                    label={downloading
                      ? `Downloading…${updater.progressPct >= 0 ? ' ' + updater.progressPct + '%' : ''}`
                      : `Download & install v${rel.version}`}
                    disabled={downloading || installing}
                    onPress={updater.installAndroidUpdate} />
                )}
                {Platform.OS === 'ios' && updater.hasIosIpa && <>
                  <Action primary preferred label={`Update v${rel.version} in SideStore`}
                    onPress={() => updater.openIosStoreInstall('sidestore')} />
                  <Action label={`Update v${rel.version} in AltStore`}
                    onPress={() => updater.openIosStoreInstall('altstore')} />
                </>}
                {(!updater.canSelfInstallAndroid || Platform.OS === 'ios') && (
                  <Action label="View release on GitHub" onPress={updater.openReleasePage} />
                )}
                {updater.skippedVersion !== rel.version && (
                  <Action label="Skip this version" disabled={downloading || installing} onPress={updater.skipCurrentRelease} />
                )}
              </>}

              <Action label={checking ? 'Checking…' : 'Check for updates'}
                preferred={!hasNew && !lastNotice}
                disabled={checking || downloading || installing}
                onPress={updater.checkNow} />

              <Text style={s.settingLabel}>Managed layout</Text>
              {l.layoutStatus.fields.map((field, index) => <View key={field.label + ':' + index}
                accessible accessibilityRole="text" accessibilityLabel={field.label + ': ' + field.value} focusable={!touch}
                onLayout={event => layoutOffsets.current.set(index, event.nativeEvent.layout.y)}
                onFocus={() => {
                  setLayoutFieldFocus(index)
                  accountScroll.current?.scrollTo({ y: Math.max(0, (layoutOffsets.current.get(index) ?? 0) - 12), animated: false })
                }} onBlur={() => setLayoutFieldFocus(undefined)}
                style={[s.layoutField, layoutFieldFocus === index && s.focus]}>
                <Text style={[s.hint, layoutFieldFocus === index && s.ink]}>{field.label}</Text>
                <Text style={[s.copy, s.layoutValue, layoutFieldFocus === index && s.ink]}>{field.value}</Text>
              </View>)}
              {!!l.layoutStatus.message && <Text accessibilityLiveRegion="polite" style={s.settingHint}>{l.layoutStatus.message}</Text>}
              <Action label={l.layoutStatus.refreshing ? 'Refreshing…' : 'Refresh layout'}
                disabled={l.layoutStatus.refreshing}
                onPress={() => l.refresh()} />

              {Platform.OS === 'android' && NativeModules.SiarrCodecs?.componentNotice && <>
                <Text style={s.settingLabel}>Component notices and licences</Text>
                {(Object.keys(notices) as Notice[]).map(id =>
                  <Action key={id} label={notices[id]} preferred={lastNotice === id}
                    onPress={() => { setLastNotice(id); setNoticeId(id) }} />)}
              </>}
              <Action label="‹ About" onPress={closeStatus} />
            </>
          })() : statusPanel === 'approve' ? approval && <ApproveDevice approval={approval} user={user} server={server} close={closeStatus} />
            : statusPanel === 'access' ? <>
            <Text style={s.accountName} accessibilityRole="header">Profile access</Text>
            <Text style={s.hint}>{user} · On this device</Text>
            {(['automatic', 'saved', 'pin', 'login'] as const).map(mode => {
              const label = { automatic: 'Sign in automatically', saved: 'Choose at startup',
                pin: access === 'pin' ? 'Change PIN' : 'Set a PIN', login: 'Require sign-in' }[mode]
              return <Action key={mode} label={(mode === access ? '✓ ' : '') + label} accessibilityLabel={label}
                selected={mode === access} preferred={mode === access} disabled={busy || !access}
                onPress={() => { if (mode !== access || mode === 'pin') changeAccess(mode) }} />
            })}
            <Text style={s.settingHint}>4-step PIN; 3 wrong attempts require sign-in.</Text>
            {!!message && <Text accessibilityLiveRegion="polite" style={s.settingHint}>{message}</Text>}
            <Action label="‹ Profile" disabled={busy} onPress={closeStatus} />
          </> : statusPanel ? <>
            <Text style={s.accountName} accessibilityRole="header">{statusView.title}</Text>
            <Action label={statusView.refreshing ? statusView.pendingLabel : statusView.actionLabel} preferred
              disabled={statusView.refreshing} buttonRef={setLayoutRefreshButton}
              onFocus={() => { restoreLayoutRefresh.current = false }}
              onPress={() => { restoreLayoutRefresh.current = true; statusView.check() }} />
            {statusView.fields.map((field, index) => <View key={field.label + ':' + index}
              accessible accessibilityRole="text" accessibilityLabel={field.label + ': ' + field.value} focusable={!touch}
              onLayout={event => layoutOffsets.current.set(index, event.nativeEvent.layout.y)}
              onFocus={() => {
                setLayoutFieldFocus(index)
                accountScroll.current?.scrollTo({ y: Math.max(0, (layoutOffsets.current.get(index) ?? 0) - 12), animated: false })
              }} onBlur={() => setLayoutFieldFocus(undefined)}
              style={[s.layoutField, layoutFieldFocus === index && s.focus]}>
              <Text style={[s.hint, layoutFieldFocus === index && s.ink]}>{field.label}</Text>
              <Text style={[s.copy, s.layoutValue, layoutFieldFocus === index && s.ink]}>{field.value}</Text>
            </View>)}
            {!!statusView.message && <Text accessibilityLiveRegion="polite" style={s.hint}>{statusView.message}</Text>}
            {statusPanel === 'connection' && linked && <Action label="Open Discover" disabled={busy}
              onPress={() => { setStatusParent(undefined); setStatusPanel(undefined); setMenu(false); discover() }} />}
            <Action label={statusParent ? '‹ About' : '‹ Settings'} onPress={closeStatus} />
          </> : settingsDraft ? <>
            <Text style={s.accountName} accessibilityRole="header">{settingsTitles[settingsSection]}</Text>
            {settingsSection === 'appearance' ? <>
              <RowSizePicker rows={l.rows} size={settingsDraft.posterSize} initial={l.playerSettings.posterSize}
                reveal={() => accountScroll.current?.scrollTo({ y: 0, animated: false })}
                disabled={settingsSaving} choose={posterSize => setSettingsDraft(value => value && ({ ...value, posterSize }))} />
              <ExtraSettings section={settingsSection} value={settingsDraft} initial={l.playerSettings} saving={settingsSaving}
                artwork={artwork} update={next => setSettingsDraft(value => value && ({ ...value, ...next }))} />
              <LibraryPreferences views={l.serverLibraries} draft={settingsDraft} saving={settingsSaving}
                update={next => setSettingsDraft(value => value && ({ ...value, ...next }))} />
              {!!NativeModules.SiarrArtwork && <CollapsibleSection label="Image cache" disabled={settingsSaving}>
                <ExtraSettings section="cache" value={settingsDraft} initial={l.playerSettings} saving={settingsSaving}
                  artwork={artwork} update={next => setSettingsDraft(value => value && ({ ...value, ...next }))} />
              </CollapsibleSection>}
            </> : settingsSection === 'cache' || settingsSection === 'languages' || settingsSection === 'audio' ?
              <ExtraSettings trackLanguages={l.trackLanguages} section={settingsSection} value={settingsDraft} initial={l.playerSettings} saving={settingsSaving}
                artwork={artwork}
                openSubtitles={settingsSection === 'languages' ? () => openSettings('subtitles', 'languages') : undefined}
                openAudio={settingsSection === 'languages' ? () => openSettings('audio', 'languages') : undefined}
                update={next => setSettingsDraft(value => value && ({ ...value, ...next }))} />
            : settingsSection === 'nextUp' ? <>
              <Text style={s.settingHint}>{nextUpHelp}</Text>
              <Action multiline preferred label={(settingsDraft.rewatchNextUp ? '✓ ' : '') + 'Enable rewatching in Next Up'}
                accessibilityLabel="Enable rewatching in Next Up" selected={settingsDraft.rewatchNextUp} disabled={settingsSaving}
                onPress={() => setSettingsDraft(value => value && ({ ...value, rewatchNextUp: !value.rewatchNextUp }))} />
              <Action label={'Next Up history · ' + (settingsDraft.nextUpDays === -1 ? 'No limit' : settingsDraft.nextUpDays + ' days') + ' ▸'}
                disabled={settingsSaving} onPress={() => setSettingsDraft(value => value && ({ ...value,
                  nextUpDays: cycleHistory(value.nextUpDays)
                }))} />
            </> : settingsSection === 'oneClick' ? <>
              <Text style={s.settingHint}>Hold a card or press Info for Details.</Text>
              {oneClickModes.map(mode => <Action key={mode} multiline
                label={(settingsDraft.oneClick === mode ? '✓ ' : '') + oneClickLabels[mode]} accessibilityLabel={oneClickLabels[mode]}
                selected={settingsDraft.oneClick === mode} preferred={settingsDraft.oneClick === mode} disabled={settingsSaving}
                onPress={() => setSettingsDraft(value => value && ({ ...value, oneClick: mode }))} />)}
            </> : settingsSection === 'binge' ? <>
              <Text style={s.settingHint}>Off disables · Ask prompts 15s · Auto skips after 5s.</Text>
              {(['Intro', 'Recap', 'Outro', 'Commercial', 'Preview'] satisfies SegmentType[]).map((type, index) => {
                const mode = segmentMode(type, settingsDraft.autoSkip, settingsDraft.skipOff)
                return <SettingDropdown<SegmentMode> key={type} label={segmentLabels[type]} value={mode}
                  preferred={index === 0} disabled={settingsSaving}
                  options={segmentModes.map(option => ({ value: option, label: segmentModeLabels[option] }))}
                  onChange={next => setSettingsDraft(value => value && ({ ...value, ...setSegmentMode(value, type, next) }))} />
              })}
              {(androidTV || touch) ? <SettingSlider label="Stop autoplay after inactivity" value={settingsDraft.inactivityHours}
                min={0} max={3} text={settingsDraft.inactivityHours ? settingsDraft.inactivityHours + 'h' : 'Off'}
                disabled={settingsSaving} onChange={inactivityHours => setSettingsDraft(value => value && ({ ...value, inactivityHours }))} /> : <>
              <Text style={s.copy}>Stop autoplay after inactivity</Text>
              <View style={s.settingsRow}>
                {([0, 1, 2, 3] as const).map(hours => <Action key={hours}
                  label={(settingsDraft.inactivityHours === hours ? '✓ ' : '') + (hours ? hours + 'h' : 'Off')}
                  accessibilityLabel={'Stop autoplay after inactivity: ' + (hours ? hours + (hours === 1 ? ' hour' : ' hours') : 'Off')}
                  selected={settingsDraft.inactivityHours === hours} disabled={settingsSaving}
                  onPress={() => setSettingsDraft(value => value && ({ ...value, inactivityHours: hours }))} />)}
              </View>
              </>}
              <SettingDropdown label="One Click Play" value={settingsDraft.oneClick} disabled={settingsSaving}
                options={oneClickModes.map(mode => ({ value: mode, label: oneClickLabels[mode] }))}
                hint="Hold a card or press Info for Details."
                onChange={oneClick => setSettingsDraft(value => value && ({ ...value, oneClick }))} />
              <Action multiline label={(settingsDraft.rewatchNextUp ? '✓ ' : '') + 'Enable rewatching in Next Up'}
                accessibilityLabel="Enable rewatching in Next Up" selected={settingsDraft.rewatchNextUp} disabled={settingsSaving}
                onPress={() => setSettingsDraft(value => value && ({ ...value, rewatchNextUp: !value.rewatchNextUp }))} />
              <Action label={'Next Up history · ' + (settingsDraft.nextUpDays === -1 ? 'No limit' : settingsDraft.nextUpDays + ' days') + ' ▸'}
                disabled={settingsSaving} onPress={() => setSettingsDraft(value => value && ({ ...value,
                  nextUpDays: cycleHistory(value.nextUpDays)
                }))} />
              <Text style={s.settingHint}>{nextUpHelp}</Text>
            </> : <>
            {supportsExternal && <PlayerChoice selected={settingsDraft.externalPlayer} preferMpv={settingsDraft.preferMpv} saving={settingsSaving}
              update={(externalPlayer, preferMpv = false) => setSettingsDraft(value => value && ({ ...value, externalPlayer, preferMpv }))} />}
            {([
              ['forward', 'Skip forward', 5, 300, 5], ['back', 'Skip back', 5, 300, 5],
              ['resumeBack', 'Rewind on unpause', 0, 10, 1]
            ] as const).map(([key, label, min, max, step], index) => (androidTV || touch) ?
              <SettingSlider key={key} label={label} value={settingsDraft[key]} min={min} max={max} step={step}
                preferred={!supportsExternal && index === 0} disabled={settingsSaving}
                text={key === 'resumeBack' && !settingsDraft[key] ? 'Off' : settingsDraft[key] + 's'}
                onChange={n => setSettingsDraft(value => value && ({ ...value, [key]: n }))} />
              : <View key={key} style={{ gap: 6 }}>
              <Text style={s.copy}>{label} · {settingsDraft[key]}s</Text>
              <View style={s.settingsRow}>
                <Action label={'−' + step + 's'} preferred={!supportsExternal && index === 0 && settingsDraft[key] > min} disabled={settingsSaving || settingsDraft[key] <= min}
                  accessibilityLabel={'Decrease ' + label.toLowerCase() + ' by ' + step + (step === 1 ? ' second' : ' seconds')}
                  onPress={() => setSettingsDraft(value => value && ({ ...value, [key]: Math.max(min, value[key] - step) }))} />
                <Action label={'+' + step + 's'} preferred={!supportsExternal && index === 0 && settingsDraft[key] <= min} disabled={settingsSaving || settingsDraft[key] >= max}
                  accessibilityLabel={'Increase ' + label.toLowerCase() + ' by ' + step + (step === 1 ? ' second' : ' seconds')}
                  onPress={() => setSettingsDraft(value => value && ({ ...value, [key]: Math.min(max, value[key] + step) }))} />
              </View>
            </View>)}
            {!touch && <>
              <Action label={(settingsDraft.oneClickPause ? '✓ ' : '') + 'One-click pause'} accessibilityLabel="One-click pause"
                selected={settingsDraft.oneClickPause} disabled={settingsSaving}
                onPress={() => setSettingsDraft(value => value && ({ ...value, oneClickPause: !value.oneClickPause }))} />
              <Text style={s.settingHint}>{settingsDraft.oneClickPause ? 'OK pauses when controls are hidden.' : 'OK opens controls without pausing.'}</Text>
            </>}
            {(androidTV || touch) ? <SettingSlider label="Hide controls after" value={settingsDraft.controllerTimeoutMs}
              min={500} max={15000} step={100} text={(settingsDraft.controllerTimeoutMs / 1000).toFixed(1) + 's'}
              disabled={settingsSaving} onChange={controllerTimeoutMs => setSettingsDraft(value => value && ({ ...value, controllerTimeoutMs }))} /> : <>
            <Text style={s.copy}>Hide controls after · {(settingsDraft.controllerTimeoutMs / 1000).toFixed(1)}s</Text>
            <View style={s.settingsRow}>
              {[-1000, -100, 100, 1000].map(delta => <Action key={delta}
                label={(delta < 0 ? '−' : '+') + Math.abs(delta) / 1000 + 's'}
                accessibilityLabel={(delta < 0 ? 'Decrease' : 'Increase') + ' timeout by ' + Math.abs(delta) / 1000 + 's'}
                disabled={settingsSaving || (delta < 0 ? settingsDraft.controllerTimeoutMs <= 500 : settingsDraft.controllerTimeoutMs >= 15000)}
                onPress={() => setSettingsDraft(value => value && ({ ...value,
                  controllerTimeoutMs: Math.min(15000, Math.max(500, value.controllerTimeoutMs + delta)) }))} />)}
            </View>
            </>}
            {!touch && Platform.OS === 'android' && <Action label={(settingsDraft.showDebugInfo ? '✓ ' : '') + 'Playback diagnostics'}
              accessibilityLabel="Playback diagnostics" selected={settingsDraft.showDebugInfo} disabled={settingsSaving}
              onPress={() => setSettingsDraft(value => value && ({ ...value, showDebugInfo: !value.showDebugInfo }))} />}
            <View style={[s.settingsRow, { alignItems: 'center' }]}>
              <Text style={[s.copy, { flex: 1 }]}>Maximum bitrate · {bitrateLabel(settingsDraft.maxBitrate)}</Text>
              <Action label="‹" accessibilityLabel={'Decrease maximum bitrate, current ' + bitrateLabel(settingsDraft.maxBitrate)}
                disabled={settingsSaving || changeBitrate(settingsDraft.maxBitrate, -1, l.playerDefaults) === settingsDraft.maxBitrate}
                onPress={() => setSettingsDraft(value => value && ({ ...value, maxBitrate: changeBitrate(value.maxBitrate, -1, l.playerDefaults) }))} />
              <Action label="›" accessibilityLabel={'Increase maximum bitrate, current ' + bitrateLabel(settingsDraft.maxBitrate)}
                disabled={settingsSaving || changeBitrate(settingsDraft.maxBitrate, 1, l.playerDefaults) === settingsDraft.maxBitrate}
                onPress={() => setSettingsDraft(value => value && ({ ...value, maxBitrate: changeBitrate(value.maxBitrate, 1, l.playerDefaults) }))} />
            </View>
            <Text style={s.settingHint}>Lower limits may transcode.</Text>
            <SettingSlider label="Playback buffer" value={Math.max(0, bufferSizes.indexOf(settingsDraft.bufferSize))}
              min={0} max={bufferSizes.length - 1} step={1} ticks={bufferSizes.length}
              text={settingsDraft.bufferSize} disabled={settingsSaving}
              onChange={index => setSettingsDraft(value => value && ({ ...value, bufferSize: bufferSizes[index] }))} />
            {Platform.OS === 'android' && <>
              <HdrSettings value={settingsDraft} saving={settingsSaving}
                update={patch => setSettingsDraft(value => value && ({ ...value, ...patch }))} />
              <SettingDropdown label="AV1 decoder" value={settingsDraft.av1Mode}
                options={av1Modes.map(mode => ({ value: mode, label: { system: 'System', fallback: 'Fallback' }[mode] }))}
                hint="Fallback uses dav1d software decoding." disabled={settingsSaving}
                onChange={av1Mode => setSettingsDraft(value => value && ({ ...value, av1Mode }))} />
              {!touch && <>
                <Action label={(settingsDraft.matchRate ? '✓ ' : '') + 'Match frame rate'} selected={settingsDraft.matchRate} disabled={settingsSaving}
                  onPress={() => setSettingsDraft(value => value && ({ ...value, matchRate: !value.matchRate, matchResolution: false }))} />
                <Action label={(settingsDraft.matchResolution ? '✓ ' : '') + 'Match resolution'} selected={settingsDraft.matchResolution} disabled={settingsSaving}
                  onPress={() => setSettingsDraft(value => value && ({ ...value, matchRate: true, matchResolution: !value.matchResolution }))} />
                <Text style={s.settingHint}>Switches TV mode to match video.</Text>
              </>}
            </>}
            {!touch && <SettingDropdown label="D-pad mode" value={settingsDraft.seekMode}
              options={([['minimal', 'Minimal'], ['trickplay', 'Preview'], ['none', 'Skip only']] as const).map(([mode, label]) => ({ value: mode, label }))}
              disabled={settingsSaving} onChange={seekMode => setSettingsDraft(value => value && ({ ...value, seekMode }))} />}
            <SettingDropdown label="Default scale" value={settingsDraft.scale}
              options={videoScales.map(scale => ({ value: scale, label: scaleLabels[scale] }))}
              disabled={settingsSaving} onChange={scale => setSettingsDraft(value => value && ({ ...value, scale }))} />
            </>}
            {!!settingsError && <Text accessibilityLiveRegion="polite" style={s.copy}>{settingsError}</Text>}
            <View style={s.settingsFooter}>
              <Action label={settingsSaving ? 'Saving…' : 'Save'} primary disabled={settingsSaving} onPress={saveSettings} />
              <Action label="Reset defaults" disabled={settingsSaving} onPress={resetSettings} />
              <Action label="Cancel" disabled={settingsSaving} onPress={closeSettings} />
            </View>
          </> : menuMode === 'profile' ? <>
            <View style={s.profileHead}>
              <View style={s.profileHeadAvatar}>
                {portrait ? (
                  <Image source={{ uri: portrait }} resizeMode="cover" style={s.profileHeadImg} />
                ) : (
                  <SiarrIcon name="user" size={20} color="#f8f8fa" />
                )}
              </View>
              <View style={s.profileHeadInfo}>
                <Text numberOfLines={1} style={[s.accountName, { marginBottom: 0 }]} accessibilityRole="header">{user}</Text>
                <Text numberOfLines={1} style={s.settingHint}>{server}</Text>
              </View>
            </View>
            {!!access && <Action label="Profile access" {...accountFocus('access')} preferred={!settingsReturn} disabled={busy}
              onPress={() => { setSettingsReturn(undefined); setStatusParent(undefined); setStatusPanel('access') }} />}
            {!!approval && <Action label="Quick Connect" {...accountFocus('approve')} preferred={!settingsReturn && !access} disabled={busy}
              onPress={() => { setSettingsReturn(undefined); setStatusParent(undefined); setStatusPanel('approve') }} />}
            <Action label="Switch account" preferred={!settingsReturn && !access && !approval} disabled={busy}
              onPress={() => { if (surface?.close() !== false) { setMenu(false); switchAccount() } }} />
            <Action label="Sign out" disabled={busy}
              onPress={() => { if (surface?.close() !== false) { setMenu(false); logout() } }} />
            {phone ? <Action label="‹ Settings" onPress={() => setMenuMode('settings')} />
              : <Action label="Close" onPress={() => setMenu(false)} />}
          </> : <>
            <View style={s.settingsHeadingRow}>
              <Text style={[s.accountName, { marginBottom: 0 }]} accessibilityRole="header">Settings</Text>
              {phone && <ProfileAvatarButton user={user} portrait={portrait} busy={busy} size={34}
                buttonRef={node => { profileButton.current = node }}
                onPress={() => { setMenuMode('profile'); setStatusPanel(undefined); setStatusParent(undefined); setSettingsDraft(undefined); setSettingsParent(undefined); setSettingsReturn(undefined) }} />}
            </View>
            <Action label={l.updating ? 'Refreshing…' : 'Refresh library'} preferred={!settingsReturn} disabled={busy}
              onPress={() => { setMenu(false); l.refresh() }} />
            <Action label="Interface" {...accountFocus('appearance')} disabled={busy} onPress={() => openSettings('appearance')} />
            <Action label={settingsTitles.languages} {...accountFocus('languages')} disabled={busy} onPress={() => openSettings('languages')} />
            <Action label="Player settings" {...accountFocus('player')} disabled={busy} onPress={() => openSettings('player')} />
            <Action label="Binge controls" {...accountFocus('binge')} disabled={busy} onPress={() => openSettings('binge')} />
            {iptv && <Action label={liveConfigured ? 'Live TV' : 'Set up Live TV'} {...accountFocus('liveTv')} disabled={busy}
              onPress={() => { setSettingsReturn(undefined); setStatusParent(undefined); setStatusPanel('liveTv') }} />}
            <Action label={updater.hasUnskippedUpdate ? 'About · Update available' : 'About'} {...accountFocus('aboutMenu')} disabled={busy}
              onPress={() => { setSettingsReturn(undefined); setStatusParent(undefined); setStatusPanel('aboutMenu') }} />
            <Action label="Close" onPress={() => setMenu(false)} />
          </>}
        </ScrollView>}
      </View>
    </Modal>
  </View>
  </interfaceSettings.Provider></PosterProfile.Provider></CardInfoContext.Provider>
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#050506' },
  grow: { flex: 1, minWidth: 0, minHeight: 0 },
  header: { flexDirection: 'row', alignItems: 'center', gap: touch ? 8 : 16, zIndex: 2 },
  navigation: { flexGrow: 1, alignItems: 'center', justifyContent: touch ? 'flex-start' : 'center', gap: touch ? 4 : 0, paddingHorizontal: touch ? 0 : 4 },
  hubSelector: { flexShrink: 0, marginBottom: 4, zIndex: 1 },
  hubControls: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 0, zIndex: 1 },
  hubScroll: { height: touch ? 48 : 28, flexGrow: 0 },
  hubOptions: { flexDirection: 'row', alignItems: 'center', gap: touch ? 6 : 2 },
  action: { minHeight: touch ? 44 : 28, borderRadius: 25, paddingHorizontal: 14, backgroundColor: '#ffffff19',
    alignItems: 'center', justifyContent: 'center' },
  iconLabelRow: { flexDirection: 'row', alignItems: 'center', gap: 5, maxWidth: '100%' },
  tab: { backgroundColor: 'transparent', minHeight: touch ? 44 : 26 },
  inactive: { color: touch ? '#ffffff88' : '#ffffff73' },
  actionText: { color: '#f8f8fa', fontSize: touch ? 14 : 12, fontWeight: '700' },
  selected: { backgroundColor: touch ? '#ffffff20' : '#ffffff14' },
  primary: { backgroundColor: '#ffffff3a' },
  focus: { backgroundColor: 'white' },
  ink: { color: '#111' },
  disabled: { opacity: .55 },
  refreshSlot: { width: 16, height: 16, alignItems: 'center', justifyContent: 'center' },
  refreshIcon: { transform: [{ scale: .7 }] },
  headerRightBlock: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 0 },
  clock: { flexDirection: 'row', gap: 8, alignItems: 'center', backgroundColor: '#ffffff11', borderRadius: 22, paddingLeft: touch ? 10 : 10 },
  clockIconOnly: { paddingLeft: 0 },
  time: { fontSize: 12, color: '#f0f0f0', fontVariant: ['tabular-nums'] },
  gearFocus: { borderWidth: 1, borderColor: 'white' },
  gear: { width: touch ? 44 : 26, height: touch ? 44 : 26, backgroundColor: touch ? '#ffffff13' : 'transparent',
    alignItems: 'center', justifyContent: 'center', borderRadius: 22 },
  updateDot: { position: 'absolute', top: touch ? 9 : 4, right: touch ? 9 : 4, width: 6, height: 6, borderRadius: 3, backgroundColor: '#6ee7b7' },
  gearText: { fontSize: touch ? 18 : 16, lineHeight: 22, color: 'white' },
  avatarBtn: { backgroundColor: '#ffffff18', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', borderWidth: 1.5, borderColor: 'transparent', marginLeft: touch ? 4 : 0 },
  avatarBtnActive: { backgroundColor: '#ffffff30', borderColor: '#ffffff66' },
  avatarPhotoFocus: { borderColor: '#ffffff', borderWidth: 2 },
  profileHead: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 6 },
  profileHeadAvatar: { width: 42, height: 42, borderRadius: 21, backgroundColor: '#ffffff1a', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  profileHeadImg: { width: 42, height: 42, borderRadius: 21 },
  profileHeadInfo: { flex: 1, minWidth: 0, gap: 2 },
  searchPill: { width: 150, height: touch ? 44 : 26, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12,
    gap: 10, borderRadius: 20, backgroundColor: '#ffffff18' },
  searchIconBtn: { width: touch ? 44 : ( PixelRatio.get() < 1.5 ? 32 : 26 ), height: touch ? 44 : 26, minWidth: touch ? 44 : 26,
    borderRadius: 20, backgroundColor: '#ffffff18', alignItems: 'center', justifyContent: 'center' },
  tvSearchFieldBtn: { flex: 1, height: 34, borderRadius: 18, paddingHorizontal: 14, backgroundColor: '#ffffff16',
    flexDirection: 'row', alignItems: 'center', gap: 9 },
  tvSearchFieldText: { flex: 1, fontSize: 13, color: '#f8f8fa', fontWeight: '500' },
  tvSearchPageInput: { flex: 1, height: 34, borderRadius: 18, paddingHorizontal: 14, backgroundColor: '#ffffff20',
    color: 'white', fontSize: 13, paddingVertical: 0, borderWidth: 1, borderColor: 'white' },
  lens: { width: 11, height: 11, borderColor: '#ffffffbb', borderWidth: 1.5, borderRadius: 8, marginBottom: 2 },
  handle: { position: 'absolute', right: -5, bottom: -3, width: 6, height: 1.6, backgroundColor: '#ffffffbb', transform: [{ rotate: '45deg' }] },
  searchText: { flex: 1, fontSize: 12, color: '#ccc' },
  savedInput: { color: 'white', fontSize: 12, paddingVertical: 0, borderWidth: 1, borderColor: 'white' },
  home: { flex: 1, paddingLeft: 28 },
  rowPicker: { height: 32, marginLeft: -detailInset },
  pickerContent: { paddingLeft: detailInset - 10, paddingRight: detailInset, alignItems: 'center' },
  rowTab: { paddingHorizontal: 10, height: 24, borderRadius: 25, alignItems: 'center', justifyContent: 'center' },
  underline: { position: 'absolute', bottom: 1, height: 2, width: '100%', backgroundColor: '#f5f5f6' },
  shortLine: { width: 24 },
  pinnedTitle: { fontSize: 14, lineHeight: 20, fontWeight: '700', letterSpacing: -.2, color: '#f5f5f6', marginBottom: 12 },
  detailTone: { opacity: .6 },
  rowTitle: { fontSize: touch ? 19 : 14, lineHeight: touch ? 24 : 20, fontWeight: '700', letterSpacing: -.2, color: '#f5f5f6', marginBottom: 9 },
  strip: { flexDirection: 'row', gap },
  historyBleed: { position: 'absolute', top: 0, overflow: 'hidden', zIndex: 0 },
  window: { flex: 1, overflow: 'hidden' },
  rail: { marginBottom: touch ? 24 : 16 },
  wallHeader: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, minHeight: 118, paddingTop: 6, paddingBottom: 10 },
  wallSpotlight: { flex: 1, maxWidth: 480, marginRight: 'auto', gap: 5 },
  wallTitleSlot: { height: 32, justifyContent: 'center' },
  wallHeading: { fontSize: 12, lineHeight: 15, fontWeight: '700', color: '#ffffff88', textTransform: 'uppercase', letterSpacing: .5 },
  wallSideControls: { alignSelf: 'flex-end', alignItems: 'flex-end', justifyContent: 'flex-end', gap: 6, flexShrink: 0 },
  wallControlGroup: { alignItems: 'flex-end', gap: 6 },
  wallControlRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  wallLogo: { width: 160, height: 32 },
  wallSortBar: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#ffffff19', borderRadius: 20,
    padding: 3, gap: 2, borderColor: '#ffffff19', borderWidth: 1 },
  wallSortChoice: { height: 24, paddingHorizontal: 10, justifyContent: 'center', borderRadius: 14 },
  wallPillBtn: { height: 32, paddingHorizontal: 12, justifyContent: 'center', borderRadius: 20,
    backgroundColor: '#ffffff19', borderColor: '#ffffff19', borderWidth: 1 },
  wallSortText: { color: 'white', fontSize: 11, lineHeight: 14, fontWeight: '700' },
  wallBody: { flex: 1, flexDirection: 'row', gap: 12 },
  alphabetRail: { width: 34, justifyContent: 'center', alignItems: 'center' },
  alphabetList: { alignItems: 'center', gap: 1 },
  letter: { alignItems: 'center', justifyContent: 'center' },
  letterText: { color: '#f8f8fa', fontWeight: '700', textAlign: 'center' },
  grid: { gap },
  cover: { flex: 1, overflow: 'hidden', borderRadius: radius, backgroundColor: '#252529', justifyContent: 'center' },
  noArt: { color: '#efefef', textAlign: 'center', fontSize: 14, padding: 8, fontWeight: '700' },
  edge: { ...StyleSheet.absoluteFillObject, borderRadius: radius, borderColor: '#ffffff20', borderWidth: outline / 2 },
  edgeFocused: { borderColor: 'white', borderWidth: outline },
  thumbnailShade: { ...StyleSheet.absoluteFillObject, justifyContent: 'flex-end', padding: 13, paddingBottom: 15,
    experimental_backgroundImage: 'linear-gradient(180deg, transparent 54%, rgba(0,0,0,0.85) 100%)' },
  thumbnailShadeProgress: { paddingBottom: 16 },
  thumbTitleRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 10 },
  thumbTitle: { color: 'white', fontSize: 15, fontWeight: '700', textShadowRadius: 5, textShadowColor: '#000', textShadowOffset: { width: 1, height: 1 } },
  thumbTitleFlex: { flex: 1, minWidth: 0 },
  thumbTime: { color: 'rgba(255,255,255,0.86)', fontSize: touch ? 12 : 11, fontWeight: '600', flexShrink: 0,
    fontVariant: ['tabular-nums'], textShadowRadius: 4, textShadowColor: '#000', textShadowOffset: { width: 1, height: 1 } },
  savedBadge: { position: 'absolute', top: 6, left: 6, width: 18, height: 18, alignItems: 'center', justifyContent: 'center' },
  versionBadge: { position: 'absolute', top: 6, left: 6, minWidth: 17, height: 17, paddingHorizontal: 4, borderRadius: 9,
    backgroundColor: '#000000aa', color: '#f2f2f2', fontSize: 10, lineHeight: 16, fontWeight: '700', textAlign: 'center', overflow: 'hidden' },
  playedBadge: { position: 'absolute', top: 6, right: 6, backgroundColor: '#505050', borderWidth: .5, borderColor: '#000',
    width: 17, height: 17, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  availBadge: { position: 'absolute', top: 6, right: 6, width: 18, height: 18, borderRadius: 9,
    alignItems: 'center', justifyContent: 'center', borderWidth: .5, borderColor: '#00000066' },
  availDash: { color: '#fff', fontSize: 13, lineHeight: 16, fontWeight: '800', textAlign: 'center' },
  tvSearchBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 8, zIndex: 2 },
  ratingPill: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  pillRow: { backgroundColor: '#ffffff10', borderRadius: 2.5, paddingHorizontal: 5, paddingVertical: 2 },
  pillText: { fontSize: 11, lineHeight: 14, color: 'white' },
  progress: { position: 'absolute', bottom: 6, left: 12, right: 12, height: 3, borderRadius: 3, backgroundColor: '#ffffff4d' },
  progressFill: { height: 3, borderRadius: 3, backgroundColor: 'white' },
  summary: { minHeight: 72, paddingTop: 11, gap: 7, maxWidth: 540 },
  spotlightCopy: { fontSize: 11, lineHeight: 14, color: '#f3f3f3' },
  tvSpotlightCopyBox: { height: 3 * 14 },
  touchSpotlightCopyBox: { height: 3 * 21 },
  spotlightSummary: { paddingTop: 12, gap: 6, minHeight: 73 },
  hubSummary: { paddingTop: 12, gap: 8, height: hubSummaryHeight, maxWidth: 574.5 },
  hubFacts: { minHeight: 18, justifyContent: 'center' },
  hubMetadataRow: { minHeight: 18 },
  hubCopy: { maxWidth: 409.5, height: 3 * 14 },
  hubGenre: { color: '#ffffff66', fontWeight: '700', fontSize: 11, lineHeight: 14, flexShrink: 1 },
  compactMetadata: { gap: 5 },
  pill: { fontSize: 11, lineHeight: 14, color: 'white', backgroundColor: '#ffffff10', borderRadius: 2.5,
    paddingHorizontal: 5, paddingVertical: 2, overflow: 'hidden' },
  moreCard: { alignItems: 'center', backgroundColor: '#ffffff12' },
  moreArrow: { fontSize: 28, fontWeight: '600', color: 'white' },
  metadata: { flexDirection: 'row', gap: 9, alignItems: 'center', flexWrap: touch ? 'wrap' : 'nowrap' },
  wrap: { flexWrap: 'wrap' },
  meta: { fontSize: touch ? 13 : 11.5, color: '#efeff1', fontWeight: '600' },
  genre: { fontSize: touch ? 13 : 11.5, color: '#ffffff9a' },
  certificate: { fontSize: 10, color: 'white', borderColor: '#ffffff90', borderWidth: 1, borderRadius: 3, paddingHorizontal: 4 },
  overview: { fontSize: touch ? 15 : 12.5, color: '#dfdfe3', lineHeight: touch ? 21 : 16, maxWidth: touch ? 540 : 423 },
  fullOverview: { maxWidth: 540 },
  synopsisToggle: { color: '#ffffff99', fontSize: 12.5, fontWeight: '600', marginTop: 3 },
  episode: { fontWeight: '700', color: 'white' },
  tvBackdrop: { position: 'absolute', right: 0, top: 0, width: '70%', height: '70%' },
  backdropShade: { ...StyleSheet.absoluteFillObject, experimental_backgroundImage:
    'linear-gradient(90deg, rgba(0,0,0,1) 44%, rgba(0,0,0,0.27) 64%, rgba(0,0,0,0.08) 95%)' },
  bottomShade: { ...StyleSheet.absoluteFillObject, experimental_backgroundImage:
    'linear-gradient(180deg, rgba(0,0,0,0.75) 0%, rgba(0,0,0,0.14) 24%, rgba(0,0,0,0.1) 32%, rgba(0,0,0,1) 72%)' },
  touchArt: { position: 'absolute', top: 0, left: 0, right: 0 },
  touchShade: { ...StyleSheet.absoluteFillObject, experimental_backgroundImage:
    'linear-gradient(180deg, rgba(5,5,6,0) 12%, rgba(5,5,6,0.68) 54%, rgba(5,5,6,1) 100%)' },
  touchHeroWrap: { position: 'relative', backgroundColor: 'transparent', overflow: 'hidden' },
  touchHeroFade: { ...StyleSheet.absoluteFillObject, experimental_backgroundImage:
    'linear-gradient(180deg, rgba(5,5,6,0) 0%, rgba(5,5,6,0) 54%, rgba(5,5,6,0.55) 82%, rgba(5,5,6,0.92) 100%)' },
  touchHeroTitleScrim: { ...StyleSheet.absoluteFillObject, experimental_backgroundImage:
    'linear-gradient(180deg, rgba(0,0,0,0) 0%, rgba(0,0,0,0) 64%, rgba(0,0,0,0.34) 88%, rgba(0,0,0,0) 100%)' },
  touchHeroTitleWrap: { position: 'absolute', bottom: 8, gap: 2 },
  touchHeroTitle: { fontSize: 22, lineHeight: 27, color: '#ffffff', fontWeight: '800', letterSpacing: -0.3,
    textShadowColor: 'rgba(0,0,0,0.65)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 6 },
  touchHeroTitleWide: { fontSize: 27, lineHeight: 32 },
  touchBelowHero: { marginTop: -2, marginBottom: 4 },
  detail: { paddingHorizontal: detailInset, paddingBottom: touch ? 40 : 20 },
  personContent: { paddingTop: 12, gap: 14 },
  personHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 16 },
  personPortrait: { width: 112, height: 168, overflow: 'hidden', borderRadius: radius, backgroundColor: '#252529', justifyContent: 'center' },
  personBiography: { height: 180, borderWidth: outline, borderColor: '#ffffff20', borderRadius: radius, padding: 8 },
  personBioFocused: { borderColor: 'white' },
  personBioText: { fontSize: 14, color: '#dfdfe3', lineHeight: 20 },
  headline: { paddingTop: 12 },
  heroActions: { marginTop: 22 },
  tvTitle: { fontSize: 24, lineHeight: 28, fontWeight: '700' },
  heroButton: { minHeight: 33, paddingHorizontal: 10, borderColor: '#ffffff26', borderWidth: 1.5, backgroundColor: '#ffffff19' },
  heroFocus: { borderColor: '#f8f8fa' },
  heroText: { fontSize: 11 },
  sectionTab: { minHeight: touch ? 28 : 24, paddingHorizontal: touch ? 10 : 8, backgroundColor: 'transparent' },
  sectionText: { fontSize: touch ? 14 : 12 },
  title: { fontSize: 27, lineHeight: 32, color: 'white', fontWeight: '800', letterSpacing: -.4, maxWidth: 600 },
  compactTitle: { fontSize: 22 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 },
  tabs: { flexDirection: 'row', gap: touch ? 6 : 0, marginLeft: touch ? 0 : -8, marginTop: touch ? 26 : 18, marginBottom: 12 },
  tvLowerRows: { marginTop: 22 },
  episodeTabs: { marginTop: touch ? 18 : 10, marginBottom: 6, alignItems: 'center' },
  seasonStrip: { flexShrink: 1, minWidth: 0 },
  seasonChoices: { alignItems: 'center', gap: touch ? 4 : 2 },
  episodeCaption: { padding: 8, paddingBottom: 14 },
  episodeCode: { fontSize: touch ? 12 : 10, lineHeight: touch ? 15 : 12, fontWeight: '600', color: '#ffffffda' },
  episodeTitle: { fontSize: touch ? 14 : 11, lineHeight: touch ? 18 : 14, fontWeight: '700', color: 'white' },
  episodePreview: { marginTop: 8, gap: 4, maxWidth: 540, minHeight: touch ? 88 : 68 },
  episodeEmpty: { minHeight: 64, justifyContent: 'center' },
  facts: { gap: touch ? 10 : 12, maxWidth: 680, paddingTop: 4 },
  playbackControls: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  tvPlaybackControls: { flexWrap: 'nowrap', maxWidth: 480 },
  playbackSelector: { maxWidth: touch ? 300 : 268, flexShrink: 1 },
  tvPlaybackSelector: { flex: 1, minWidth: 0 },
  tvSelectorBtn: { height: 24, borderRadius: 12, paddingHorizontal: 8, backgroundColor: '#ffffff19',
    flexDirection: 'row', alignItems: 'center', gap: 4 },
  tvSelectorText: { flex: 1, color: '#f8f8fa', fontSize: 11, lineHeight: 14, fontWeight: '400' },
  tvSelectorCaret: { color: '#f8f8fa', fontSize: 10, lineHeight: 12 },
  tvMetaBlock: { maxWidth: 423, gap: 8 },
  tvMetaRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 2 },
  tvMetaLabel: { color: 'rgba(255,255,255,0.4)', fontWeight: '700', fontSize: 11, lineHeight: 14, paddingVertical: 2, marginRight: 2 },
  tvMetaEntry: { color: 'rgba(255,255,255,0.4)', fontSize: 11, lineHeight: 14, paddingHorizontal: 2, paddingVertical: 2 },
  tvMetaEntryFocused: { color: '#f2f2f2' },
  tvMetaPlain: { color: 'rgba(255,255,255,0.4)', fontSize: 11, lineHeight: 14, paddingVertical: 2 },
  playbackShade: { alignItems: 'center' },
  playbackPanel: { backgroundColor: '#19191b', width: 560, maxWidth: '100%', maxHeight: '90%', borderRadius: 18, padding: 20, gap: 12 },
  playbackOptions: { flexGrow: 0, flexShrink: 1 },
  playbackOptionContent: { gap: 8 },
  describedAction: { borderRadius: 14, alignItems: 'stretch' },
  actionHint: { fontSize: touch ? 12 : 10, lineHeight: touch ? 16 : 13, marginTop: touch ? -5 : -2, paddingBottom: touch ? 10 : 6 },
  optionText: { flexShrink: 1, width: '100%', paddingVertical: 10 },
  tagline: { color: 'white', fontSize: 16, fontWeight: '700' },
  credit: { flexDirection: 'row' },
  portraitAction: { flexDirection: 'row', gap: 8, paddingLeft: 3, minHeight: 36 },
  creditPhoto: { width: 30, height: 30, borderRadius: 15 },
  creditLinks: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  creditResults: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, marginBottom: 12 },
  creditLabel: { color: '#a2a2aa', fontSize: 13, width: 80 },
  copy: { color: '#e5e5e8', fontSize: 13, lineHeight: 18 },
  search: { flexDirection: 'row', gap: 12, marginBottom: 10, zIndex: 2 },
  searchIncludeRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 12, zIndex: 2 },
  searchIncludeLabel: { color: '#a2a2aa', fontSize: touch ? 13 : 11.5, fontWeight: '600', flexShrink: 0 },
  searchIncludePills: { flexDirection: 'row', alignItems: 'center', gap: touch ? 8 : 6, paddingRight: 4 },
  searchIncludePill: { height: touch ? 34 : 26, paddingHorizontal: touch ? 12 : 10, borderRadius: 18,
    justifyContent: 'center', backgroundColor: '#ffffff0e', borderWidth: 1, borderColor: '#ffffff14' },
  searchIncludePillOn: { backgroundColor: '#ffffff28', borderColor: '#ffffff36' },
  searchIncludeText: { color: '#f8f8fa', fontSize: touch ? 13 : 11.5, fontWeight: '600' },
  discoverySearch: { gap: 5, marginTop: -4, marginBottom: 8, zIndex: 2 },
  discoveryActions: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  searchInput: { backgroundColor: '#ffffff16', color: 'white', borderRadius: 20, paddingHorizontal: 16, height: touch ? 44 : 40, fontSize: 15, flex: 1 },
  hint: { color: '#c3c3cb', fontSize: 13, lineHeight: 18 },
  settingHint: { color: '#9a9aa6', fontSize: touch ? 12 : 10.5, lineHeight: touch ? 16 : 13.5 },
  settingLabel: { color: '#e5e5e8', fontSize: touch ? 13 : 11.5, lineHeight: touch ? 18 : 15, fontWeight: '600', marginTop: 2 },
  notice: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#402521', borderRadius: 12, padding: 7, zIndex: 2 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  emptyTitle: { fontSize: 20, color: 'white', fontWeight: '700' },
  more: { paddingVertical: 12, alignItems: 'flex-start' },
  spinner: { position: 'absolute', top: 22, right: 122 },
  modalShade: { flex: 1, backgroundColor: '#000000bb', alignItems: 'flex-end', justifyContent: 'center', padding: 22 },
  accountPanel: { flexGrow: 0, backgroundColor: '#19191b', maxWidth: '100%', maxHeight: '95%', width: 330, borderRadius: 18 },
  accountContent: { padding: touch ? 24 : 18, gap: touch ? 12 : 8 },
  digits: { flexDirection: 'row', gap: 6, marginVertical: 8 },
  digit: { flex: 1, textAlign: 'center', color: '#fff', fontSize: 23, fontWeight: '600', fontVariant: ['tabular-nums'],
    backgroundColor: '#ffffff12', borderRadius: 8, paddingVertical: 4, borderWidth: 1, borderColor: 'transparent' },
  nextDigit: { borderColor: '#ffffff88' },
  slider: { borderRadius: 10, backgroundColor: '#ffffff12', paddingHorizontal: 12, paddingVertical: 8, gap: 6 },
  sliderValue: { fontSize: 13, fontWeight: '700', fontVariant: ['tabular-nums'] },
  sliderTrackWrap: { position: 'relative', justifyContent: 'center', height: 8 },
  sliderTrack: { height: 3, borderRadius: 2, overflow: 'hidden' },
  sliderTicks: { ...StyleSheet.absoluteFillObject, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  sliderTick: { width: 6, height: 6, borderRadius: 3 },
  dropdown: { borderRadius: 10, backgroundColor: '#ffffff12', paddingHorizontal: 12, paddingVertical: 8,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  dropdownValue: { fontSize: 12.5, fontWeight: '700', flexShrink: 0, maxWidth: '52%', textAlign: 'right' },
  collapsibleBody: { paddingLeft: 10, borderLeftWidth: 2, borderLeftColor: '#ffffff1a', gap: 5, marginBottom: 4 },
  settingsFooter: { marginTop: 14, paddingTop: 12, borderTopWidth: 1, borderTopColor: '#ffffff1a', gap: 5 },
  orderRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 10 },
  settingsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  decoderOption: { flexBasis: '48%', flexGrow: 1 },
  settingsContent: { gap: 5, paddingVertical: 14 },
  centerMenu: { alignItems: 'center' },
  tvMenu: { width: 250, padding: 12, backgroundColor: '#080809', borderRadius: 12 },
  tvMenuTwoCol: { width: 720, maxWidth: '94%', maxHeight: '90%', padding: 16 },
  tvMenuColumns: { flexDirection: 'row', gap: 18, flexShrink: 1, alignItems: 'stretch' },
  tvMenuDetailsCol: { flex: 1.15, minWidth: 0, flexShrink: 1, borderRightWidth: 1, borderRightColor: '#ffffff18', paddingRight: 16 },
  tvMenuActionsCol: { width: 260, flexGrow: 0, flexShrink: 0 },
  mediaInfoPanel: { width: 520, maxWidth: '92%', maxHeight: '90%', padding: 18, backgroundColor: '#080809', borderRadius: 12 },
  mediaInfoCard: { backgroundColor: '#ffffff0c', borderRadius: 8, padding: 12, gap: 6, borderWidth: 1, borderColor: '#ffffff14' },
  mediaInfoHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingBottom: 4, borderBottomWidth: 1, borderBottomColor: '#ffffff14' },
  mediaInfoBadge: { fontSize: 10, fontWeight: '700', color: '#111', backgroundColor: '#f8f8fa', borderRadius: 4, paddingHorizontal: 6, paddingVertical: 1, overflow: 'hidden' },
  mediaInfoRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  mediaInfoLabel: { width: 92, fontSize: 11.5, lineHeight: 16, fontWeight: '700', color: '#a2a2aa' },
  mediaInfoValue: { flex: 1, fontSize: 11.5, lineHeight: 16, color: '#f0f0f3' },
  menuItem: { paddingHorizontal: 5, minHeight: 26, borderRadius: 4, backgroundColor: '#282829' },
  menuHeading: { color: '#f2f2f2', fontSize: 14, fontWeight: '600', marginTop: 4 },
  quickPanel: { padding: 16, gap: 8, maxHeight: '90%' },
  quickTitle: { fontSize: 20, lineHeight: 24 },
  facetPanel: { height: '90%', padding: 16, gap: 8 },
  layoutField: { paddingHorizontal: 8, paddingVertical: 4, gap: 2, borderRadius: 6 },
  layoutValue: { alignSelf: 'stretch', flexShrink: 1 },
  bingeRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  collectionHeader: { minHeight: touch ? 80 : 124, justifyContent: 'flex-end' },
  collectionBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 },
  accountName: { fontSize: touch ? 24 : 20, color: 'white', fontWeight: '700', marginBottom: touch ? 8 : 4 },
  phoneHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingBottom: 8, gap: 10 },
  phoneTitle: { flex: 1, fontSize: 22, lineHeight: 28, fontWeight: '700', color: '#f8f8fa' },
  phonePickerTrigger: { flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 4, paddingRight: 8 },
  phonePickerTitle: { flexShrink: 1, fontSize: 22, lineHeight: 28, fontWeight: '700', color: '#f8f8fa' },
  phoneHeaderActions: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 },
  phoneBackBtn: { height: 36, paddingHorizontal: 12, borderRadius: 18, backgroundColor: '#ffffff18', justifyContent: 'center' },
  phoneBackText: { color: '#f8f8fa', fontSize: 15, fontWeight: '600' },
  phoneSheetShade: { flex: 1, backgroundColor: '#000000bb', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  phoneCategoryPill: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 34, paddingHorizontal: 14, borderRadius: 17,
    backgroundColor: '#ffffff10', borderWidth: 1, borderColor: '#ffffff24' },
  phoneCategoryPillActive: { backgroundColor: '#ffffff2a', borderColor: '#ffffff44' },
  phoneCategoryText: { color: '#f8f8fa', fontSize: 14, fontWeight: '600', maxWidth: 168 },
  phoneCategoryClear: { width: 32, height: 32, borderRadius: 16, backgroundColor: '#ffffff16', borderWidth: 1,
    borderColor: '#ffffff24', alignItems: 'center', justifyContent: 'center' },
  phoneCategoryClearText: { color: '#f8f8fa', fontSize: 13, fontWeight: '700' },
  phoneCategoryModal: { flex: 1, backgroundColor: 'rgba(6,6,8,0.94)', alignItems: 'center', paddingHorizontal: 24 },
  phoneCategoryModalTitle: { color: '#ffffff88', fontSize: 13, fontWeight: '700', letterSpacing: 1.2, textTransform: 'uppercase', marginBottom: 12 },
  phoneCategoryScroll: { flex: 1, width: '100%' },
  phoneCategoryList: { alignItems: 'center', paddingVertical: 8, gap: 4 },
  phoneCategoryItem: { minHeight: 46, paddingHorizontal: 20, justifyContent: 'center', alignItems: 'center' },
  phoneCategoryItemText: { color: '#ffffffb3', fontSize: 19, lineHeight: 24, fontWeight: '500', textAlign: 'center' },
  phoneCategoryItemActive: { color: '#ffffff', fontSize: 21, fontWeight: '800' },
  phoneCategoryClose: { width: 52, height: 52, borderRadius: 26, backgroundColor: '#f8f8fa', alignItems: 'center',
    justifyContent: 'center', marginTop: 14 },
  phoneCategoryCloseText: { color: '#0b0b0e', fontSize: 20, fontWeight: '700' },
  floatingBack: { position: 'absolute', zIndex: 20, height: 36, paddingHorizontal: 14, borderRadius: 18,
    backgroundColor: 'rgba(12,12,15,0.72)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.18)', justifyContent: 'center' },
  floatingBackText: { color: '#f8f8fa', fontSize: 15, fontWeight: '600' },
  bottomBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingTop: 5, backgroundColor: '#0c0c0ef6', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#ffffff1a' },
  bottomTab: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 2, minHeight: 38, paddingVertical: 2 },
  bottomTabIconWrap: { position: 'relative', alignItems: 'center', justifyContent: 'center' },
  bottomTabDot: { position: 'absolute', top: -2, right: -5, width: 5, height: 5, borderRadius: 2.5, backgroundColor: '#6ee7b7' },
  bottomTabLabel: { fontSize: 10, lineHeight: 12, fontWeight: '600', color: '#ffffff72' },
  bottomTabLabelActive: { color: '#f8f8fa' },
  settingsHeadingRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  touchStepper: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  touchStepBtn: { width: 28, height: 28, borderRadius: 14, backgroundColor: '#ffffff1c', alignItems: 'center', justifyContent: 'center' },
  touchStepText: { color: '#f8f8fa', fontSize: 16, lineHeight: 18, fontWeight: '700' },
  sliderThumb: { position: 'absolute', width: 16, height: 16, borderRadius: 8, marginLeft: -8, backgroundColor: '#f8f8fa',
    borderWidth: 2, borderColor: '#19191b' },
  touchWallHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, marginBottom: 12 },
  touchWallControls: { flexWrap: 'wrap', justifyContent: 'flex-start' },
  touchEpisodeList: { gap: 10, marginTop: 6 },
  touchEpisodeRow: { flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: 12,
    backgroundColor: '#ffffff0a', borderWidth: 1, borderColor: '#ffffff12', padding: 8 },
  touchEpisodeCurrent: { backgroundColor: '#ffffff14', borderColor: '#ffffff2a' },
  touchEpisodeMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, minWidth: 0 },
  touchEpisodeThumb: { borderRadius: 8, overflow: 'hidden', backgroundColor: '#252529', justifyContent: 'center', alignItems: 'center', flexShrink: 0 },
  touchEpisodePlayBadge: { width: 32, height: 32, borderRadius: 16, backgroundColor: 'rgba(0,0,0,0.58)',
    borderWidth: 1, borderColor: 'rgba(255,255,255,0.28)', alignItems: 'center', justifyContent: 'center' },
  touchEpisodeInfo: { flex: 1, gap: 4, minWidth: 0 },
  touchEpisodeTitle: { color: '#f8f8fa', fontSize: 15, lineHeight: 20, fontWeight: '700' },
  touchEpisodeMeta: { color: '#a8a8b2', fontSize: 12, lineHeight: 16, fontWeight: '600' },
  touchEpisodeOverview: { color: '#d4d4dc', fontSize: 13, lineHeight: 18 },
  touchEpisodeMore: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  quickHeaderRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  quickCloseBtn: { width: 32, height: 32, borderRadius: 16, backgroundColor: '#ffffff16', alignItems: 'center', justifyContent: 'center' },
  quickCloseText: { color: '#f8f8fa', fontSize: 15, fontWeight: '700' },
  touchMenuDetails: { gap: 10, marginTop: 10, paddingTop: 12, borderTopWidth: 1, borderTopColor: '#ffffff18' }
})
