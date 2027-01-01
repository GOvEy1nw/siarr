import type { SavedSession } from './authentication.ts'
import type { IptvStorage } from './iptvPreferences.ts'

export type Remember = 'session' | 'saved' | 'automatic'
type Lock = 'login' | { verifier: string; failures: number }
export type Account = { session: SavedSession; remember: Remember; lock?: Lock }
export type Access = 'automatic' | 'saved' | 'pin' | 'login'

export function profileAccess(entry: Account): Access {
  if (entry.lock === 'login') return 'login'
  if (entry.lock) return 'pin'
  return entry.remember === 'automatic' ? 'automatic' : 'saved'
}

export function canRestore(entry: Account) {
  return !!entry.session.token && entry.lock !== 'login'
}

export function automaticAccount(list: Account[]) {
  return list.find(entry => !entry.lock && entry.remember === 'automatic' && canRestore(entry))
}

export function storedAccounts(list: Account[]) {
  const saved = list.filter(entry => entry.remember !== 'session').map(entry =>
    entry.lock === 'login' ? { ...entry, session: { ...entry.session, token: '' } } : entry)
  return saved.length ? JSON.stringify(saved) : null
}

export function protectedAccount(entry: Account, access: Access, verifier?: string): Account {
  if (access === 'pin' && !/^[a-f0-9]{64}$/.test(verifier ?? '')) throw new Error('Invalid PIN verifier')
  return {
    session: entry.session, remember: access === 'automatic' ? 'automatic' : 'saved',
    lock: access === 'pin' ? { verifier: verifier!, failures: 0 } : access === 'login' ? 'login' : undefined
  }
}

export function failedPin(entry: Account): Account {
  if (!entry.lock || entry.lock === 'login') throw new Error('PIN required')
  const failures = entry.lock.failures + 1
  return failures < 3 ? { ...entry, lock: { ...entry.lock, failures } }
    : { session: { ...entry.session, token: '' }, remember: 'saved', lock: 'login' }
}
export const accountsKey = 'jellyfin-accounts-v1'

export function accountKey(session: SavedSession) {
  return JSON.stringify([session.serverId, session.userId])
}

export function wallSettingsKey(profile: string) {
  return JSON.stringify(['wall-settings-v1', profile])
}

export function playbackPicksKey(profile: string) {
  return JSON.stringify(['playback-picks-v1', profile])
}

export function playerSettingsKey(profile: string) {
  return JSON.stringify(['player-settings-v1', profile])
}

export function profileKey(session: SavedSession) {
  return JSON.stringify([session.server, session.userId])
}

// Expose only picker metadata to the hosts. Never include a token in UI state or keys.
export function pickerItem(entry: Account) {
  const { session, remember } = entry
  return {
    key: accountKey(session), server: session.server, name: session.serverName, user: session.username,
    connected: canRestore(entry), remember, access: profileAccess(entry),
    portrait: session.imageTag && /^[\w-]+$/.test(session.userId) ?
      session.server + '/UserImage?userId=' + session.userId + '&format=Webp&tag=' + encodeURIComponent(session.imageTag) : undefined
  }
}

export function savedAccounts(value: string | null): Account[] {
  if (!value) return []
  const list = JSON.parse(value)
  if (!Array.isArray(list)) throw new Error('Invalid account list')
  return list.map(({ session, remember, lock }) => {
    if (!session || !['saved', 'automatic'].includes(remember) ||
        !['server', 'serverId', 'serverName', 'userId', 'username', 'deviceId', 'token']
          .every(key => typeof session[key] === 'string' && (key === 'token' || session[key].length))) {
      throw new Error('Invalid saved account')
    }
    if (lock !== undefined && lock !== 'login' && (!lock || typeof lock.verifier !== 'string' ||
      !/^[a-f0-9]{64}$/.test(lock.verifier) || !Number.isInteger(lock.failures) || lock.failures < 0 || lock.failures >= 3)) {
      throw new Error('Invalid profile lock')
    }
    return lock ? { session, remember: 'saved', lock } : { session, remember }
  })
}

export function saveAccount(list: Account[], account: Account) {
  const other = list.filter(entry => accountKey(entry.session) !== accountKey(account.session))
  return [account, ...other.map(entry => entry.remember === 'automatic'
    ? { ...entry, remember: 'saved' as const } : entry)]
}

// Group encrypted Android guide records by profile so removal includes providers no longer active.
// On web, only hashed scope IDs enter the preferences record.
export function profileGuides(storage: IptvStorage, hash?: (scope: string) => Promise<string>) {
  let pending = Promise.resolve()
  function serial<T>(action: () => Promise<T>) {
    const result = pending.then(action)
    pending = result.then(() => {}, () => {})
    return result
  }
  const key = (profile: string) => JSON.stringify(['guides-v2', profile])
  async function update(scope: string, value?: string | null) {
    const profile = JSON.parse(scope)[1]
    const bucket = key(profile)
    const id = hash ? await hash(scope) : scope
    const records: Record<string, string> = JSON.parse(await storage.read(bucket) ?? '{}')
    if (value === undefined && Object.prototype.hasOwnProperty.call(records, id)) return records[id]
    // Migrate the previous per-provider record only when the owner accesses it.
    const migrate = value === undefined
    if (value === undefined) {
      value = await storage.read(scope)
      if (value === null) return null
    }
    if (value === null) delete records[id]
    else records[id] = value
    await storage.write(bucket, JSON.stringify(records))
    if (migrate) await storage.write(scope, null)
    return value
  }
  return {
    read: (scope: string) => serial(() => update(scope)),
    write: (scope: string, value: string | null) => serial(async () => { await update(scope, value) }),
    remove: (profile: string) => serial(() => storage.write(key(profile), null))
  }
}
