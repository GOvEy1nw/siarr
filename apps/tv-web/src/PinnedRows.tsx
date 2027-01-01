import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { Card, Shelf } from '@siarr/playback/src/library'
import type { PlayerSettings } from '@siarr/playback/src/controls'
import { AvailabilityBadge, TvIcon } from './TvIcons'
import { getLogicalTvViewport, isInfoKey, isOkKey, isPlayShortcut, tvRuntime } from './tvPlatform'
import { isArtLoaded, markArtLoaded, prefetchArt } from './artPrefetch'

export type ShelfMemory = {
  row?: string
  positions: Map<string, { id: string; index: number }>
}

export type PosterMetrics = {
  columns: number
  visible: number
  episodeVisible: number
  radius: number
  gap: number
  inset: number
}

export function posterMetrics(size: PlayerSettings['posterSize']): PosterMetrics {
  if (size === 'Small') return { columns: 9, visible: 8.25, episodeVisible: 6.25, radius: 12, gap: 12, inset: 56 }
  if (size === 'Large') return { columns: 6, visible: 6.25, episodeVisible: 4.25, radius: 16, gap: 12, inset: 56 }
  return { columns: 7, visible: 7.25, episodeVisible: 5.25, radius: 14, gap: 12, inset: 56 }
}

export function peekWidth(available: number, visible: number, gap = 12): number {
  return Math.floor((available - gap * Math.floor(visible)) / visible)
}

function normalizedViewport() {
  return getLogicalTvViewport()
}

