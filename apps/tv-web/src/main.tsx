import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useProbe } from '@siarr/playback/src/useProbe'
import { defaultPlayerSettings, tizenPlayerSettings } from '@siarr/playback/src/controls'
import { SignInError, type ProbedServer } from '@siarr/playback/src/authentication'
import { useServerAddress } from '@siarr/playback/src/useServerAddress'
import { useIptv } from '@siarr/playback/src/useIptv'
import { guideOwner } from '@siarr/playback/src/guideStore'
import { webAccountStorage } from './accountStorage'
import { webGuideStorage } from './iptvStorage'
import { readWebXmltv, webGuideStore } from './webGuideStore'
import {
  applyTvViewportScale, createTvVideoSupport, exitTvApp, hasAvPlay, initTvInputMode, isBackKey, isOkKey,
  tvDeviceName, tvRuntime, tvWebCapabilities
} from './tvPlatform'
import { clearTvLogs, installTvErrorCapture, isTvDebugEnabled, tvLog } from './tvDiagnostics'
import { removeScopeArtwork, useTvArtworkCache } from './artCache'
import { SiarrWordmark } from './TvIcons'
import type { SettingsTab } from './SettingsModal'
import Library, { type TvSurface } from './Library'
import Discover, { type DiscoverScene } from './Discover'
import LiveTv from './LiveTv'
import TvPlayer from './TvPlayer'
import './style.css'
import './player.css'

applyTvViewportScale()
installTvErrorCapture()

const tvVideoSupport = createTvVideoSupport()
const tvDevice = tvDeviceName()
const tvCaps = tvWebCapabilities()

class TvErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    const stack = (info.componentStack || '').split('\n').slice(0, 4).join(' ').trim()
    tvLog('error', `UI crash: ${error.name}: ${error.message}${stack ? ' · ' + stack : ''}`)
  }

  render() {
    if (!this.state.error) return this.props.children
    const err = this.state.error
    return <main className="auth-screen">
      <section className="tv-crash-panel" role="alertdialog" aria-modal="true" aria-label="Something went wrong"
        onKeyDown={e => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault()
            const btns = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'))
            const i = btns.indexOf(e.target as HTMLButtonElement)
            if (i >= 0) btns[(i + (e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1) + btns.length) % btns.length]?.focus()
          }
        }}>
        <SiarrWordmark className="auth-wordmark" />
        <h1 className="auth-heading">Something went wrong</h1>
        <p className="auth-error">{err.name}: {err.message}</p>
        <div className="auth-footer">
          <button type="button" className="tv-btn-primary" autoFocus
            onClick={() => this.setState({ error: null })}>
            Try again
          </button>
          <button type="button" className="auth-ghost-btn"
            onClick={() => window.location.reload()}>
            Reload app
          </button>
        </div>
      </section>
    </main>
  }
}

