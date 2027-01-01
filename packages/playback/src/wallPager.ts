import type { Card } from './library.ts'

export const WALL_PAGER_MAX_PAGES = 8

export type SparseWallPager = {
  readonly total: number
  readonly pageSize: number
  readonly pageCount: number
  itemAt(index: number): Card | undefined
  hasPage(page: number): boolean
  isPending(page: number): boolean
  markPending(page: number): boolean
  clearPending(page: number): void
  putPage(page: number, items: Card[], total?: number, pinPage?: number): void
  missingPagesAround(index: number): number[]
  indexOf(id: string): number
  loadedItems(): Card[]
  patch(update: (card: Card) => Card): boolean
  remove(keep: (card: Card) => boolean): boolean
  reset(): void
}

// Sparse random-access LRU page cache (100/page, 8-page LRU = 800 items) mirroring Private Siarr's ApiRequestPager.
export function createWallPager(pageSize = 100, maxPages = WALL_PAGER_MAX_PAGES): SparseWallPager {
  let total = 0
  const pages = new Map<number, Card[]>()
  const pending = new Set<number>()

  function touch(page: number) {
    const existing = pages.get(page)
    if (!existing) return
    pages.delete(page)
    pages.set(page, existing)
  }

  function evict(pinPage?: number) {
    while (pages.size > maxPages) {
      let victim: number | undefined
      for (const candidate of pages.keys()) {
        if (pinPage !== undefined && Math.abs(candidate - pinPage) <= 1) continue
        victim = candidate
        break
      }
      if (victim === undefined) victim = pages.keys().next().value
      if (victim === undefined) break
      pages.delete(victim)
    }
  }

  return {
    get total() { return total },
    get pageSize() { return pageSize },
    get pageCount() { return total > 0 ? Math.ceil(total / pageSize) : 0 },
    itemAt(index: number) {
      if (index < 0 || index >= total) return undefined
      const page = Math.floor(index / pageSize)
      const list = pages.get(page)
      if (!list) return undefined
      touch(page)
      return list[index - page * pageSize]
    },
    hasPage(page: number) {
      return pages.has(page)
    },
    isPending(page: number) {
      return pending.has(page)
    },
    markPending(page: number) {
      if (page < 0 || (total > 0 && page * pageSize >= total) || pages.has(page) || pending.has(page)) return false
      pending.add(page)
      return true
    },
    clearPending(page: number) {
      pending.delete(page)
    },
    putPage(page: number, items: Card[], nextTotal?: number, pinPage = page) {
      pending.delete(page)
      if (typeof nextTotal === 'number' && Number.isFinite(nextTotal) && nextTotal >= 0) {
        total = nextTotal
      } else if (page * pageSize + items.length > total) {
        total = page * pageSize + items.length
      }
      pages.delete(page)
      pages.set(page, items)
      evict(pinPage)
    },
    missingPagesAround(index: number) {
      if (total <= 0) return []
      const clamped = Math.max(0, Math.min(total - 1, index))
      const current = Math.floor(clamped / pageSize)
      const maxPage = Math.floor((total - 1) / pageSize)
      const offsetInPage = clamped - current * pageSize
      const candidates = [current]
      if (offsetInPage >= pageSize * 0.55 && current + 1 <= maxPage) candidates.push(current + 1)
      if (offsetInPage <= pageSize * 0.45 && current - 1 >= 0) candidates.push(current - 1)
      if (current === 0 && maxPage >= 1 && !candidates.includes(1)) candidates.push(1)
      return candidates.filter(p => !pages.has(p) && !pending.has(p))
    },
    indexOf(id: string) {
      for (const [page, list] of pages) {
        const idx = list.findIndex(item => item.id === id)
        if (idx >= 0) return page * pageSize + idx
      }
      return -1
    },
    loadedItems() {
      const result: Card[] = []
      for (const page of [...pages.keys()].sort((a, b) => a - b)) {
        result.push(...pages.get(page)!)
      }
      return result
    },
    patch(update: (card: Card) => Card) {
      let changed = false
      for (const [page, list] of pages) {
        let pageChanged = false
        const next = list.map(card => {
          const updated = update(card)
          if (updated !== card) pageChanged = true
          return updated
        })
        if (pageChanged) {
          pages.set(page, next)
          changed = true
        }
      }
      return changed
    },
    remove(keep: (card: Card) => boolean) {
      let changed = false
      for (const [page, list] of pages) {
        const next = list.filter(keep)
        if (next.length !== list.length) {
          pages.set(page, next)
          changed = true
        }
      }
      return changed
    },
    reset() {
      total = 0
      pages.clear()
      pending.clear()
    }
  }
}
