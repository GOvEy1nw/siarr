import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Client } from '@siarr/playback'
import type { LibraryState } from '@siarr/playback/src/useLibrary'
import type { DiscoverState } from '@siarr/playback/src/useDiscover'
import type { IptvState } from '@siarr/playback/src/useIptv'
import {
  orderedLibraries, visibleTab, type Card, type CollectionSort, type Credit
} from '@siarr/playback/src/library'
import { type PlayerSettings } from '@siarr/playback/src/controls'
import { wallQuickSorts } from '@siarr/playback/src/wall'
import { SceneBackdrop } from './Scene'
import type { SceneSurface } from '@siarr/playback/src/sceneColours'
import { SiarrWordmark, TvIcon, type TvIconName } from './TvIcons'
import PinnedRows, {
  CrossfadeSlot, MediaCardArt, MetadataPills, peekWidth, posterMetrics, useViewportSize, type ShelfMemory
} from './PinnedRows'
import SettingsModal, { type SettingsTab } from './SettingsModal'
import type { TvArtworkCache } from './artCache'
import { prefetchArt } from './artPrefetch'
import {
  isBackKey, isFastForward, isInfoKey, isOkKey, isPlayShortcut, isRewind, openExternalUrl, tvRuntime
} from './tvPlatform'
import { tvLog } from './tvDiagnostics'
import { useTvUpdater } from './useTvUpdater'
import './library.css'

export type TvSurface = {
  id: 'discover' | 'live'
  content: React.ReactNode
  close: () => boolean | void
  fullscreen?: boolean
  channel?: { brand?: string }
  activeCard?: Card
  backdropUri?: string
  backdropDetail?: boolean
}

type Props = {
  client?: Client
  library: LibraryState
  discover: () => void
  linked: boolean
  liveConfigured: boolean
  live: () => void
  iptv: IptvState
  surface?: TvSurface
  openSettingsTab?: SettingsTab | null
  onClearSettingsTab?: () => void
  onRootBack?: () => void
  switchAccount: () => void
  logout: () => void
  connection: DiscoverState['connection']
  user: string
  portrait?: string
  server?: string
  approval?: Client['quickConnect']
  busy: boolean
  message: string
  forceHls: boolean
  toggleHls: () => void
  artwork?: TvArtworkCache
}

function Clock() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000)
    return () => window.clearInterval(timer)
  }, [])
  return <time className="tv-clock-time" dateTime={now.toISOString()}>
    {now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
  </time>
}

// Focusable helper for horizontal strips (tabs, hubs, action bars)
function stepStrip(container: HTMLElement | null, target: HTMLElement, delta: number): boolean {
  if (!container) return false
  const controls = Array.from(container.querySelectorAll<HTMLElement>('button:enabled, input:enabled'))
  const idx = controls.indexOf(target)
  if (idx < 0) return false
  const next = controls[idx + delta]
  if (!next) return false
  next.focus({ preventScroll: true })
  next.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  return true
}

function QuickActionIcon(role?: string): TvIconName {
  switch (role) {
    case 'play': return 'play'
    case 'restart': return 'restart'
    case 'shuffle': return 'shuffle'
    case 'trailer': return 'trailer'
    case 'save': return 'heart'
    case 'details': return 'info'
    case 'info': return 'info'
    case 'seen': return 'eye'
    case 'unseen': return 'eye_off'
    case 'Version': return 'video'
    case 'Audio': return 'volume'
    case 'Subtitles': return 'captions'
    default: return 'chevron_right'
  }
}