function serverHostLabel(url: string) {
  try {
    const parsed = new URL(url)
    const path = parsed.pathname.replace(/\/+$/, '')
    return (parsed.protocol === 'http:' ? 'http://' : '') + parsed.host + path
  } catch {
    return url.replace(/^https?:\/\//i, '').replace(/\/+$/, '')
  }
}

function PlaybackTransition({ onCancel }: { onCancel: () => void }) {
  const [showLogo, setShowLogo] = useState(false)
  const rootRef = useRef<HTMLElement>(null)

  useEffect(() => {
    rootRef.current?.focus({ preventScroll: true })
    const timer = window.setTimeout(() => setShowLogo(true), 250)
    return () => window.clearTimeout(timer)
  }, [])

  return <main ref={rootRef} className="vod-transition" tabIndex={-1} aria-busy="true"
    onKeyDown={e => {
      if (isBackKey(e)) {
        e.preventDefault()
        e.stopPropagation()
        if (!e.repeat) onCancel()
      }
    }}>
    {showLogo && <SiarrWordmark animate className="vod-transition-logo" />}
  </main>
}

function App() {
  const p = useProbe(
    tvDevice,
    'web',
    tvVideoSupport,
    webAccountStorage,
    async profile => {
      await Promise.all([
        webGuideStorage.remove(profile),
        webGuideStore.forget(guideOwner(profile, true)).catch(() => undefined),
        webGuideStore.forget(guideOwner(profile, false)).catch(() => undefined)
      ])
    },
    {
      groupedSaved: true,
      playerDefaults: tvRuntime === 'tizen' ? tizenPlayerSettings : defaultPlayerSettings,
      webCapabilities: tvCaps,
      removeArtwork: removeScopeArtwork
    }
  )

  const tv = useIptv(
    p.client,
    webGuideStorage,
    webAccountStorage,
    readWebXmltv,
    p.foreground,
    webGuideStore,
    p.foreground,
    true,
    hasAvPlay()
  )

  const artworkIdle = p.cacheActive && !tv.visible && !tv.mediaActive && !p.discover.visible
    && !p.library.loading && !p.library.detail && !p.library.expanded && !p.library.hubRefreshing
  const artwork = useTvArtworkCache(p.mediaCache, p.library.rows, p.library.playerSettings, artworkIdle)

  const { server, address, protocol, setServer, resetServer, toggleProtocol } = useServerAddress()
  const [automatic, setAutomatic] = useState(p.canRemember)
  const remember = p.canRemember && automatic ? 'automatic' as const : 'session' as const
  const rememberRef = useRef(remember)
  rememberRef.current = remember

  const [form, setForm] = useState(false)
  const [verifiedServer, setVerifiedServer] = useState<ProbedServer>()
  const [probing, setProbing] = useState(false)
  const [probeError, setProbeError] = useState('')
  const probeAbort = useRef<AbortController | undefined>(undefined)
  const [username, setUsername] = useState('')
  const [removing, setRemoving] = useState('')
  const password = useRef<HTMLInputElement>(null)
  const [openSettingsTab, setOpenSettingsTab] = useState<SettingsTab | null>(null)
  const [discoverScene, setDiscoverScene] = useState<DiscoverScene>({})

  useEffect(() => initTvInputMode(), [])
  useEffect(() => () => { probeAbort.current?.abort() }, [])

  // Sync Animations setting ('on' | 'off') onto <html> so CSS applies cleanly across all TV views.
  const animMode = p.library.playerSettings.animations
  useEffect(() => {
    const html = document.documentElement
    html.classList.remove('tv-anim-full', 'tv-anim-reduced', 'tv-anim-on', 'tv-anim-off')
    html.classList.add('tv-anim-' + animMode)
  }, [animMode])

  // Dismiss first-run welcome state silently (no poster-size popup on TV-Web).
  useEffect(() => {
    if (p.client && p.newProfile) p.finishSetup()
  }, [p.client, p.newProfile, p.finishSetup])

  // Record core session/playback/surface diagnostics for Settings -> App diagnostics.
  useEffect(() => {
    const diag = p.client?.diagnostics
    if (!diag) return
    diag.record('session')
    diag.setDebug(isTvDebugEnabled())
    return () => {
      diag.stop()
      clearTvLogs()
    }
  }, [p.client])

  useEffect(() => {
    const diag = p.client?.diagnostics
    if (!diag || !p.stream) return
    diag.record('playback')
    diag.record(p.stream.hls ? 'hls' : 'direct')
    return () => diag.record('ended')
  }, [p.client, p.stream?.playerKey])

  useEffect(() => { if (tv.visible) p.client?.diagnostics.record('live') }, [p.client, tv.visible])
  useEffect(() => { if (p.discover.visible) p.client?.diagnostics.record('discover'); else setDiscoverScene({}) }, [p.client, p.discover.visible])
  useEffect(() => { if (p.library.rows.length) p.client?.diagnostics.record('hub') }, [p.client, p.library.tab, !!p.library.rows.length])

  // Keep useProbe aware when Live TV is active so hub background refresh pauses while streaming TV
  useEffect(() => {
    p.setLiveActive(tv.visible)
  }, [tv.visible, p.setLiveActive])

  useEffect(() => {
    if (p.client) {
      probeAbort.current?.abort()
      probeAbort.current = undefined
      setProbing(false)
      setProbeError('')
      setVerifiedServer(undefined)
      setForm(false)
      resetServer()
      setUsername('')
      setRemoving('')
    }
  }, [p.client])

  useEffect(() => {
    const visibility = () => {
      p.setForeground(!document.hidden)
      if (document.hidden) document.querySelector('video')?.pause()
    }
    visibility()
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('pagehide', p.leavePage)
    return () => {
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('pagehide', p.leavePage)
    }
  }, [p.leavePage, p.setForeground])

  async function runProbe(targetServer: string) {
    if (!targetServer.trim() || probing || p.busy) return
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

  function changeServer() {
    probeAbort.current?.abort()
    probeAbort.current = undefined
    setProbing(false)
    setProbeError('')
    p.cancelLogin()
    p.clearMessage()
    if (password.current) password.current.value = ''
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
    if (password.current) password.current.value = ''
    setVerifiedServer(undefined)
    setForm(false)
  }

  const stream = p.stream
  const choice = p.versionChoice

  // Build active surface (Discover or Live TV) mounted INSIDE the persistent Library shell
  const surface = useMemo<TvSurface | undefined>(() => {
    if (!p.client) return undefined
    if (tv.visible) {
      const ch = tv.grid.details?.channel ?? tv.channels.find(c => c.id === tv.playing?.id) ?? tv.channels[0]
      return {
        id: 'live',
        fullscreen: tv.fullscreen && !!tv.playing,
        channel: ch ? { brand: ch.brand } : undefined,
        close: () => { tv.close() },
        content: <LiveTv tv={tv} bufferSize={p.library.playerSettings.bufferSize} openSettings={() => setOpenSettingsTab('liveTv')} />
      }
    }
    if (p.discover.visible) {
      return {
        id: 'discover',
        close: () => p.discover.close(),
        activeCard: discoverScene.card,
        backdropUri: discoverScene.backdropUri,
        backdropDetail: discoverScene.detail,
        content: <Discover d={p.discover} settings={p.library.playerSettings} onSceneChange={setDiscoverScene} />
      }
    }
    return undefined
  }, [p.client, tv, p.discover, p.library.playerSettings, discoverScene])

  // 1) Restoring saved session splash
  if (p.restoring) {
    return <main className="auth-screen"><SiarrWordmark animate /></main>
  }

  // 2) Active VOD Playback (Tizen AVPlay / WebOS HTML5 + hls.js)
  if (p.client && stream) {
    return <TvPlayer
      key={stream.playerKey}
      stream={stream}
      finish={p.finish}
      frameReady={p.frameReady}
      episode={p.episode}
      busy={p.busy}
      message={p.message}
      selectTrack={p.selectTrack}
    />
  }

  // 3) Seamless playback transition (black -> 250ms shimmer wordmark, Back cancels)
  if (p.client && p.transitioning) {
    return <PlaybackTransition onCancel={p.cancelTransition} />
  }

  // 4) Signed-in Persistent TV Shell (Library + Discover surface + Live TV surface + Settings Drawer)
  if (p.client && !choice) {
    return <Library
      client={p.client}
      library={p.library}
      discover={() => {
        if (tv.visible) tv.close()
        p.discover.showBrowse()
      }}
      linked={p.discover.linked}
      liveConfigured={tv.configured}
      live={() => {
        if (p.discover.visible && !p.discover.close()) return
        tv.open()
      }}
      iptv={tv}
      surface={surface}
      openSettingsTab={openSettingsTab}
      onClearSettingsTab={() => setOpenSettingsTab(null)}
      onRootBack={exitTvApp}
      connection={p.discover.connection}
      switchAccount={p.switchAccount}
      logout={p.logout}
      user={p.activeUser?.user ?? p.serverName}
      portrait={p.activeUser?.portrait}
      server={p.serverName}
      approval={p.foreground && p.activeUser ? p.client.quickConnect : undefined}
      busy={p.busy}
      message={p.storageError || p.message}
      forceHls={p.forceHls}
      toggleHls={() => p.setForceHls(!p.forceHls)}
      artwork={artwork}
    />
  }

  // 5) Version Choice modal when a multi-version title has no saved pick
  if (p.client && choice) {
    return <main className="auth-screen">
      <section className="qm-panel" role="dialog" aria-modal="true" aria-label="Choose version"
        onKeyDown={e => {
          if (isBackKey(e)) { e.preventDefault(); p.cancelVersion(); return }
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault()
            const btns = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'))
            const i = btns.indexOf(e.target as HTMLButtonElement)
            if (i >= 0) btns[(i + (e.key === 'ArrowDown' ? 1 : -1) + btns.length) % btns.length]?.focus()
          }
        }}>
        <div className="qm-header">
          <h2>{choice.item.name}</h2>
          <span className="qm-sub">Choose version</span>
        </div>
        <div className="qm-list">
          {choice.versions.map((version, i) => (
            <button key={version.id} type="button" className="qm-list-btn" disabled={p.busy}
              autoFocus={choice.lastId ? choice.lastId === version.id : i === 0}
              onClick={() => p.play(choice.item, version.id)}>
              <span>{version.label}</span>
              {choice.lastId === version.id && <span className="qm-badge">Last played</span>}
            </button>
          ))}
        </div>
        {p.message && <p className="qm-error" role="status">{p.message}</p>}
        <div className="qm-footer">
          <button type="button" className="qm-cancel-btn" disabled={p.busy} onClick={p.cancelVersion}>Cancel</button>
        </div>
      </section>
    </main>
  }

  // 6) Signed-out Minimalist 2-Step Login / Profile Picker
  const showProfiles = !p.client && p.profiles.length > 0 && !form && !verifiedServer && !probing && !p.authenticating

  return <main className="auth-screen">
    <section className="auth-minimal" onKeyDown={event => {
      const target = event.target as HTMLElement
      const inInput = target.tagName === 'INPUT'
      if (isBackKey(event, !inInput)) {
        event.preventDefault()
        if (event.repeat) return
        if (removing) { setRemoving(''); return }
        if (probing) { probeAbort.current?.abort(); setProbing(false); return }
        if (p.authenticating) { p.cancelLogin(); return }
        if (verifiedServer) { changeServer(); return }
        if (form && p.profiles.length) { backToProfiles(); return }
        exitTvApp()
        return
      }
      if (target instanceof HTMLButtonElement && target.type === 'button' && isOkKey(event)) {
        event.preventDefault()
        if (!event.repeat) target.click()
        return
      }
      const up = event.key === 'ArrowUp' || event.keyCode === 38
      if (!up && event.key !== 'ArrowDown' && event.keyCode !== 40) return
      const elements = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:enabled, input:enabled'))
      const i = elements.indexOf(target)
      if (i >= 0) {
        event.preventDefault()
        elements[(i + (up ? -1 : 1) + elements.length) % elements.length]?.focus()
      }
    }}>
      <SiarrWordmark />
      {showProfiles ? <>
        <h1 className="auth-heading">Select user</h1>
        {p.storageError && <p className="auth-error" role="alert">{p.storageError}</p>}
        {p.message && <p className="auth-error" role="status">{p.message}</p>}
        <div className="auth-profiles">
          {p.profiles.map((profile, idx) => <nav key={profile.key} aria-label={profile.name} className="auth-profile-row">
            <button type="button" className="auth-profile-btn" autoFocus={idx === 0} disabled={p.busy} onClick={() => {
              if (profile.connected) void p.resume(profile.key)
              else {
                setServer(profile.server)
                setUsername(profile.user)
                if (password.current) password.current.value = ''
                setForm(true)
                void runProbe(profile.server)
              }
            }}>{profile.user} · {profile.name}<span>{profile.connected ? 'Resume' : 'Sign in'}</span></button>
            <button type="button" className="auth-ghost-btn" disabled={p.busy} onClick={() => {
              if (removing !== profile.key) return setRemoving(profile.key)
              setRemoving('')
              resetServer()
              setUsername('')
              void p.removeAccount(profile.key)
            }}>{removing === profile.key ? 'Confirm remove' : 'Remove'}</button>
            {removing === profile.key && <button type="button" className="auth-ghost-btn" onClick={() => setRemoving('')}>Cancel</button>}
          </nav>)}
        </div>
        <div className="auth-footer">
          <button type="button" className="auth-ghost-btn" disabled={p.busy} onClick={() => {
            resetServer()
            setUsername('')
            setProbeError('')
            setForm(true)
          }}>Add account</button>
        </div>
      </> : verifiedServer ? <>
        <p className="auth-host">{serverHostLabel(verifiedServer.server)}</p>
        <h1 className="auth-heading">Sign in</h1>
        <div className={'auth-columns' + (verifiedServer.quickConnect ? '' : ' auth-columns--single')}>
          {verifiedServer.quickConnect && <div className="auth-col">
            <h2>Quick Connect</h2>
            <button type="button" className="auth-code-pill"
              disabled={p.busy || p.quickLoading || (!p.quickError && !!p.code)}
              onClick={() => p.startQuickConnect(verifiedServer.server, () => rememberRef.current)}
              aria-label={p.code ? 'Quick Connect code ' + p.code : 'Retry Quick Connect'}>
              <span aria-live="polite">{p.code || (p.quickLoading ? '…' : 'Retry')}</span>
            </button>
            {p.quickError && <p className="auth-hint" role="status">{p.quickError}</p>}
          </div>}
          <div className="auth-col">
            <h2>Log In</h2>
            <form className="auth-login-row" onSubmit={event => {
              event.preventDefault()
              if (p.busy || !username.trim()) return
              void p.login({ server: verifiedServer.server, username, password: password.current?.value ?? '' }, remember)
              if (password.current) password.current.value = ''
            }}>
              <div className="auth-login-inputs">
                <input className="auth-pill-input" name="username" placeholder="Username" aria-label="Username"
                  autoFocus autoComplete="username" required autoCapitalize="none" autoCorrect="off" spellCheck={false}
                  disabled={p.busy} value={username} onChange={event => setUsername(event.target.value)} />
                <input ref={password} className="auth-pill-input" name="password" type="password" placeholder="Password"
                  aria-label="Password" autoComplete="current-password" disabled={p.busy} />
              </div>
              <button type="submit" className="auth-tall-arrow" aria-label="Sign in" disabled={p.busy || !username.trim()}>
                {p.authenticating ? '…' : '→'}
              </button>
            </form>
          </div>
        </div>
        {/^http:\/\//i.test(verifiedServer.server) && <p className="auth-hint" role="status">HTTP sends sign-in details unencrypted.</p>}
        {(p.storageError || p.message) && <p className="auth-error" role="status">{[p.storageError, p.message].filter(Boolean).join(' ')}</p>}
        <div className="auth-footer">
          <button type="button" className="auth-ghost-btn" disabled={p.busy} onClick={changeServer}>Change server</button>
          {p.canRemember && <button type="button" className="auth-ghost-btn" aria-pressed={remember === 'automatic'}
            disabled={p.busy} onClick={() => setAutomatic(value => !value)}>
            {remember === 'automatic' ? 'Auto sign-in' : 'Session only'}
          </button>}
          {p.profiles.length > 0 && <button type="button" className="auth-ghost-btn" disabled={p.busy} onClick={backToProfiles}>Profiles</button>}
        </div>
      </> : <>
        <h1 className="auth-heading">Connect Server</h1>
        <form className="auth-connect-row" onSubmit={event => {
          event.preventDefault()
          void runProbe(server)
        }} onKeyDown={event => {
          const target = event.target
          if (target instanceof HTMLInputElement &&
              (event.key === 'ArrowLeft' || event.keyCode === 37) && !event.shiftKey &&
              target.selectionStart === 0 && target.selectionEnd === 0) {
            event.preventDefault()
            event.currentTarget.querySelector<HTMLButtonElement>('.auth-protocol-pill')?.focus()
          } else if (target instanceof HTMLButtonElement && target.classList.contains('auth-protocol-pill') &&
              (event.key === 'ArrowRight' || event.keyCode === 39)) {
            event.preventDefault()
            event.currentTarget.querySelector('input')?.focus()
          }
        }}>
          <button type="button" className="auth-protocol-pill" disabled={probing || p.busy} onClick={() => toggleProtocol()}
            aria-label={protocol + '://, switch to ' + (protocol === 'https' ? 'HTTP' : 'HTTPS')}>{protocol}://</button>
          <input id="server-address" className="auth-pill-input auth-server-input" name="server" type="text" inputMode="url"
            placeholder="Server URL" aria-label="Server URL" autoFocus required autoCapitalize="none" autoCorrect="off" spellCheck={false}
            disabled={probing || p.busy} aria-describedby={protocol === 'http' ? 'http-hint' : undefined}
            value={address} onChange={event => { setServer(event.target.value); if (probeError) setProbeError('') }} />
          <button type="submit" className="auth-circle-arrow" aria-label="Connect to server" disabled={probing || p.busy || !server.trim()}>
            {probing ? '…' : '→'}
          </button>
        </form>
        {protocol === 'http' && <p id="http-hint" className="auth-hint" role="status">HTTP sends sign-in details unencrypted.</p>}
        {(p.storageError || probeError || p.message) && <p className="auth-error" role="status">{[p.storageError, probeError, p.message].filter(Boolean).join(' ')}</p>}
        {p.profiles.length > 0 && <div className="auth-footer">
          <button type="button" className="auth-ghost-btn" disabled={probing || p.busy} onClick={backToProfiles}>Back to profiles</button>
        </div>}
      </>}
    </section>
  </main>
}

createRoot(document.getElementById('root')!).render(<TvErrorBoundary><App /></TvErrorBoundary>)
