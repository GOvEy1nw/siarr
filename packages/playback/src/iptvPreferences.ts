import { guideOffsetLimit, provider, type Provider } from './iptv.ts'

export type IptvStorage = {
  read(scope: string): Promise<string | null>
  write(scope: string, value: string | null): Promise<void>
}

export type GuidePreferences = {
  favorites: string[]
  hidden: string[]
  order: string[]
  groupOrder: string[]
  offset: number
  refreshHours: number
  managedFormat?: Provider['streamFormat']
  showNames: boolean
  showLogos: boolean
  showColours: boolean
}

export function preferenceScope(profile: string, account: Provider, managed: boolean) {
  return JSON.stringify(['guide-v1', profile, managed, account.serverUrl, account.username])
}

export function parsePreferences(value: string | null, defaultNames = true, defaultHours = 0): GuidePreferences {
  const data = value ? JSON.parse(value) : null
  function ids(input: unknown, pattern: RegExp): string[] {
    if (!Array.isArray(input)) return []
    return [...new Set(input.filter((id): id is string => typeof id === 'string' && pattern.test(id)))]
  }
  return {
    favorites: ids(data?.favorites, /^\d+$/),
    hidden: ids(data?.hidden, /^category:.+/),
    order: ids(data?.order, /^category:.+/),
    groupOrder: ids(data?.groupOrder, /^pill:.+/),
    managedFormat: ['AUTO', 'TS', 'HLS', 'FMP4'].includes(data?.managedFormat) ? data.managedFormat : undefined,
    refreshHours: [0, 6, 12, 24].includes(data?.refreshHours) ? data.refreshHours : defaultHours,
    showNames: typeof data?.showNames === 'boolean' ? data.showNames : defaultNames,
    showLogos: data?.showLogos !== false,
    showColours: data?.showColours !== false,
    offset: Number.isInteger(data?.offset) && Math.abs(data.offset) <= guideOffsetLimit ? data.offset : 0
  }
}

export function readManualProvider(value: string) {
  const input = JSON.parse(value)
  if (!input || typeof input.serverUrl !== 'string' || typeof input.username !== 'string' ||
      typeof input.password !== 'string' || !['AUTO', 'TS', 'HLS', 'FMP4'].includes(input.streamFormat)) {
    throw new Error('Invalid saved provider')
  }
  return provider(input)
}

export function orderedCategories<T extends Category>(groups: T[], order: string[]) {
  if (!order.length) return groups
  const remaining = new Map(groups.map(group => [group.id, group]))
  const result = []
  for (const id of order) {
    const group = remaining.get(id)
    if (group) result.push(group)
    remaining.delete(id)
  }
  return [...result, ...remaining.values()]
}

type Category = { id: string; label: string }
type Group = Category & { icon: string; iconKey: string; items: Category[] }

const icons = new Map(Object.entries({
  flag_uk: '🇬🇧', flag_pt: '🇵🇹', flag_us: '🇺🇸', flag_ca: '🇨🇦', flag_ie: '🇮🇪',
  flag_fr: '🇫🇷', flag_it: '🇮🇹', flag_es: '🇪🇸', flag_de: '🇩🇪', flag_br: '🇧🇷',
  sport: '⚽', kids: '🧸', movies: '🎬', news: '📰', music: '♫', globe: '🌐', star: '★', tv: '📺'
}))

export function guideGroups(categories: Category[], config: Provider['pillGroups'], hasFavorites: boolean, groupOrder: string[] = []) {
  const groups: Group[] = []
  if (hasFavorites) groups.push({ id: 'favorites', label: 'Favourites', icon: '★', iconKey: 'favorites', items: [] })
  groups.push({ id: 'all', label: 'All channels', icon: '', iconKey: '', items: [] })

  const rank = new Map(categories.map((c, i) => [c.id, i]))
  const byId = new Map(categories.map(c => [c.id, c]))
  const mapped = new Set<string>()
  const curated: Group[] = []
  const seen = new Set<string>()
  for (const pill of config ?? []) {
    if (!pill.id || seen.has(pill.id)) continue
    const items: Category[] = []
    for (const item of pill.items) {
      const category = byId.get('category:' + item.categoryId)
      if (!category) continue
      mapped.add(category.id)
      items.push({ id: category.id, label: item.label || category.label })
    }
    if (!items.length) continue
    seen.add(pill.id)
    items.sort((a, b) => rank.get(a.id)! - rank.get(b.id)!)
    curated.push({ id: 'pill:' + pill.id, icon: icons.get(pill.icon) ?? '📺', iconKey: pill.icon || 'tv',
      label: pill.label || (items.length > 1 ? items.map(item => item.label).join(' / ') : items[0].label), items })
  }
  for (const category of categories) {
    if (!mapped.has(category.id)) curated.push({ ...category, icon: '📺', iconKey: 'tv', items: [category] })
  }
  curated.sort((a, b) => rank.get(a.items[0].id)! - rank.get(b.items[0].id)!)
  // Reorder only the Manager groups. Unmapped categories keep their normal slots.
  if (groupOrder.length) {
    const ordered = orderedCategories(curated.filter(group => group.id.startsWith('pill:')), groupOrder)
    let index = 0
    return [...groups, ...curated.map(group => group.id.startsWith('pill:') ? ordered[index++] : group)]
  }
  return [...groups, ...curated]
}

export function refreshDue(lastAttempt: number, hours: number, now: number) {
  return hours > 0 && now - lastAttempt >= hours * 3_600_000
}
