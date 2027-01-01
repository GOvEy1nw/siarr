import { useCallback, useEffect, useRef, useState } from 'react'
import {
  checkGitHubUpdate, GITHUB_RELEASES_URL, readUpdatePreferences,
  shouldAutoCheckUpdate, UPDATE_PREF_KEY,
  type ReleaseInfo, type UpdatePreferences
} from '@siarr/playback/src/updater'

export const TV_WEB_VERSION = '0.1.0'

export type TvUpdateState = {
  installedVersion: string
  phase: 'idle' | 'checking' | 'up-to-date' | 'no-releases' | 'available' | 'error'
  release: ReleaseInfo | null
  error: string
  skippedVersion?: string
  hasUnskippedUpdate: boolean
  checkNow: () => Promise<void>
  skipCurrentRelease: () => void
  releasesUrl: string
}

function loadPrefs(): UpdatePreferences {
  try {
    return readUpdatePreferences(window.localStorage?.getItem(UPDATE_PREF_KEY))
  } catch {
    return { lastCheckedAt: 0 }
  }
}

function savePrefs(prefs: UpdatePreferences) {
  try {
    window.localStorage?.setItem(UPDATE_PREF_KEY, JSON.stringify(prefs))
  } catch {
    // Ignore storage quota / sandbox errors.
  }
}

export function useTvUpdater(active = true): TvUpdateState {
  const [phase, setPhase] = useState<TvUpdateState['phase']>('idle')
  const [release, setRelease] = useState<ReleaseInfo | null>(null)
  const [error, setError] = useState('')
  const [skippedVersion, setSkippedVersion] = useState<string | undefined>(() => loadPrefs().skippedVersion)
  const prefsRef = useRef<UpdatePreferences>(loadPrefs())
  const abortRef = useRef<AbortController | undefined>(undefined)
  const autoChecked = useRef(false)

  const runCheck = useCallback(async (manual: boolean) => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    if (manual) {
      setPhase('checking')
      setError('')
    }
    try {
      const result = await checkGitHubUpdate(TV_WEB_VERSION, controller.signal)
      if (controller.signal.aborted) return
      const next: UpdatePreferences = {
        ...prefsRef.current,
        lastCheckedAt: Date.now()
      }
      prefsRef.current = next
      savePrefs(next)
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
  }, [])

  useEffect(() => {
    if (!active || autoChecked.current) return
    autoChecked.current = true
    if (shouldAutoCheckUpdate(prefsRef.current)) {
      void runCheck(false)
    }
    return () => abortRef.current?.abort()
  }, [active, runCheck])

  const skipCurrentRelease = useCallback(() => {
    if (!release) return
    const next: UpdatePreferences = {
      ...prefsRef.current,
      skippedVersion: release.version
    }
    prefsRef.current = next
    setSkippedVersion(release.version)
    savePrefs(next)
  }, [release])

  const hasUnskippedUpdate = phase === 'available' && !!release && skippedVersion !== release.version

  return {
    installedVersion: TV_WEB_VERSION,
    phase,
    release,
    error,
    skippedVersion,
    hasUnskippedUpdate,
    checkNow: () => runCheck(true),
    skipCurrentRelease,
    releasesUrl: release?.htmlUrl || GITHUB_RELEASES_URL
  }
}