function QuickContextModal({
  library: l,
  detailItem,
  onChooseCredit
}: {
  library: LibraryState
  detailItem?: Card
  onChooseCredit: (credit: Credit) => void
}) {
  const quick = l.quick!
  const panelRef = useRef<HTMLElement>(null)
  const [trailerPicker, setTrailerPicker] = useState(false)

  // Two-column Details + Actions menu opens only for the active Detail item or focused Episode (matching Android TV)
  const isMediaInfo = !!quick.mediaInfo
  const isSubPanel = isMediaInfo || !!quick.warning || quick.cancelLabel === 'Back'
  const isDetailMatch = !!detailItem && (
    detailItem.id === quick.item.id ||
    (detailItem.type !== 'Movie' && l.focusedEpisode?.id === quick.item.id)
  )
  const detailsItem = (detailItem && detailItem.id === quick.item.id) ? detailItem : (isDetailMatch && detailItem ? detailItem : quick.item)
  const showSideBySide = !isSubPanel && !trailerPicker && isDetailMatch && (
    detailsItem.type === 'Movie' || detailsItem.type === 'Episode' || detailsItem.type === 'Series'
  )

  const selectActions = quick.actions.filter(a => a.section === 'select')
  const trackSelectors = selectActions.filter(a => a.role === 'Version' || a.role === 'Audio' || a.role === 'Subtitles')
  const extraSelectActions = selectActions.filter(a => a.role !== 'Version' && a.role !== 'Audio' && a.role !== 'Subtitles')
  const rightTop = quick.actions.filter(a => a.section === 'top')
  const rightMark = quick.actions.filter(a => a.section === 'mark')
  const rightBottom = quick.actions.filter(a => a.section === 'bottom' || (!a.section && !showSideBySide))

  const genres: Credit[] = (detailsItem.genreCredits?.length
    ? detailsItem.genreCredits
    : detailsItem.genres.map(name => ({ kind: 'Genre' as const, name }))).slice(0, 8)
  const studios = (detailsItem.studios ?? []).slice(0, 8)
  const castList = useMemo(() => {
    const out: Credit[] = []
    if (l.detail && l.detail.id === detailsItem.id) {
      for (const c of l.people?.flatMap(g => g.credits) ?? []) out.push(c)
    }
    if (!out.length && detailsItem.credits?.length) {
      for (const c of detailsItem.credits) {
        if (c.kind === 'Director' || c.kind === 'Cast') out.push(c)
      }
    }
    if (!out.length) {
      for (const d of detailsItem.directors ?? []) out.push({ kind: 'Director', name: d })
      for (const c of detailsItem.cast ?? []) out.push({ kind: 'Cast', name: c })
    }
    return out.slice(0, 8)
  }, [detailsItem, l.detail, l.people])

  // Focus Play/Resume button by default on open (per user requirement #16)
  useLayoutEffect(() => {
    const node = panelRef.current
    if (!node) return
    if (node.contains(document.activeElement)) return
    const preferred =
      node.querySelector<HTMLButtonElement>('[data-default-focus]:enabled') ??
      node.querySelector<HTMLButtonElement>('button:enabled')
    preferred?.focus({ preventScroll: true })
  }, [isSubPanel, trailerPicker, quick.item.id, quick.actions.length])

  function closeOrBack() {
    if (trailerPicker) { setTrailerPicker(false); return }
    quick.close()
  }

  function runAction(action: NonNullable<LibraryState['quick']>['actions'][number]) {
    if (quick.busy) return
    if (action.role === 'trailer' && quick.trailers && quick.trailers.length > 0) {
      if (quick.trailers.length === 1) {
        const t = quick.trailers[0]
        if (t.open) t.open()
        else if (t.url) { quick.close(); openExternalUrl(t.url) }
      } else {
        setTrailerPicker(true)
      }
      return
    }
    action.run()
  }

  function onKeyDown(event: React.KeyboardEvent) {
    event.stopPropagation()
    if (isBackKey(event)) {
      event.preventDefault()
      if (!event.repeat) closeOrBack()
      return
    }
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(event.key)) return
    const node = panelRef.current
    if (!node) return
    const buttons = Array.from(node.querySelectorAll<HTMLButtonElement>('button:enabled'))
    const active = event.target as HTMLButtonElement
    const idx = buttons.indexOf(active)
    if (idx < 0) return

    event.preventDefault()
    if (showSideBySide) {
      const leftCol = node.querySelector<HTMLElement>('.qm-left')
      const rightCol = node.querySelector<HTMLElement>('.qm-right')
      const inLeft = !!leftCol?.contains(active)
      const colBtns = Array.from((inLeft ? leftCol : rightCol)?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? [])
      const otherBtns = Array.from((inLeft ? rightCol : leftCol)?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? [])
      const colIdx = colBtns.indexOf(active)

      if (event.key === 'ArrowRight' && inLeft && otherBtns.length) {
        otherBtns[0]?.focus({ preventScroll: true })
        otherBtns[0]?.scrollIntoView({ block: 'nearest' })
        return
      }
      if (event.key === 'ArrowLeft' && !inLeft) {
        // Check if there is a paired sibling to the left in the 2-column button grid
        const pairRow = active.closest('.qm-pair-grid')
        if (pairRow) {
          const rowBtns = Array.from(pairRow.querySelectorAll<HTMLButtonElement>('button:enabled'))
          const rIdx = rowBtns.indexOf(active)
          if (rIdx % 2 === 1 && rowBtns[rIdx - 1]) {
            rowBtns[rIdx - 1].focus({ preventScroll: true })
            return
          }
        }
        if (otherBtns.length) {
          otherBtns[0]?.focus({ preventScroll: true })
          otherBtns[0]?.scrollIntoView({ block: 'nearest' })
          return
        }
      }
      if (!inLeft && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
        const pairRow = active.closest('.qm-pair-grid')
        if (pairRow) {
          const rowBtns = Array.from(pairRow.querySelectorAll<HTMLButtonElement>('button:enabled'))
          const rIdx = rowBtns.indexOf(active)
          const step = event.key === 'ArrowRight' ? 1 : -1
          if (rowBtns[rIdx + step]) {
            rowBtns[rIdx + step].focus({ preventScroll: true })
            return
          }
        }
      }
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        const step = event.key === 'ArrowDown' ? 1 : -1
        const next = colBtns[colIdx + step]
        if (next) {
          next.focus({ preventScroll: true })
          next.scrollIntoView({ block: 'nearest' })
        }
        return
      }
    }

    const step = event.key === 'ArrowUp' || event.key === 'ArrowLeft' || (event.key === 'Tab' && event.shiftKey) ? -1 : 1
    const next = buttons[(idx + step + buttons.length) % buttons.length]
    next?.focus({ preventScroll: true })
    next?.scrollIntoView({ block: 'nearest' })
  }

  return <div className="tv-modal-shade" onClick={closeOrBack}>
    <section ref={panelRef}
      className={'qm-panel' + (showSideBySide ? ' is-wide' : '') + (isMediaInfo ? ' is-info' : '')}
      role="dialog" aria-modal="true" aria-labelledby="qm-title" aria-busy={quick.busy}
      onClick={e => e.stopPropagation()} onKeyDown={onKeyDown}>

      {isMediaInfo ? (
        <>
          <div className="qm-header">
            <h2 id="qm-title">Media info</h2>
          </div>
          <div className="qm-info-scroll">
            {quick.mediaInfo!.map((section, sIdx) => (
              <div key={section.title + ':' + sIdx} className="qm-info-section">
                <div className="qm-info-head">
                  <h3>{section.title}</h3>
                  {quick.mediaInfo!.length > 1 && section.selected && (
                    <span className="qm-active-badge">Active</span>
                  )}
                </div>
                <dl className="qm-info-dl">
                  {section.fields.map((field, fIdx) => (
                    <div key={field.label + ':' + fIdx} className="qm-info-row">
                      <dt>{field.label}</dt>
                      <dd>{field.value}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            ))}
          </div>
          <div className="qm-footer">
            <button type="button" data-default-focus className="qm-btn" onClick={closeOrBack}>Back</button>
          </div>
        </>
      ) : trailerPicker && quick.trailers ? (
        <>
          <div className="qm-header">
            <h2 id="qm-title">Trailers</h2>
            <span className="qm-sub">{quick.item.title || quick.item.name}</span>
          </div>
          <div className="qm-list">
            {quick.trailers.map((t, i) => (
              <button key={t.key} type="button" data-default-focus={i === 0 ? '' : undefined}
                className="qm-list-btn" onClick={() => {
                  if (t.open) t.open()
                  else if (t.url) { quick.close(); openExternalUrl(t.url) }
                }}>
                <span>{t.name}</span>
                <span className="qm-badge">{t.source}</span>
              </button>
            ))}
          </div>
          <div className="qm-footer">
            <button type="button" className="qm-btn" onClick={() => setTrailerPicker(false)}>Back</button>
          </div>
        </>
      ) : showSideBySide ? (
        <div className="qm-columns">
          {/* Left column: Android TV compact Details (selector pills + inline comma-separated Cast/Genres/Studios) */}
          <div className="qm-left">
            <h2 id="qm-title" className="qm-details-heading">Details</h2>

            {(trackSelectors.length > 0 || (l.videoSpec && l.detail?.id === detailsItem.id)) && (
              <div className="qm-selector-row">
                {!trackSelectors.some(a => a.role === 'Version') && l.videoSpec && l.detail?.id === detailsItem.id && (
                  <span className="qm-selector-pill is-static">
                    <TvIcon name="video" className="qm-chip-icon" />
                    <span>{l.videoSpec}</span>
                  </span>
                )}
                {trackSelectors.map((action, idx) => (
                  <button key={action.label + ':' + idx} type="button" className="qm-selector-pill"
                    disabled={quick.busy} onClick={() => runAction(action)}>
                    <TvIcon name={QuickActionIcon(action.role)} className="qm-chip-icon" />
                    <span>{action.compactLabel || action.label}</span>
                    <span className="qm-caret" aria-hidden="true">▾</span>
                  </button>
                ))}
              </div>
            )}

            {castList.length > 0 && (
              <div className="qm-inline-row">
                <span className="qm-inline-label">Cast &amp; Crew:</span>
                {castList.map((person, idx) => (
                  <React.Fragment key={(person.id || person.name) + ':' + idx}>
                    {person.id ? (
                      <button type="button" className="qm-inline-link"
                        onClick={() => { quick.close(); onChooseCredit(person) }}>
                        {person.name}
                      </button>
                    ) : (
                      <span className="qm-inline-text">{person.name}</span>
                    )}
                    {idx < castList.length - 1 && <span className="qm-inline-sep">, </span>}
                  </React.Fragment>
                ))}
              </div>
            )}

            {genres.length > 0 && (
              <div className="qm-inline-row">
                <span className="qm-inline-label">Genres:</span>
                {genres.map((g, idx) => (
                  <React.Fragment key={(g.id || g.name) + ':' + idx}>
                    {g.id ? (
                      <button type="button" className="qm-inline-link"
                        onClick={() => { quick.close(); onChooseCredit(g) }}>
                        {g.name}
                      </button>
                    ) : (
                      <span className="qm-inline-text">{g.name}</span>
                    )}
                    {idx < genres.length - 1 && <span className="qm-inline-sep">, </span>}
                  </React.Fragment>
                ))}
              </div>
            )}

            {studios.length > 0 && (
              <div className="qm-inline-row">
                <span className="qm-inline-label">Studios:</span>
                <span className="qm-inline-text">{studios.join(', ')}</span>
              </div>
            )}
          </div>

          {/* Right column: Action buttons with Play/Resume receiving default focus (Back dismisses, no Cancel button) */}
          <div className="qm-right">
            {quick.error && <p className="qm-error" role="alert">{quick.error}</p>}
            {quick.busy && <p className="qm-status" role="status">Working…</p>}

            <div className="qm-pair-grid">
              {rightTop.map((action, idx) => (
                <button key={action.label + ':' + idx} type="button"
                  data-default-focus={action.role === 'play' || (idx === 0 && !rightTop.some(a => a.role === 'play')) ? '' : undefined}
                  className={'qm-tile-btn' + (action.role === 'play' ? ' is-primary' : '')}
                  disabled={quick.busy}
                  onClick={() => runAction(action)}>
                  <TvIcon name={QuickActionIcon(action.role)} className="qm-tile-icon" />
                  <span>{action.compactLabel || action.label}</span>
                </button>
              ))}
            </div>

            {rightMark.length > 0 && (
              <>
                <h3 className="qm-section-heading">Mark as</h3>
                <div className="qm-pair-grid qm-mark-grid">
                  {rightMark.map((action, idx) => (
                    <button key={action.label + ':' + idx} type="button"
                      className={'qm-tile-btn' + (action.selected ? ' is-selected' : '')}
                      aria-pressed={action.selected}
                      disabled={quick.busy}
                      onClick={() => runAction(action)}>
                      <TvIcon name={QuickActionIcon(action.role)} className="qm-tile-icon" />
                      <span>{action.compactLabel || action.label}</span>
                    </button>
                  ))}
                </div>
              </>
            )}

            {extraSelectActions.length > 0 && (
              <>
                <h3 className="qm-section-heading">Select</h3>
                <div className="qm-stack-list">
                  {extraSelectActions.map((action, idx) => (
                    <button key={action.label + ':' + idx} type="button" className="qm-list-btn"
                      disabled={quick.busy} onClick={() => runAction(action)}>
                      {action.label}
                    </button>
                  ))}
                </div>
              </>
            )}

            {rightBottom.length > 0 && (
              <div className="qm-stack-list">
                {rightBottom.map((action, idx) => (
                  <button key={action.label + ':' + idx} type="button" className="qm-list-btn"
                    disabled={quick.busy} onClick={() => runAction(action)}>
                    {action.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="qm-header">
            <h2 id="qm-title">{quick.item.title || quick.item.name}</h2>
            {quick.hint && <span className="qm-sub">{quick.hint}</span>}
          </div>
          {quick.warning && <p className="qm-warning">{quick.warning}</p>}
          {quick.error && <p className="qm-error" role="alert">{quick.error}</p>}
          {quick.busy && <p className="qm-status" role="status">Working…</p>}
          <div className="qm-list">
            {quick.actions.map((action, idx) => (
              <button key={action.label + ':' + idx} type="button"
                data-default-focus={(!quick.warning && (action.selected || idx === 0)) ? '' : undefined}
                className={'qm-list-btn' + (action.selected ? ' is-selected' : '')}
                aria-pressed={action.selected}
                disabled={quick.busy}
                onClick={() => runAction(action)}>
                <span>{action.label}</span>
                {action.selected && <TvIcon name="check" className="qm-check" />}
              </button>
            ))}
          </div>
          <div className="qm-footer">
            <button type="button" data-default-focus={quick.warning ? '' : undefined}
              className="qm-cancel-btn" disabled={quick.busy} onClick={closeOrBack}>
              {quick.cancelLabel}
            </button>
          </div>
        </>
      )}
    </section>
  </div>
}

const ALPHABET = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')]

type SceneStore = {
  get: () => Card | undefined
  set: (next: Card | undefined) => void
  subscribe: (fn: () => void) => () => void
}

function useSceneStore(): SceneStore {
  const current = useRef<Card | undefined>(undefined)
  const listeners = useRef(new Set<() => void>())
  return useMemo(() => ({
    get: () => current.current,
    set: (next: Card | undefined) => {
      if (current.current?.id === next?.id && current.current === next) return
      current.current = next
      for (const fn of listeners.current) fn()
    },
    subscribe: (fn: () => void) => {
      listeners.current.add(fn)
      return () => { listeners.current.delete(fn) }
    }
  }), [])
}

function LiveSceneBackdrop({
  store,
  override,
  useStore,
  detail,
  surface,
  backdropUri,
  dim,
  backdropStyle,
  animate,
  tintHex
}: {
  store: SceneStore
  override?: Card
  useStore: boolean
  detail: boolean
  surface: SceneSurface
  backdropUri?: string
  dim: number
  backdropStyle: PlayerSettings['backdropStyle']
  animate: boolean
  tintHex?: string
}) {
  const stored = React.useSyncExternalStore(store.subscribe, store.get, store.get)
  return <SceneBackdrop
    item={useStore ? stored : override}
    detail={detail}
    surface={surface}
    backdropUri={backdropUri}
    dim={dim}
    backdropStyle={backdropStyle}
    animate={animate}
    tintHex={tintHex}
  />
}

const WallCard = React.memo(function WallCard({
  item,
  idx,
  isCurrent,
  width,
  height,
  marginRight,
  busy,
  onCardFocus,
  onCardQuick,
  onCardClick
}: {
  item: Card
  idx: number
  isCurrent: boolean
  width: number
  height: number
  marginRight: number
  busy: boolean
  onCardFocus: (item: Card, idx: number, el: HTMLButtonElement) => void
  onCardQuick: (item: Card) => void
  onCardClick: (item: Card) => void
}) {
  return <button type="button"
    className="wall-card"
    style={{ width: width + 'px', height: height + 'px', marginRight: marginRight ? marginRight + 'px' : undefined }}
    data-testid="library-card"
    data-card={item.id}
    data-wall-idx={idx}
    data-wall-current={isCurrent ? 'true' : undefined}
    disabled={busy}
    aria-label={item.title || item.name}
    onFocus={e => onCardFocus(item, idx, e.currentTarget)}
    onContextMenu={e => { e.preventDefault(); onCardQuick(item) }}
    onClick={() => onCardClick(item)}>
    <MediaCardArt item={item} noFade />
  </button>
})

const WallSpotlight = React.memo(function WallSpotlight({
  store,
  fallback,
  label,
  settings
}: {
  store: { subscribe: (fn: () => void) => () => void; get: () => Card | undefined }
  fallback?: Card
  label: string
  settings: PlayerSettings
}) {
  const active = React.useSyncExternalStore(store.subscribe, store.get, store.get)
  const spot = active ?? fallback
  const [failedLogo, setFailedLogo] = useState('')
  const [settledLogo, setSettledLogo] = useState<string | undefined>(() => spot?.logo)
  const activeLogo = spot?.logo

  useEffect(() => {
    if (!settings.showLogos || !activeLogo) { setSettledLogo(undefined); return }
    const timer = window.setTimeout(() => setSettledLogo(activeLogo), 220)
    return () => window.clearTimeout(timer)
  }, [settings.showLogos, activeLogo])

  return <div className="wall-spotlight">
    {spot ? (
      <CrossfadeSlot
        itemKey={spot.id}
        item={spot}
        instant
        render={shown => {
          const showLogo = !!(settings.showLogos && shown.logo && settledLogo === shown.logo && failedLogo !== shown.logo)
          return <>
            <div className="wall-spot-title-slot">
              {showLogo ? (
                <img className="wall-spot-logo" src={shown.logo} alt={shown.title || shown.name} decoding="async"
                  onError={() => setFailedLogo(shown.logo!)} />
              ) : (
                <h1 className="wall-spot-title">{shown.title || shown.name}</h1>
              )}
            </div>
            <MetadataPills item={shown} settings={settings} spotlight />
            <div className="wall-spot-copy">
              <p className="wall-spot-overview">{shown.overview || shown.tagline || ''}</p>
            </div>
          </>
        }}
      />
    ) : (
      <div className="wall-spot-title-slot">
        <h1 className="wall-spot-title">{label}</h1>
      </div>
    )}
  </div>
})

function PosterWall({
  items,
  label,
  settings,
  wallOptions,
  loading,
  more,
  busy,
  selectedId,
  onFocusItem,
  onSelectCard,
  onOpenDetails,
  onQuickOpen,
  onLoadMore,
  onUp,
  gridRef,
  extraControls
}: {
  items: Card[]
  label: string
  settings: PlayerSettings
  wallOptions?: LibraryState['wallOptions']
  loading: boolean
  more: boolean
  busy: boolean
  selectedId?: string
  onFocusItem: (item: Card) => void
  onSelectCard: (item: Card, remotePlay?: boolean) => void
  onOpenDetails: (item: Card) => void
  onQuickOpen: (item: Card) => void
  onLoadMore: () => void
  onUp: () => void
  gridRef?: React.RefObject<HTMLDivElement | null>
  extraControls?: React.ReactNode
}) {
  const viewport = useViewportSize()
  const metrics = posterMetrics(settings.posterSize)
  const cols = metrics.columns
  const sparse = wallOptions?.sparse
  const totalCount = sparse ? sparse.total : items.length
  const itemAt = (idx: number): Card | undefined => sparse ? sparse.itemAt(idx) : items[idx]
  const scrollRef = useRef<HTMLDivElement>(null)
  const controlsRef = useRef<HTMLDivElement>(null)
  const alphaRef = useRef<HTMLDivElement>(null)
  const [boxSize, setBoxSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 })
  const initialIdx = (() => {
    if (!selectedId) return 0
    const idx = sparse ? sparse.indexOf(selectedId) : items.findIndex(i => i.id === selectedId)
    return idx >= 0 ? idx : 0
  })()
  const spotStore = useMemo(() => {
    let current: Card | undefined = itemAt(initialIdx) ?? items[0]
    const listeners = new Set<() => void>()
    return {
      get: () => current,
      set: (next: Card | undefined) => {
        if (current?.id === next?.id && current === next) return
        current = next
        listeners.forEach(fn => fn())
      },
      subscribe: (fn: () => void) => {
        listeners.add(fn)
        return () => { listeners.delete(fn) }
      }
    }
  }, [])
  const focusedIdxRef = useRef(initialIdx)
  const [focusedRow, setFocusedRow] = useState(() => Math.floor(initialIdx / cols))
  const [windowCenterRow, setWindowCenterRow] = useState(() => Math.floor(initialIdx / cols))
  const lastJumpKey = useRef(0)
  const rapidScrollRef = useRef(false)
  const okHold = useRef<{ timer: number; fired: boolean } | undefined>(undefined)
  const lastKeyOk = useRef(0)
  const lastVertMove = useRef(0)
  const pendingFocusIdx = useRef<number | undefined>(undefined)
  const restoredSelectedRef = useRef(!selectedId || initialIdx > 0 || items.some(i => i.id === selectedId))
  const focusedPlaceholderIdx = useRef<number | undefined>(undefined)
  const currentBtnRef = useRef<HTMLButtonElement | null>(null)
  const sceneTimer = useRef<number | undefined>(undefined)
  const windowTimer = useRef<number | undefined>(undefined)
  const callbacksRef = useRef({ onFocusItem, onQuickOpen, onSelectCard, busy, cols })
  callbacksRef.current = { onFocusItem, onQuickOpen, onSelectCard, busy, cols }

  // Measure the wall viewport once (and on resize) in unzoomed logical layout pixels (clientWidth/clientHeight)
  // so vertical centering uses pure arithmetic with ZERO getBoundingClientRect() reflows during navigation.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const measure = () => {
      const w = el.clientWidth
      const h = el.clientHeight
      if (w > 0 && h > 0) setBoxSize(prev => prev.w === w && prev.h === h ? prev : { w, h })
    }
    measure()
    let ro: ResizeObserver | undefined
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(measure)
      ro.observe(el)
    }
    window.addEventListener('resize', measure)
    return () => {
      ro?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [viewport.width, viewport.height, !!wallOptions?.alphabet])

  useEffect(() => {
    if (selectedId && !restoredSelectedRef.current && totalCount > 0) {
      const idx = sparse ? sparse.indexOf(selectedId) : items.findIndex(i => i.id === selectedId)
      if (idx >= 0) {
        restoredSelectedRef.current = true
        focusedIdxRef.current = idx
        const r = Math.floor(idx / cols)
        setFocusedRow(r)
        setWindowCenterRow(r)
        pendingFocusIdx.current = idx
        const found = itemAt(idx)
        if (found) {
          spotStore.set(found)
          onFocusItem(found)
        }
        return
      }
    }
    if (sparse) {
      const current = sparse.itemAt(focusedIdxRef.current)
      if (current) {
        spotStore.set(current)
        onFocusItem(current)
      } else if (!spotStore.get()) {
        const first = sparse.itemAt(0) ?? items[0]
        if (first) { spotStore.set(first); onFocusItem(first) }
      }
      return
    }
    const existing = spotStore.get()
    const match = items.find(i => i.id === existing?.id) ?? items.find(i => i.id === selectedId) ?? items[0]
    if (match) {
      spotStore.set(match)
      onFocusItem(match)
    }
  }, [items, selectedId, sparse?.version, focusedRow, totalCount, cols])

  // Sparse A-Z jump: jump directly to target index inside 0..totalCount and fetch its page on demand.
  useEffect(() => {
    const jump = sparse?.jumpTarget
    if (!sparse || !jump || jump.key === lastJumpKey.current) return
    lastJumpKey.current = jump.key
    sparse.ensureIndex(jump.index)
    focusIndex(jump.index)
  }, [sparse?.jumpTarget?.key, sparse?.jumpTarget?.index])

  // Keep sparse pages around focus AND 4 rows ahead loaded so page boundaries never flash blank.
  useEffect(() => {
    if (sparse) {
      if (sparse.total > 0) {
        const baseIdx = focusedRow * cols
        if (baseIdx === 0 && sparse.total > sparse.pageSize) {
          const timer = window.setTimeout(() => sparse.ensureIndex(0), 160)
          return () => window.clearTimeout(timer)
        }
        sparse.ensureIndex(baseIdx)
        const aheadIdx = Math.min(sparse.total - 1, (focusedRow + 4) * cols)
        if (aheadIdx > baseIdx) {
          const timer = window.setTimeout(() => sparse.ensureIndex(aheadIdx), 120)
          return () => window.clearTimeout(timer)
        }
      }
      return
    }
    if (!more || loading) return
    if (items.length > 0 && items.length <= 100) {
      const timer = window.setTimeout(onLoadMore, 160)
      return () => window.clearTimeout(timer)
    }
    const totalRows = Math.ceil(items.length / cols)
    if (items.length < cols * 4 || focusedRow >= totalRows - 6) onLoadMore()
  }, [focusedRow, items.length, cols, more, loading, sparse?.total, sparse?.pageSize])

  // Tight GPU-safe virtualization window on Tizen (6 rows vs 10) + gradual 1-row-at-a-time recycling
  // after vertical movement settles so Chromium 85 never mounts 28 cards at once or exhausts Mali tile RAM.
  const WINDOW_BEFORE = tvRuntime === 'tizen' ? 2 : 3
  const WINDOW_AFTER = tvRuntime === 'tizen' ? 3 : 4
  useEffect(() => {
    if (windowTimer.current) window.clearTimeout(windowTimer.current)
    const dist = Math.abs(focusedRow - windowCenterRow)
    if (dist === 0) return
    if (dist > 3) {
      setWindowCenterRow(focusedRow)
      return
    }
    if (focusedRow <= windowCenterRow - WINDOW_BEFORE + 1 || focusedRow >= windowCenterRow + WINDOW_AFTER - 1) {
      setWindowCenterRow(prev => prev + Math.sign(focusedRow - prev))
      return
    }
    windowTimer.current = window.setTimeout(() => {
      setWindowCenterRow(prev => prev === focusedRow ? prev : prev + Math.sign(focusedRow - prev))
    }, dist > 1 ? 95 : 195)
    return () => { if (windowTimer.current) window.clearTimeout(windowTimer.current) }
  }, [focusedRow, windowCenterRow, WINDOW_BEFORE, WINDOW_AFTER])

  useEffect(() => () => {
    if (okHold.current) window.clearTimeout(okHold.current.timer)
    if (sceneTimer.current) window.clearTimeout(sceneTimer.current)
    if (windowTimer.current) window.clearTimeout(windowTimer.current)
  }, [])

  // Prefetch upcoming rows ahead of focus (prioritizing rows immediately below/above focus)
  useEffect(() => {
    if (!totalCount) return
    const timer = window.setTimeout(() => {
      const urls: (string | undefined)[] = []
      for (const delta of [1, 2, -1, 3, -2]) {
        const r = focusedRow + delta
        if (r < 0) continue
        const rStart = r * cols
        const rEnd = Math.min(totalCount, rStart + cols)
        for (let i = rStart; i < rEnd; i++) {
          const card = itemAt(i)
          if (card && card.type !== 'Browse' && !card.explore) urls.push(card.poster || card.wide || card.backdrop)
        }
      }
      prefetchArt(urls)
    }, 90)
    return () => window.clearTimeout(timer)
  }, [focusedRow, cols, items, sparse?.version, totalCount])

  function focusIndex(idx: number) {
    if (!totalCount) return
    const clamped = Math.max(0, Math.min(totalCount - 1, idx))
    sparse?.ensureIndex(clamped)
    const btn = scrollRef.current?.querySelector<HTMLButtonElement>(`[data-wall-idx="${clamped}"]`)
    if (btn) {
      pendingFocusIdx.current = undefined
      btn.focus({ preventScroll: true })
    } else {
      pendingFocusIdx.current = clamped
      focusedIdxRef.current = clamped
      const r = Math.floor(clamped / cols)
      setFocusedRow(r)
      setWindowCenterRow(r)
    }
  }

  useLayoutEffect(() => {
    const container = scrollRef.current
    if (!container || !totalCount) return
    if (pendingFocusIdx.current !== undefined) {
      const target = pendingFocusIdx.current
      const btn = container.querySelector<HTMLButtonElement>(`[data-wall-idx="${target}"]`)
      if (btn) {
        pendingFocusIdx.current = undefined
        btn.focus({ preventScroll: true })
      }
      return
    }
    const placeholderSlot = focusedPlaceholderIdx.current
    if (placeholderSlot !== undefined && itemAt(placeholderSlot)) {
      focusedPlaceholderIdx.current = undefined
      const btn = container.querySelector<HTMLButtonElement>(`[data-wall-idx="${placeholderSlot}"]`)
      if (btn) btn.focus({ preventScroll: true })
    }
  }, [totalCount, cols, focusedRow, windowCenterRow, sparse?.version])

  const handleCardFocus = React.useCallback((item: Card, idx: number, el: HTMLButtonElement) => {
    focusedPlaceholderIdx.current = undefined
    focusedIdxRef.current = idx
    if (currentBtnRef.current && currentBtnRef.current !== el) {
      currentBtnRef.current.removeAttribute('data-wall-current')
    }
    el.setAttribute('data-wall-current', 'true')
    currentBtnRef.current = el
    const nextRow = Math.floor(idx / callbacksRef.current.cols)
    setFocusedRow(prev => prev === nextRow ? prev : nextRow)
    spotStore.set(item)
    if (sceneTimer.current) window.clearTimeout(sceneTimer.current)
    sceneTimer.current = window.setTimeout(() => {
      callbacksRef.current.onFocusItem(item)
    }, 120)
  }, [spotStore])

  const handleCardQuick = React.useCallback((item: Card) => {
    callbacksRef.current.onQuickOpen(item)
  }, [])

  const handleCardClick = React.useCallback((item: Card) => {
    if (Date.now() - lastKeyOk.current < 300) return
    if (!callbacksRef.current.busy) callbacksRef.current.onSelectCard(item)
  }, [])

  const padLeft = metrics.inset
  const padRight = wallOptions?.alphabet ? 24 : metrics.inset
  const padTop = 16
  const padBottom = 56
  const fallbackBoxW = Math.max(400, viewport.width - (wallOptions?.alphabet ? 92 : 0))
  const fallbackBoxH = Math.max(360, viewport.height - 128 - 64 - 232)
  const viewW = boxSize.w || fallbackBoxW
  const viewH = boxSize.h || fallbackBoxH
  const availW = Math.max(400, viewW - padLeft - padRight)
  const cardW = Math.floor((availW - metrics.gap * (cols - 1)) / cols)
  const cardH = Math.round(cardW * 1.5)
  const rowPitch = cardH + metrics.gap
  const realRows = Math.ceil(totalCount / cols)
  const placeholderRows = totalCount === 0 && loading ? 3 : (!sparse && more) ? 2 : 0
  const totalVisualRows = realRows + placeholderRows
  const totalTrackH = padTop + totalVisualRows * rowPitch + padBottom
  const maxScrollY = Math.max(0, totalTrackH - viewH)
  const targetScrollY = totalVisualRows > 0
    ? Math.round(Math.max(0, Math.min(maxScrollY, padTop + focusedRow * rowPitch - (viewH - cardH) / 2)))
    : 0
  const startRow = Math.max(0, windowCenterRow - WINDOW_BEFORE)
  const endRow = Math.min(totalVisualRows - 1, windowCenterRow + WINDOW_AFTER)
  const renderedRows: number[] = []
  for (let r = startRow; r <= endRow; r++) renderedRows.push(r)

  function handleGridKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement
    const idxAttr = target.dataset.wallIdx
    if (idxAttr === undefined) return
    const idx = Number(idxAttr)
    const item = itemAt(idx)

    if (isFastForward(event)) {
      event.preventDefault(); event.stopPropagation()
      focusIndex(idx + cols * 3)
      return
    }
    if (isRewind(event)) {
      event.preventDefault(); event.stopPropagation()
      focusIndex(idx - cols * 3)
      return
    }
    if (isPlayShortcut(event)) {
      event.preventDefault(); event.stopPropagation()
      if (!event.repeat && item?.playable) onSelectCard(item, true)
      return
    }
    if (isInfoKey(event)) {
      event.preventDefault(); event.stopPropagation()
      if (!event.repeat && item) onOpenDetails(item)
      return
    }
    if (isOkKey(event)) {
      event.preventDefault(); event.stopPropagation()
      if (event.repeat || !item) return
      const state = { fired: false, timer: 0 }
      state.timer = window.setTimeout(() => {
        state.fired = true
        onQuickOpen(item)
      }, 620)
      okHold.current = state
      return
    }
    if (isBackKey(event) && idx >= cols) {
      // Back from scrolled wall returns cleanly to top row first
      event.preventDefault(); event.stopPropagation()
      focusIndex(0)
      return
    }

    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
    event.preventDefault(); event.stopPropagation()
    const col = idx % cols
    if (event.key === 'ArrowLeft') {
      if (col > 0) focusIndex(idx - 1)
    } else if (event.key === 'ArrowRight') {
      if (col < cols - 1 && idx + 1 < totalCount) focusIndex(idx + 1)
      else if (wallOptions?.alphabet) {
        alphaRef.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true })
      }
    } else if (event.key === 'ArrowUp') {
      const now = Date.now()
      if (event.repeat && tvRuntime === 'tizen' && now - lastVertMove.current < 95) return
      rapidScrollRef.current = event.repeat || now - lastVertMove.current < 260
      lastVertMove.current = now
      if (idx >= cols) focusIndex(idx - cols)
      else {
        const ctl = controlsRef.current?.querySelector<HTMLButtonElement>('button:enabled')
        if (ctl) ctl.focus({ preventScroll: true })
        else onUp()
      }
    } else if (event.key === 'ArrowDown') {
      const now = Date.now()
      if (event.repeat && tvRuntime === 'tizen' && now - lastVertMove.current < 95) return
      rapidScrollRef.current = event.repeat || now - lastVertMove.current < 260
      lastVertMove.current = now
      if (idx + cols < totalCount) {
        focusIndex(idx + cols)
      } else {
        // Overhang Down fix: when on penultimate row above a partial last row, jump to the last card!
        const row = Math.floor(idx / cols)
        const lastRow = Math.floor((totalCount - 1) / cols)
        if (row < lastRow) focusIndex(totalCount - 1)
      }
    }
  }

  function handleGridKeyUp(event: React.KeyboardEvent<HTMLDivElement>) {
    if (!isOkKey(event)) return
    const idxAttr = (event.target as HTMLElement).dataset.wallIdx
    if (idxAttr === undefined) return
    event.preventDefault(); event.stopPropagation()
    const hold = okHold.current
    if (hold) window.clearTimeout(hold.timer)
    okHold.current = undefined
    lastKeyOk.current = Date.now()
    const item = itemAt(Number(idxAttr))
    if (hold && !hold.fired && item) onSelectCard(item)
  }

  const quickSorts = wallOptions ? wallQuickSorts(wallOptions.sorts) : []
  const wallMoveMs = settings.animations === 'off'
    ? 0
    : tvRuntime === 'tizen'
      ? (rapidScrollRef.current ? 115 : 185)
      : (rapidScrollRef.current ? 75 : 145)

  return <div className="wall-screen" style={{ '--poster-radius': metrics.radius + 'px', '--wall-cols': cols } as React.CSSProperties}>
    <div className="wall-top">
      <WallSpotlight store={spotStore} fallback={items[0]} label={label} settings={settings} />

      {(wallOptions || extraControls) && (
        <div ref={controlsRef} className="wall-controls" data-tv-strip
          onKeyDown={event => {
            const target = event.target as HTMLElement
            if (event.key === 'ArrowLeft') { event.preventDefault(); event.stopPropagation(); stepStrip(controlsRef.current, target, -1) }
            else if (event.key === 'ArrowRight') { event.preventDefault(); event.stopPropagation(); stepStrip(controlsRef.current, target, 1) }
            else if (event.key === 'ArrowUp') { event.preventDefault(); event.stopPropagation(); onUp() }
            else if (event.key === 'ArrowDown') {
              event.preventDefault(); event.stopPropagation()
              focusIndex(0)
            }
          }}>
          {wallOptions && (
            <>
              {wallOptions.alphabet?.previous && (
                <button type="button" className="wall-pill-btn" disabled={busy} onClick={wallOptions.alphabet.previous}>
                  ‹ Previous titles
                </button>
              )}
              <div className="wall-sort-group" role="group" aria-label="Sort">
                {quickSorts.map(entry => {
                  const active = wallOptions.value.sort === entry.sort
                  return <button key={entry.sort} type="button" disabled={busy}
                    className={'wall-sort-btn' + (active ? ' is-selected' : '')}
                    aria-pressed={active}
                    onClick={() => wallOptions.apply({
                      ...wallOptions.value,
                      sort: entry.sort,
                      descending: entry.descending
                    }, true)}>
                    {entry.label}
                  </button>
                })}
              </div>
              <button type="button" disabled={busy}
                className={'wall-pill-btn' + (wallOptions.hideWatched ? ' is-selected' : '')}
                aria-pressed={wallOptions.hideWatched}
                onClick={wallOptions.toggleHideWatched}>
                {'Hide watched: ' + (wallOptions.hideWatched ? 'On' : 'Off')}
              </button>
            </>
          )}
          {extraControls}
        </div>
      )}
    </div>

    <div className={'wall-body' + (wallOptions?.alphabet ? ' has-alpha' : '')}>
      <div ref={node => {
        (scrollRef as React.MutableRefObject<HTMLDivElement | null>).current = node
        if (gridRef) (gridRef as React.MutableRefObject<HTMLDivElement | null>).current = node
      }} className="wall-scroll"
        onKeyDown={handleGridKeyDown}
        onKeyUp={handleGridKeyUp}
        onWheel={e => {
          if (!totalCount || Math.abs(e.deltaY) < 4) return
          e.preventDefault()
          focusIndex(focusedIdxRef.current + (e.deltaY > 0 ? cols : -cols))
        }}>
        <div className="wall-track" style={{
          transitionDuration: wallMoveMs + 'ms',
          transform: `translate3d(0, ${-targetScrollY}px, 0)`
        }}>
          {renderedRows.map(r => {
            const rowStart = r * cols
            const isPlaceholderRow = r >= realRows
            return <div key={isPlaceholderRow ? 'phr:' + r : 'r:' + r} className="wall-row"
              style={{
                top: (padTop + r * rowPitch) + 'px',
                left: padLeft + 'px',
                width: availW + 'px',
                height: cardH + 'px'
              }}>
              {isPlaceholderRow ? Array.from({ length: cols }, (_, c) => (
                <div key={c} className="wall-card is-placeholder" aria-hidden="true"
                  style={{ width: cardW + 'px', height: cardH + 'px', marginRight: c + 1 < cols ? metrics.gap + 'px' : undefined }} />
              )) : Array.from({ length: Math.min(cols, totalCount - rowStart) }, (_, c) => {
                const idx = rowStart + c
                const item = itemAt(idx)
                if (!item) {
                  return <button key={'slot:' + idx} type="button" className="wall-card is-placeholder"
                    data-wall-idx={idx}
                    data-wall-current={idx === focusedIdxRef.current ? 'true' : undefined}
                    style={{ width: cardW + 'px', height: cardH + 'px', marginRight: c + 1 < cols ? metrics.gap + 'px' : undefined }}
                    onFocus={e => {
                      focusedPlaceholderIdx.current = idx
                      focusedIdxRef.current = idx
                      if (currentBtnRef.current && currentBtnRef.current !== e.currentTarget) {
                        currentBtnRef.current.removeAttribute('data-wall-current')
                      }
                      e.currentTarget.setAttribute('data-wall-current', 'true')
                      currentBtnRef.current = e.currentTarget
                      setFocusedRow(Math.floor(idx / cols))
                      sparse?.ensureIndex(idx)
                    }} />
                }
                return <WallCard key={item.id}
                  item={item}
                  idx={idx}
                  isCurrent={idx === focusedIdxRef.current}
                  width={cardW}
                  height={cardH}
                  marginRight={c + 1 < cols ? metrics.gap : 0}
                  busy={busy}
                  onCardFocus={handleCardFocus}
                  onCardQuick={handleCardQuick}
                  onCardClick={handleCardClick} />
              })}
            </div>
          })}
        </div>
      </div>

      {wallOptions?.alphabet && (
        <div ref={alphaRef} className="wall-alpha-rail" role="navigation" aria-label="Jump to letter"
          onKeyDown={event => {
            const buttons = Array.from(alphaRef.current?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? [])
            const i = buttons.indexOf(event.target as HTMLButtonElement)
            if (event.key === 'ArrowUp') {
              event.preventDefault(); event.stopPropagation()
              if (i > 0) { buttons[i - 1].focus({ preventScroll: true }); buttons[i - 1].scrollIntoView({ block: 'nearest' }) }
              else controlsRef.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true })
            } else if (event.key === 'ArrowDown') {
              event.preventDefault(); event.stopPropagation()
              if (i >= 0 && i + 1 < buttons.length) { buttons[i + 1].focus({ preventScroll: true }); buttons[i + 1].scrollIntoView({ block: 'nearest' }) }
            } else if (event.key === 'ArrowLeft') {
              event.preventDefault(); event.stopPropagation()
              focusIndex(focusedIdxRef.current)
            }
          }}>
          {ALPHABET.map(letter => (
            <button key={letter} type="button" className="wall-alpha-btn" disabled={busy}
              onClick={() => wallOptions.alphabet!.choose(letter)}>
              {letter}
            </button>
          ))}
        </div>
      )}
    </div>
  </div>
}

