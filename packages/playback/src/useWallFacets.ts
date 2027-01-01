import { useEffect, useRef, useState } from 'react'
import type { LibraryState } from './useLibrary.ts'
import { facetCount, facetLabels, setFacet, toggleFacet, videoChoices, wallCategories,
  type WallChoices, type WallFacet, type WallOptions } from './wall.ts'

// Keep the option cache local to this draft. Browsing and account switches must not prefetch lists.
export function useWallFacets(options: NonNullable<LibraryState['wallOptions']>, draft: WallOptions,
  change: (value: WallOptions) => void) {
  const [open, setOpen] = useState(false)
  const [field, setField] = useState<WallFacet>()
  const [choices, setChoices] = useState<WallChoices>({ video: videoChoices })
  const [failed, setFailed] = useState(false)
  const pending = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => pending.current?.abort(), [])

  function show(key: WallFacet) {
    pending.current?.abort()
    setField(key)
    setFailed(false)
    if (choices[key]) return
    const controller = new AbortController()
    pending.current = controller
    void options.loadChoices(key, controller.signal).then(result => {
      if (!controller.signal.aborted) setChoices(cache => ({ ...cache, ...result }))
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true)
    })
  }

  const categories = wallCategories(options.inGenre)
  const selected = new Set(field ? draft.facets?.[field] : [])
  const available = field && choices[field]
  const entries = field ? (available ?? []).map(({ id, label }) => ({ id, label, selected: selected.has(id) }))
    : categories.map(id => {
      const count = draft.facets?.[id]?.length
      return { id, label: facetLabels[id] + (count ? ' (' + count + ')' : ''), selected: !!count }
    })
  // Retain an escape hatch for saved values removed from this library.
  if (field && available) {
    for (const { id } of available) selected.delete(id)
    for (const id of selected) entries.push({ id, label: 'Unavailable selection', selected: true })
  }
  return {
    screen: !open ? 'main' : field ? 'choices' : 'categories',
    title: field ? facetLabels[field] : 'More filters', count: facetCount(draft),
    entries, loading: !!field && !available && !failed, failed,
    open() { setOpen(true) },
    select(id: string) {
      if (field) change(toggleFacet(draft, field, id))
      else if (categories.includes(id as WallFacet)) show(id as WallFacet)
    },
    retry() { if (field) show(field) },
    clear() { if (field) change(setFacet(draft, field, [])) },
    back() {
      pending.current?.abort()
      setFailed(false)
      if (field) setField(undefined)
      else setOpen(false)
    }
  }
}
