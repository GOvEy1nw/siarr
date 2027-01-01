import React, { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, BackHandler, FlatList, Image, Keyboard, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, TVFocusGuideView, View, useWindowDimensions } from 'react-native'
import type { Remember } from '@siarr/playback/src/accounts'
import { SignInError, type ProbedServer } from '@siarr/playback/src/authentication'
import { useServerAddress } from '@siarr/playback/src/useServerAddress'
import type { useProbe } from '@siarr/playback/src/useProbe'
import { SiarrIcon, SiarrLoadingLogo } from './Icons'
import { useSafeInsets } from './useSafeInsets'

type AccountFlow = Pick<ReturnType<typeof useProbe>,
  'profiles' | 'activeUser' | 'cancelSwitch' | 'busy' | 'message' | 'storageError' |
  'authenticating' | 'serverName' | 'code' | 'quickLoading' | 'quickError' | 'canRemember' |
  'login' | 'cancelLogin' | 'probeServer' | 'startQuickConnect' | 'stopQuickConnect' |
  'clearMessage' | 'resume' | 'removeAccount'>
type Profile = AccountFlow['profiles'][number]

const LOGO_ASPECT = 951 / 219

function serverHostLabel(url: string) {
  try {
    const parsed = new URL(url)
    const path = parsed.pathname.replace(/\/+$/, '')
    return (parsed.protocol === 'http:' ? 'http://' : '') + parsed.host + path
  } catch {
    return url.replace(/^https?:\/\//i, '').replace(/\/+$/, '')
  }
}

function Pill({ text, onPress, disabled = false, preferred = false, compact = false, ghost = false, label, buttonRef }: {
  text: string; onPress: () => void; disabled?: boolean; preferred?: boolean; compact?: boolean; ghost?: boolean; label?: string
  buttonRef?: (node: View | null) => void
}) {
  const [focused, setFocused] = useState(false)
  const node = useRef<View | null>(null)
  const entered = useRef(false)
  return <Pressable ref={value => { node.current = value; buttonRef?.(value) }} accessible accessibilityRole="button" accessibilityLabel={label ?? text}
    accessibilityState={{ disabled }} disabled={disabled} focusable={!disabled}
    onLayout={() => {
      if (Platform.isTV && preferred && !disabled && !entered.current) {
        entered.current = true
        node.current?.requestTVFocus()
      }
    }}
    hasTVPreferredFocus={preferred && !disabled} onPress={onPress}
    onFocus={() => { entered.current = true; setFocused(true) }} onBlur={() => setFocused(false)}
    style={[s.pill, compact && s.compactPill, focused && s.pillFocus, disabled && s.disabled]}>
    <View style={[s.pillFill, ghost && s.ghostFill, ghost && focused && s.ghostFocusFill]}>
      <Text numberOfLines={2} style={[s.pillText, compact && s.compactText, ghost && s.ghostText, ghost && focused && s.ghostFocusText]}>{text}</Text>
    </View>
  </Pressable>
}

function ProfileCard({ profile, preferred, disabled, onPress, onFocus, cardRef, onRemove, current }: {
  profile?: Profile; preferred: boolean; disabled: boolean; onPress: () => void; onFocus: () => void
  cardRef?: (view: View | null) => void; onRemove: (profile: Profile) => void; current?: boolean
}) {
  const [focused, setFocused] = useState(false)
  const [failedPortrait, setFailedPortrait] = useState<string>()
  const label = profile?.user ?? 'Sign in'
  return <View style={s.profileCard}>
    <Pressable ref={cardRef} accessibilityRole="button" accessibilityLabel={profile
      ? profile.user + ' · ' + profile.name + (current ? ' · Current profile' : '') + (profile.connected ? profile.access === 'pin' ? ' · Enter PIN' : ' · Resume' : ' · Sign in') : 'Sign in with another account'}
      accessibilityState={{ disabled }} disabled={disabled} focusable={!disabled}
      hasTVPreferredFocus={preferred && !disabled} onPress={onPress}
      onFocus={() => { setFocused(true); onFocus() }} onBlur={() => setFocused(false)}
      style={[s.avatarRing, focused && s.avatarFocus, disabled && s.disabled]}>
      <View style={s.avatar}>
        {profile?.portrait && failedPortrait !== profile.portrait
          ? <Image accessible={false} style={StyleSheet.absoluteFill} source={{ uri: profile.portrait }}
              onError={() => setFailedPortrait(profile.portrait)} />
          : profile ? <>
            <View style={s.avatarHead} />
            <View style={s.avatarShoulders} />
          </> : <><View style={s.plusHorizontal} /><View style={s.plusVertical} /></>}
      </View>
    </Pressable>
    <Text numberOfLines={2} style={s.profileName}>{label}</Text>
    {!!profile?.name && <Text numberOfLines={1} style={s.profileServer}>{profile.name}</Text>}
    {current ? <Text style={s.profileCurrent}>Current profile</Text>
      : profile && (!profile.connected || profile.access === 'pin') &&
        <Text style={s.profileCurrent}>{profile.connected ? 'PIN required' : 'Sign in'}</Text>}
    {!Platform.isTV && profile && <Pressable accessibilityRole="button" accessibilityLabel={'Remove account ' + profile.user}
      disabled={disabled} onPress={() => onRemove(profile)} style={s.removeTouch}>
      <Text style={s.removeTouchText}>Remove</Text>
    </Pressable>}
  </View>
}

export default function SignIn({ account: p }: { account: AccountFlow }) {
  const { width, height } = useWindowDimensions()
  const insets = useSafeInsets()
  const tv = Platform.isTV
  const wide = width >= 620
  const logoWidth = wide ? Math.round(Math.min(340, Math.max(240, width * 0.28))) : Math.round(Math.min(230, Math.max(170, width - 96)))
  const logoHeight = Math.round(logoWidth / LOGO_ASPECT)

  const [form, setForm] = useState(false)
  const { server, address, protocol, setServer, resetServer, toggleProtocol } = useServerAddress()
  const [verifiedServer, setVerifiedServer] = useState<ProbedServer>()
  const [probing, setProbing] = useState(false)
  const [probeError, setProbeError] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [remember, setRemember] = useState<Remember>('automatic')
  const [selectedKey, setSelectedKey] = useState(p.activeUser?.key ?? '')
  const [pickerEntry, setPickerEntry] = useState(p.activeUser?.key ?? '')
  const [removing, setRemoving] = useState<Profile>()
  const [focusedControl, setFocusedControl] = useState('')

  const probeAbort = useRef<AbortController | undefined>(undefined)
  const serverField = useRef<TextInput>(null)
  const usernameField = useRef<TextInput>(null)
  const passwordField = useRef<TextInput>(null)
  const selectedCard = useRef<View>(null)
  const list = useRef<FlatList<{ key: string; profile?: Profile }>>(null)

  const selected = p.profiles.find(profile => profile.key === selectedKey) ?? p.profiles[0]
  const showProfiles = p.profiles.length > 0 && !form && !verifiedServer && !probing && !p.authenticating
  const rememberChoice: Remember = p.canRemember ? remember : 'session'
  const rememberRef = useRef<Remember>(rememberChoice)
  rememberRef.current = rememberChoice

  const latest = useRef({ p, form, removing, showProfiles, verifiedServer, probing })
  latest.current = { p, form, removing, showProfiles, verifiedServer, probing }

  useEffect(() => () => { probeAbort.current?.abort() }, [])

  useEffect(() => {
    if (showProfiles) setPickerEntry(selectedKey || p.activeUser?.key || p.profiles[0]?.key || 'add-account')
  }, [showProfiles])

  useEffect(() => {
    if (!showProfiles || selectedKey === 'add-account' || p.profiles.some(profile => profile.key === selectedKey)) return
    const key = p.activeUser?.key ?? p.profiles[0]?.key ?? 'add-account'
    setSelectedKey(key)
    setPickerEntry(key)
    if (tv) requestAnimationFrame(() => selectedCard.current?.requestTVFocus())
  }, [showProfiles, p.profiles, p.activeUser?.key, selectedKey, tv])

  const wasRemoving = useRef(false)
  useEffect(() => {
    if (Platform.isTV && wasRemoving.current && !removing) selectedCard.current?.requestTVFocus()
    wasRemoving.current = !!removing
  }, [removing])

  function changeServer() {
    probeAbort.current?.abort()
    probeAbort.current = undefined
    setProbing(false)
    setProbeError('')
    p.cancelLogin()
    p.clearMessage()
    Keyboard.dismiss()
    setPassword('')
    setVerifiedServer(undefined)
    setForm(true)
  }

  function backToProfiles() {
    probeAbort.current?.abort()
    probeAbort.current = undefined
    setProbing(false)
    setProbeError('')
    p.cancelLogin()
    p.clearMessage()
    Keyboard.dismiss()
    setPassword('')
    setVerifiedServer(undefined)
    setForm(false)
  }

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      const current = latest.current
      if (current.removing) { setRemoving(undefined); return true }
      if (current.showProfiles && current.p.cancelSwitch) {
        if (!current.p.busy) current.p.cancelSwitch()
        return true
      }
      if (current.probing) {
        probeAbort.current?.abort()
        probeAbort.current = undefined
        setProbing(false)
        return true
      }
      if (current.p.authenticating) {
        current.p.cancelLogin()
        return true
      }
      if (current.verifiedServer) {
        changeServer()
        return true
      }
      if (current.form && current.p.profiles.length) {
        backToProfiles()
        return true
      }
      return false
    })
    return () => sub.remove()
  }, [])

  async function runProbe(targetServer: string) {
    if (!targetServer.trim() || probing || p.busy) return
    Keyboard.dismiss()
    probeAbort.current?.abort()
    const controller = new AbortController()
    probeAbort.current = controller
    setProbing(true)
    setProbeError('')
    p.clearMessage()
    try {
      const info = await p.probeServer(targetServer, controller.signal)
      if (probeAbort.current !== controller || controller.signal.aborted) return
      probeAbort.current = undefined
      setProbing(false)
      setVerifiedServer(info)
      if (info.quickConnect) {
        p.startQuickConnect(info.server, () => rememberRef.current)
      }
    } catch (error) {
      if (probeAbort.current !== controller || controller.signal.aborted) return
      probeAbort.current = undefined
      setProbing(false)
      setProbeError(error instanceof SignInError ? error.message : 'Unable to reach that Jellyfin server. Check the address and try again.')
    }
  }

  function enterProfile(profile?: Profile) {
    if (p.busy || probing) return
    setSelectedKey(profile?.key ?? 'add-account')
    if (profile?.connected) {
      void p.resume(profile.key)
      return
    }
    p.clearMessage()
    setProbeError('')
    setVerifiedServer(undefined)
    if (profile) setServer(profile.server)
    else resetServer()
    setUsername(profile?.user ?? '')
    setPassword('')
    const nextRemember = profile?.remember ?? 'automatic'
    setRemember(nextRemember)
    rememberRef.current = p.canRemember ? nextRemember : 'session'
    setForm(true)
    if (profile) void runProbe(profile.server)
  }

  function submitPassword() {
    if (!verifiedServer || p.busy || !username.trim()) return
    Keyboard.dismiss()
    void p.login({ server: verifiedServer.server, username, password }, rememberChoice)
    setPassword('')
  }

  function retryQuickConnect() {
    if (!verifiedServer?.quickConnect || p.busy || p.quickLoading) return
    p.startQuickConnect(verifiedServer.server, () => rememberRef.current)
  }

  const rememberLabel = remember === 'session' ? 'Session only' : remember === 'saved' ? 'Remember account' : 'Auto sign-in'
  const cycleRemember = () => setRemember(remember === 'session' ? 'saved' : remember === 'saved' ? 'automatic' : 'session')

  const confirmRemoval = removing && <Modal transparent onRequestClose={() => setRemoving(undefined)}>
    <View style={s.modalShade}>
      <ScrollView style={s.dialog} contentContainerStyle={s.dialogContent} keyboardShouldPersistTaps="handled">
        <Text accessibilityRole="header" style={s.dialogTitle}>Remove account?</Text>
        <Text style={s.dialogText}>{removing.user} · {removing.name}</Text>
        <Text style={s.dialogText}>This removes the saved account and its guide data from this device.</Text>
        <Pill text="Cancel" preferred onPress={() => setRemoving(undefined)} />
        <Pill text="Remove account and guide data" disabled={p.busy} onPress={() => {
          const key = removing.key
          setRemoving(undefined)
          resetServer()
          setUsername('')
          setPassword('')
          void p.removeAccount(key)
        }} />
      </ScrollView>
    </View>
  </Modal>

  if (showProfiles) {
    const choices: { key: string; profile?: Profile }[] = [
      ...p.profiles.map(profile => ({ key: profile.key, profile })), { key: 'add-account' }
    ]
    const anchor = choices.some(choice => choice.key === pickerEntry) ? pickerEntry : selectedKey || p.activeUser?.key
    const initial = Math.max(0, choices.findIndex(choice => choice.key === anchor))
    const profileNotice = [p.storageError, p.message].filter(Boolean).join('\n')
    return <View style={s.page}>
      <ScrollView contentContainerStyle={[s.centerScroll, {
        minHeight: Platform.OS === 'ios' ? height : undefined,
        paddingTop: Math.max(wide ? 56 : 44, insets.top + 32),
        paddingBottom: Math.max(32, insets.bottom + 24)
      }]} keyboardShouldPersistTaps="handled">
        <View style={s.logoWrap}>
          <SiarrLoadingLogo animate={false} width={logoWidth} height={logoHeight} color="#ffffff" />
        </View>
        <Text accessibilityRole="header" style={[s.heading, { marginTop: wide ? 40 : 30, fontSize: wide ? 30 : 25 }]}>Select user</Text>
        {!!profileNotice && <Text accessibilityLiveRegion="polite" style={s.notice}>{profileNotice}</Text>}
        <TVFocusGuideView autoFocus trapFocusLeft trapFocusRight style={{ width: '100%' }}>
          <FlatList ref={list} horizontal data={choices} keyExtractor={item => item.key} initialScrollIndex={initial}
            getItemLayout={(_, index) => ({ length: 150, offset: 150 * index, index })}
            onScrollToIndexFailed={({ index }) => list.current?.scrollToOffset({ offset: index * 150, animated: false })}
            initialNumToRender={8} windowSize={3} removeClippedSubviews={false}
            showsHorizontalScrollIndicator={false} style={s.profileList}
            contentContainerStyle={{ paddingHorizontal: Math.max(24, (width - choices.length * 150 + 50) / 2), gap: 50, paddingVertical: 14 }}
            renderItem={({ item, index }) => <ProfileCard profile={item.profile} onRemove={setRemoving} disabled={p.busy}
              preferred={index === initial} current={!!item.profile && item.profile.key === p.activeUser?.key}
              cardRef={item.key === (selectedKey || selected?.key) ? view => { selectedCard.current = view } : undefined}
              onFocus={() => {
                setSelectedKey(item.profile?.key ?? 'add-account')
                list.current?.scrollToIndex({ index, animated: true, viewPosition: .5 })
              }} onPress={() => enterProfile(item.profile)} />} />
        </TVFocusGuideView>
        {p.busy && <View style={s.wait}><ActivityIndicator color="#f2f2f2" /><Text style={s.mutedText}>Connecting…</Text></View>}
      </ScrollView>
      {p.cancelSwitch && <View style={[s.topLeftAction, { top: Math.max(18, insets.top + 10), left: Math.max(24, insets.left + 16) }]}>
        <Pill compact ghost text="Cancel" disabled={p.busy} onPress={() => { if (!p.busy) p.cancelSwitch?.() }} />
      </View>}
      {Platform.isTV && selectedKey !== 'add-account' && selected && <View style={s.topRightAction}>
        <Pill compact ghost text="Remove account" label={'Remove account ' + selected.user} disabled={p.busy} onPress={() => setRemoving(selected)} />
      </View>}
      {confirmRemoval}
    </View>
  }

  // Step 2: Sign in (Quick Connect + Log In side-by-side on wide, stacked on narrow phone)
  if (verifiedServer) {
    const hostLabel = serverHostLabel(verifiedServer.server)
    const showQuick = verifiedServer.quickConnect
    const stepNotice = [p.storageError, p.message].filter(Boolean).join('\n')
    const canSubmit = !p.busy && !!username.trim()
    return <View style={s.page}>
      <ScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
        contentContainerStyle={[s.centerScroll, {
          minHeight: Platform.OS === 'ios' ? height : undefined,
          paddingTop: Math.max(wide ? 36 : 28, insets.top + 20),
          paddingBottom: Math.max(28, insets.bottom + 24),
          paddingHorizontal: Math.max(24, insets.left + 20, insets.right + 20)
        }]}>
        <View style={s.logoWrap}>
          <SiarrLoadingLogo animate={false} width={logoWidth} height={logoHeight} color="#ffffff" />
        </View>
        <Text numberOfLines={1} style={[s.serverHost, { fontSize: wide ? 17 : 15 }]}>{hostLabel}</Text>

        <Text accessibilityRole="header" style={[s.heading, { marginTop: wide ? 34 : 24, fontSize: wide ? 32 : 26 }]}>Sign in</Text>

        <View style={[s.signInGrid, wide ? s.signInGridWide : s.signInGridNarrow]}>
          {showQuick && <View style={[s.signInCol, wide && s.quickColWide]}>
            <Text style={s.colHeading}>Quick Connect</Text>
            <Pressable
              accessible
              accessibilityRole={p.quickError ? 'button' : 'text'}
              accessibilityLabel={p.code ? 'Quick Connect code ' + p.code : p.quickLoading ? 'Requesting Quick Connect code' : 'Retry Quick Connect'}
              disabled={p.busy || p.quickLoading || (!p.quickError && !!p.code)}
              focusable={!!p.quickError}
              onPress={retryQuickConnect}
              onFocus={() => setFocusedControl('quick')}
              onBlur={() => setFocusedControl('')}
              style={[s.codePill, focusedControl === 'quick' && s.whiteFocus]}>
              {p.code
                ? <Text accessibilityLiveRegion="polite" style={s.codeText}>{p.code}</Text>
                : p.quickLoading
                  ? <ActivityIndicator color="#000000" />
                  : <Text style={s.codeRetry}>Retry</Text>}
            </Pressable>
            {!!p.quickError && <Text accessibilityLiveRegion="polite" style={s.quickErrorText}>{p.quickError}</Text>}
          </View>}

          <View style={[s.signInCol, wide ? s.loginColWide : s.loginColNarrow]}>
            <Text style={s.colHeading}>Log In</Text>
            <View style={s.loginRow}>
              <View style={s.loginInputs}>
                <View
                  onStartShouldSetResponder={() => !tv && !p.busy}
                  onResponderRelease={() => usernameField.current?.focus()}
                  style={[s.pillInput, s.loginInput, focusedControl === 'username' && s.inputFocus]}>
                  <TextInput
                    ref={usernameField}
                    accessibilityLabel="Username"
                    placeholder="Username"
                    placeholderTextColor="#7a7a80"
                    textContentType="username"
                    autoCapitalize="none"
                    autoCorrect={false}
                    editable={!p.busy}
                    returnKeyType="next"
                    submitBehavior="submit"
                    value={username}
                    onChangeText={setUsername}
                    onFocus={() => setFocusedControl('username')}
                    onBlur={() => setFocusedControl('')}
                    onSubmitEditing={() => passwordField.current?.focus()}
                    style={s.pillInputInner}
                  />
                </View>
                <View
                  onStartShouldSetResponder={() => !tv && !p.busy}
                  onResponderRelease={() => passwordField.current?.focus()}
                  style={[s.pillInput, s.loginInput, focusedControl === 'password' && s.inputFocus]}>
                  <TextInput
                    ref={passwordField}
                    accessibilityLabel="Password"
                    placeholder="Password"
                    placeholderTextColor="#7a7a80"
                    textContentType="password"
                    secureTextEntry
                    autoCapitalize="none"
                    autoCorrect={false}
                    editable={!p.busy}
                    returnKeyType="go"
                    submitBehavior="blurAndSubmit"
                    value={password}
                    onChangeText={setPassword}
                    onFocus={() => setFocusedControl('password')}
                    onBlur={() => setFocusedControl('')}
                    onSubmitEditing={submitPassword}
                    style={s.pillInputInner}
                  />
                </View>
              </View>
              <Pressable
                accessible
                accessibilityRole="button"
                accessibilityLabel="Sign in"
                accessibilityState={{ disabled: !canSubmit }}
                disabled={!canSubmit}
                focusable={canSubmit}
                onPress={submitPassword}
                onFocus={() => setFocusedControl('submit-login')}
                onBlur={() => setFocusedControl('')}
                style={[s.tallArrowBtn, focusedControl === 'submit-login' && s.whiteFocus, !canSubmit && s.disabled]}>
                {p.authenticating
                  ? <ActivityIndicator color="#000000" size="small" />
                  : <SiarrIcon name="arrow_right" size={18} color="#000000" />}
              </Pressable>
            </View>
          </View>
        </View>

        {/^http:\/\//i.test(verifiedServer.server) && <Text style={s.httpHint}>HTTP sends sign-in details unencrypted.</Text>}
        {!!stepNotice && <Text accessibilityLiveRegion="polite" style={s.notice}>{stepNotice}</Text>}

        <View style={s.footerActions}>
          <Pill compact ghost text="Change server" disabled={p.busy} onPress={changeServer} />
          {p.canRemember && <Pill compact ghost text={rememberLabel} disabled={p.busy} onPress={cycleRemember} />}
          {p.profiles.length > 0 && <Pill compact ghost text="Profiles" disabled={p.busy} onPress={backToProfiles} />}
        </View>
        <Text style={s.footnote}>
          {rememberChoice === 'session'
            ? 'Session only — sign-in ends when the app closes.'
            : tv && Platform.OS === 'android'
              ? 'You can add a PIN in Profile access after signing in.'
              : 'Remembered on this device.'}
        </Text>
      </ScrollView>
      {confirmRemoval}
    </View>
  }

  // Step 1: Connect Server
  const canConnect = !probing && !p.busy && !!server.trim()
  const step1Notice = [p.storageError, probeError, p.message].filter(Boolean).join('\n')
  return <View style={s.page}>
    <ScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
      contentContainerStyle={[s.centerScroll, {
        minHeight: Platform.OS === 'ios' ? height : undefined,
        paddingTop: Math.max(wide ? 36 : 28, insets.top + 20),
        paddingBottom: Math.max(28, insets.bottom + 24),
        paddingHorizontal: Math.max(20, insets.left + 18, insets.right + 18)
      }]}>
      <View style={s.logoWrap}>
        <SiarrLoadingLogo animate={false} width={logoWidth} height={logoHeight} color="#ffffff" />
      </View>

      <Text accessibilityRole="header" style={[s.heading, { marginTop: wide ? 46 : 36, fontSize: wide ? 32 : 26 }]}>Connect Server</Text>

      <View style={[s.connectRow, { maxWidth: wide ? 500 : 420 }]}>
        <Pressable
          accessible
          accessibilityRole="button"
          accessibilityLabel={'Protocol ' + protocol.toUpperCase() + '. Switch to ' + (protocol === 'https' ? 'HTTP' : 'HTTPS')}
          disabled={probing || p.busy}
          focusable={!probing && !p.busy}
          onPress={toggleProtocol}
          onFocus={() => setFocusedControl('protocol')}
          onBlur={() => setFocusedControl('')}
          style={[s.protocolPill, focusedControl === 'protocol' && s.whiteFocus, (probing || p.busy) && s.disabled]}>
          <Text style={s.protocolText}>{protocol}://</Text>
        </Pressable>

        <View
          onStartShouldSetResponder={() => !tv && !probing && !p.busy}
          onResponderRelease={() => serverField.current?.focus()}
          style={[s.pillInput, s.serverInput, focusedControl === 'server' && s.inputFocus]}>
          <TextInput
            ref={serverField}
            accessibilityLabel="Server URL"
            placeholder="Server URL"
            placeholderTextColor="#7a7a80"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            editable={!probing && !p.busy}
            returnKeyType="go"
            submitBehavior="submit"
            value={address}
            onChangeText={value => {
              setServer(value)
              if (probeError) setProbeError('')
            }}
            onFocus={() => { setFocusedControl('server'); setForm(true) }}
            onBlur={() => setFocusedControl('')}
            onSubmitEditing={() => { void runProbe(server) }}
            style={s.pillInputInner}
          />
        </View>

        <Pressable
          accessible
          accessibilityRole="button"
          accessibilityLabel="Connect to server"
          accessibilityState={{ disabled: !canConnect }}
          disabled={!canConnect}
          focusable={canConnect}
          onPress={() => { void runProbe(server) }}
          onFocus={() => setFocusedControl('connect')}
          onBlur={() => setFocusedControl('')}
          style={[s.circleArrowBtn, focusedControl === 'connect' && s.whiteFocus, !canConnect && s.disabled]}>
          {probing
            ? <ActivityIndicator color="#000000" size="small" />
            : <SiarrIcon name="arrow_right" size={18} color="#000000" />}
        </Pressable>
      </View>

      {protocol === 'http' && <Text style={s.httpHint}>HTTP sends sign-in details unencrypted. Remote servers require HTTPS.</Text>}
      {!!step1Notice && <Text accessibilityLiveRegion="polite" style={s.notice}>{step1Notice}</Text>}

      {p.profiles.length > 0 && <View style={s.footerActions}>
        <Pill compact ghost text="Back to profiles" disabled={probing || p.busy} onPress={backToProfiles} />
      </View>}
    </ScrollView>
    {confirmRemoval}
  </View>
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: '#000000' },
  centerScroll: { flexGrow: 1, justifyContent: 'center', alignItems: 'center' },
  logoWrap: { alignItems: 'center', justifyContent: 'center' },
  serverHost: { color: '#d8d8dc', fontWeight: '500', marginTop: 14, textAlign: 'center', maxWidth: 460 },
  heading: { color: '#ffffff', fontWeight: '700', textAlign: 'center', letterSpacing: -0.3 },

  // Step 1: Connect Server pill row
  connectRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    width: '100%',
    marginTop: 24
  },
  protocolPill: {
    height: 48,
    borderRadius: 24,
    backgroundColor: '#ffffff',
    paddingHorizontal: 18,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: 'transparent'
  },
  protocolText: { color: '#000000', fontSize: 16, fontWeight: '700' },
  pillInput: {
    backgroundColor: '#ffffff',
    borderWidth: 2,
    borderColor: 'transparent',
    flexDirection: 'row',
    alignItems: 'center'
  },
  pillInputInner: {
    flex: 1,
    height: '100%',
    color: '#000000',
    fontSize: 16,
    paddingLeft: 2,
    paddingRight: 2,
    paddingVertical: 0
  },
  serverInput: {
    flex: 1,
    height: 48,
    borderRadius: 24,
    paddingLeft: 22,
    paddingRight: 22
  },
  circleArrowBtn: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: '#ffffff',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: 'transparent'
  },
  inputFocus: {
    borderColor: '#000000',
    outlineColor: '#ffffff',
    outlineWidth: 2,
    outlineOffset: 2
  },
  whiteFocus: {
    borderColor: '#000000',
    outlineColor: '#ffffff',
    outlineWidth: 2,
    outlineOffset: 2,
    transform: [{ scale: 1.05 }]
  },
  disabled: { opacity: 0.42 },

  // Step 2: Sign in two-column layout
  signInGrid: {
    marginTop: 26,
    width: '100%',
    justifyContent: 'center',
    alignItems: 'center'
  },
  signInGridWide: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 36,
    maxWidth: 640
  },
  signInGridNarrow: {
    flexDirection: 'column',
    gap: 28,
    maxWidth: 360
  },
  signInCol: { alignItems: 'center' },
  quickColWide: { width: 224 },
  loginColWide: { width: 286 },
  loginColNarrow: { width: '100%' },
  colHeading: {
    color: '#f2f2f2',
    fontSize: 17,
    fontWeight: '600',
    marginBottom: 12,
    textAlign: 'center'
  },
  codePill: {
    width: 224,
    height: 94,
    borderRadius: 47,
    backgroundColor: '#ffffff',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    borderWidth: 2,
    borderColor: 'transparent'
  },
  codeText: {
    color: '#000000',
    fontSize: 34,
    fontWeight: '700',
    letterSpacing: 3,
    fontVariant: ['tabular-nums'],
    textAlign: 'center'
  },
  codeRetry: {
    color: '#000000',
    fontSize: 18,
    fontWeight: '700'
  },
  quickErrorText: {
    color: '#b4b4bc',
    fontSize: 12,
    lineHeight: 16,
    textAlign: 'center',
    marginTop: 8,
    maxWidth: 224
  },
  loginRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: 10,
    width: '100%'
  },
  loginInputs: {
    flex: 1,
    gap: 10
  },
  loginInput: {
    height: 42,
    borderRadius: 21,
    paddingLeft: 20,
    paddingRight: 20
  },
  tallArrowBtn: {
    width: 44,
    borderRadius: 22,
    backgroundColor: '#ffffff',
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'stretch',
    borderWidth: 2,
    borderColor: 'transparent'
  },

  // Subtle status & footer
  httpHint: { color: '#a1a1a8', fontSize: 12, lineHeight: 17, textAlign: 'center', marginTop: 14, maxWidth: 440 },
  notice: { color: '#ffb4a2', fontSize: 14, lineHeight: 20, textAlign: 'center', marginTop: 18, maxWidth: 480 },
  footerActions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 10, marginTop: 28 },
  footnote: { color: '#6e6e75', fontSize: 12, lineHeight: 17, textAlign: 'center', marginTop: 10, maxWidth: 440 },
  wait: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, marginTop: 18 },
  mutedText: { color: '#b8b8c0', fontSize: 14 },

  // Shared pills (dialog & ghost footer controls)
  pill: { minHeight: 42, borderRadius: 999, borderWidth: 1.5, borderColor: 'transparent', padding: 2, justifyContent: 'center' },
  compactPill: { minHeight: 36 },
  pillFill: { borderRadius: 999, backgroundColor: '#f2f2f2', paddingHorizontal: 16, paddingVertical: 8, minHeight: 34, justifyContent: 'center' },
  pillText: { color: '#000000', fontSize: 16, lineHeight: 20, fontWeight: '700', textAlign: 'center' },
  compactText: { fontSize: 14, lineHeight: 18, fontWeight: '600' },
  ghostFill: { backgroundColor: 'rgba(255,255,255,0.08)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.14)', paddingHorizontal: 14, paddingVertical: 6 },
  ghostFocusFill: { backgroundColor: '#ffffff', borderColor: '#ffffff' },
  ghostText: { color: '#c8c8ce' },
  ghostFocusText: { color: '#000000' },
  pillFocus: { borderColor: '#ffffff', transform: [{ scale: 1.04 }] },

  // Profile picker
  profileList: { marginTop: 16, flexGrow: 0 },
  profileCard: { width: 100, alignItems: 'center' },
  avatarRing: { width: 110, height: 110, borderRadius: 55, borderWidth: 2, padding: 4, borderColor: 'transparent' },
  avatarFocus: { borderColor: '#ffffff', transform: [{ scale: 1.05 }] },
  avatar: { flex: 1, backgroundColor: '#f2f2f2', borderRadius: 50, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  avatarHead: { position: 'absolute', width: 25, height: 25, borderWidth: 5, borderColor: '#000000', borderRadius: 13, top: 27.5 },
  avatarShoulders: { position: 'absolute', width: 70, height: 70, borderWidth: 5, borderColor: '#000000', borderRadius: 35, top: 65 },
  plusHorizontal: { width: 34, height: 4, backgroundColor: '#000000', borderRadius: 2 },
  plusVertical: { position: 'absolute', width: 4, height: 34, backgroundColor: '#000000', borderRadius: 2 },
  profileName: { fontSize: 16, lineHeight: 20, fontWeight: '600', textAlign: 'center', color: '#f2f2f2', marginTop: 8 },
  profileServer: { fontSize: 12, lineHeight: 16, color: '#9c9ca4', textAlign: 'center', marginTop: 2 },
  profileCurrent: { fontSize: 12, lineHeight: 16, color: '#d8d8dc', textAlign: 'center', marginTop: 3 },
  removeTouch: { minHeight: 36, justifyContent: 'center', paddingHorizontal: 8 },
  removeTouchText: { color: '#9c9ca4', fontSize: 13 },
  topLeftAction: { position: 'absolute', top: 18, left: 24 },
  topRightAction: { position: 'absolute', top: 18, right: 24, maxWidth: '45%' },

  // Confirmation modal
  modalShade: { flex: 1, backgroundColor: 'rgba(0,0,0,0.88)', alignItems: 'center', justifyContent: 'center', padding: 24 },
  dialog: { width: 440, maxWidth: '100%', maxHeight: '95%', backgroundColor: '#141414', borderRadius: 20, flexGrow: 0 },
  dialogContent: { padding: 24, gap: 12 },
  dialogTitle: { color: '#f2f2f2', fontSize: 24, fontWeight: '700' },
  dialogText: { color: '#cccccc', fontSize: 15, lineHeight: 22 }
})