function CollectionDetailView({
  library: l,
  item,
  busy,
  onFocusItem,
  onUp
}: {
  library: LibraryState
  item: Card
  busy: boolean
  onFocusItem: (card: Card) => void
  onUp: () => void
}) {
  const opts = l.collectionOptions
  const sorts: { id: CollectionSort; label: string }[] = [
    { id: 'PremiereDate', label: 'Released' },
    { id: 'SortName', label: 'Name' },
    { id: 'CommunityRating', label: 'Rating' },
    { id: 'DateCreated', label: 'Added' }
  ]
  const actionsRef = useRef<HTMLDivElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (busy) return
    actionsRef.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true })
  }, [item.id, busy])

  return <div className="col-detail">
    <div className="col-hero">
      <h1>{item.title || item.name}</h1>
      <MetadataPills item={item} settings={l.playerSettings} />
      {item.overview && <p className="col-overview">{item.overview}</p>}
      <div ref={actionsRef} className="dt-action-bar" data-tv-strip
        onKeyDown={event => {
          const target = event.target as HTMLElement
          if (event.key === 'ArrowLeft') { event.preventDefault(); event.stopPropagation(); stepStrip(actionsRef.current, target, -1) }
          else if (event.key === 'ArrowRight') { event.preventDefault(); event.stopPropagation(); stepStrip(actionsRef.current, target, 1) }
          else if (event.key === 'ArrowUp') { event.preventDefault(); event.stopPropagation(); onUp() }
          else if (event.key === 'ArrowDown') {
            event.preventDefault(); event.stopPropagation()
            gridRef.current?.querySelector<HTMLButtonElement>('[data-wall-idx="0"]')?.focus({ preventScroll: true })
          }
        }}>
        <button type="button" className="dt-hero-btn is-primary" disabled={busy}
          onClick={() => void l.playCollection(item.id, false)}>
          <TvIcon name="play" className="dt-btn-icon" /><span>Play all</span>
        </button>
        <button type="button" className="dt-hero-btn" disabled={busy}
          onClick={() => void l.playCollection(item.id, true)}>
          <TvIcon name="shuffle" className="dt-btn-icon" /><span>Shuffle</span>
        </button>
        <button type="button" className="dt-hero-btn" disabled={busy} onClick={l.toggleSaved}>
          <TvIcon name={item.favorite ? 'heart' : 'heart_outline'} className="dt-btn-icon" />
          <span>{item.favorite ? 'Saved' : 'Save'}</span>
        </button>
        <button type="button" className="dt-hero-btn" disabled={busy}
          onClick={() => l.quickOpen(item, 'title-actions')}>
          <TvIcon name="more" className="dt-btn-icon" /><span>More</span>
        </button>
      </div>
    </div>

    <PosterWall
      items={l.children}
      label={item.title || item.name}
      settings={l.playerSettings}
      loading={l.loading}
      more={l.more}
      busy={busy}
      onFocusItem={onFocusItem}
      onSelectCard={(card, remotePlay) => l.selectCard(card, 'children', remotePlay)}
      onOpenDetails={card => l.open(card, 'children')}
      onQuickOpen={card => l.quickOpen(card, 'children')}
      onLoadMore={l.loadMore}
      onUp={() => actionsRef.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true })}
      gridRef={gridRef}
      extraControls={
        <>
          <div className="wall-sort-group" role="group" aria-label="Collection sort">
            {sorts.map(s => {
              const active = opts.sort === s.id
              return <button key={s.id} type="button" className={'wall-sort-btn' + (active ? ' is-selected' : '')}
                aria-pressed={active}
                onClick={() => l.setCollectionOptions({
                  ...opts,
                  sort: s.id,
                  descending: active ? !opts.descending : s.id !== 'SortName'
                })}>
                {s.label}{active ? (opts.descending ? ' ↓' : ' ↑') : ''}
              </button>
            })}
          </div>
          <button type="button" className="wall-pill-btn"
            onClick={() => {
              const order = ['any', 'unwatched', 'watched'] as const
              const next = order[(order.indexOf(opts.played) + 1) % order.length]
              l.setCollectionOptions({ ...opts, played: next })
            }}>
            {'Filter: ' + (opts.played === 'any' ? 'All' : opts.played === 'unwatched' ? 'Unwatched' : 'Watched')}
          </button>
          <button type="button" className={'wall-pill-btn' + (opts.grouped ? ' is-selected' : '')}
            onClick={() => l.setCollectionOptions({ ...opts, grouped: !opts.grouped })}>
            {opts.grouped ? 'Grouped' : 'Flat'}
          </button>
        </>
      }
    />
  </div>
}

