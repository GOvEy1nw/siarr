import { parseWallSettings, type WallSettings } from './wall.ts'
import { useIssueMenu } from './useIssueMenu.ts'
import { useDiscover } from './useDiscover.ts'
import { layoutKey } from './layout.ts'
import { cardAction, mergeSearch, type Card, type Shelf } from './library.ts'
import { useLibrary } from './useLibrary.ts'
import type { DeviceAudio, MovieStart } from './movieOptions.ts'
import { profileStore } from './profileStore.ts'
import { rollingLibrary } from './rollingLibrary.ts'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useEpisode } from './useEpisode.ts'
import { isAxiosError } from 'axios'
import { defaultPlayerSettings, parsePlayerSettings, type PlayerSettings } from './controls.ts'
import { automaticAccount, canRestore, failedPin, protectedAccount, storedAccounts, type Access, accountKey, accountsKey, playbackPicksKey, pickerItem, playerSettingsKey, wallSettingsKey, profileKey, saveAccount, savedAccounts, type Account, type Remember } from './accounts.ts'
import { probeServer as probeJellyfinServer, revokeSession, signIn, SignInError, type ProbedServer, type SignIn } from './authentication.ts'
import type { IptvStorage } from './iptvPreferences.ts'
import { buildClient, BitrateLimitError, AudioConversionError, HdrConversionError, type Client, type Stream, type Title, type TrackSelection, type Platform, type VideoSupport, type VersionChoice, type WebCapabilities } from './index.ts'

type Current = () => boolean
export type PlaybackFailure = 'access' | 'network' | 'decode' | 'timeout' | 'mpv' | 'audio' | 'track'
const playbackErrors: Record<PlaybackFailure, string> = {
  access: 'Jellyfin denied access. Sign in again or check playback permissions.',
  network: 'Cannot reach the stream. Check the network and try again.',
  mpv: 'Could not play the selected audio track.',
  track: 'Could not verify the selected audio track.',
  audio: 'Dolby Digital output failed. Enable FFmpeg or choose another audio track.',
  decode: 'Playback failed. Check the file format and conversion settings.',
  timeout: 'No video frame arrived in 20 seconds. Check the connection or try another version.'
}

export function splitSearchRows(localItems: Card[], discoverItems: Card[] = []): Shelf[] {
  const movies = localItems.filter(item => !item.discovery && (item.type === 'Movie' || item.type === 'Video' || item.type === 'BoxSet'))
  const shows = localItems.filter(item => !item.discovery && (item.type === 'Series' || item.type === 'Season'))
  const episodes = localItems.filter(item => !item.discovery && item.type === 'Episode')
  return [
    ...(movies.length ? [{ id: 'search-movies', label: 'Movies', items: movies }] : []),
    ...(shows.length ? [{ id: 'search-shows', label: 'Shows', items: shows }] : []),
    ...(episodes.length ? [{ id: 'search-episodes', label: 'Episodes', wide: true, items: episodes }] : []),
    ...(discoverItems.length ? [{ id: 'search-discover', label: 'Discover', items: discoverItems }] : [])
  ]
}

