import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState, Linking, NativeEventEmitter, NativeModules, Platform } from 'react-native'
import {
  altStoreInstallUrl, checkGitHubUpdate, GITHUB_RELEASES_URL, readUpdatePreferences,
  shouldAutoCheckUpdate, sideStoreInstallUrl, UPDATE_PREF_KEY,
  type ReleaseInfo, type UpdatePreferences
} from '@siarr/playback/src/updater'

type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'no-releases'
  | 'available'
  | 'downloading'
  | 'permission-required'
  | 'installing'
  | 'error'

const storage = NativeModules.SiarrIptvStorage as {
  read?: (key: string) => Promise<string | null>
  write?: (key: string, value: string | null) => Promise<void>
} | undefined

const nativeUpdater = Platform.OS === 'android' ? (NativeModules.SiarrUpdater as {
  addListener: (eventName: string) => void
  removeListeners: (count: number) => void
  canInstall: () => Promise<boolean>
  hasPendingApk: () => Promise<boolean>
  openInstallPermissionSettings: () => Promise<boolean>
  installPending: () => Promise<string>
  downloadAndInstall: (apkUrl: string) => Promise<string>
} | undefined) : undefined

export function getInstalledAppMeta() {
  const codecs = NativeModules.SiarrCodecs as {
    versionName?: string
    versionCode?: string | number
    applicationId?: string
  } | undefined
  return {
    versionName: String(codecs?.versionName || '0.1.0'),
    versionCode: String(codecs?.versionCode ?? '1'),
    applicationId: String(codecs?.applicationId || (Platform.OS === 'ios' ? 'com.siarr.ios' : 'com.siarr.app'))
  }
}