// Android TV left-pinned translate3d horizontal rail (matches TvEpisodes & Strip 1:1):
// - Stationary white focus frame pinned at left: 56px with left-bleed peek of previous item
// - Preset-aware exact Android TV episode & poster sizes
// - Episodes stay at full opacity (1.0) while focused; only non-current episodes dim to 0.4 when blurred
function HorizontalRail({
  id,
  label,
  items,
  posterSize = 'Medium',
  wide = false,
  tvEpisode = false,
  showTitleOverlay,
  faded = false,
  dimWhenBlurred = false,
  initialId,
  busy,
  more = false,
  onLoadMore,
  onFocusCard,
  onSelectCard,
  onOpenDetails,
  onQuickOpen,
  onUp,
  onDown,
  onBack,
  railRef
}: {
  id: string
  label: string
  items: Card[]
  posterSize?: PlayerSettings['posterSize']
  wide?: boolean
  tvEpisode?: boolean
  showTitleOverlay?: boolean
  faded?: boolean
  dimWhenBlurred?: boolean
  initialId?: string
  busy: boolean
  more?: boolean
  onLoadMore?: () => void
  onFocusCard?: (item: Card) => void
  onSelectCard: (item: Card, remotePlay?: boolean) => void
  onOpenDetails: (item: Card) => void
  onQuickOpen: (item: Card) => void
  onUp?: () => void
  onDown?: () => void
  onBack?: () => void
  railRef?: React.RefObject<HTMLDivElement | null>
}) {
  const viewport = useViewportSize()
  const metrics = posterMetrics(posterSize)
  const [hasFocus, setHasFocus] = useState(false)
  const [index, setIndex] = useState(() => {
    const found = initialId ? items.findIndex(i => i.id === initialId) : -1
    return found >= 0 ? found : 0
  })
  const anchorRef = useRef<HTMLButtonElement>(null)
  const okHold = useRef<{ timer: number; fired: boolean } | undefined>(undefined)
  const lastKeyOk = useRef(0)
  const lastStep = useRef(0)

  // Keep index synced when item list resets (e.g. changing Season tab) or initialId changes
  const firstId = items[0]?.id ?? ''
  useEffect(() => {
    if (!items.length) return
    const target = initialId ? items.findIndex(i => i.id === initialId) : -1
    if (target >= 0) setIndex(target)
    else setIndex(cur => Math.max(0, Math.min(cur, items.length - 1)))
  }, [firstId, initialId, items.length])

  useEffect(() => () => { if (okHold.current) window.clearTimeout(okHold.current.timer) }, [])

  if (!items.length) return null

  const safeIndex = Math.max(0, Math.min(index, items.length - 1))
  const currentItem = items[safeIndex]
  const cardW = wide
    ? peekWidth(viewport.width - metrics.inset, metrics.episodeVisible, metrics.gap)
    : peekWidth(viewport.width - metrics.inset * 2, metrics.visible, metrics.gap)
  const cardH = wide ? Math.round(cardW * 9 / 16) : Math.round(cardW * 1.5)
  const pitch = cardW + metrics.gap
  const visibleCount = Math.ceil(viewport.width / pitch) + 2
  const startI = Math.max(0, safeIndex - 2)
  const endI = Math.min(items.length - 1, safeIndex + visibleCount)
  const overlay = showTitleOverlay ?? wide

  function step(delta: number) {
    const nextIdx = safeIndex + delta
    if (nextIdx < 0 || nextIdx >= items.length) return
    setIndex(nextIdx)
    onFocusCard?.(items[nextIdx])
    if (more && onLoadMore && nextIdx >= items.length - 4) onLoadMore()
  }

  function cancelHold() {
    if (okHold.current) {
      window.clearTimeout(okHold.current.timer)
      okHold.current = undefined
    }
  }

  return <section className={'dt-rail' + (faded && !hasFocus ? ' is-faded' : '') + (hasFocus ? ' is-focused' : '')}
    aria-label={label || id}
    style={{ '--poster-radius': metrics.radius + 'px' } as React.CSSProperties}>
    {label && <h2 className="dt-rail-title">{label}</h2>}
    <div ref={railRef} className={'dt-rail-viewport' + (wide ? ' is-wide' : '')}
      style={{ height: (cardH + 24) + 'px' }}>
      {items.slice(startI, endI + 1).map((item, rel) => {
        const i = startI + rel
        const isCurrent = i === safeIndex
        const x = metrics.inset + (i - safeIndex) * pitch
        const dimmed = dimWhenBlurred && !hasFocus && !isCurrent
        return <button key={item.id} type="button" tabIndex={-1}
          className={'dt-rail-card' + (wide ? ' is-wide' : '') + (dimmed ? ' is-dim' : '') + (isCurrent && hasFocus && !wide ? ' is-poster-focus' : '')}
          data-testid="library-card" data-card={item.id} data-row={id}
          aria-label={item.episodeCode || item.episode ? `${item.episodeCode || item.episode} ${item.itemName || item.name}` : (item.title || item.name)}
          style={{
            top: '12px',
            width: cardW + 'px',
            height: cardH + 'px',
            transform: `translate3d(${x}px, 0, 0)`
          }}
          onMouseDown={e => e.preventDefault()}
          onContextMenu={e => {
            e.preventDefault()
            setIndex(i)
            onFocusCard?.(item)
            onQuickOpen(item)
          }}
          onClick={() => {
            if (busy) return
            setIndex(i)
            onFocusCard?.(item)
            anchorRef.current?.focus({ preventScroll: true })
            onSelectCard(item)
          }}>
          <MediaCardArt item={item} wide={wide} tvEpisode={tvEpisode} focused={isCurrent && hasFocus} showTitleOverlay={overlay} />
        </button>
      })}

      {/* Left-pinned stationary TV focus frame at x=56px */}
      <button ref={anchorRef} type="button"
        className={'dt-rail-anchor' + (hasFocus ? ' is-focused' : '')}
        data-rail-anchor
        data-card={currentItem.id}
        data-row={id}
        disabled={busy}
        aria-label={currentItem.episodeCode || currentItem.episode
          ? `${currentItem.episodeCode || currentItem.episode} ${currentItem.itemName || currentItem.name}`
          : (currentItem.title || currentItem.name)}
        style={{
          top: '12px',
          left: metrics.inset + 'px',
          width: cardW + 'px',
          height: cardH + 'px',
          borderRadius: metrics.radius + 'px'
        }}
        onFocus={() => {
          setHasFocus(true)
          onFocusCard?.(currentItem)
        }}
        onBlur={() => {
          setHasFocus(false)
          cancelHold()
        }}
        onKeyDown={event => {
          if (busy) return
          if (isBackKey(event) && onBack) {
            event.preventDefault(); event.stopPropagation()
            if (!event.repeat) onBack()
            return
          }
          if (isPlayShortcut(event)) {
            event.preventDefault(); event.stopPropagation()
            if (!event.repeat && currentItem.playable) onSelectCard(currentItem, true)
            return
          }
          if (isInfoKey(event)) {
            event.preventDefault(); event.stopPropagation()
            if (!event.repeat) onOpenDetails(currentItem)
            return
          }
          if (isOkKey(event)) {
            event.preventDefault(); event.stopPropagation()
            if (event.repeat) return
            const state = { fired: false, timer: 0 }
            state.timer = window.setTimeout(() => {
              state.fired = true
              onQuickOpen(currentItem)
            }, 620)
            okHold.current = state
            return
          }
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault(); event.stopPropagation()
            cancelHold()
            const now = Date.now()
            if (event.repeat && now - lastStep.current < 110) return
            lastStep.current = now
            step(event.key === 'ArrowRight' ? 1 : -1)
          } else if (event.key === 'ArrowUp' && onUp) {
            event.preventDefault(); event.stopPropagation()
            cancelHold()
            onUp()
          } else if (event.key === 'ArrowDown' && onDown) {
            event.preventDefault(); event.stopPropagation()
            cancelHold()
            onDown()
          }
        }}
        onKeyUp={event => {
          if (!isOkKey(event)) return
          event.preventDefault(); event.stopPropagation()
          const hold = okHold.current
          cancelHold()
          lastKeyOk.current = Date.now()
          if (hold && !hold.fired) onSelectCard(currentItem)
        }}
        onContextMenu={e => { e.preventDefault(); onQuickOpen(currentItem) }}
        onClick={() => { if (Date.now() - lastKeyOk.current >= 300 && !busy) onSelectCard(currentItem) }}
      />
    </div>
  </section>
}

