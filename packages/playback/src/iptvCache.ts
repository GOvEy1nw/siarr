import type { loadChannels, Provider } from './iptv.ts'
import type { Programme } from './xmltv.ts'

type Catalogue = Awaited<ReturnType<typeof loadChannels>>
export type IptvSnapshot = {
  catalogue: Catalogue
  schedule?: Map<string, Programme[]>
  time: number
  guideAttempt: number
}
type IptvLoad = { controller: AbortController; promise: Promise<boolean>; foreground: boolean }

/** Credentials distinguish rotated accounts in RAM only; never persist or log this key. */
export function iptvCacheKey(profile: string, account: Provider, managed: boolean) {
  return JSON.stringify([profile, managed, account.serverUrl, account.username, account.password,
    account.streamFormat, account.customEpgUrl, account.pillGroups])
}

export function initialIptvGroup(groups: readonly { id: string }[]) {
  return groups.find(group => group.id === 'favorites')?.id ??
    groups.find(group => group.id.startsWith('pill:'))?.id ?? 'all'
}

/** Hook-owned, bounded parsed data; cleared with the signed-in client, never global. */
export function createIptvCache() {
  const snapshots = new Map<string, IptvSnapshot>()
  let pending: IptvLoad | undefined
  function bounded(value: IptvSnapshot) {
    if (value.catalogue.channels.length > 25_000 || value.catalogue.groups.length > 5_000) return false
    let chars = 0, programmes = 0
    for (const channel of value.catalogue.channels) {
      chars += channel.id.length + channel.name.length + channel.category.length +
        channel.epg.length + (channel.logo?.length ?? 0) + channel.brand.length
    }
    for (const group of value.catalogue.groups) chars += group.id.length + group.label.length
    for (const [id, entries] of value.schedule ?? []) {
      chars += id.length
      programmes += entries.length
      if (programmes > 120_000) return false
      for (const entry of entries) chars += entry.title.length + (entry.description?.length ?? 0)
      if (chars > 18_000_000) return false
    }
    return chars <= 18_000_000
  }
  return {
    peek(key: string, refreshHours: number, now = Date.now()) {
      const value = snapshots.get(key)
      // Reopening does not override the guide interval; manual-only guides get a six-hour reuse window.
      return value && now >= value.time && now - value.time < (refreshHours || 6) * 3_600_000 ? value : undefined
    },
    put(key: string, value: IptvSnapshot) {
      if (key.length > 50_000 || !bounded(value)) { snapshots.delete(key); return }
      snapshots.delete(key)
      snapshots.set(key, value)
      while (snapshots.size > 2) snapshots.delete(snapshots.keys().next().value!)
    },
    clear() {
      pending?.controller.abort()
      pending = undefined
      snapshots.clear()
    },
    invalidate() { snapshots.clear() },
    cancelWarm(job?: IptvLoad) {
      if (job && !job.foreground) job.controller.abort()
    },
    run(reuse: boolean, load: (signal: AbortSignal) => Promise<boolean>, foreground = true) {
      if (reuse && pending && !pending.controller.signal.aborted) {
        pending.foreground ||= foreground
        return pending
      }
      pending?.controller.abort()
      const controller = new AbortController()
      const job = { controller, promise: Promise.resolve(false), foreground }
      // Publish the job before calling a loader, including a synchronously completing one.
      job.promise = Promise.resolve().then(async () => {
        if (controller.signal.aborted) return false
        const result = await load(controller.signal)
        return !controller.signal.aborted && result
      })
        .finally(() => { if (pending === job) pending = undefined })
      pending = job
      return job
    }
  }
}