export function useViewportSize() {
  const [size, setSize] = useState(normalizedViewport)
  useEffect(() => {
    const onResize = () => setSize(normalizedViewport())
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  return size
}

export const MediaCardArt = React.memo(function MediaCardArt({
  item,
  wide = false,
  focused = false,
  showTitleOverlay = false,
  showStatusBadge = false,
  deferImage = false,
  tvEpisode = false,
  noFade = false
}: {
  item: Card
  wide?: boolean
  focused?: boolean
  showTitleOverlay?: boolean
  showStatusBadge?: boolean
  deferImage?: boolean
  tvEpisode?: boolean
  noFade?: boolean
}) {
  const [failed, setFailed] = useState('')
  const isBrowse = item.type === 'Browse' || !!item.explore
  const isGenre = item.type === 'Genre'
  const wideSource = item.wide || item.backdrop || item.poster
  const posterSource = item.poster || item.wide || item.backdrop
  const source = wide ? wideSource : posterSource
  const skipFade = noFade || tvRuntime === 'tizen'
  const [artReady, setArtReady] = useState(() => skipFade || isArtLoaded(source))

  useEffect(() => {
    setArtReady(skipFade || isArtLoaded(source))
  }, [source, skipFade])

  const hasImage = !!source && failed !== source && !isBrowse
  const titleText = item.title || item.name
  const duration = item.duration ?? 0
  const rawPct = item.resume > 0 && duration > 0 ? (item.resume / duration) * 100 : 0
  const pct = rawPct > 0 && (!tvEpisode || rawPct < 100) ? Math.max(2, Math.min(100, rawPct)) : 0
  const partial = rawPct > 0 && rawPct < 100
  const showPlayed = !isBrowse && !isGenre && item.played && !(tvEpisode && partial)
  const showVersions = !isBrowse && !isGenre && !wide && !tvEpisode && (item.versionCount ?? 1) > 1
  const episodeCode = tvEpisode ? (item.episodeCode || item.episode) : undefined
  const overlayTime = wide && showTitleOverlay && !isBrowse && !isGenre && !tvEpisode
    ? ((item.remaining ? item.remaining.replace(/\s+left$/i, '') : '') || item.runtime || '')
    : ''

  return <span className={'tv-card-art' + (wide ? ' is-wide' : '') + (tvEpisode ? ' is-tv-episode' : '') + (focused ? ' is-focused' : '') + (isBrowse ? ' is-browse' : '') + (pct > 0 ? ' has-progress' : '')}>
    {hasImage && !deferImage ? (
      <img src={source} alt="" decoding="async" draggable={false}
        className={!skipFade && !artReady ? 'tv-card-img-fadein' : undefined}
        onLoad={() => { markArtLoaded(source); if (!artReady) setArtReady(true) }}
        onError={() => setFailed(source!)} />
    ) : isBrowse ? (
      <span className="tv-card-browse" aria-hidden="true">
        <TvIcon name={item.name.startsWith('Retry') ? 'refresh' : 'arrow_right'} className="tv-browse-icon" />
      </span>
    ) : (
      <span className="tv-card-fallback" aria-hidden="true">{titleText}</span>
    )}

    {(isGenre || (wide && showTitleOverlay && !isBrowse)) && (
      <span className={'tv-card-scrim' + (isGenre ? ' is-genre' : '') + (tvEpisode ? ' is-episode' : '')}>
        {tvEpisode && item.type === 'Episode' && episodeCode && item.itemName ? (
          <span className="tv-card-ep-stack">
            <span className="tv-card-ep-code">{episodeCode}</span>
            <span className="tv-card-overlay-title">{item.itemName}</span>
          </span>
        ) : overlayTime ? (
          <span className="tv-card-title-row">
            <span className="tv-card-overlay-title">{titleText}</span>
            <span className="tv-card-overlay-time">{overlayTime}</span>
          </span>
        ) : (
          <span className="tv-card-overlay-title">{titleText}</span>
        )}
      </span>
    )}

    {!isBrowse && !isGenre && item.favorite && (
      <span className="tv-badge-heart" aria-label="Saved">
        <TvIcon name="heart" />
      </span>
    )}

    {showPlayed && (
      <span className="tv-badge-played" aria-label="Watched">
        <TvIcon name="check" />
      </span>
    )}

    {showVersions && (
      <span className={'tv-badge-versions' + (item.favorite ? ' after-heart' : '')} aria-label={item.versionCount + ' versions'}>
        {item.versionCount}
      </span>
    )}

    {showStatusBadge && item.discovery?.status && (
      <AvailabilityBadge status={item.discovery.status} />
    )}

    {pct > 0 && (
      <span className={'tv-progress-wrap' + (wide ? ' is-wide' : '')} aria-label="Playback progress">
        <span className="tv-progress-track">
          <span className="tv-progress-fill" style={{ width: pct + '%' }} />
        </span>
      </span>
    )}
  </span>
})

export function MetadataPills({
  item,
  settings,
  compact = false,
  spotlight = false,
  hub = false
}: {
  item: Card
  settings: PlayerSettings
  compact?: boolean
  spotlight?: boolean
  hub?: boolean
}) {
  const genre = item.genres[0] || (item.type === 'BoxSet' ? 'Collection' : item.type === 'Browse' || item.type === 'Genre' ? '' : item.type)
  const dateText = item.premiere || (item.year ? String(item.year) : '')
  const seasonsText = item.seasonCount != null
    ? item.seasonCount + (item.seasonCount === 1 ? ' season' : ' seasons')
    : ''
  const timeText = hub ? '' : ((compact && item.remaining) || item.runtime || '')

  return <div className={'tv-meta-row' + (spotlight ? ' is-spotlight' : '')}>
    {genre && <span className="tv-meta-genre">{genre}</span>}
    {settings.showCertificate && item.certificate && <span className="tv-meta-pill is-cert">{item.certificate}</span>}
    {dateText && <span className="tv-meta-pill">{dateText}</span>}
    {timeText && <span className="tv-meta-pill">{timeText}</span>}
    {seasonsText && <span className="tv-meta-pill">{seasonsText}</span>}
    {settings.showCommunityRating && item.rating != null && (
      <span className="tv-meta-pill is-rating">
        <TvIcon name="star" className="tv-meta-star" />
        {item.rating.toFixed(1)}
      </span>
    )}
    {settings.showCriticRating && item.criticRating != null && (
      <span className="tv-meta-pill is-critic">
        <TvIcon name={item.criticRating >= 60 ? 'rt_fresh' : 'rt_rotten'}
          className={item.criticRating >= 60 ? 'tv-meta-rt-fresh' : 'tv-meta-rt-rotten'} />
        {item.criticRating}%
      </span>
    )}
    {!compact && (item.versionCount ?? 1) > 1 && <span className="tv-meta-pill">{item.versionCount} versions</span>}
    {item.discovery?.status && <span className="tv-meta-pill is-status">{item.discovery.status}</span>}
    {spotlight && !item.remaining && item.played && (
      <span className="tv-meta-watched"><TvIcon name="check" className="tv-meta-check" />Watched</span>
    )}
  </div>
}

export type SpotlightLoader = {
  cached: (id: string) => Pick<Card, 'genres' | 'certificate'> | undefined
  load: (id: string, signal: AbortSignal) => Promise<void>
}

// Double-buffered crossfade matching Android TV's CrossfadeBox:
// outgoing slot fades out while incoming slot mounts at opacity 0 and fades in after a brief delay,
// eliminating text pop/flash during horizontal and vertical navigation.
export function CrossfadeSlot<T>({
  itemKey,
  item,
  rapid = false,
  instant = false,
  className = '',
  render
}: {
  itemKey?: string
  item?: T
  rapid?: boolean
  instant?: boolean
  className?: string
  render: (value: T) => React.ReactNode
}) {
  const [state, setState] = useState<{
    active: 0 | 1
    key?: string
    slots: [T | undefined, T | undefined]
    visible: [boolean, boolean]
  }>(() => ({
    active: 0,
    key: itemKey,
    slots: [item, undefined],
    visible: [!!itemKey, false]
  }))

  useEffect(() => {
    if (instant) return
    if (itemKey === state.key) {
      if (item !== state.slots[state.active]) {
        setState(prev => {
          const nextSlots: [T | undefined, T | undefined] = [...prev.slots]
          nextSlots[prev.active] = item
          return { ...prev, slots: nextSlots }
        })
      }
      return
    }
    const inIdx: 0 | 1 = state.active === 0 ? 1 : 0
    setState(prev => {
      const nextSlots: [T | undefined, T | undefined] = [...prev.slots]
      nextSlots[inIdx] = item
      const nextVis: [boolean, boolean] = [false, false]
      return { active: inIdx, key: itemKey, slots: nextSlots, visible: nextVis }
    })
    if (!itemKey) return
    const delay = window.setTimeout(() => {
      setState(prev => {
        if (prev.key !== itemKey) return prev
        const nextVis: [boolean, boolean] = [false, false]
        nextVis[prev.active] = true
        return { ...prev, visible: nextVis }
      })
    }, rapid ? 35 : 55)
    return () => window.clearTimeout(delay)
  }, [itemKey, item, rapid, instant])

  if (instant) {
    return <div className={'pr-xfade' + (className ? ' ' + className : '')}>
      {item ? render(item) : null}
    </div>
  }

  const outMs = rapid ? 50 : 75
  const inMs = rapid ? 65 : 90

  return <div className={'pr-xfade' + (className ? ' ' + className : '')}>
    <div className={'pr-xfade-slot' + (state.visible[0] ? ' is-shown' : '')}
      style={{ transitionDuration: (state.visible[0] ? inMs : outMs) + 'ms' }}>
      {state.slots[0] ? render(state.slots[0]) : null}
    </div>
    <div className={'pr-xfade-slot is-overlay' + (state.visible[1] ? ' is-shown' : '')}
      style={{ transitionDuration: (state.visible[1] ? inMs : outMs) + 'ms' }}>
      {state.slots[1] ? render(state.slots[1]) : null}
    </div>
  </div>
}

function HubSummary({
  item,
  settings,
  spotlight,
  rapid = false
}: {
  item: Card
  settings: PlayerSettings
  spotlight?: SpotlightLoader
  rapid?: boolean
}) {
  const [tick, setTick] = useState(0)

  useEffect(() => {
    const targetId = item.type === 'Episode' && !item.genres.some(g => g.trim()) ? (item.seriesId || item.id) : item.id
    if (!spotlight || item.explore || item.type === 'Browse' || item.type === 'Genre' || item.discovery) return
    if (spotlight.cached(targetId) || (item.genres.length && item.certificate)) return
    const controller = new AbortController()
    const delay = window.setTimeout(() => {
      void spotlight.load(targetId, controller.signal).then(() => {
        if (!controller.signal.aborted) setTick(t => t + 1)
      }).catch(() => undefined)
    }, 180)
    return () => {
      window.clearTimeout(delay)
      controller.abort()
    }
  }, [item.id, item.seriesId, item.type, spotlight])

  return <CrossfadeSlot
    itemKey={item.id}
    item={item}
    rapid={rapid}
    instant
    render={shown => {
      const lookupId = shown.type === 'Episode' && !shown.genres.some(g => g.trim()) ? (shown.seriesId || shown.id) : shown.id
      const patch = spotlight?.cached(lookupId)
      const merged = patch && tick >= 0 ? {
        ...shown,
        genres: shown.genres.length ? shown.genres : patch.genres,
        certificate: shown.certificate || patch.certificate
      } : shown
      const isBrowse = merged.type === 'Browse' || !!merged.explore
      const isGenre = merged.type === 'Genre'
      const epHeading = merged.episodeHeading && merged.episodeHeading !== (merged.title || merged.name)
        ? merged.episodeHeading : undefined

      return <div className="pr-summary">
        {isBrowse ? (
          <>
            <div className="pr-summary-title">{merged.name}</div>
            <div className="pr-summary-copy">
              {merged.metadata && <p className="pr-summary-overview">{merged.metadata}</p>}
            </div>
          </>
        ) : isGenre ? (
          <>
            <div className="pr-summary-title">{merged.name}</div>
            <div className="pr-summary-copy">
              {merged.metadata && <p className="pr-summary-overview">Browse {merged.name} in {merged.metadata}</p>}
            </div>
          </>
        ) : (
          <>
            <MetadataPills item={merged} settings={settings} compact spotlight hub />
            <div className="pr-summary-copy">
              {epHeading && <div className="pr-summary-episode">{epHeading}</div>}
              <p className={'pr-summary-overview' + (epHeading ? ' is-two-line' : '')}>
                {merged.overview || merged.tagline || ''}
              </p>
            </div>
          </>
        )}
      </div>
    }}
  />
}

type HorizontalStepState = { rowId: string; from: Card; dir: -1 | 1; seq: number }

const PinnedRow = React.memo(function PinnedRow({
  shelf,
  rIdx,
  stride,
  isRowActive,
  idx,
  portraitW,
  wideW,
  cardH,
  inset,
  gap,
  viewportWidth,
  showStatusBadge,
  activeStep,
  durationMs,
  busy,
  hasQuickOpen,
  onCardClick,
  onCardContext
}: {
  shelf: Shelf
  rIdx: number
  stride: number
  isRowActive: boolean
  idx: number
  portraitW: number
  wideW: number
  cardH: number
  inset: number
  gap: number
  viewportWidth: number
  showStatusBadge: boolean
  activeStep?: HorizontalStepState
  durationMs: number
  busy: boolean
  hasQuickOpen: boolean
  onCardClick: (shelf: Shelf, card: Card, k: number) => void
  onCardContext: (shelf: Shelf, card: Card, k: number) => void
}) {
  const lead = shelf.items[idx] ?? shelf.items[0]
  const rowWideDefault = !!shelf.wide
  const baseCardW = rowWideDefault ? wideW : portraitW
  const pitch = baseCardW + gap
  const extra = rowWideDefault ? 0 : Math.max(0, wideW - portraitW)
  const leadFull = !!lead && lead.type !== 'Browse' && !lead.explore
  const activeExpanded = isRowActive && leadFull
  const prevCard = activeStep && lead && activeStep.from.id !== lead.id ? activeStep.from : undefined
  const prevFull = !!prevCard && prevCard.type !== 'Browse' && !prevCard.explore

  const historyStart = Math.max(0, idx - (tvRuntime === 'tizen' ? 1 : 2))
  const rightStart = Math.max(0, idx - 1)
  const rightEnd = Math.min(shelf.items.length - 1, idx + Math.ceil(viewportWidth / pitch) + 1)

  return <section className={'pr-row' + (isRowActive ? ' is-active' : '')}
    style={{ top: rIdx * stride + 'px', height: stride + 'px' }}
    aria-label={shelf.label}>
    <h2 className="pr-row-label" style={{ paddingLeft: inset + 'px' }}>{shelf.label}</h2>
    <div className="pr-strip" style={{ height: cardH + 'px' }}>
      {/* 1) Left history bleed (rendered only once scrolled past index 0 to keep DOM & layers lean) */}
      {idx > 0 && (
        <div className="pr-history-bleed" style={{ width: inset + 'px', height: cardH + 'px' }}>
          <div className="pr-rail-track" style={{
            height: cardH + 'px',
            transitionDuration: durationMs + 'ms',
            transform: `translate3d(${-idx * pitch}px, 0, 0)`
          }}>
            {shelf.items.slice(historyStart, idx + 1).map((card, rel) => {
              const k = historyStart + rel
              return <div key={card.id} className="pr-history-card"
                style={{ left: (inset + k * pitch) + 'px', width: baseCardW + 'px', height: cardH + 'px' }}>
                <MediaCardArt item={card} wide={rowWideDefault} showStatusBadge={showStatusBadge} />
              </div>
            })}
          </div>
        </div>
      )}

      {/* 2) Right portrait rail (slides smoothly by 1 pitch on Left/Right and expands/collapses by +extra on Up/Down) */}
      <div className="pr-right-window" style={{ left: (inset + baseCardW + gap) + 'px', height: cardH + 'px' }}>
        <div className="pr-rail-track"
          style={{
            height: cardH + 'px',
            transitionDuration: durationMs + 'ms',
            transform: `translate3d(${-idx * pitch + (activeExpanded ? extra : 0)}px, 0, 0)`
          }}>
          {shelf.items.slice(rightStart, rightEnd + 1).map((card, rel) => {
            const k = rightStart + rel
            const cardIsBrowse = card.type === 'Browse' || !!card.explore
            const w = cardIsBrowse ? portraitW : baseCardW
            const retreatingLead = !!activeStep && activeStep.dir === 1 && k === idx
            const hiddenBehindLead = k < idx || (k === idx && !retreatingLead && (activeExpanded || rowWideDefault))
            return <button key={card.id} type="button" tabIndex={-1}
              data-testid={k === idx ? undefined : 'library-card'} data-card={card.id} data-row={shelf.id}
              aria-label={card.title || card.name}
              className={'pr-rail-card'
                + (retreatingLead ? ' is-retreating' : '')
                + (hiddenBehindLead ? ' is-hidden' : '')}
              style={{
                left: ((k - 1) * pitch) + 'px',
                width: w + 'px',
                height: cardH + 'px'
              }}
              onMouseDown={e => e.preventDefault()}
              onContextMenu={e => {
                if (!hasQuickOpen || cardIsBrowse || card.type === 'Genre' || k <= idx) return
                e.preventDefault()
                onCardContext(shelf, card, k)
              }}
              onClick={() => {
                if (busy || k <= idx) return
                onCardClick(shelf, card, k)
              }}>
              <MediaCardArt item={card} wide={rowWideDefault && !cardIsBrowse}
                showTitleOverlay={rowWideDefault && !cardIsBrowse} showStatusBadge={showStatusBadge} />
            </button>
          })}
        </div>
      </div>

      {/* 3) Stationary lead spotlight slot (fixed wideW container -> zero width reflow inside .pr-stack) */}
      {lead && (
        <div className="pr-lead-slot"
          data-testid="library-card" data-card={lead.id} data-row={shelf.id}
          style={{
            left: inset + 'px',
            width: wideW + 'px',
            height: cardH + 'px'
          }}>
          {!rowWideDefault && (
            <div className="pr-lead-portrait" style={{ width: portraitW + 'px', height: cardH + 'px' }}>
              <MediaCardArt item={lead} wide={false} showStatusBadge={showStatusBadge} />
            </div>
          )}
          {(leadFull || rowWideDefault) && (
            <div className={'pr-lead-wide' + (activeExpanded || rowWideDefault ? ' is-expanded' : '')}
              style={{ width: wideW + 'px', height: cardH + 'px' }}>
              <MediaCardArt item={lead} wide showTitleOverlay showStatusBadge={showStatusBadge} />
            </div>
          )}
          {prevCard && activeStep && (
            <div key={'out:' + activeStep.seq} className="pr-lead-outgoing"
              style={{ width: (prevFull || rowWideDefault ? wideW : portraitW) + 'px', height: cardH + 'px' }}>
              <MediaCardArt item={prevCard} wide={prevFull || rowWideDefault}
                showTitleOverlay={prevFull || rowWideDefault} showStatusBadge={showStatusBadge} />
            </div>
          )}
        </div>
      )}
    </div>
  </section>
})

export default function PinnedRows({
  rows,
  settings,
  memory,
  selectedRow,
  selectedId,
  showPicker = false,
  reservedTop = 0,
  active = true,
  busy = false,
  spotlight,
  showStatusBadge = false,
  onFocusItem,
  onSelectCard,
  onOpenDetails,
  onQuickOpen,
  onUp,
  anchorRef
}: {
  rows: Shelf[]
  settings: PlayerSettings
  memory: ShelfMemory
  selectedRow?: string
  selectedId?: string
  showPicker?: boolean
  reservedTop?: number
  active?: boolean
  busy?: boolean
  spotlight?: SpotlightLoader
  showStatusBadge?: boolean
  onFocusItem: (item: Card, rowId: string) => void
  onSelectCard: (item: Card, rowId: string, remotePlay?: boolean) => void
  onOpenDetails: (item: Card, rowId: string) => void
  onQuickOpen?: (item: Card, rowId: string) => void
  onUp: () => void
  anchorRef?: React.RefObject<HTMLButtonElement | null>
}) {
  const viewport = useViewportSize()
  const metrics = posterMetrics(settings.posterSize)
  const validRows = useMemo(() => rows.filter(r => r.items.length > 0), [rows])

  function retainedIndex(shelf: Shelf) {
    const saved = memory.positions.get(shelf.id)
    if (saved) {
      const byId = shelf.items.findIndex(item => item.id === saved.id)
      if (byId >= 0) return byId
      return Math.max(0, Math.min(saved.index, shelf.items.length - 1))
    }
    if (shelf.id === selectedRow && selectedId) {
      const bySelected = shelf.items.findIndex(item => item.id === selectedId)
      if (bySelected >= 0) return bySelected
    }
    return 0
  }

  const initialRowId = useMemo(() => {
    const preferred = memory.row || selectedRow
    if (preferred && validRows.some(r => r.id === preferred)) return preferred
    return validRows[0]?.id ?? ''
  }, [validRows, memory.row, selectedRow])

  const [rowId, setRowId] = useState(initialRowId)
  const [itemIndex, setItemIndex] = useState(() => {
    const first = validRows.find(r => r.id === initialRowId) ?? validRows[0]
    return first ? retainedIndex(first) : 0
  })
  const [focused, setFocused] = useState(false)
  const [rapidMove, setRapidMove] = useState(false)
  const [verticalMoving, setVerticalMoving] = useState(false)
  const [hStep, setHStep] = useState<{ rowId: string; from: Card; dir: -1 | 1; seq: number } | undefined>(undefined)
  const verticalTimer = useRef<number | undefined>(undefined)
  const pickerRef = useRef<HTMLDivElement>(null)
  const internalAnchor = useRef<HTMLButtonElement | null>(null)
  const okPress = useRef<{ start: number; timer: number; fired: boolean } | undefined>(undefined)
  const lastKeyOk = useRef(0)
  const lastStepTime = useRef(0)
  const lastMoveRef = useRef({ time: 0, axis: 0 })

  const rowIndex = Math.max(0, validRows.findIndex(r => r.id === rowId))
  const currentRow = validRows[rowIndex] ?? validRows[0]
  const safeIndex = currentRow ? Math.max(0, Math.min(itemIndex, currentRow.items.length - 1)) : 0
  const currentItem = currentRow?.items[safeIndex]

  // Re-sync when rows list changes (e.g. tab switch or background refresh)
  useEffect(() => {
    if (!validRows.length) return
    const targetRow = validRows.find(r => r.id === rowId) ?? validRows.find(r => r.id === memory.row) ?? validRows[0]
    if (!targetRow) return
    if (targetRow.id !== rowId) {
      setRowId(targetRow.id)
      setItemIndex(retainedIndex(targetRow))
    } else {
      const saved = memory.positions.get(targetRow.id)
      if (saved) {
        const idx = targetRow.items.findIndex(i => i.id === saved.id)
        if (idx >= 0 && idx !== safeIndex) setItemIndex(idx)
      }
    }
  }, [validRows])

  // Notify parent of active item for dynamic scene backdrop colors
  useEffect(() => {
    if (currentRow && currentItem && active) {
      memory.row = currentRow.id
      memory.positions.set(currentRow.id, { id: currentItem.id, index: safeIndex })
      onFocusItem(currentItem, currentRow.id)
    }
  }, [currentRow?.id, currentItem?.id, safeIndex, active])

  // Pre-fetch & GPU-decode surrounding wide thumbnails AND next-row portrait posters immediately
  // so pressing Left/Right/Up/Down never stalls on texture upload or flashes a 2:3 poster.
  useEffect(() => {
    if (!active || !currentRow) return
    const wideArt = (card?: Card) =>
      card && card.type !== 'Browse' && !card.explore ? (card.wide || card.backdrop || card.poster) : undefined
    const urls: (string | undefined)[] = [
      wideArt(currentItem),
      wideArt(currentRow.items[safeIndex + 1]),
      wideArt(currentRow.items[safeIndex - 1])
    ]
    for (const rowDelta of [1, -1, 2, -2]) {
      const shelf = validRows[rowIndex + rowDelta]
      if (!shelf) continue
      const idx = retainedIndex(shelf)
      urls.push(wideArt(shelf.items[idx]))
      urls.push(wideArt(shelf.items[idx + 1]))
      for (let k = idx + 1; k <= idx + 5 && k < shelf.items.length; k++) {
        const ahead = shelf.items[k]
        if (ahead && ahead.type !== 'Browse' && !ahead.explore) {
          urls.push(shelf.wide ? wideArt(ahead) : ahead.poster)
        }
      }
    }
    urls.push(wideArt(currentRow.items[safeIndex + 2]))
    for (let k = safeIndex + 3; k <= safeIndex + 7 && k < currentRow.items.length; k++) {
      const ahead = currentRow.items[k]
      if (ahead && ahead.type !== 'Browse' && !ahead.explore) {
        urls.push(currentRow.wide ? wideArt(ahead) : ahead.poster)
      }
    }
    prefetchArt(urls)
  }, [active, currentRow, currentItem?.id, rowIndex, safeIndex, validRows])

  // Idle staggered row pre-mount pool (matching Android TV's rowPoolLimit):
  // Keep pool tighter on memory-constrained Tizen TVs (5 rows = active + 2 ahead + 2 behind)
  // so Mali GPU never evicts visible/peeking row tiles mid-glide.
  const ROW_POOL_LIMIT = tvRuntime === 'tizen' ? 5 : 7
  const ROW_POOL_OFFSETS = tvRuntime === 'tizen'
    ? [0, 1, -1, 2, -2]
    : [0, 1, -1, 2, -2, 3, -3, 4, -4]
  const [mountedRowIds, setMountedRowIds] = useState<string[]>(() => {
    const ids: string[] = []
    for (let r = Math.max(0, rowIndex - 1); r <= Math.min(validRows.length - 1, rowIndex + 2); r++) {
      if (validRows[r]) ids.push(validRows[r].id)
    }
    return ids
  })

  useEffect(() => {
    if (!active || busy || verticalMoving || !validRows.length) return
    const valid = new Set(validRows.map(r => r.id))
    const currentIds = mountedRowIds.filter(id => valid.has(id))
    const currentSet = new Set(currentIds)
    const targetIds: string[] = []
    for (const offset of ROW_POOL_OFFSETS) {
      if (targetIds.length >= ROW_POOL_LIMIT) break
      const candidate = validRows[rowIndex + offset]
      if (candidate) targetIds.push(candidate.id)
    }
    const targetSet = new Set(targetIds)
    const nextToAdd = targetIds.find(id => !currentSet.has(id))
    const needsPrune = currentIds.some(id => !targetSet.has(id)) || currentIds.length !== mountedRowIds.length
    if (!nextToAdd && !needsPrune) return
    const timer = window.setTimeout(() => {
      setMountedRowIds(prev => {
        const kept = prev.filter(id => valid.has(id))
        if (nextToAdd) {
          if (!kept.includes(nextToAdd)) kept.push(nextToAdd)
          if (kept.length > ROW_POOL_LIMIT) {
            const idxMap = new Map(validRows.map((r, i) => [r.id, i]))
            kept.sort((a, b) => Math.abs((idxMap.get(a) ?? 0) - rowIndex) - Math.abs((idxMap.get(b) ?? 0) - rowIndex))
            kept.length = ROW_POOL_LIMIT
          }
          return kept
        }
        return kept.filter(id => targetSet.has(id))
      })
    }, 90)
    return () => window.clearTimeout(timer)
  }, [active, busy, verticalMoving, validRows, rowIndex, mountedRowIds])

  // Ensure the active row and its immediate neighbors are always in the mounted pool.
  const activeMountedSet = useMemo(() => {
    const set = new Set(mountedRowIds)
    for (const delta of [0, 1, -1]) {
      const shelf = validRows[rowIndex + delta]
      if (shelf) set.add(shelf.id)
    }
    return set
  }, [mountedRowIds, validRows, rowIndex])

  // Keep selected row visible in the horizontal RowPicker bar after the vertical glide settles
  useEffect(() => {
    if (!showPicker || !currentRow || verticalMoving) return
    const btn = pickerRef.current?.querySelector<HTMLButtonElement>(`[data-picker-row="${currentRow.id}"]`)
    btn?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [showPicker, currentRow?.id, verticalMoving])

  useEffect(() => () => {
    if (okPress.current) window.clearTimeout(okPress.current.timer)
    if (verticalTimer.current) window.clearTimeout(verticalTimer.current)
  }, [])

  // Deterministic 10-foot Android TV geometry on the normalized 1920x1080 canvas (1dp = 2px)
  const headerH = 128
  const pickerH = showPicker && validRows.length > 1 ? 64 : 0
  const availH = Math.max(520, viewport.height - headerH - reservedTop - pickerH)
  const labelH = 64
  const summaryH = 168
  const rowPadBottom = 52
  const rawPortraitW = peekWidth(viewport.width - metrics.inset, metrics.visible, metrics.gap)
  const maxCardH = Math.max(210, availH - labelH - summaryH - 76)
  const portraitW = Math.max(140, Math.min(rawPortraitW, Math.floor(maxCardH / 1.5)))
  const cardH = Math.round(portraitW * 1.5)
  const wideW = Math.round(cardH * 16 / 9)
  const stride = labelH + cardH + summaryH + rowPadBottom
  const moveDurationMs = settings.animations === 'off'
    ? 0
    : tvRuntime === 'tizen'
      ? (rapidMove ? 110 : 200)
      : (rapidMove ? 75 : 185)

  const callbacksRef = useRef({ memory, onSelectCard, onQuickOpen })
  callbacksRef.current = { memory, onSelectCard, onQuickOpen }

  const handleRailCardClick = React.useCallback((shelf: Shelf, card: Card, k: number) => {
    callbacksRef.current.memory.row = shelf.id
    callbacksRef.current.memory.positions.set(shelf.id, { id: card.id, index: k })
    setHStep(undefined)
    setRowId(shelf.id)
    setItemIndex(k)
    internalAnchor.current?.focus({ preventScroll: true })
    callbacksRef.current.onSelectCard(card, shelf.id)
  }, [])

  const handleRailCardContext = React.useCallback((shelf: Shelf, card: Card, k: number) => {
    callbacksRef.current.memory.row = shelf.id
    callbacksRef.current.memory.positions.set(shelf.id, { id: card.id, index: k })
    setHStep(undefined)
    setRowId(shelf.id)
    setItemIndex(k)
    callbacksRef.current.onQuickOpen?.(card, shelf.id)
  }, [])

  useEffect(() => {
    if (!hStep) return
    const t = window.setTimeout(() => {
      setHStep(cur => (cur?.seq === hStep.seq ? undefined : cur))
    }, moveDurationMs + 30)
    return () => window.clearTimeout(t)
  }, [hStep?.seq, moveDurationMs])

  function setAnchor(node: HTMLButtonElement | null) {
    internalAnchor.current = node
    if (anchorRef) (anchorRef as React.MutableRefObject<HTMLButtonElement | null>).current = node
  }

  function jumpToRow(target: Shelf, focusAnchor = false) {
    const idx = retainedIndex(target)
    const item = target.items[idx]
    if (!item) return
    memory.row = target.id
    memory.positions.set(target.id, { id: item.id, index: idx })
    if (verticalTimer.current) window.clearTimeout(verticalTimer.current)
    setVerticalMoving(true)
    verticalTimer.current = window.setTimeout(() => setVerticalMoving(false), moveDurationMs + 40)
    setHStep(undefined)
    setRowId(target.id)
    setItemIndex(idx)
    if (focusAnchor) internalAnchor.current?.focus({ preventScroll: true })
  }

  function stepHorizontal(delta: number) {
    if (!currentRow) return
    const nextIdx = safeIndex + delta
    if (nextIdx < 0 || nextIdx >= currentRow.items.length) return
    const nextItem = currentRow.items[nextIdx]
    memory.positions.set(currentRow.id, { id: nextItem.id, index: nextIdx })
    setItemIndex(nextIdx)
  }

  function stepVertical(delta: number) {
    const targetIdx = rowIndex + delta
    if (targetIdx < 0) {
      if (showPicker && validRows.length > 1) {
        const btn = pickerRef.current?.querySelector<HTMLButtonElement>(`[data-picker-row="${currentRow?.id}"]`)
          ?? pickerRef.current?.querySelector<HTMLButtonElement>('button')
        btn?.focus({ preventScroll: true })
      } else {
        onUp()
      }
      return
    }
    const target = validRows[targetIdx]
    if (target) jumpToRow(target)
  }

  function cancelOkHold() {
    if (okPress.current) {
      window.clearTimeout(okPress.current.timer)
      okPress.current = undefined
    }
  }

  function handleAnchorKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
    if (!currentRow || !currentItem || busy) return
    const now = Date.now()
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault()
      event.stopPropagation()
      cancelOkHold()
      // Responsive 75ms rapid pacing matching private Siarr (185ms normal / 75ms rapid repeat)
      if (event.repeat && now - lastStepTime.current < 55) return
      const axis = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' ? -2 : 2
      const isRapid = event.repeat || (axis === lastMoveRef.current.axis && now - lastMoveRef.current.time <= 550)
      lastMoveRef.current = { time: now, axis }
      lastStepTime.current = now
      if (isRapid !== rapidMove) setRapidMove(isRapid)
      if (event.key === 'ArrowLeft') stepHorizontal(-1)
      else if (event.key === 'ArrowRight') stepHorizontal(1)
      else if (event.key === 'ArrowUp') stepVertical(-1)
      else if (event.key === 'ArrowDown') stepVertical(1)
      return
    }
    if (isPlayShortcut(event)) {
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat && currentItem.playable && !currentItem.explore && !currentItem.discovery) {
        onSelectCard(currentItem, currentRow.id, true)
      }
      return
    }
    if (isInfoKey(event)) {
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) onOpenDetails(currentItem, currentRow.id)
      return
    }
    if (isOkKey(event)) {
      event.preventDefault()
      event.stopPropagation()
      if (event.repeat) return
      if (!currentItem.explore && currentItem.type !== 'Browse' && currentItem.type !== 'Genre' && onQuickOpen) {
        const state = { start: now, fired: false, timer: 0 }
        state.timer = window.setTimeout(() => {
          state.fired = true
          onQuickOpen(currentItem, currentRow.id)
        }, 620)
        okPress.current = state
      } else {
        lastKeyOk.current = Date.now()
        onSelectCard(currentItem, currentRow.id)
      }
    }
  }

  function handleAnchorKeyUp(event: React.KeyboardEvent<HTMLButtonElement>) {
    if (!currentRow || !currentItem || !isOkKey(event)) return
    event.preventDefault()
    event.stopPropagation()
    const hold = okPress.current
    cancelOkHold()
    lastKeyOk.current = Date.now()
    if (hold && !hold.fired) onSelectCard(currentItem, currentRow.id)
  }

  if (!validRows.length || !currentRow || !currentItem) return null

  const activeIsBrowse = currentItem.type === 'Browse' || !!currentItem.explore
  const anchorW = activeIsBrowse ? portraitW : wideW

  return <div className="pr-root" style={{
    '--poster-radius': metrics.radius + 'px'
  } as React.CSSProperties}>
    {showPicker && validRows.length > 1 && (
      <div ref={pickerRef} className="pr-picker" role="tablist" aria-label="Home rows" data-tv-strip
        onKeyDown={event => {
          const buttons = Array.from(pickerRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])
          const idx = buttons.indexOf(event.target as HTMLButtonElement)
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault(); event.stopPropagation()
            const next = buttons[idx + (event.key === 'ArrowRight' ? 1 : -1)]
            if (next) {
              next.focus({ preventScroll: true })
            }
          } else if (event.key === 'ArrowUp') {
            event.preventDefault(); event.stopPropagation()
            onUp()
          } else if (event.key === 'ArrowDown') {
            event.preventDefault(); event.stopPropagation()
            internalAnchor.current?.focus({ preventScroll: true })
          }
        }}>
        {validRows.map(shelf => {
          const selected = shelf.id === currentRow.id
          return <button key={shelf.id} type="button" role="tab" aria-selected={selected}
            data-picker-row={shelf.id}
            className={'tv-underlined-tab' + (selected ? ' is-selected' : '')}
            onClick={() => jumpToRow(shelf, true)}>
            {shelf.label}
          </button>
        })}
      </div>
    )}

    <div className="pr-viewport">
      <div className="pr-stack" style={{
        transitionDuration: moveDurationMs + 'ms',
        transform: `translate3d(0, ${-rowIndex * stride}px, 0)`
      }}>
        {validRows.map((shelf, rIdx) => {
          if (!activeMountedSet.has(shelf.id)) return null
          const isRowActive = rIdx === rowIndex
          const idx = isRowActive ? safeIndex : retainedIndex(shelf)
          const activeStep = isRowActive && hStep?.rowId === shelf.id ? hStep : undefined
          return <PinnedRow key={shelf.id}
            shelf={shelf}
            rIdx={rIdx}
            stride={stride}
            isRowActive={isRowActive}
            idx={idx}
            portraitW={portraitW}
            wideW={wideW}
            cardH={cardH}
            inset={metrics.inset}
            gap={metrics.gap}
            viewportWidth={viewport.width}
            showStatusBadge={showStatusBadge}
            activeStep={activeStep}
            durationMs={isRowActive ? moveDurationMs : 185}
            busy={busy}
            hasQuickOpen={!!onQuickOpen}
            onCardClick={handleRailCardClick}
            onCardContext={handleRailCardContext} />
        })}
      </div>

      {/* Stationary spotlight summary outside .pr-stack -> never re-rasterizes during vertical glides */}
      <div className="pr-summary-stage" style={{
        top: (labelH + cardH) + 'px',
        left: metrics.inset + 'px',
        height: summaryH + 'px'
      }}>
        <HubSummary item={currentItem} settings={settings} spotlight={spotlight} rapid={rapidMove} />
      </div>

      {/* Stationary TV focus anchor & ring locked cleanly over the focused card slot */}
      <button ref={setAnchor} type="button"
        className={'pr-focus-anchor' + (focused ? ' is-focused' : '')}
        data-pr-anchor
        data-card={currentItem.id}
        data-row={currentRow.id}
        disabled={busy || !active}
        aria-label={[currentItem.title || currentItem.name, currentRow.label].join(' · ')}
        style={{
          top: labelH + 'px',
          left: metrics.inset + 'px',
          width: anchorW + 'px',
          height: cardH + 'px',
          borderRadius: metrics.radius + 'px'
        }}
        onFocus={() => setFocused(true)}
        onBlur={() => { setFocused(false); cancelOkHold() }}
        onKeyDown={handleAnchorKeyDown}
        onKeyUp={handleAnchorKeyUp}
        onContextMenu={e => {
          if (!onQuickOpen || activeIsBrowse || currentItem.type === 'Genre') return
          e.preventDefault()
          onQuickOpen(currentItem, currentRow.id)
        }}
        onClick={() => {
          if (Date.now() - lastKeyOk.current < 300) return
          if (!busy) onSelectCard(currentItem, currentRow.id)
        }} />
    </div>
  </div>
}