// Double-buffered crossfading Episode Preview below the episode rail (reserves fixed 3-line height)
function EpisodePreview({ episode }: { episode: Card }) {
  return <div className="dt-ep-preview">
    <CrossfadeSlot
      itemKey={episode.id}
      item={episode}
      render={shown => {
        const pills = [shown.premiere, shown.runtime].filter(Boolean) as string[]
        return <>
          <div className="dt-ep-pills-slot">
            {pills.length > 0 && (
              <div className="tv-meta-row dt-ep-pills">
                {pills.map((part, i) => <span key={i} className="tv-meta-pill">{part}</span>)}
              </div>
            )}
          </div>
          <div className="dt-ep-copy">
            <p className="dt-ep-overview">{shown.overview || ''}</p>
          </div>
        </>
      }}
    />
  </div>
}

function MediaDetailView({
  library: l,
  item,
  busy,
  onUp
}: {
  library: LibraryState
  item: Card
  busy: boolean
  onUp: () => void
}) {
  const settings = l.playerSettings
  const [failedLogo, setFailedLogo] = useState('')
  const [trailerChooser, setTrailerChooser] = useState(false)
  const isEpisodic = item.type === 'Series' || item.type === 'Season'
  const playTarget = l.playTarget
  const focusedEp = isEpisodic ? (l.focusedEpisode ?? playTarget ?? l.children[0]) : undefined
  const scrollRef = useRef<HTMLDivElement>(null)
  const actionsRef = useRef<HTMLDivElement>(null)
  const seasonsRef = useRef<HTMLDivElement>(null)
  const episodesRef = useRef<HTMLDivElement>(null)
  const extrasRef = useRef<HTMLDivElement>(null)
  const similarRef = useRef<HTMLDivElement>(null)
  const scopeHold = useRef<{ timer: number; fired: boolean } | undefined>(undefined)
  const lastScopeOk = useRef(0)
  const focusedEpisodesFor = useRef('')

  useEffect(() => () => { if (scopeHold.current) window.clearTimeout(scopeHold.current.timer) }, [])

  // Initial focus lands cleanly on Play/Continue for movies or episode rail anchor for series,
  // with safe fallbacks to Season/Retry so focus can NEVER drop to document.body!
  // For episodic views, upgrade temporary Season-tab focus to the Episode rail once episodes arrive.
  useLayoutEffect(() => {
    if (l.quick || trailerChooser || busy) return
    const currentFocus = document.activeElement as HTMLElement | null
    const epAnchor = isEpisodic ? episodesRef.current?.querySelector<HTMLButtonElement>('[data-rail-anchor]:enabled') : null
    if (isEpisodic && epAnchor && focusedEpisodesFor.current !== item.id) {
      focusedEpisodesFor.current = item.id
      epAnchor.focus({ preventScroll: true })
      return
    }
    if (currentFocus && scrollRef.current?.contains(currentFocus) && currentFocus !== scrollRef.current) {
      return
    }
    const target = isEpisodic
      ? (epAnchor
        ?? seasonsRef.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')
        ?? seasonsRef.current?.querySelector<HTMLButtonElement>('button:enabled')
        ?? document.querySelector<HTMLButtonElement>('.tv-notice-btn:enabled'))
      : (actionsRef.current?.querySelector<HTMLButtonElement>('button:enabled')
        ?? document.querySelector<HTMLButtonElement>('.tv-notice-btn:enabled'))
    target?.focus({ preventScroll: true })
  }, [item.id, isEpisodic, busy, l.children.length > 0, l.episodeScopes.length > 0, !!l.error, l.loading])

  const allTrailers = useMemo(() => [
    ...l.localTrailers.map(card => ({ key: card.id, name: card.name, source: 'Jellyfin' as const, open: () => l.playExtra(card) })),
    ...(item.remoteTrailers ?? []).map(t => ({ key: t.url, name: t.name, source: 'YouTube' as const, url: t.url }))
  ], [l.localTrailers, item.remoteTrailers])

  function handleTrailerClick() {
    if (!allTrailers.length) return
    if (allTrailers.length === 1) {
      const t = allTrailers[0]
      if ('open' in t && t.open) t.open()
      else if ('url' in t && t.url) openExternalUrl(t.url)
    } else {
      setTrailerChooser(true)
    }
  }

  function scrollTopSmooth(y: number) {
    if (scrollRef.current) scrollRef.current.scrollTop = Math.max(0, y)
  }

  function focusFirstIn(ref: React.RefObject<HTMLDivElement | null>) {
    const btn = ref.current?.querySelector<HTMLButtonElement>('[data-rail-anchor]:enabled')
      ?? ref.current?.querySelector<HTMLButtonElement>('button:enabled')
    if (btn) {
      btn.focus({ preventScroll: true })
      const rail = btn.closest<HTMLElement>('.dt-rail')
      if (rail && scrollRef.current) {
        scrollRef.current.scrollTop = Math.max(0, rail.offsetTop - 160)
      }
      return true
    }
    return false
  }

  function focusDetailTop() {
    scrollTopSmooth(0)
    if (isEpisodic) {
      const epAnchor = episodesRef.current?.querySelector<HTMLButtonElement>('[data-rail-anchor]:enabled')
        ?? seasonsRef.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')
      epAnchor?.focus({ preventScroll: true })
    } else {
      actionsRef.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true })
    }
  }

  function focusNextLower(from: 'top' | 'extras' | 'similar') {
    if (from === 'top') {
      if (l.extras.length && focusFirstIn(extrasRef)) return
      if (l.similar.length) focusFirstIn(similarRef)
    } else if (from === 'extras') {
      if (l.similar.length) focusFirstIn(similarRef)
    }
  }

  function focusPrevUpper(from: 'extras' | 'similar') {
    if (from === 'similar') {
      if (l.extras.length && focusFirstIn(extrasRef)) return
    }
    focusDetailTop()
  }

  // Genre / Credit filter view triggered from clicking a genre or cast member in More -> Details
  if (l.credit) {
    return <div className="dt-credit-view">
      <div className="dt-credit-head">
        <button type="button" className="dt-hero-btn" onClick={l.back}>
          <TvIcon name="back" className="dt-btn-icon" /><span>Back</span>
        </button>
        <h1>{l.credit.name}</h1>
      </div>
      <PosterWall
        items={l.children}
        label={l.credit.name}
        settings={settings}
        loading={l.loading}
        more={l.more}
        busy={busy}
        onFocusItem={() => {}}
        onSelectCard={(card, remotePlay) => l.selectCard(card, 'credits', remotePlay)}
        onOpenDetails={card => l.open(card, 'credits')}
        onQuickOpen={card => l.quickOpen(card, 'credits')}
        onLoadMore={l.loadMore}
        onUp={onUp}
      />
    </div>
  }

  const showLogo = settings.showLogos && !!item.logo && failedLogo !== item.logo
  const summaryCopy = item.overview || item.tagline

  return <div ref={scrollRef} className={'dt-scroll' + (isEpisodic ? ' is-series' : ' is-movie')}>
    <div className="dt-hero">
      {showLogo ? (
        <img className="dt-logo" src={item.logo} alt={item.title || item.name} decoding="async" onError={() => setFailedLogo(item.logo!)} />
      ) : (
        <h1 className="dt-title">{item.title || item.name}</h1>
      )}

      <MetadataPills item={item} settings={settings} />

      <div className="dt-overview-box">
        <p className={'dt-overview' + (isEpisodic ? ' is-series' : '')}>{summaryCopy || ''}</p>
      </div>

      {/* Movie / playable hero action bar (NO Details tab — Details lives inside More!) */}
      {!isEpisodic && (
        <div ref={actionsRef} className="dt-action-bar" data-tv-strip
          onKeyDown={event => {
            const target = event.target as HTMLElement
            if (event.key === 'ArrowLeft') { event.preventDefault(); event.stopPropagation(); stepStrip(actionsRef.current, target, -1) }
            else if (event.key === 'ArrowRight') { event.preventDefault(); event.stopPropagation(); stepStrip(actionsRef.current, target, 1) }
            else if (event.key === 'ArrowUp') { event.preventDefault(); event.stopPropagation(); onUp() }
            else if (event.key === 'ArrowDown') { event.preventDefault(); event.stopPropagation(); focusNextLower('top') }
          }}>
          {playTarget?.playable && (
            <button type="button" className="dt-hero-btn is-primary" disabled={busy}
              onClick={() => l.play(false)}>
              <TvIcon name="play" className="dt-btn-icon" />
              <span>{playTarget.resume > 0 ? 'Continue' : 'Play'}</span>
            </button>
          )}
          {playTarget?.playable && playTarget.resume > 0 && (
            <button type="button" className="dt-hero-btn" disabled={busy}
              onClick={() => l.play(true)}>
              <TvIcon name="restart" className="dt-btn-icon" />
              <span>Restart</span>
            </button>
          )}
          {allTrailers.length > 0 && (
            <button type="button" className="dt-hero-btn" disabled={busy} onClick={handleTrailerClick}>
              <TvIcon name="trailer" className="dt-btn-icon" />
              <span>{allTrailers.length > 1 ? 'Trailers' : 'Trailer'}</span>
            </button>
          )}
          <button type="button" className="dt-hero-btn" disabled={busy}
            onClick={() => l.quickOpen(item, 'title-actions')}>
            <TvIcon name="more" className="dt-btn-icon" />
            <span>More</span>
          </button>
        </div>
      )}

      {/* Series: compact underlined SeasonTabs ONLY (matches Android TV — hold OK on All/Season or Episode for Details & actions) */}
      {isEpisodic && (
        <div ref={seasonsRef} className="dt-season-bar" role="tablist" aria-label="Seasons"
          onKeyDown={event => {
            const target = event.target as HTMLElement
            if (event.key === 'ArrowLeft') { event.preventDefault(); event.stopPropagation(); stepStrip(seasonsRef.current, target, -1) }
            else if (event.key === 'ArrowRight') { event.preventDefault(); event.stopPropagation(); stepStrip(seasonsRef.current, target, 1) }
            else if (event.key === 'ArrowUp') { event.preventDefault(); event.stopPropagation(); onUp() }
            else if (event.key === 'ArrowDown') {
              event.preventDefault(); event.stopPropagation()
              const epAnchor = episodesRef.current?.querySelector<HTMLButtonElement>('[data-rail-anchor]:enabled')
              if (epAnchor) epAnchor.focus({ preventScroll: true })
              else focusNextLower('top')
            }
          }}>
          {l.episodeScopes.map(scope => {
            const selected = l.episodeScope === scope.id
            return <button key={scope.id} type="button" role="tab" aria-selected={selected}
              className={'tv-underlined-tab is-compact' + (selected ? ' is-selected' : '')}
              disabled={busy}
              onKeyDown={e => {
                if (isInfoKey(e)) {
                  e.preventDefault(); e.stopPropagation()
                  if (!e.repeat) l.quickScope(scope.id)
                  return
                }
                if (!isOkKey(e)) return
                e.preventDefault(); e.stopPropagation()
                if (e.repeat) return
                const state = { fired: false, timer: 0 }
                state.timer = window.setTimeout(() => {
                  state.fired = true
                  l.quickScope(scope.id)
                }, 620)
                scopeHold.current = state
              }}
              onKeyUp={e => {
                if (!isOkKey(e)) return
                e.preventDefault(); e.stopPropagation()
                const hold = scopeHold.current
                if (hold) window.clearTimeout(hold.timer)
                scopeHold.current = undefined
                lastScopeOk.current = Date.now()
                if (hold && !hold.fired) l.selectEpisodeScope(scope.id)
              }}
              onContextMenu={e => { e.preventDefault(); l.quickScope(scope.id) }}
              onClick={() => { if (Date.now() - lastScopeOk.current >= 300) l.selectEpisodeScope(scope.id) }}>
              {scope.label}
            </button>
          })}
        </div>
      )}
    </div>

    {/* Series Episodes: Android TV left-pinned full-opacity rail + crossfading pill/overview preview */}
    {isEpisodic && (
      <div className="dt-episodes-wrap">
        {l.loading && !l.children.length ? (
          <div className="dt-loading-inline"><span className="tv-spinner" /></div>
        ) : (
          <HorizontalRail
            id="children"
            label=""
            items={l.children}
            posterSize={settings.posterSize}
            wide
            tvEpisode
            showTitleOverlay
            dimWhenBlurred
            initialId={focusedEp?.id}
            busy={busy}
            more={l.more}
            onLoadMore={l.loadMore}
            onFocusCard={ep => l.focus(ep, 'children')}
            onSelectCard={ep => l.selectCard(ep, 'children', true)}
            onOpenDetails={ep => l.quickOpen(ep, 'children')}
            onQuickOpen={ep => l.quickOpen(ep, 'children')}
            onUp={() => {
              scrollTopSmooth(0)
              const activeSeason = seasonsRef.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')
                ?? seasonsRef.current?.querySelector<HTMLButtonElement>('button:enabled')
              if (activeSeason) activeSeason.focus({ preventScroll: true })
              else onUp()
            }}
            onDown={() => focusNextLower('top')}
            railRef={episodesRef}
          />
        )}

        {focusedEp && <EpisodePreview episode={focusedEp} />}
      </div>
    )}

    {/* Extras (both Movie & Series, full-bleed, no title overlay, faded until focused) */}
    {l.extras.length > 0 && (
      <HorizontalRail
        id="extras"
        label="Extras"
        items={l.extras}
        posterSize={settings.posterSize}
        wide
        showTitleOverlay={false}
        faded
        busy={busy}
        onSelectCard={card => l.playExtra(card)}
        onOpenDetails={card => l.playExtra(card)}
        onQuickOpen={card => l.playExtra(card)}
        onUp={() => focusPrevUpper('extras')}
        onDown={() => focusNextLower('extras')}
        onBack={focusDetailTop}
        railRef={extrasRef}
      />
    )}

    {/* More like this (full-bleed, left-pinned, faded until focused!) */}
    {l.similar.length > 0 && (
      <HorizontalRail
        id="similar"
        label="More like this"
        items={l.similar}
        posterSize={settings.posterSize}
        faded
        busy={busy}
        onSelectCard={(card, remotePlay) => l.selectCard(card, 'similar', remotePlay)}
        onOpenDetails={card => l.open(card, 'similar')}
        onQuickOpen={card => l.quickOpen(card, 'similar')}
        onUp={() => focusPrevUpper('similar')}
        onBack={focusDetailTop}
        railRef={similarRef}
      />
    )}

    {trailerChooser && (
      <div className="tv-modal-shade" onClick={() => setTrailerChooser(false)}>
        <section className="qm-panel" role="dialog" aria-modal="true" aria-label="Trailers"
          onClick={e => e.stopPropagation()}
          onKeyDown={e => {
            e.stopPropagation()
            if (isBackKey(e)) { e.preventDefault(); setTrailerChooser(false) }
          }}>
          <div className="qm-header"><h2>Trailers</h2></div>
          <div className="qm-list">
            {allTrailers.map(t => (
              <button key={t.key} type="button" className="qm-list-btn" onClick={() => {
                setTrailerChooser(false)
                if ('open' in t && t.open) t.open()
                else if ('url' in t && t.url) openExternalUrl(t.url)
              }}>
                <span>{t.name}</span>
                <span className="qm-badge">{t.source}</span>
              </button>
            ))}
          </div>
          <div className="qm-footer">
            <button type="button" className="qm-cancel-btn" onClick={() => setTrailerChooser(false)}>Cancel</button>
          </div>
        </section>
      </div>
    )}
  </div>
}