export function useProbe(device: string, platform: Platform = 'web', supports?: VideoSupport,
  vault?: IptvStorage, removeGuides?: (profile: string) => Promise<void>,
  deviceSettings?: {
    audio?: (value: PlayerSettings) => Promise<DeviceAudio>
    pin?: (scope: string, verifier: string | null) => Promise<string>
    playerDefaults?: PlayerSettings
    groupedSaved?: boolean
    episodePlayers?: () => Promise<{ id: string; name: string }[]>
    libass?: boolean
    mpv?: boolean
    selectFileAudio?: boolean
    webCapabilities?: WebCapabilities
    removeArtwork: (scope: string) => Promise<void>
  }) {
  const [liveActive, setLiveActive] = useState(false)
  const [mediaCache, setMediaCache] = useState<{
    scope: string; server: string; storage: ReturnType<typeof profileStore>; library: ReturnType<typeof rollingLibrary>
  }>()
  const [forceHls, setForceHls] = useState(false)
  const active = useRef<Stream | undefined>(undefined)
  const [client, setClient] = useState<Client>()
  const [revision, setRevision] = useState(0)
  const [versionChoice, setVersionChoice] = useState<VersionChoice>()
  const [stream, setStream] = useState<Stream>()
  const [transitioning, setTransitioning] = useState(false)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)

  const records = useRef<Account[]>([])
  const [profiles, setProfiles] = useState<ReturnType<typeof pickerItem>[]>([])
  const [walls, setWalls] = useState<WallSettings>({})
  const wallWrites = useRef(Promise.resolve())
  const pickWrites = useRef(Promise.resolve())
  const playerDefaults = deviceSettings?.playerDefaults ?? defaultPlayerSettings
  const [playerSettings, setPlayerSettings] = useState(playerDefaults)
  const [newProfile, setNewProfile] = useState(false)
  const [choosingProfile, setChoosingProfile] = useState(false)
  const pickOwner = useRef<Client | undefined>(undefined)
  const [activeProfile, setActiveProfile] = useState<string>()
  const [loaded, setLoaded] = useState(!vault)
  const [storageError, setStorageError] = useState('')
  const [serverName, setServerName] = useState('')
  const [code, setCode] = useState('')
  const [quickLoading, setQuickLoading] = useState(false)
  const [quickError, setQuickError] = useState('')
  const [authenticating, setAuthenticating] = useState(false)
  const lookup = useRef<AbortController | undefined>(undefined)
  const auth = useRef<AbortController | undefined>(undefined)
  const quickAuth = useRef<AbortController | undefined>(undefined)
  const generation = useRef(0)
  const [foreground, setForeground] = useState(true)
  const stopping = useRef(Promise.resolve())
  const release = useCallback((leavingPage = false) => {
    auth.current?.abort()
    quickAuth.current?.abort()
    quickAuth.current = undefined
    lookup.current?.abort()
    generation.current++
    lock.current = false
    if (active.current) stopping.current = active.current.stop(leavingPage)
    active.current = undefined
  }, [])
  useEffect(() => release, [release])

  const leavePage = useCallback(() => {
    release(true)
    setCode('')
    setQuickLoading(false)
    setQuickError('')
    setAuthenticating(false)
    setStream(undefined)
    setTransitioning(false)
    setBusy(false)
  }, [release])

  const cancelTransition = useCallback(() => {
    release()
    setTransitioning(false)
    setBusy(false)
  }, [release])

  async function run(action: (current: Current) => Promise<void>, failure: string) {
    if (lock.current) return
    const token = generation.current
    const current = () => token === generation.current
    lock.current = true
    setBusy(true)
    setMessage('')
    try {
      await action(current)
    } catch (error) {
      if (!current()) return
      // HTTP and player errors can include signed URLs. Show only known messages.
      if (error instanceof SignInError) {
        setMessage(error.message)
      } else if (client && isAxiosError(error) && [401, 403].includes(error.response?.status ?? 0)) {
        setMessage(playbackErrors.access)
      } else if (isAxiosError(error) && !error.response) {
        setMessage(playbackErrors.network)
      } else if (error instanceof BitrateLimitError) {
        setMessage('No stream available within the bitrate limit. Raise Maximum bitrate in Player settings or choose another version.')
      } else if (error instanceof HdrConversionError) {
        setMessage('HDR playback unavailable. Allow Jellyfin video conversion or choose an SDR version.')
      } else if (error instanceof AudioConversionError) {
        setMessage(platform === 'android' && playerSettings.audioDecoder === 'disabled'
          ? 'No compatible audio track. Try enabling FFmpeg in Audio output or choose another version.'
          : 'No compatible audio track. Try another version or check Jellyfin audio conversion permissions.')
      } else {
        setMessage(failure)
      }
    } finally {
      if (current()) {
        lock.current = false
        setBusy(false)
      }
    }
  }

  function displayAccounts(next: Account[]) {
    records.current = next
    setProfiles(next.map(pickerItem))
  }

  async function persist(next: Account[]) {
    displayAccounts(next)
    if (!vault || storageError) return
    try {
      await vault.write(accountsKey, storedAccounts(next))
    } catch {
      setStorageError('Device storage failed. Changes to saved accounts may not survive a restart.')
    }
  }

  function forgetToken(key: string) {
    return persist(records.current.map(entry => accountKey(entry.session) === key
      ? { ...entry, remember: entry.remember === 'session' ? 'session' : 'saved', session: { ...entry.session, token: '' } }
      : entry))
  }

  const stopQuickConnect = useCallback(() => {
    quickAuth.current?.abort()
    quickAuth.current = undefined
    setCode('')
    setQuickLoading(false)
    setQuickError('')
  }, [])

  function cancelLogin() {
    stopQuickConnect()
    if (!auth.current) return
    release()
    auth.current = undefined
    setServerName('')
    setAuthenticating(false)
    setBusy(false)
  }

  const probeServer = useCallback((inputServer: string, signal: AbortSignal): Promise<ProbedServer> => {
    setMessage('')
    return probeJellyfinServer(inputServer, device, signal)
  }, [device])

  // A protection change is effective only once the encrypted account record is durable.
  async function writeAccess(entry: Account, current: Current) {
    if (!vault || storageError) throw new Error('Account storage unavailable')
    const next = records.current.map(item => accountKey(item.session) === accountKey(entry.session) ? entry : item)
    await vault.write(accountsKey, storedAccounts(next))
    if (current()) displayAccounts(next)
  }

  async function verifyPin(entry: Account, current: Current) {
    if (!entry.lock) return true
    if (entry.lock === 'login' || !deviceSettings?.pin || !vault || storageError) return false
    const key = accountKey(entry.session)
    const result = await deviceSettings.pin(key, entry.lock.verifier)
    if (!current() || result === 'cancel') return false
    if (result === 'ok') return true
    if (result === 'signin') {
      await forgetToken(key)
      if (key === activeProfile) clearAccount()
      setMessage('Select this profile to sign in with Jellyfin and reset its PIN.')
      return false
    }
    if (result !== 'wrong') throw new Error('PIN unavailable')
    const next = failedPin(entry)
    try { await writeAccess(next, current) }
    catch {
      setStorageError('Could not save PIN attempts. Sign in with Jellyfin instead.')
      return false
    }
    if (next.lock === 'login' && key === activeProfile) clearAccount()
    setMessage(next.lock === 'login' ? 'Too many attempts. Sign in with Jellyfin.'
      : 'Incorrect PIN. ' + (2 - entry.lock.failures) + (entry.lock.failures ? ' attempt left.' : ' attempts left.'))
    return false
  }

  function changeAccess(mode: Access) {
    return run(async current => {
      const entry = records.current.find(item => accountKey(item.session) === activeProfile)
      if (!entry || !client || !activeProfile || entry.remember === 'session' || !deviceSettings?.pin) return
      if (entry.lock && entry.lock !== 'login' && !await verifyPin(entry, current)) return
      if (!current()) return
      const verifier = mode === 'pin' ? await deviceSettings.pin(activeProfile, null) : undefined
      if (!current() || verifier === 'cancel') return
      await writeAccess(protectedAccount(entry, mode, verifier), current)
    }, 'Profile access could not be saved. Try again.')
  }

  async function completeSignIn(
    result: Awaited<ReturnType<typeof signIn>>,
    remember: Remember,
    current: Current,
    restored?: Account
  ) {
    stopQuickConnect()
    const { api, session, ...options } = result
    const next = buildClient(api, session.userId, options, platform, supports,
      vault && remember !== 'session' ? {
        serverId: session.serverId,
        read: key => vault.read(key),
        write: (key, value) => vault.write(key, value),
        remove: key => vault.write(key, null)
      } : undefined, deviceSettings?.libass, deviceSettings?.webCapabilities)
    if (!current()) {
      if (!restored) await next.logout()
      return
    }
    const profile = accountKey(session)
    const previous = records.current.find(item => accountKey(item.session) === profile)
    // Fresh server authentication can reset a forgotten PIN. A sign-in requirement persists.
    const access = previous?.lock === 'login' ? 'login' as const
      : restored?.lock && restored.lock !== 'login' ? { ...restored.lock, failures: 0 } : undefined
    if (access && remember !== 'session') remember = 'saved'
    const storage = remember === 'session' ? undefined : vault
    const key = playbackPicksKey(profile)
    const [settings, wallSettings, savedPicks] = await Promise.all([
      storage ? storage.read(playerSettingsKey(profile)).catch(() => undefined) : null,
      storage ? wallWrites.current.then(() => storage.read(wallSettingsKey(profile))).catch(() => null) : null,
      storage ? pickWrites.current.then(() => storage.read(key)).catch(() => undefined) : null,
      persist(saveAccount(records.current, { session, remember, lock: access }))
    ])
    if (!current()) return
    pickOwner.current = next
    // Leave unreadable preferences intact and continue with session-only choices.
    if (storage && savedPicks !== undefined) {
      next.picks.restore(savedPicks)
      next.picks.subscribe(() => {
        if (pickOwner.current !== next) return
        const value = next.picks.serialize()
        pickWrites.current = pickWrites.current.then(() => storage.write(key, value)).catch(() => {
          if (pickOwner.current === next) setMessage('Playback choices could not be saved on this device.')
        })
      })
    }
    const preferences = parsePlayerSettings(settings ?? null, playerDefaults)
    next.setTrackPreferences(preferences, deviceSettings?.mpv)
    next.setConvertHdr(preferences.convertHdr, preferences.hdrOverrides, preferences)
    if (deviceSettings?.audio) next.setLocalAudio(await deviceSettings.audio(preferences).catch(() => false), deviceSettings.selectFileAudio)
    if (!current()) return
    setMediaCache(storage ? {
      scope: profile, server: session.server, storage: profileStore(storage, profile),
      library: rollingLibrary(api, session.userId)
    } : undefined)
    next.setMaxBitrate(preferences.maxBitrate)
    setPlayerSettings(preferences)
    setWalls(parseWallSettings(wallSettings))
    setChoosingProfile(false)
    setForceHls(false)
    setNewProfile(!!storage && !previous && !restored && settings === null)
    setActiveProfile(profile)
    setClient(next)
  }

  function startQuickConnect(server: string, remember: Remember | (() => Remember) = 'session') {
    quickAuth.current?.abort()
    const controller = new AbortController()
    quickAuth.current = controller
    const token = generation.current
    const alive = () => token === generation.current && quickAuth.current === controller && !controller.signal.aborted
    setCode('')
    setQuickError('')
    setQuickLoading(true)
    void (async () => {
      try {
        const result = await signIn({ server, quick: true }, device, controller.signal,
          name => { if (alive()) setServerName(name) },
          value => { if (alive()) { setCode(value); setQuickLoading(false) } })
        if (!alive() || lock.current) {
          void revokeSession(result.session, device).catch(() => {})
          return
        }
        lock.current = true
        setBusy(true)
        setMessage('')
        try {
          const chosen = typeof remember === 'function' ? remember() : remember
          await completeSignIn(result, chosen, () => token === generation.current)
        } catch (error) {
          if (token === generation.current) {
            setMessage(error instanceof SignInError ? error.message : 'Quick Connect could not complete sign-in.')
          }
        } finally {
          if (token === generation.current) {
            lock.current = false
            setBusy(false)
          }
        }
      } catch (error) {
        if (!alive()) return
        quickAuth.current = undefined
        setQuickLoading(false)
        setCode('')
        setQuickError(error instanceof SignInError ? error.message : 'Quick Connect unavailable. Retry or sign in with password.')
      }
    })()
  }

  function login(input: SignIn, remember: Remember = 'session') {
    return run(async current => {
      let restored: Account | undefined
      if ('restore' in input) {
        restored = records.current.find(item => item.session === input.restore)
        if (!restored || !canRestore(restored) || !await verifyPin(restored, current) || !current()) return
      }
      const controller = new AbortController()
      auth.current = controller
      setAuthenticating(true)
      if ('quick' in input && input.quick) setCode('')
      setServerName('')
      let result
      try {
        result = await signIn(input, device, controller.signal,
          name => { if (current()) setServerName(name) },
          value => { if (current()) setCode(value) })
      } catch (error) {
        if (current() && 'restore' in input && error instanceof SignInError && error.reason === 'expired') {
          const key = accountKey(input.restore)
          if (key === activeProfile) clearAccount()
          await forgetToken(key)
        }
        throw error
      } finally {
        if (current()) {
          auth.current = undefined
          setAuthenticating(false)
          if ('quick' in input && input.quick) setCode('')
        }
      }
      await completeSignIn(result, remember, current, restored)
    }, 'Check the server address, network and credentials.')
  }

  function resume(key: string) {
    const entry = records.current.find(item => accountKey(item.session) === key)
    if (entry && canRestore(entry)) return login({ restore: entry.session }, entry.remember)
  }

  useEffect(() => {
    if (!vault) return
    let disposed = false
    void vault.read(accountsKey).then(value => {
      if (disposed) return
      const list = savedAccounts(value)
      displayAccounts(list)
      const automatic = automaticAccount(list)
      if (automatic) return login({ restore: automatic.session }, 'automatic')
    }).catch(() => {
      if (!disposed) setStorageError('Saved accounts are unavailable. You can still sign in for this session.')
    }).finally(() => { if (!disposed) setLoaded(true) })
    return () => { disposed = true }
  }, [vault])

  async function savePlayerSettings(value: PlayerSettings) {
    const account = records.current.find(entry => accountKey(entry.session) === activeProfile)
    if (!account || !activeProfile || lock.current) return false
    const token = generation.current
    if (account.remember !== 'session') {
      if (!vault) return false
      try { await vault.write(playerSettingsKey(activeProfile), JSON.stringify(value)) }
      catch { return false }
    }
    if (token !== generation.current) return false
    if (deviceSettings?.audio && (playerSettings.audioOutput !== value.audioOutput || playerSettings.centreBoostDb !== value.centreBoostDb ||
      playerSettings.audioDecoder !== value.audioDecoder || playerSettings.av1Mode !== value.av1Mode || playerSettings.matchRate !== value.matchRate || playerSettings.matchResolution !== value.matchResolution)) {
      const enabled = await deviceSettings.audio(value).catch(() => false)
      if (token !== generation.current) return false
      client?.setLocalAudio(enabled, deviceSettings.selectFileAudio)
    }
    client?.setTrackPreferences(value, deviceSettings?.mpv)
    client?.setConvertHdr(value.convertHdr, value.hdrOverrides, value)
    client?.setMaxBitrate(value.maxBitrate)
    setPlayerSettings(value)
    return true
  }

  function saveWalls(next: WallSettings) {
    const account = records.current.find(entry => accountKey(entry.session) === activeProfile)
    if (!activeProfile || !account) return
    setWalls(next)
    if (vault && account.remember !== 'session') {
      const token = generation.current
      wallWrites.current = wallWrites.current.then(() =>
        vault.write(wallSettingsKey(activeProfile), JSON.stringify(next))
      ).catch(() => {
        if (generation.current === token) setMessage('Sort and filter changes will only apply to this session.')
      })
    }
  }

  function removeAccount(key: string) {
    return run(async () => {
      const entry = records.current.find(item => accountKey(item.session) === key)
      if (!entry || (client && !choosingProfile)) return
      if (key === activeProfile) clearAccount()
      const profile = profileKey(entry.session)
      const removed = await Promise.allSettled([
        removeGuides?.(profile),
      deviceSettings?.removeArtwork(key),
      vault && (mediaCache?.scope === key ? mediaCache.storage : profileStore(vault, key)).remove(),
        vault?.write(playerSettingsKey(key), null),
        wallWrites.current.then(() => vault?.write(wallSettingsKey(key), null)),
        pickWrites.current.then(() => vault?.write(playbackPicksKey(key), null)),
        vault?.write(layoutKey(entry.session.server, entry.session.userId, entry.session.serverId), null),
        vault?.write(JSON.stringify(['manual-v1', profile]), null)
      ])
      const partial = removed.some(result => result.status === 'rejected')
      if (partial) {
        await forgetToken(key)
        setMessage('Signed out locally. Could not remove account data. Retry removal when device storage is available.')
      } else await persist(records.current.filter(item => item !== entry))
      if (entry.session.token) {
        try { await revokeSession(entry.session, device) }
        catch { if (!partial) setMessage('Account removed locally. Server sign-out could not be confirmed.') }
      }
    }, 'Could not remove all saved data. Try again.')
  }

  const reportError = (current: Current) => () => current() && setMessage('Jellyfin did not confirm a session update or cleanup.')
  const cancelVersion = () => {
    if (lock.current) return
    setVersionChoice(undefined)
    setMessage('')
  }

  async function open(current: Current, title: Title, versionId?: string, start?: MovieStart) {
    if (!client || active.current) return
    let selectedVersion = versionChoice
    if ((title.versionCount ?? 1) > 1 && !versionId && !start) {
      const choice = await client.versions(title)
      if (!current()) return
      if (!choice.lastId) {
        setVersionChoice(choice)
        return
      }
      versionId = choice.lastId
      selectedVersion = choice
    }
    if (versionId && selectedVersion?.item.id !== title.id) return
    const opened = start ? await client.openMovie(title, start, reportError(current), forceHls) : versionId && selectedVersion
      ? await client.openVersion(selectedVersion, versionId, reportError(current), forceHls)
      : await client.open(title, reportError(current), forceHls)
    if (!current()) return opened.stop()
    active.current = opened
    setVersionChoice(undefined)
    setStream(opened)
  }
  const play = (title: Title, versionId?: string, start?: MovieStart) => run(current => {
    episode.begin()
    return open(current, title, versionId, start)
  }, start
    ? 'That playback selection is unavailable. Choose different tracks or refresh the library.' : versionId ? 'That version could not be played. Choose another or refresh the library.'
    : (title.versionCount ?? 1) > 1 ? 'Versions unavailable. Refresh the library.'
    : 'No compatible stream. This device may need video conversion enabled on Jellyfin.')

  const selectTrack = (change: TrackSelection) => run(async current => {
    if (!stream || active.current !== stream || !client) return
    const item = { ...stream.item, resume: stream.position }
    const followForced = change.onlyForced || (change.subtitle === undefined && stream.selection.onlyForced)
    const reselect = followForced || (stream.automaticSubtitles && change.audio !== undefined && change.subtitle === undefined)
    const localImage = stream.burn && stream.automaticAudio && change.burn === false &&
      stream.subtitleTracks.some(track => track.index === change.subtitle && track.embeddedImage)
    const requested = {
      audio: change.audio ?? (!localImage && (stream.hls || stream.requiresMpvAudio || stream.fileAudio) ? stream.selection.audio : undefined),
      onlyForced: followForced,
      libass: change.libass ?? (!reselect && change.subtitle === undefined && stream.selection.libass),
      subtitle: reselect ? undefined : change.subtitle ?? stream.selection.subtitle,
      burn: change.burn ?? (reselect ? undefined : change.subtitle === undefined ? stream.burn :
        stream.subtitleTracks.some(track => track.index === change.subtitle && track.serverOnly))
    }
    // Keep the current player alive if negotiation fails.
    const next = await client.open(item, reportError(current), stream.forceHls, stream.sourceId, requested, change)
    if (!current()) return next.stop()
    next.handoff(stream)
    active.current = next
    setStream(next)
  }, 'Track not changed. Check Jellyfin conversion permissions or choose another track.')

  const openSeriesRef = useRef<(seriesId: string, episodeId?: string) => void>(undefined)
  const applyPlaybackRef = useRef<(item: Title, position: number, ended: boolean) => void>(undefined)
  const finish = (failure?: PlaybackFailure, next?: Title, ended = false) => run(async current => {
    if (!stream || active.current !== stream) return
    const retrying = !!(client && ((failure === 'decode' && (!stream.hls || stream.canRetry)) || failure === 'mpv' || (failure === 'track' && stream.fileAudio) || (failure === 'audio' && stream.nativeAc3)))
    const seamless = !!next || retrying
    const finishedItem = stream.item
    const finishedPos = stream.position
    if (seamless) setTransitioning(true)
    active.current = undefined
    setStream(undefined)
    if (!retrying && !failure) {
      applyPlaybackRef.current?.(finishedItem, finishedPos, ended)
    }
    try {
      stopping.current = stream.stop()
      await stopping.current
      if (!current()) return
      if (retrying && client) {
        // A single renegotiation preserves the exact version and last playback position.
        const item = { ...stream.item, resume: stream.position, ...(failure === 'decode' ? { playWith: 'transcode' as const } : {}) }
        const stereo = failure === 'audio'
        const retry = await client.open(item, reportError(current), stream.forceHls, stream.sourceId,
          stream.selection, stream.intent, stereo ? 'stereo' : 'media3')
        if (!current()) return retry.stop()
        retry.handoff(stream)
        active.current = retry
        setStream(retry)
        setMessage(stereo ? 'Dolby Digital output unavailable. Playing in stereo.'
          : failure === 'track' ? 'Asking Jellyfin for the selected audio track.'
          : failure === 'mpv' ? 'Retrying the selected audio in ExoPlayer.' : 'Playback failed. Retrying with H.264 conversion.')
        return
      }
      if (next) {
        setRevision(value => value + 1)
        await open(current, next)
        return
      }
      if (failure) setMessage(playbackErrors[failure])
      else if (ended && stream.item.type === 'Episode' && stream.item.seriesId) {
        openSeriesRef.current?.(stream.item.seriesId, stream.item.id)
      }
      setRevision(value => value + 1)
    } finally {
      if (seamless && current()) setTransitioning(false)
    }
  }, next ? 'Could not open the selected episode. Refresh the library to try again.'
    : failure ? 'Playback failed. Check connection and transcoding permissions.' : 'Refresh to check saved progress.')

  const episode = {
    ...useEpisode(client, stream, busy || !foreground, playerSettings, (next, ended) => finish(undefined, next, ended)),
    playerSettings
  }

  const ready = useRef<Stream | undefined>(undefined)
  const frameReady = () => {
    if (stream && active.current === stream) ready.current = stream
  }
  useEffect(() => {
    if (!stream) ready.current = undefined
    if (!stream || !foreground || busy || ready.current === stream) return
    const timer = setTimeout(() => {
      if (active.current === stream && ready.current !== stream) void finish('timeout')
    }, 20_000)
    return () => clearTimeout(timer)
  }, [stream, busy, foreground])

  function clearAccount() {
    pickOwner.current = undefined
    setChoosingProfile(false)
    setVersionChoice(undefined)
    setForceHls(false)
    setTransitioning(false)
    setClient(undefined)
    setMediaCache(undefined)
    setActiveProfile(undefined)
    setPlayerSettings(playerDefaults)
    setWalls({})
    setServerName('')
  }

  // Keep the current library alive until the picker authenticates a different user.
  function chooseProfile() {
    if (!client || lock.current || active.current) return
    setMessage('')
    const entry = records.current.find(item => accountKey(item.session) === activeProfile)
    if (entry?.lock) {
      clearAccount()
      if (entry.lock === 'login') {
        void forgetToken(accountKey(entry.session))
        void client.logout().catch(() => {})
      }
      return
    }
    setChoosingProfile(true)
  }

  function cancelSwitch() {
    if (lock.current) return
    setMessage('')
    setChoosingProfile(false)
  }

  function leaveAccount(signOut: boolean) {
    // Sign out must also work while a library or playback request is in flight.
    release()
    setStream(undefined)
    setTransitioning(false)
    return run(async () => {
      clearAccount()
      if (signOut && activeProfile) await forgetToken(activeProfile)
      await stopping.current
      if (signOut) await client?.logout()
    }, 'Signed out locally. Server sign-out could not be confirmed.')
  }

  const cacheActive = !!client && foreground && !stream && !transitioning && !liveActive && !choosingProfile && !busy
  const hubCache = useMemo(() => mediaCache && { ...mediaCache.storage, active: cacheActive }, [mediaCache, cacheActive])
  const browse = useLibrary(client, (title, start) => play(title, undefined, start), revision, foreground, walls, saveWalls, playerSettings, hubCache, deviceSettings?.groupedSaved, deviceSettings?.episodePlayers)
  openSeriesRef.current = browse.openSeries
  applyPlaybackRef.current = browse.applyPlayback
  useEffect(() => () => lookup.current?.abort(), [foreground, browse.tab, browse.query, browse.expanded, browse.detail?.id])

  const [savingSearch, setSavingSearch] = useState(false)
  const [unsavedSearch, setUnsavedSearch] = useState<boolean>()
  useEffect(() => { setSavingSearch(false); setUnsavedSearch(undefined) }, [client])
  const searching = browse.tab === 'search'
  const discoveryEnabled = playerSettings.includeDiscover && !savingSearch && browse.searchType !== 'Episode'
  const discover = useDiscover(client, (item, searchKey) => {
    // A localized Jellyfin match may not appear in the original text search.
    browse.open(item, browse.person ? 'person-Discover' : browse.tab, searchKey ? 'discover:' + searchKey : item.id)
  }, searching && discoveryEnabled ? browse.query : '', browse.person)
  const preview = discover.linkedTitles?.slice(0, 15)
  const creditCards = preview && mergeSearch([], preview)
  const person = browse.person && creditCards ? { ...browse.person, rows: [...browse.person.rows, {
    id: 'person-Discover', label: 'Discover', items: creditCards,
    loading: false, error: '', more: (discover.linkedTitles?.length ?? 0) > creditCards.length,
    loadMore() {
      const last = creditCards[creditCards.length - 1]
      if (last) browse.focus(last, 'person-Discover')
      discover.showLinkedTitles(creditCards.length)
    }
  }] } : browse.person
  const matches = discover.matches
  const unified = searching && !browse.detail && discover.linked
  const remote = unified && discoveryEnabled && matches.items?.length
    ? matches.items.filter(item => !browse.searchType || (item.kind === 'movie' ? 'Movie' : 'Series') === browse.searchType)
    : undefined

  async function saveSearch(includeDiscover: boolean) {
    if (savingSearch) return
    const token = generation.current
    setSavingSearch(true)
    setUnsavedSearch(undefined)
    const saved = await savePlayerSettings({ ...playerSettings, includeDiscover })
    if (token !== generation.current) return
    // Never resume forwarding queries after a failed opt-out.
    if (!saved) {
      if (!includeDiscover) setPlayerSettings(current => ({ ...current, includeDiscover: false }))
      setUnsavedSearch(includeDiscover)
    }
    setSavingSearch(false)
  }

  function selectCard(item: Card, row = browse.tab, remotePlay = false) {
    if (!client || busy || browse.updating || !foreground) return
    if (item.discovery) {
      if (row === 'person-Discover' ? !preview?.includes(item.discovery) : !unified || !remote?.includes(item.discovery)) return
      browse.focus(item, row)
      discover.openSearch(item.discovery)
      return
    }
    const action = remotePlay && item.playable && !item.explore ? 'resume' : cardAction(item, playerSettings.oneClick)
    if (action === 'info') return browse.open(item, row)
    browse.focus(item, row)
    if (action !== 'unwatched') {
      if (row === 'children' && item.id === browse.episodePlayTarget?.id) browse.play(action === 'start', true)
      else void play(action === 'start' ? { ...item, resume: 0, fromStart: true } : item)
      return
    }
    void run(async current => {
      const controller = new AbortController()
      lookup.current = controller
      const valid = () => current() && !controller.signal.aborted
      try {
        const first = await client.firstUnwatched(item.id, controller.signal).catch(() => undefined)
        if (valid() && first) {
          episode.begin()
          await open(valid, first)
        }
      } finally {
        if (lookup.current === controller) lookup.current = undefined
        // Also return here after playback, when final progress refreshes the series.
        if (valid()) browse.open(item, row)
      }
    }, 'Could not play the first unwatched episode. Choose an episode from the series.')
  }

  const localMatch = unified && browse.selectedId?.startsWith('discover:')
    ? browse.rows[0]?.items.find(item => item.providerKey && 'discover:' + item.providerKey === browse.selectedId)
    : undefined
  const localItems = searching && !browse.detail ? browse.rows[0]?.items ?? [] : []
  const localKeys = new Set(localItems.map(item => item.providerKey).filter(Boolean))
  const remoteOnlyCards = remote?.length ? mergeSearch([], remote.filter(item => !localKeys.has(item.key))) : []
  const searchRows = searching && !browse.detail
    ? browse.query.trim()
      ? splitSearchRows(localItems, remoteOnlyCards)
      : []
    : undefined
  const library = {
    ...browse, person, playerDefaults, playerSettings, savePlayerSettings, selectCard,
    quick: useIssueMenu(browse.quick, client?.seerr, discover.issueLink, foreground),
    selectedId: localMatch?.id ?? browse.selectedId,
    searchDiscovery: unified && browse.searchType !== 'Episode' ? {
      enabled: playerSettings.includeDiscover, toggle: () => saveSearch(!playerSettings.includeDiscover),
        saving: savingSearch, loading: matches.loading,
      error: unsavedSearch === false ? 'Off for this session. Retry to save your preference.'
          : unsavedSearch ? 'Could not enable Discover search.' : matches.error,
      retry: unsavedSearch !== undefined ? () => saveSearch(unsavedSearch) : matches.loadMore
    } : undefined,
    searchRows,
    rows: remote?.length ? [{ id: 'search', label: 'Results', items: mergeSearch(browse.rows[0]?.items ?? [], remote) }]
      : browse.rows,
    more: browse.more || (unified && discoveryEnabled && matches.more),
    loadMore() {
      browse.loadMore()
      if (unified && discoveryEnabled && matches.more) matches.loadMore()
    },
    open(item: Card, row?: string) { item.discovery ? selectCard(item, row) : browse.open(item, row) },
    quickOpen(item: Card, row: string) { item.discovery ? selectCard(item, row) : browse.quickOpen(item, row) },
    opensPlayer: (item: Card) => cardAction(item, playerSettings.oneClick) !== 'info'
  }
  return { discover, profiles, serverName, code, quickLoading, quickError, authenticating, cancelLogin,
    probeServer, startQuickConnect, stopQuickConnect, clearMessage: () => setMessage(''),
    storageError, canRemember: !!vault && !storageError,
    mediaCache, cacheActive, setLiveActive, changeAccess,
    activeUser: profiles.find(profile => profile.key === activeProfile), resume, removeAccount,
    newProfile, finishSetup: () => setNewProfile(false),
    chooseProfile, cancelSwitch: choosingProfile ? cancelSwitch : undefined,
    switchAccount: () => leaveAccount(false), logout: () => leaveAccount(true),
    leavePage, cancelTransition, transitioning, setForeground, foreground, episode, library, frameReady, versionChoice, cancelVersion, forceHls, setForceHls, client, stream, message, restoring: !loaded, busy: busy || !loaded,
    login: (input: Exclude<SignIn, { restore: unknown }>, remember?: Remember) => login(input, remember), play, selectTrack, finish }
}
