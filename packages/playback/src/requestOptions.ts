import type { Link, PickItem } from './seerr.ts'

type Kind = PickItem['kind']
type Choice = { id: number; label: string; active?: boolean }
type Edition = { is4k: boolean; serverId?: number; profiles: Choice[]; folders: Choice[] }
export type RequestPlan = {
  owner: number; kind: Kind; editions: Edition[]; is4k: boolean; profileId?: number; folderId?: number
}
export type OptionGroup = 'edition' | 'profile' | 'folder'
type Group = { id: OptionGroup; label: string; choices: (Choice & { selected: boolean })[] }

export function requestPermission(link: Link, kind: Kind, is4k = false) {
  const mask = is4k ? 2 | 1024 | (kind === 'movie' ? 2048 : 4096) : 2 | 32 | (kind === 'movie' ? 262144 : 524288)
  return !!(link.permissions & mask)
}

const advanced = (link: Link) => !!(link.permissions & (2 | 16 | 8192))

export function supportsOptions(link: Link, kind: Kind) {
  return link.requestOptions === true && (requestPermission(link, kind, true) ||
    advanced(link) && requestPermission(link, kind))
}

function formatSpace(bytes: unknown) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return ''
  const gb = bytes / 1e9
  return gb >= 1000 ? (gb / 1000).toFixed(1) + ' TB free' : Math.round(gb) + ' GB free'
}

function choices(raw: unknown, key: 'name' | 'path'): Choice[] {
  if (!Array.isArray(raw)) return []
  const options = new Map<number, Choice>()
  for (const value of raw) {
    const base = value?.[key]
    if (!Number.isSafeInteger(value?.id) || value.id <= 0 || typeof base !== 'string' || !base.trim()) continue
    if (options.has(value.id)) return []
    const space = key === 'path' ? formatSpace(value?.freeSpace) : ''
    const label = space ? base + ' (' + space + ')' : base
    options.set(value.id, { id: value.id, label, active: value.active === true })
  }
  return [...options.values()]
}

export function requestPlan(link: Link, kind: Kind, data: Record<string, unknown>): RequestPlan {
  if (!supportsOptions(link, kind) || data.id !== link.id || !Array.isArray(data.editions)) {
    throw new Error('Invalid request options')
  }
  const editions: Edition[] = []
  for (const raw of data.editions) {
    if (typeof raw?.is4k !== 'boolean' || !requestPermission(link, kind, raw.is4k)) continue
    if (editions.some(e => e.is4k === raw.is4k)) throw new Error('Ambiguous edition')
    const serverId = advanced(link) && Number.isSafeInteger(raw.serverId) && raw.serverId >= 0 ? raw.serverId : undefined
    editions.push({ is4k: raw.is4k, serverId, profiles: serverId == null ? [] : choices(raw.profiles, 'name'),
      folders: serverId == null ? [] : choices(raw.folders, 'path') })
  }
  return { owner: link.id, kind, editions, is4k: false }
}

export function optionGroups(plan: RequestPlan): Group[] {
  const groups: Group[] = []
  if (plan.editions.some(e => e.is4k)) {
    groups.push({ id: 'edition', label: 'Edition', choices: plan.editions.map(e => ({
      id: Number(e.is4k), label: e.is4k ? '4K' : 'Standard', selected: e.is4k === plan.is4k
    })) })
  }
  const edition = plan.editions.find(e => e.is4k === plan.is4k)
  function add(id: OptionGroup, label: string, options: Choice[], selected = 0) {
    if (!options.length) return
    const choices = [{ id: 0, label: 'Server default' }, ...options.map(option => ({
      id: option.id, label: option.label + (option.active ? ' (active)' : '')
    }))]
    groups.push({ id, label, choices: choices.map(c => ({ ...c, selected: c.id === selected })) })
  }
  if (edition) {
    add('profile', 'Quality profile', edition.profiles, plan.profileId)
    add('folder', 'Destination folder', edition.folders, plan.folderId)
  }
  return groups
}

export function changeOption(plan: RequestPlan, group: OptionGroup, id: number): RequestPlan {
  const choice = optionGroups(plan).find(g => g.id === group)?.choices.find(c => c.id === id)
  if (!choice || choice.selected) return plan
  if (group === 'edition') return { ...plan, is4k: id === 1, profileId: undefined, folderId: undefined }
  return group === 'profile' ? { ...plan, profileId: id || undefined } : { ...plan, folderId: id || undefined }
}

export function requestSummary(plan?: RequestPlan) {
  const edition = plan?.editions.find(e => e.is4k === plan.is4k)
  return [plan?.is4k ? '4K' : 'Standard quality',
    edition?.profiles.find(p => p.id === plan?.profileId)?.label,
    edition?.folders.find(f => f.id === plan?.folderId)?.label].filter(Boolean).join(' · ')
}

// Only send explicit overrides. Seerr may apply title-specific rules when a choice is left at default.
export function requestFields(link: Link, kind: Kind, plan?: RequestPlan) {
  if (!plan) return {}
  const { owner, is4k, profileId, folderId } = plan
  const edition = plan.editions.find(e => e.is4k === is4k)
  const custom = profileId != null || folderId != null
  if (owner !== link.id || plan.kind !== kind || !supportsOptions(link, kind) ||
      !requestPermission(link, kind, is4k) || (is4k && !edition) ||
      (custom && (!advanced(link) || edition?.serverId == null)) ||
      (profileId != null && !edition?.profiles.some(p => p.id === profileId)) ||
      (folderId != null && !edition?.folders.some(f => f.id === folderId))) {
    throw new Error('Request options changed')
  }
  return { ...(is4k ? { is4k: true } : {}), ...(custom ? { serverId: edition?.serverId, profileId, folderId } : {}) }
}