function PersonView({
  person,
  settings,
  busy,
  onUp,
  onBack,
  onRefresh,
  onSelectCard,
  onOpenDetails,
  onQuickOpen
}: {
  person: NonNullable<LibraryState['person']>
  settings: PlayerSettings
  busy: boolean
  onUp: () => void
  onBack: () => void
  onRefresh: () => void
  onSelectCard: (item: Card, rowId: string, remotePlay?: boolean) => void
  onOpenDetails: (item: Card, rowId: string) => void
  onQuickOpen: (item: Card, rowId: string) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const actionsRef = useRef<HTMLDivElement>(null)
  const railRefs = useRef<Array<HTMLDivElement | null>>([])
  const populatedRows = useMemo(() => person.rows.filter(r => r.items.length > 0), [person.rows])

  useEffect(() => {
    if (busy) return
    actionsRef.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true })
  }, [person.id, busy])

  function focusTopActions() {
    scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
    actionsRef.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true })
  }

  function focusRow(index: number) {
    const container = railRefs.current[index]
    const anchor = container?.querySelector<HTMLButtonElement>('[data-rail-anchor]:enabled')
    if (!anchor) return
    anchor.focus({ preventScroll: true })
    container?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }

  return <div ref={scrollRef} className="dt-scroll person-screen">
    <div className="person-hero">
      <h1>{person.name}</h1>
      {person.facts.length > 0 && <p className="person-facts">{person.facts.join(' · ')}</p>}
      {person.biography && (
        <p className={'person-bio' + (expanded ? ' is-expanded' : '')}>{person.biography}</p>
      )}
      <div ref={actionsRef} className="dt-action-bar" data-tv-strip
        onKeyDown={e => {
          const target = e.target as HTMLElement
          if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); stepStrip(actionsRef.current, target, -1) }
          else if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); stepStrip(actionsRef.current, target, 1) }
          else if (e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); onUp() }
          else if (e.key === 'ArrowDown' && populatedRows.length > 0) {
            e.preventDefault(); e.stopPropagation()
            focusRow(0)
          }
        }}>
        <button type="button" className="dt-hero-btn" onClick={onBack}>
          <TvIcon name="back" className="dt-btn-icon" /><span>Back</span>
        </button>
        {person.favorite !== undefined && (
          <button type="button" className="dt-hero-btn" disabled={busy || person.saving}
            onClick={person.toggleFavorite}>
            <TvIcon name={person.favorite ? 'heart' : 'heart_outline'} className="dt-btn-icon" />
            <span>{person.favorite ? 'Saved' : 'Save'}</span>
          </button>
        )}
        {person.biography && (
          <button type="button" className="dt-hero-btn" onClick={() => setExpanded(v => !v)}>
            {expanded ? 'Show less' : 'Read biography'}
          </button>
        )}
        {person.error && (
          <button type="button" className="dt-hero-btn" onClick={onRefresh}>Retry</button>
        )}
      </div>
    </div>

    {populatedRows.map((row, idx) => (
      <div key={row.id} ref={el => { railRefs.current[idx] = el }}>
        <HorizontalRail
          id={row.id}
          label={row.label}
          items={row.items}
          posterSize={settings.posterSize}
          busy={busy}
          more={row.more}
          onLoadMore={row.loadMore}
          onSelectCard={(card, remotePlay) => onSelectCard(card, row.id, remotePlay)}
          onOpenDetails={card => onOpenDetails(card, row.id)}
          onQuickOpen={card => onQuickOpen(card, row.id)}
          onUp={() => { if (idx === 0) focusTopActions(); else focusRow(idx - 1) }}
          onDown={idx + 1 < populatedRows.length ? () => focusRow(idx + 1) : undefined}
        />
      </div>
    ))}
  </div>
}