export function useAppUpdater(active = true) {
  const { versionName } = getInstalledAppMeta()
  const [phase, setPhase] = useState<UpdatePhase>('idle')
  const [release, setRelease] = useState<ReleaseInfo | null>(null)
  const [skippedVersion, setSkippedVersion] = useState<string | undefined>(undefined)
  const [progressPct, setProgressPct] = useState<number>(-1)
  const [error, setError] = useState('')
  const prefsRef = useRef<UpdatePreferences>({ lastCheckedAt: 0 })
  const checkAbort = useRef<AbortController | undefined>(undefined)
  const autoChecked = useRef(false)

  const persistPrefs = useCallback(async (next: UpdatePreferences) => {
    prefsRef.current = next
    setSkippedVersion(next.skippedVersion)
    try {
      await storage?.write?.(UPDATE_PREF_KEY, JSON.stringify(next))
    } catch {
      // Non-fatal if secure storage is unavailable.
    }
  }, [])

  const runCheck = useCallback(async (manual: boolean) => {
    checkAbort.current?.abort()
    const controller = new AbortController()
    checkAbort.current = controller
    if (manual) {
      setPhase('checking')
      setError('')
    }
    try {
      const result = await checkGitHubUpdate(versionName, controller.signal)
      if (controller.signal.aborted) return
      const nextPrefs: UpdatePreferences = {
        ...prefsRef.current,
        lastCheckedAt: Date.now()
      }
      await persistPrefs(nextPrefs)
      setRelease(result.release)
      if (result.status === 'update-available' && result.release) {
        setPhase('available')
      } else if (result.status === 'no-releases') {
        setPhase(manual ? 'no-releases' : 'idle')
      } else {
        setPhase('up-to-date')
      }
    } catch (err) {
      if (controller.signal.aborted) return
      if (manual) {
        setPhase('error')
        setError(err instanceof Error ? err.message : 'Could not check GitHub Releases.')
      }
    }
  }, [persistPrefs, versionName])

  useEffect(() => {
    if (!active || autoChecked.current) return
    autoChecked.current = true
    let cancelled = false
    void (async () => {
      try {
        const raw = await storage?.read?.(UPDATE_PREF_KEY)
        if (cancelled) return
        const prefs = readUpdatePreferences(raw)
        prefsRef.current = prefs
        setSkippedVersion(prefs.skippedVersion)
        if (shouldAutoCheckUpdate(prefs)) {
          await runCheck(false)
        }
      } catch {
        // Ignore startup check failure silently.
      }
    })()
    return () => {
      cancelled = true
      checkAbort.current?.abort()
    }
  }, [active, runCheck])

  useEffect(() => {
    if (!nativeUpdater) return
    const emitter = new NativeEventEmitter(NativeModules.SiarrUpdater)
    const sub = emitter.addListener('SiarrUpdateProgress', (evt: { percent?: number }) => {
      if (typeof evt?.percent === 'number') setProgressPct(evt.percent)
    })
    return () => sub.remove()
  }, [])

  // When returning from Android's "Install unknown apps" permission screen, auto-check if permission was granted.
  useEffect(() => {
    if (Platform.OS !== 'android' || phase !== 'permission-required' || !nativeUpdater) return
    const sub = AppState.addEventListener('change', state => {
      if (state !== 'active') return
      void nativeUpdater.canInstall().then(allowed => {
        if (!allowed) return
        setPhase('installing')
        void nativeUpdater.installPending().then(res => {
          setPhase(res === 'permission_required' ? 'permission-required' : 'available')
        }).catch(err => {
          setPhase('error')
          setError(err instanceof Error ? err.message : 'Could not launch installer.')
        })
      }).catch(() => {})
    })
    return () => sub.remove()
  }, [phase])

  const installAndroidUpdate = useCallback(async () => {
    if (!release?.assets.apkUrl || !nativeUpdater) return
    setError('')
    setProgressPct(0)
    setPhase('downloading')
    try {
      const outcome = await nativeUpdater.downloadAndInstall(release.assets.apkUrl)
      setPhase(outcome === 'permission_required' ? 'permission-required' : 'available')
    } catch (err) {
      setPhase('error')
      setError(err instanceof Error ? err.message : 'Download failed.')
    }
  }, [release])

  const installPendingAndroid = useCallback(async () => {
    if (!nativeUpdater) return
    setError('')
    setPhase('installing')
    try {
      const outcome = await nativeUpdater.installPending()
      setPhase(outcome === 'permission_required' ? 'permission-required' : 'available')
    } catch (err) {
      setPhase('error')
      setError(err instanceof Error ? err.message : 'Could not launch package installer.')
    }
  }, [])

  const openIosStoreInstall = useCallback(async (kind: 'sidestore' | 'altstore') => {
    const ipaUrl = release?.assets.ipaUrl
    if (!ipaUrl) return
    const url = kind === 'sidestore' ? sideStoreInstallUrl(ipaUrl) : altStoreInstallUrl(ipaUrl)
    try {
      await Linking.openURL(url)
    } catch {
      setError(`Could not open ${kind === 'sidestore' ? 'SideStore' : 'AltStore'}. Open the release on GitHub instead.`)
    }
  }, [release])

  const openReleasePage = useCallback(async () => {
    const url = release?.htmlUrl || GITHUB_RELEASES_URL
    try {
      await Linking.openURL(url)
    } catch {
      setError('Could not open GitHub Releases on this device.')
    }
  }, [release])

  const skipCurrentRelease = useCallback(async () => {
    if (!release) return
    await persistPrefs({
      ...prefsRef.current,
      skippedVersion: release.version
    })
  }, [persistPrefs, release])

  const hasUnskippedUpdate = !!release &&
    (phase === 'available' || phase === 'downloading' || phase === 'permission-required' || phase === 'installing') &&
    skippedVersion !== release.version

  return {
    versionName,
    phase,
    release,
    progressPct,
    error,
    skippedVersion,
    hasUnskippedUpdate,
    canSelfInstallAndroid: Platform.OS === 'android' && !!nativeUpdater && !!release?.assets.apkUrl,
    hasIosIpa: Platform.OS === 'ios' && !!release?.assets.ipaUrl,
    checkNow: () => runCheck(true),
    installAndroidUpdate,
    installPendingAndroid,
    openIosStoreInstall,
    openReleasePage,
    skipCurrentRelease
  }
}