export default function Library({
  client,
  library: l,
  discover,
  linked,
  liveConfigured,
  live,
  iptv,
  surface,
  openSettingsTab,
  onClearSettingsTab,
  onRootBack,
  switchAccount,
  logout,
  connection,
  user,
  portrait,
  server,
  approval,
  busy,
  message,
  forceHls,
  toggleHls,
  artwork
}: Props) {
  const rootRef = useRef<HTMLDivElement>(null)
  const headerRef = useRef<HTMLElement>(null)
  const gearBtnRef = useRef<HTMLButtonElement>(null)
  const avatarBtnRef = useRef<HTMLButtonElement>(null)
  const hubBarRef = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const searchTabsRef = useRef<HTMLDivElement>(null)
  const searchIncRef = useRef<HTMLDivElement>(null)
  const pinnedAnchorRef = useRef<HTMLButtonElement | null>(null)
  const wallGridRef = useRef<HTMLDivElement | null>(null)
  const shelvesByTab = useMemo(() => new Map<string, ShelfMemory>(), [user, server])
  const shelfMemory = shelvesByTab.get(l.tab) ?? { positions: new Map() }
  if (!shelvesByTab.has(l.tab)) shelvesByTab.set(l.tab, shelfMemory)
  const pendingHubFocusRef = useRef(false)
  const wasSettingsOpenRef = useRef(false)

  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsMode, setSettingsMode] = useState<'settings' | 'profile'>('settings')
  const [settingsSection, setSettingsSection] = useState<SettingsTab | undefined>(undefined)
  const [avatarFailed, setAvatarFailed] = useState(false)
  useEffect(() => { setAvatarFailed(false) }, [portrait])
  const sceneStore = useSceneStore()
  const updater = useTvUpdater(!busy)

  useEffect(() => {
    if (openSettingsTab) {
      setSettingsMode('settings')
      setSettingsSection(openSettingsTab)
      setSettingsOpen(true)
      onClearSettingsTab?.()
    }
  }, [openSettingsTab])

  useEffect(() => {
    if (wasSettingsOpenRef.current && !settingsOpen) {
      const btn = settingsMode === 'profile' ? avatarBtnRef.current : gearBtnRef.current
      btn?.focus({ preventScroll: true })
    }
    wasSettingsOpenRef.current = settingsOpen
  }, [settingsOpen, settingsMode])

  const settings = l.playerSettings
  // Never bleed hidden library detail/person into active Discover or Live TV surfaces (matches Android TV)
  const detail = surface ? undefined : l.detail
  const person = surface ? undefined : l.person
  const searching = !surface && !person && !detail && l.tab === 'search'
  const showHub = !surface && !person && !detail && l.hubOptions.length > 0
  const showWall = !surface && !person && !detail && (!!l.wallOptions || (l.expanded && !l.shelves))
  const pinnedMode = !surface && !person && !detail && l.shelves && !showWall

  // Visible top-bar tabs matching Android TV: Home, visible user libraries in custom order, My Stuff, Discover
  const navTabs = useMemo(() => {
    const libs = orderedLibraries(l.serverLibraries, settings.libraryOrder)
      .filter(t => visibleTab(t, settings))
    return [
      { id: 'home', label: 'Home' },
      ...libs,
      { id: 'saved', label: 'My Stuff' }
    ]
  }, [l.serverLibraries, settings.libraryOrder, settings.libraryVisibility])

  // Close surface before navigating to a Jellyfin library tab (lands focus on first media item matching Android TV)
  function goTab(id: string) {
    if (surface && surface.close() === false) return
    shelvesByTab.delete(id)
    pendingHubFocusRef.current = true
    if (!surface && !detail && !person && !l.expanded && l.tab === id) {
      if (id === 'home' && !l.loading && !l.layoutStatus.refreshing) l.refresh()
      if (pinnedMode && pinnedAnchorRef.current) {
        pendingHubFocusRef.current = false
        pinnedAnchorRef.current.focus({ preventScroll: true })
      } else if (showWall) {
        const card = wallGridRef.current?.querySelector<HTMLButtonElement>('[data-wall-current], [data-wall-idx="0"]')
        if (card) {
          pendingHubFocusRef.current = false
          card.focus({ preventScroll: true })
        }
      }
      return
    }
    l.navigate(id)
  }

  function focusHeader() {
    const active = headerRef.current?.querySelector<HTMLElement>('[aria-current="page"], .is-active')
      ?? headerRef.current?.querySelector<HTMLElement>('button:enabled')
    active?.focus({ preventScroll: true })
  }

  function focusMainFromHeader() {
    if (surface) {
      const surfaceTarget = rootRef.current?.querySelector<HTMLElement>(
        '.dc-subtabs button[aria-selected="true"], .dc-subtabs button:enabled, '
        + '.ltv-capsule-btn[aria-pressed="true"]:enabled, .ltv-capsule-btn:enabled, '
        + '.ltv-pill[aria-pressed="true"]:enabled, .ltv-pill:enabled, '
        + '.ltv-setup-actions button:enabled, [data-ltv-row] button:enabled, .ltv-preview-box, '
        + '[data-pr-anchor]:enabled, [data-wall-idx="0"]:enabled'
      )
      surfaceTarget?.focus({ preventScroll: true })
      return
    }
    if (searching) {
      if (searchInputRef.current) {
        searchInputRef.current.focus({ preventScroll: true })
      } else {
        const inc = searchIncRef.current?.querySelector<HTMLButtonElement>('button:enabled')
        if (inc) inc.focus({ preventScroll: true })
        else pinnedAnchorRef.current?.focus({ preventScroll: true })
      }
      return
    }
    if (showHub) {
      const hubBtn = hubBarRef.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')
        ?? hubBarRef.current?.querySelector<HTMLButtonElement>('button')
      hubBtn?.focus({ preventScroll: true })
      return
    }
    if (pinnedMode) {
      const picker = rootRef.current?.querySelector<HTMLButtonElement>('.pr-picker [aria-selected="true"]')
      if (picker) picker.focus({ preventScroll: true })
      else pinnedAnchorRef.current?.focus({ preventScroll: true })
      return
    }
    if (showWall) {
      wallGridRef.current?.querySelector<HTMLButtonElement>('[data-wall-current], [data-wall-idx="0"]')?.focus({ preventScroll: true })
      return
    }
    const first = rootRef.current?.querySelector<HTMLElement>(
      '.tv-notice-btn:enabled, .dt-hero-btn:enabled, .dt-season-bar button:enabled, [data-wall-idx="0"], [data-pr-anchor]'
    )
    first?.focus({ preventScroll: true })
  }

  // Record library errors to TV diagnostics so users can inspect/send logs from Settings.
  useEffect(() => {
    if (l.error) tvLog('error', `Library error (${detail ? detail.type + ':' + detail.id : l.tab}): ${l.error}`)
  }, [l.error, detail?.id, detail?.type, l.tab])

  // Window-level focus & Back safety net: if an unmounted card/spinner/error ever leaves
  // document.activeElement on document.body, remote Back & D-pad still work instantaneously!
  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (settingsOpen || l.quick || surface?.fullscreen) return
      const root = rootRef.current
      if (!root) return
      const active = document.activeElement as HTMLElement | null
      if (active && root.contains(active) && active !== root) return
      const inInput = active?.tagName === 'INPUT' || active?.tagName === 'TEXTAREA'
      if (isBackKey(event, !inInput)) {
        event.preventDefault()
        event.stopPropagation()
        if (event.repeat) return
        if (surface) surface.close()
        else if (person || detail || l.expanded) l.back()
        else focusHeader()
        return
      }
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter'].includes(event.key) || isOkKey(event)) {
        event.preventDefault()
        const target = root.querySelector<HTMLElement>(
          '.tv-notice-btn:enabled, .ltv-capsule-btn[aria-pressed="true"]:enabled, .ltv-capsule-btn:enabled, .ltv-pill[aria-pressed="true"]:enabled, .ltv-pill:enabled, .ltv-setup-actions button:enabled, [data-ltv-row] button:enabled, [data-pr-anchor]:enabled, [data-rail-anchor]:enabled, .dt-hero-btn:enabled, .dt-season-bar button:enabled, [data-wall-current]:enabled, [data-wall-idx="0"]:enabled, .tv-header [aria-current="page"], .tv-header button:enabled'
        )
        target?.focus({ preventScroll: true })
      }
    }
    window.addEventListener('keydown', onWindowKeyDown)
    return () => window.removeEventListener('keydown', onWindowKeyDown)
  }, [settingsOpen, !!l.quick, surface, person, detail, l.expanded, l.tab, l.back, l.navigate, onRootBack])

  // Initial focus when entering a library view, switching hubs, returning from detail/playback, or closing modals
  useLayoutEffect(() => {
    if (settingsOpen || l.quick || surface || busy) return
    const wantHubEntry = pendingHubFocusRef.current
    const activeInRoot = rootRef.current?.contains(document.activeElement) && document.activeElement !== document.body
    if (!wantHubEntry && activeInRoot) return
    if (searching) {
      pendingHubFocusRef.current = false
      searchInputRef.current?.focus({ preventScroll: true })
    } else if (pinnedMode && pinnedAnchorRef.current) {
      pendingHubFocusRef.current = false
      pinnedAnchorRef.current.focus({ preventScroll: true })
    } else if (showWall) {
      const card = wallGridRef.current?.querySelector<HTMLButtonElement>('[data-wall-current], [data-wall-idx="0"]')
      if (card) {
        pendingHubFocusRef.current = false
        card.focus({ preventScroll: true })
      }
    } else if (!wantHubEntry && !detail && !person) {
      focusHeader()
    }
  }, [l.tab, l.hubSelection, l.expanded, detail?.id, person?.id, settingsOpen, !!l.quick, !!surface, l.rows.length, l.loading, busy, pinnedMode, showWall, searching])

  // Global Back key unwinding across Shell -> Modals -> Surfaces -> Detail -> Wall -> Hub Header -> Home -> TV Exit
  function handleShellKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (settingsOpen || l.quick) return
    const target = event.target as HTMLElement
    const inInput = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA'
    const inHeader = !!headerRef.current?.contains(target)

    if (isBackKey(event, !inInput)) {
      event.preventDefault()
      event.stopPropagation()
      if (event.repeat) return
      if (surface) {
        if (inHeader) {
          const activeTab = headerRef.current?.querySelector<HTMLElement>('[aria-current="page"], .is-active')
          if (activeTab && target !== activeTab) activeTab.focus({ preventScroll: true })
          else surface.close()
        } else {
          focusHeader()
        }
        return
      }
      if (inInput) {
        target.blur()
        focusHeader()
        return
      }
      if (person || detail || l.expanded) {
        l.back()
        return
      }
      if (!inHeader) {
        focusHeader()
        return
      }
      const activeTab = headerRef.current?.querySelector<HTMLElement>('[aria-current="page"], .is-active')
      if (activeTab && target !== activeTab) {
        activeTab.focus({ preventScroll: true })
      } else if (l.tab !== 'home') {
        l.navigate('home')
      } else {
        onRootBack?.()
      }
    }
  }

  // Strict per-surface scene backdrop inputs:
  // Backdrop artwork is shown ONLY on Movie / Series detail views; poster walls & hubs use dynamic colour glow only.
  const isMediaDetail = !!detail && !person && !l.credit && (
    detail.type === 'Movie' || detail.type === 'Series' || detail.type === 'Season' || detail.type === 'Episode'
  )
  const sceneOverride = surface?.id === 'live'
    ? undefined
    : surface?.id === 'discover'
      ? surface.activeCard
      : (detail && !person ? detail : undefined)
  const useSceneFromStore = !surface && !(detail && !person)
  const sceneDetailMode = surface?.id === 'live'
    ? false
    : surface?.id === 'discover'
      ? !!surface.backdropDetail
      : isMediaDetail
  const sceneSurface: SceneSurface = sceneDetailMode
    ? 'detail'
    : (!surface && pinnedMode && !searching ? 'hub' : 'wall')
  const sceneBackdropUri = surface?.id === 'live'
    ? undefined
    : surface?.id === 'discover'
      ? (surface.backdropDetail ? surface.backdropUri : undefined)
      : (isMediaDetail ? (detail.backdrop || detail.wide) : undefined)
  const sceneDim = sceneDetailMode ? 0.45 : 0.55
  const liveTint = surface?.id === 'live' ? surface.channel?.brand : undefined

  const searchRows = useMemo(() => {
    if (!searching || !l.query.trim()) return []
    return l.searchRows?.length ? l.searchRows : l.rows
  }, [searching, l.query, l.searchRows, l.rows])

  return <div ref={rootRef} className={'tv-shell' + (surface?.fullscreen ? ' is-fullscreen' : '')}
    onKeyDown={handleShellKeyDown}>

    {!surface?.fullscreen && (
      <LiveSceneBackdrop
        store={sceneStore}
        override={sceneOverride}
        useStore={useSceneFromStore}
        detail={sceneDetailMode}
        surface={sceneSurface}
        backdropUri={sceneBackdropUri}
        dim={sceneDim}
        backdropStyle={settings.backdropStyle}
        animate={settings.animations !== 'off'}
        tintHex={liveTint}
      />
    )}

    {/* Persistent Android TV Top Header */}
    {!surface?.fullscreen && (
      <header ref={headerRef} className="tv-header" aria-label="Main navigation"
        onKeyDown={event => {
          const target = event.target as HTMLElement
          const inInput = target.tagName === 'INPUT'
          if (event.key === 'ArrowLeft' && (!inInput || (target as HTMLInputElement).selectionStart === 0)) {
            event.preventDefault(); event.stopPropagation()
            stepStrip(headerRef.current, target, -1)
          } else if (event.key === 'ArrowRight' && (!inInput || (target as HTMLInputElement).selectionEnd === (target as HTMLInputElement).value.length)) {
            event.preventDefault(); event.stopPropagation()
            stepStrip(headerRef.current, target, 1)
          } else if (event.key === 'ArrowDown') {
            event.preventDefault(); event.stopPropagation()
            focusMainFromHeader()
          }
        }}>
        <div className="tv-header-left">
          <button type="button"
            className={'tv-search-icon-btn' + (searching ? ' is-active' : '')}
            aria-label="Search"
            aria-current={searching ? 'page' : undefined}
            disabled={busy}
            onClick={() => {
              if (surface && surface.close() === false) return
              if ((l.searchType ?? 'all') !== 'all') l.search(l.query, 'all')
              l.navigate('search')
              window.setTimeout(() => searchInputRef.current?.focus({ preventScroll: true }), 20)
            }}>
            <TvIcon name="search" className="tv-search-btn-ic" />
          </button>

          {liveConfigured && (
            <button type="button"
              className={'tv-nav-tab' + (surface?.id === 'live' ? ' is-active' : '')}
              aria-current={surface?.id === 'live' ? 'page' : undefined}
              disabled={busy}
              onClick={live}>
              Live TV
            </button>
          )}
        </div>

        <nav className="tv-header-tabs" aria-label="Libraries">
          {navTabs.map(tab => {
            const active = !surface && l.tab === tab.id
            return <button key={tab.id} type="button"
              className={'tv-nav-tab' + (active ? ' is-active' : '')}
              aria-current={active ? 'page' : undefined}
              disabled={busy}
              onClick={() => goTab(tab.id)}>
              {tab.label}
            </button>
          })}
          {linked && (
            <button type="button"
              className={'tv-nav-tab' + (surface?.id === 'discover' ? ' is-active' : '')}
              aria-current={surface?.id === 'discover' ? 'page' : undefined}
              disabled={busy}
              onClick={discover}>
              Discover
            </button>
          )}
        </nav>

        <div className="tv-header-right">
          <span className="tv-refresh-slot" aria-live="polite">
            {!surface && l.hubRefreshing && <span className="tv-refresh-dot" aria-label="Refreshing" />}
          </span>
          <div className={'tv-clock-pill' + (!settings.showClock ? ' is-icon-only' : '')}>
            {settings.showClock && <Clock />}
            <button ref={gearBtnRef} type="button" className="tv-gear-btn"
              aria-label={updater.hasUnskippedUpdate ? 'Settings, update available' : 'Settings'}
              disabled={busy}
              onClick={() => { setSettingsMode('settings'); setSettingsSection(undefined); setSettingsOpen(true) }}>
              <TvIcon name="settings" className="tv-gear-icon" />
              {updater.hasUnskippedUpdate && <span className="tv-update-dot" aria-hidden="true" />}
            </button>
          </div>
          <button ref={avatarBtnRef} type="button"
            className={'tv-avatar-btn' + (!portrait || avatarFailed ? ' is-icon' : '')}
            aria-label={'Profile: ' + user}
            disabled={busy}
            onClick={() => { setSettingsMode('profile'); setSettingsSection(undefined); setSettingsOpen(true) }}>
            {portrait && !avatarFailed ? (
              <img src={portrait} alt="" decoding="async" onError={() => setAvatarFailed(true)} />
            ) : (
              <TvIcon name="user" className="tv-avatar-ic" />
            )}
          </button>
        </div>
      </header>
    )}

    {/* Surface (Discover or Live TV) mounted cleanly inside the persistent shell */}
    {surface ? (
      <div className="tv-surface-host">{surface.content}</div>
    ) : (
      <main className="tv-main">
        {/* Library sub-bar: text-only underlined HubSelector (NO Sort & filter button) */}
        {showHub && (
          <div ref={hubBarRef} className="tv-subbar" role="tablist" aria-label="Library sections"
            onKeyDown={event => {
              const target = event.target as HTMLElement
              if (event.key === 'ArrowLeft') { event.preventDefault(); event.stopPropagation(); stepStrip(hubBarRef.current, target, -1) }
              else if (event.key === 'ArrowRight') { event.preventDefault(); event.stopPropagation(); stepStrip(hubBarRef.current, target, 1) }
              else if (event.key === 'ArrowUp') { event.preventDefault(); event.stopPropagation(); focusHeader() }
              else if (event.key === 'ArrowDown') {
                event.preventDefault(); event.stopPropagation()
                if (pinnedMode) pinnedAnchorRef.current?.focus({ preventScroll: true })
                else wallGridRef.current?.querySelector<HTMLButtonElement>('[data-wall-current], [data-wall-idx="0"]')?.focus({ preventScroll: true })
              }
            }}>
            {l.hubOptions.map(option => {
              const selected = l.hubSelection === option.id
              return <button key={option.id} type="button" role="tab" aria-selected={selected}
                className={'tv-underlined-tab is-compact' + (selected ? ' is-selected' : '')}
                disabled={busy}
                onClick={() => { pendingHubFocusRef.current = true; l.selectHub(option.id) }}>
                {option.label}
              </button>
            })}
          </div>
        )}

        {/* Search Page Controls: on-page Search bar + Include multi-library + Discover row */}
        {searching && (
          <div className="sr-controls">
            <div ref={searchTabsRef} className="sr-bar-row"
              onKeyDown={e => {
                const target = e.target as HTMLElement
                const inInput = target.tagName === 'INPUT'
                if (e.key === 'ArrowLeft' && (!inInput || (target as HTMLInputElement).selectionStart === 0)) {
                  e.preventDefault(); e.stopPropagation(); stepStrip(searchTabsRef.current, target, -1)
                } else if (e.key === 'ArrowRight' && (!inInput || (target as HTMLInputElement).selectionEnd === (target as HTMLInputElement).value.length)) {
                  e.preventDefault(); e.stopPropagation(); stepStrip(searchTabsRef.current, target, 1)
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault(); e.stopPropagation(); focusHeader()
                } else if (e.key === 'ArrowDown' || (inInput && e.key === 'Enter')) {
                  e.preventDefault(); e.stopPropagation()
                  const inc = searchIncRef.current?.querySelector<HTMLButtonElement>('button:enabled')
                  if (inc && e.key === 'ArrowDown') inc.focus({ preventScroll: true })
                  else pinnedAnchorRef.current?.focus({ preventScroll: true })
                }
              }}>
              <div className="sr-input-wrap">
                <TvIcon name="search" className="sr-input-ic" />
                <input ref={searchInputRef} type="search" className="sr-page-input"
                  aria-label="Search movies, shows and episodes"
                  placeholder="Movies, shows and episodes"
                  value={l.query}
                  disabled={busy}
                  onChange={e => l.search(e.currentTarget.value, 'all')} />
              </div>
              {l.query && (
                <button type="button" className="sr-clear-btn" disabled={busy} onClick={() => l.search('', 'all')}>
                  Clear
                </button>
              )}
            </div>

            {(l.searchLibraries.length > 0 || !!l.searchDiscovery) && (
              <div ref={searchIncRef} className="sr-include-row"
                onKeyDown={e => {
                  const target = e.target as HTMLElement
                  if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); stepStrip(searchIncRef.current, target, -1) }
                  else if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); stepStrip(searchIncRef.current, target, 1) }
                  else if (e.key === 'ArrowUp') {
                    e.preventDefault(); e.stopPropagation()
                    searchInputRef.current?.focus({ preventScroll: true })
                  } else if (e.key === 'ArrowDown') {
                    e.preventDefault(); e.stopPropagation()
                    pinnedAnchorRef.current?.focus({ preventScroll: true })
                  }
                }}>
                <span className="sr-include-label">Include</span>
                {l.searchLibraries.map(lib => (
                  <button key={lib.id} type="button" aria-pressed={lib.enabled}
                    className={'sr-include-pill' + (lib.enabled ? ' is-on' : '')}
                    disabled={busy}
                    onClick={() => l.toggleSearchLibrary(lib.id)}>
                    {(lib.enabled ? '✓ ' : '') + lib.label}
                  </button>
                ))}
                {l.searchDiscovery && (
                  <button type="button" aria-pressed={l.searchDiscovery.enabled}
                    className={'sr-include-pill' + (l.searchDiscovery.enabled ? ' is-on' : '')}
                    disabled={busy || l.searchDiscovery.saving}
                    onClick={l.searchDiscovery.toggle}>
                    {(l.searchDiscovery.enabled ? '✓ ' : '') + 'Discover' + (l.searchDiscovery.saving ? '…' : '')}
                  </button>
                )}
              </div>
            )}

            {l.searchDiscovery && (l.searchDiscovery.loading || l.searchDiscovery.error) && (
              <div className="tv-notice-bar" role="status">
                <span>{l.searchDiscovery.loading ? 'Searching Discover…' : 'Discover: ' + l.searchDiscovery.error}</span>
                {l.searchDiscovery.error && (
                  <button type="button" className="tv-notice-btn" onClick={l.searchDiscovery.retry}>Retry</button>
                )}
              </div>
            )}
          </div>
        )}

        {(message || l.error) && (
          <div className="tv-notice-bar" role="status">
            <span>{message || l.error}</span>
            {l.error && <button type="button" className="tv-notice-btn"
              onKeyDown={e => {
                if (e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); focusHeader() }
                else if (e.key === 'ArrowDown') {
                  e.preventDefault(); e.stopPropagation()
                  const next = rootRef.current?.querySelector<HTMLElement>(
                    '.dt-rail-card:enabled, .dt-hero-btn:enabled, .dt-season-bar button:enabled, [data-pr-anchor]:enabled, [data-wall-idx="0"]:enabled'
                  )
                  next?.focus({ preventScroll: true })
                }
              }}
              onClick={l.refresh}>Retry</button>}
          </div>
        )}

        {/* Active View Content */}
        {person ? (
          <PersonView
            person={person}
            settings={settings}
            busy={busy}
            onUp={focusHeader}
            onBack={l.back}
            onRefresh={l.refresh}
            onSelectCard={(card, rowId, remotePlay) => l.selectCard(card, rowId, remotePlay)}
            onOpenDetails={(card, rowId) => l.open(card, rowId)}
            onQuickOpen={(card, rowId) => l.quickOpen(card, rowId)}
          />
        ) : detail?.type === 'BoxSet' && !l.credit ? (
          <CollectionDetailView
            library={l}
            item={detail}
            busy={busy || settingsOpen || !!l.quick}
            onFocusItem={card => sceneStore.set(card)}
            onUp={focusHeader}
          />
        ) : detail ? (
          <MediaDetailView
            library={l}
            item={detail}
            busy={busy || settingsOpen || !!l.quick}
            onUp={focusHeader}
          />
        ) : searching ? (
          searchRows.length > 0 ? (
            <PinnedRows
              key={'search:' + (l.query.trim() ? 'q' : 'idle') + ':' + (l.searchType ?? 'all')}
              rows={searchRows}
              settings={settings}
              memory={shelfMemory}
              selectedRow={l.selectedRow}
              selectedId={l.selectedId}
              reservedTop={l.searchLibraries.length > 0 || !!l.searchDiscovery ? 148 : 64}
              active={!settingsOpen && !l.quick}
              busy={busy}
              spotlight={l.spotlight}
              showStatusBadge
              onFocusItem={(item, rowId) => { sceneStore.set(item); l.focus(item, rowId, true) }}
              onSelectCard={(item, rowId, remotePlay) => l.selectCard(item, rowId, remotePlay)}
              onOpenDetails={(item, rowId) => l.open(item, rowId)}
              onQuickOpen={(item, rowId) => l.quickOpen(item, rowId)}
              onUp={() => {
                const inc = searchIncRef.current?.querySelector<HTMLButtonElement>('button:enabled')
                if (inc) inc.focus({ preventScroll: true })
                else searchTabsRef.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus({ preventScroll: true })
              }}
              anchorRef={pinnedAnchorRef}
            />
          ) : (
            <div className="tv-empty-state">
              {l.loading || l.searchDiscovery?.loading ? (
                <SiarrWordmark animate className="tv-empty-logo" />
              ) : (
                <>
                  <h2>{l.query.trim() ? 'No matching titles' : 'Search your library'}</h2>
                  <p>{l.searchLibraries.length > 0 && l.searchLibraries.every(lib => !lib.enabled) && !l.searchDiscovery?.enabled
                    ? 'Enable at least one library or Discover above.'
                    : 'Type a film, series or episode name above.'}</p>
                </>
              )}
            </div>
          )
        ) : showWall ? (
          (l.rows[0]?.items.length || l.loading) ? (
            <PosterWall
              key={l.tab + ':' + l.hubSelection + ':' + (l.wallOptions?.alphabet?.key ?? 0)}
              items={l.rows[0]?.items ?? []}
              label={l.rows[0]?.label ?? l.tabs.find(t => t.id === l.tab)?.label ?? 'Library'}
              settings={settings}
              wallOptions={l.wallOptions}
              loading={l.loading}
              more={l.more}
              busy={busy || settingsOpen || !!l.quick}
              selectedId={l.selectedId}
              onFocusItem={item => { sceneStore.set(item); if (l.rows[0]) l.focus(item, l.rows[0].id, true) }}
              onSelectCard={(item, remotePlay) => { if (l.rows[0]) l.selectCard(item, l.rows[0].id, remotePlay) }}
              onOpenDetails={item => { if (l.rows[0]) l.open(item, l.rows[0].id) }}
              onQuickOpen={item => { if (l.rows[0]) l.quickOpen(item, l.rows[0].id) }}
              onLoadMore={l.loadMore}
              onUp={() => {
                const hubBtn = hubBarRef.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')
                if (hubBtn) hubBtn.focus({ preventScroll: true })
                else focusHeader()
              }}
              gridRef={wallGridRef}
            />
          ) : (
            <div className="tv-empty-state">
              {l.loading ? <SiarrWordmark animate className="tv-empty-logo" /> : (
                <>
                  <h2>No titles to show</h2>
                  <p>{l.wallOptions?.hideWatched ? 'Turn off Hide watched to view watched titles.' : 'No items match this view.'}</p>
                </>
              )}
            </div>
          )
        ) : l.rows.length > 0 ? (
          <PinnedRows
            key={l.tab}
            rows={l.rows}
            settings={settings}
            memory={shelfMemory}
            selectedRow={l.selectedRow}
            selectedId={l.selectedId}
            showPicker={l.tab === 'home'}
            reservedTop={showHub ? 64 : 0}
            active={!settingsOpen && !l.quick}
            busy={busy}
            spotlight={l.spotlight}
            onFocusItem={(item, rowId) => { sceneStore.set(item); l.focus(item, rowId, true) }}
            onSelectCard={(item, rowId, remotePlay) => l.selectCard(item, rowId, remotePlay)}
            onOpenDetails={(item, rowId) => l.open(item, rowId)}
            onQuickOpen={(item, rowId) => l.quickOpen(item, rowId)}
            onUp={() => {
              if (showHub) {
                hubBarRef.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus({ preventScroll: true })
              } else {
                focusHeader()
              }
            }}
            anchorRef={pinnedAnchorRef}
          />
        ) : (
          <div className="tv-empty-state">
            {l.loading ? <SiarrWordmark animate className="tv-empty-logo" /> : (
              <>
                <h2>{l.savedSearch?.query.trim() ? 'No matching favourites' : l.tab === 'saved' ? 'Your saved collection starts here' : 'No titles to show'}</h2>
                <p>{l.savedSearch?.query.trim()
                  ? 'Clear the search box to show all saved items.'
                  : l.tab === 'saved'
                    ? 'Open a movie or show and select Save.'
                    : 'Check your libraries or refresh from Settings.'}</p>
              </>
            )}
          </div>
        )}
      </main>
    )}

    {/* Side-by-side More Context Menu */}
    {l.quick && (
      <QuickContextModal
        library={l}
        detailItem={detail}
        onChooseCredit={credit => l.browseCredit(credit)}
      />
    )}

    {/* Right-Aligned Android TV Settings / Profile Drawer Modal */}
    {settingsOpen && (
      <SettingsModal
        mode={settingsMode}
        client={client}
        initialSection={settingsSection}
        library={l}
        iptv={iptv}
        connection={connection}
        linked={linked}
        discover={() => { setSettingsOpen(false); setSettingsSection(undefined); discover() }}
        user={user}
        portrait={portrait}
        server={server}
        approval={approval}
        busy={busy}
        forceHls={forceHls}
        toggleHls={toggleHls}
        artwork={artwork}
        updater={updater}
        switchAccount={() => {
          if (surface && surface.close() === false) return
          setSettingsOpen(false)
          setSettingsSection(undefined)
          switchAccount()
        }}
        logout={() => {
          if (surface && surface.close() === false) return
          setSettingsOpen(false)
          setSettingsSection(undefined)
          logout()
        }}
        close={() => { setSettingsOpen(false); setSettingsSection(undefined) }}
      />
    )}
  </div>
}
