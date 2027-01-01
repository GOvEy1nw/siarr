import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { DiscoverState } from '@siarr/playback/src/useDiscover'
import type { PickItem } from '@siarr/playback/src/seerr'
import { defaultFilters, type DiscoverFilters } from '@siarr/playback/src/discoverFilters'
import { mergeSearch, type Card, type Shelf } from '@siarr/playback/src/library'
import type { PlayerSettings } from '@siarr/playback/src/controls'
import { AvailabilityBadge, SiarrWordmark, TvIcon } from './TvIcons'
import PinnedRows, { CrossfadeSlot, posterMetrics, type ShelfMemory } from './PinnedRows'
import { getTvViewportScale, isBackKey, isFastForward, isRewind, openExternalUrl } from './tvPlatform'
import './discover.css'

export type DiscoverScene = {
  card?: Card
  backdropUri?: string
  detail?: boolean
}

type Props = {
  d: DiscoverState
  settings: PlayerSettings
  onSceneChange?: (scene: DiscoverScene) => void
}

function sceneCardFor(item?: PickItem): Card | undefined {
  if (!item) return undefined
  return {
    id: item.key,
    type: item.kind === 'tv' ? 'Series' : 'Movie',
    title: item.title,
    name: item.title,
    backdrop: item.backdrop,
    poster: item.poster,
    overview: item.overview,
    metadata: '',
    genres: item.genres,
    directors: [],
    cast: [],
    studios: [],
    favorite: false,
    played: false,
    playable: false,
    resume: 0,
    duration: 0,
    versionCount: 0,
    discovery: item
  }
}

function focusTopHeader() {
  const active = document.querySelector<HTMLElement>('.tv-header [aria-current="page"], .tv-header .is-active')
    ?? document.querySelector<HTMLElement>('.tv-header button:enabled')
  active?.focus({ preventScroll: true })
}

function stepStrip(container: HTMLElement | null, target: HTMLElement, delta: number) {
  if (!container) return
  const controls = Array.from(container.querySelectorAll<HTMLElement>('button:enabled'))
  const idx = controls.indexOf(target)
  if (idx < 0) return
  const next = controls[idx + delta]
  if (next) {
    next.focus({ preventScroll: true })
    next.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
}

function DiscoverPoster({ item, deferImage = false }: { item: PickItem; deferImage?: boolean }) {
  const [failed, setFailed] = useState('')
  const img = item.poster
  return <span className="dc-poster-art">
    {img && !deferImage && failed !== img ? (
      <img src={img} alt="" decoding="async" draggable={false} onError={() => setFailed(img)} />
    ) : (
      <span className="dc-poster-fallback">{item.title}</span>
    )}
    <AvailabilityBadge status={item.status} />
  </span>
}

function DiscoverMeta({ item, showRating = true, detail = false }: { item: PickItem; showRating?: boolean; detail?: boolean }) {
  const genre = item.genres[0] || (item.kind === 'tv' ? 'Series' : 'Movie')
  const dateText = item.premiere || (detail && item.kind === 'tv' ? item.yearRange || item.year : item.year)
  return <div className="tv-meta-row">
    <span className="tv-meta-genre">{genre}</span>
    {dateText && <span className="tv-meta-pill">{dateText}</span>}
    {detail && item.runtime && <span className="tv-meta-pill">{item.runtime}</span>}
    {showRating && item.rating != null && (
      <span className="tv-meta-pill is-rating">
        <TvIcon name="star" className="tv-meta-star" />
        {item.rating.toFixed(1)}
      </span>
    )}
    {item.status && <span className="tv-meta-pill is-status">{item.status}</span>}
  </div>
}

const SORT_OPTIONS: { id: DiscoverFilters['sort']; label: string }[] = [
  { id: 'popularity', label: 'Popularity' },
  { id: 'date', label: 'Release date' },
  { id: 'vote_average', label: 'Rating' },
  { id: 'title', label: 'Title' }
]
const MOVIE_CERTS = ['G', 'PG', 'PG-13', 'R', 'NC-17']
const TV_CERTS = ['TV-Y', 'TV-G', 'TV-PG', 'TV-14', 'TV-MA']
const TV_STATUSES = [
  { id: 0, label: 'Returning' },
  { id: 2, label: 'In Production' },
  { id: 3, label: 'Ended' },
  { id: 4, label: 'Cancelled' }
]
const RATINGS = [0, 5, 6, 7, 8]

function FilterModal({
  wall,
  close
}: {
  wall: NonNullable<DiscoverState['wall']>
  close: () => void
}) {
  const [draft, setDraft] = useState<DiscoverFilters>({
    ...wall.filters,
    genre: [...wall.filters.genre],
    watchProviders: [...wall.filters.watchProviders],
    certification: [...wall.filters.certification],
    status: [...wall.filters.status]
  })
  const [group, setGroup] = useState<'sort' | 'genre' | 'providers' | 'rating' | 'cert' | 'status'>('sort')
  const panelRef = useRef<HTMLElement>(null)

  useEffect(() => {
    panelRef.current?.querySelector<HTMLButtonElement>('[data-fl-nav][aria-selected="true"]')?.focus({ preventScroll: true })
  }, [])

  function toggleNum(list: number[], id: number, lockedId?: number) {
    if (lockedId === id) return list
    return list.includes(id) ? list.filter(v => v !== id) : [...list, id]
  }
  function toggleStr(list: string[], id: string) {
    return list.includes(id) ? list.filter(v => v !== id) : [...list, id]
  }

  const groups: { id: typeof group; label: string; count?: number }[] = [
    { id: 'sort', label: 'Sort' },
    { id: 'genre', label: 'Genres', count: draft.genre.length },
    { id: 'providers', label: 'Providers', count: draft.watchProviders.length },
    { id: 'rating', label: 'Min rating', count: draft.voteAverageGte ? 1 : 0 },
    { id: 'cert', label: 'Age rating', count: draft.certification.length },
    ...(wall.kind === 'tv' ? [{ id: 'status' as const, label: 'Status', count: draft.status.length }] : [])
  ]

  return <div className="tv-modal-shade" onClick={close}>
    <section ref={panelRef} className="dc-filter-modal" role="dialog" aria-modal="true" aria-label="Discover filters"
      onClick={e => e.stopPropagation()}
      onKeyDown={e => {
        e.stopPropagation()
        if (isBackKey(e)) { e.preventDefault(); close(); return }
        const node = panelRef.current
        if (!node) return
        const left = node.querySelector<HTMLElement>('.dc-fl-nav')
        const right = node.querySelector<HTMLElement>('.dc-fl-body')
        const active = e.target as HTMLElement
        const inLeft = !!left?.contains(active)
        if (e.key === 'ArrowRight' && inLeft) {
          e.preventDefault()
          right?.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true })
        } else if (e.key === 'ArrowLeft' && !inLeft) {
          e.preventDefault()
          left?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus({ preventScroll: true })
        } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault()
          const list = Array.from((inLeft ? left : right)?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? [])
          const idx = list.indexOf(active as HTMLButtonElement)
          const next = list[idx + (e.key === 'ArrowDown' ? 1 : -1)]
          if (next) {
            next.focus({ preventScroll: true })
            next.scrollIntoView({ block: 'nearest' })
          }
        }
      }}>
      <div className="dc-fl-header">
        <h2>Filters · {wall.kind === 'tv' ? 'TV Shows' : 'Movies'}</h2>
      </div>
      <div className="dc-fl-columns">
        <div className="dc-fl-nav">
          {groups.map(g => (
            <button key={g.id} type="button" data-fl-nav aria-selected={group === g.id}
              className={'dc-fl-nav-btn' + (group === g.id ? ' is-selected' : '')}
              onFocus={() => setGroup(g.id)}
              onClick={() => setGroup(g.id)}>
              <span>{g.label}</span>
              {!!g.count && <span className="dc-fl-count">{g.count}</span>}
            </button>
          ))}
          <div className="dc-fl-footer">
            <button type="button" className="dc-fl-action is-primary" onClick={() => { wall.apply(draft); close() }}>Apply</button>
            <button type="button" className="dc-fl-action" onClick={() => setDraft(defaultFilters(wall.locked))}>Reset</button>
            <button type="button" className="dc-fl-action" onClick={close}>Cancel</button>
          </div>
        </div>

        <div className="dc-fl-body">
          {group === 'sort' && (
            <>
              {SORT_OPTIONS.map(opt => {
                const active = draft.sort === opt.id
                return <button key={opt.id} type="button" className={'dc-fl-choice' + (active ? ' is-selected' : '')}
                  onClick={() => setDraft({ ...draft, sort: opt.id })}>
                  <span>{opt.label}</span>
                  {active && <TvIcon name="check" className="qm-check" />}
                </button>
              })}
              <button type="button" className="dc-fl-choice"
                onClick={() => setDraft({ ...draft, ascending: !draft.ascending })}>
                <span>Order: {draft.ascending ? 'Ascending' : 'Descending'}</span>
              </button>
            </>
          )}

          {group === 'genre' && (
            wall.genres?.length ? wall.genres.map(g => {
              const selected = draft.genre.includes(g.id)
              const isLocked = wall.locked?.id === g.id
              return <button key={g.id} type="button" disabled={isLocked}
                className={'dc-fl-choice' + (selected ? ' is-selected' : '')}
                onClick={() => setDraft({ ...draft, genre: toggleNum(draft.genre, g.id, wall.locked?.id) })}>
                <span>{g.name}{isLocked ? ' (Locked)' : ''}</span>
                {selected && <TvIcon name="check" className="qm-check" />}
              </button>
            }) : <button type="button" className="dc-fl-choice" onClick={wall.retryChoices}>Retry loading genres</button>
          )}

          {group === 'providers' && (
            wall.providers?.length ? wall.providers.map(p => {
              const selected = draft.watchProviders.includes(p.id)
              return <button key={p.id} type="button"
                className={'dc-fl-choice' + (selected ? ' is-selected' : '')}
                onClick={() => setDraft({ ...draft, watchProviders: toggleNum(draft.watchProviders, p.id) })}>
                <span>{p.name}</span>
                {selected && <TvIcon name="check" className="qm-check" />}
              </button>
            }) : <button type="button" className="dc-fl-choice" onClick={wall.retryChoices}>Retry loading providers</button>
          )}

          {group === 'rating' && RATINGS.map(r => {
            const active = (draft.voteAverageGte ?? 0) === r
            return <button key={r} type="button" className={'dc-fl-choice' + (active ? ' is-selected' : '')}
              onClick={() => setDraft({ ...draft, voteAverageGte: r || undefined })}>
              <span>{r === 0 ? 'Any rating' : r + '+ / 10'}</span>
              {active && <TvIcon name="check" className="qm-check" />}
            </button>
          })}

          {group === 'cert' && (wall.kind === 'tv' ? TV_CERTS : MOVIE_CERTS).map(c => {
            const selected = draft.certification.includes(c)
            return <button key={c} type="button" className={'dc-fl-choice' + (selected ? ' is-selected' : '')}
              onClick={() => setDraft({ ...draft, certification: toggleStr(draft.certification, c) })}>
              <span>{c}</span>
              {selected && <TvIcon name="check" className="qm-check" />}
            </button>
          })}

          {group === 'status' && TV_STATUSES.map(st => {
            const selected = draft.status.includes(st.id)
            return <button key={st.id} type="button" className={'dc-fl-choice' + (selected ? ' is-selected' : '')}
              onClick={() => setDraft({ ...draft, status: toggleNum(draft.status, st.id) })}>
              <span>{st.label}</span>
              {selected && <TvIcon name="check" className="qm-check" />}
            </button>
          })}
        </div>
      </div>
    </section>
  </div>
}

function DiscoverDetailView({
  d,
  item,
  settings
}: {
  d: DiscoverState
  item: PickItem
  settings: PlayerSettings
}) {
  const [requestOpen, setRequestOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [cancelPicker, setCancelPicker] = useState(false)
  const [trailerPicker, setTrailerPicker] = useState(false)
  const [failedLogo, setFailedLogo] = useState('')
  const actionsRef = useRef<HTMLDivElement>(null)
  const peopleRef = useRef<HTMLDivElement>(null)
  const relatedRefs = useRef<Map<string, HTMLDivElement | null>>(new Map())
  const scrollRef = useRef<HTMLDivElement>(null)
  const modalRef = useRef<HTMLElement>(null)

  const tv = item.kind === 'tv'
  const logo = settings.showLogos ? d.local?.logo : undefined
  const trailers = item.trailers ?? []

  useEffect(() => {
    if (d.submitted || d.cancelled) setRequestOpen(false)
  }, [d.submitted, d.cancelled])

  useEffect(() => {
    if (requestOpen && d.options && !d.options.ready && !d.options.loading && !d.options.error) {
      d.options.load()
    }
  }, [requestOpen, d.options])

  useLayoutEffect(() => {
    if (requestOpen || moreOpen || cancelPicker || trailerPicker || d.confirm || d.cancelling) {
      modalRef.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true })
      return
    }
    actionsRef.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true })
  }, [item.key, requestOpen, moreOpen, cancelPicker, trailerPicker, d.confirm, !!d.cancelling])

  const anyModal = requestOpen || moreOpen || cancelPicker || trailerPicker || d.confirm || !!d.cancelling

  function closeLocalModal() {
    if (d.cancelling) { d.back(); return }
    if (d.confirm) { d.back(); return }
    if (requestOpen) { setRequestOpen(false); return }
    if (cancelPicker) { setCancelPicker(false); return }
    if (trailerPicker) { setTrailerPicker(false); return }
    if (moreOpen) { setMoreOpen(false); return }
  }

  function handleTrailerClick() {
    if (!trailers.length) return
    if (trailers.length === 1) openExternalUrl(trailers[0].url)
    else setTrailerPicker(true)
  }

  const allowed = d.canRequest && !d.submitted && !d.cancelled && (!tv || d.chosen.length > 0)
  const railOrder = [
    ...(d.people.length ? ['people'] : []),
    ...d.related.filter(r => r.items.length).map(r => r.id)
  ]

  function focusRail(id: string) {
    const container = id === 'people' ? peopleRef.current : relatedRefs.current.get(id)
    const btn = container?.querySelector<HTMLButtonElement>('button:enabled')
    if (btn) {
      btn.focus({ preventScroll: true })
      const section = btn.closest<HTMLElement>('.dc-rail')
      if (section && scrollRef.current) {
        scrollRef.current.scrollTop = Math.max(0, section.offsetTop - 220)
      }
      return true
    }
    return false
  }

  return <div ref={scrollRef} className="dt-scroll dc-detail-scroll"
    onKeyDown={e => {
      if (anyModal) return
      if (isBackKey(e)) {
        e.preventDefault(); e.stopPropagation()
        if (!e.repeat) d.back()
      }
    }}>
    <div className="dt-hero dc-detail-hero">
      {logo && failedLogo !== logo ? (
        <img className="dt-logo" src={logo} alt={item.title} onError={() => setFailedLogo(logo)} />
      ) : (
        <h1 className="dt-title">{item.title}</h1>
      )}
      <DiscoverMeta item={item} showRating={settings.showCommunityRating} detail />
      {!tv && item.tagline && <p className="dt-tagline">{item.tagline}</p>}
      <div className="dt-overview-box">
        <p className="dt-overview">{item.overview || ''}</p>
      </div>

      {d.busy && <div className="dc-busy-inline"><span className="tv-spinner" /></div>}
      {d.message && <p className="qm-error" role="status">{d.message}</p>}
      {d.submitted && <p className="dc-status-ok" role="status">Request submitted</p>}
      {d.cancelled && <p className="dc-status-ok" role="status">Request cancelled</p>}

      <div ref={actionsRef} className="dt-action-bar" data-tv-strip
        onKeyDown={e => {
          const target = e.target as HTMLElement
          if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); stepStrip(actionsRef.current, target, -1) }
          else if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); stepStrip(actionsRef.current, target, 1) }
          else if (e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); focusTopHeader() }
          else if (e.key === 'ArrowDown' && railOrder.length) {
            e.preventDefault(); e.stopPropagation()
            focusRail(railOrder[0])
          }
        }}>
        {d.local && (
          <button type="button" className="dt-hero-btn is-primary" disabled={d.busy} onClick={d.openLocal}>
            <TvIcon name="play" className="dt-btn-icon" /><span>Open in library</span>
          </button>
        )}
        {!d.cancelled && !d.submitted && d.canRequest && (
          <button type="button" className={'dt-hero-btn' + (!d.local ? ' is-primary' : '')}
            disabled={d.busy} onClick={() => setRequestOpen(true)}>
            <TvIcon name="arrow_right" className="dt-btn-icon" /><span>Request</span>
          </button>
        )}
        {!d.cancelled && d.cancellations.length > 0 && (
          <button type="button" className="dt-hero-btn" disabled={d.busy} onClick={() => {
            if (d.cancellations.length === 1) d.reviewCancellation(d.cancellations[0].id)
            else setCancelPicker(true)
          }}>
            <TvIcon name="eye_off" className="dt-btn-icon" /><span>Cancel request</span>
          </button>
        )}
        {trailers.length > 0 && (
          <button type="button" className="dt-hero-btn" disabled={d.busy} onClick={handleTrailerClick}>
            <TvIcon name="trailer" className="dt-btn-icon" /><span>{trailers.length > 1 ? 'Trailers' : 'Trailer'}</span>
          </button>
        )}
        {(item.overview || (item.genreItems && item.genreItems.length > 0)) && (
          <button type="button" className="dt-hero-btn" disabled={d.busy} onClick={() => setMoreOpen(true)}>
            <TvIcon name="more" className="dt-btn-icon" /><span>More</span>
          </button>
        )}
      </div>
    </div>

    {/* Cast & crew (text-only chips — zero cast portrait images!) */}
    {d.people.length > 0 && (
      <section className="dc-rail" aria-label="Cast and crew">
        <h2 className="dt-rail-title">Cast &amp; crew</h2>
        <div ref={peopleRef} className="dc-people-strip"
          onKeyDown={e => {
            const target = e.target as HTMLElement
            if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); stepStrip(peopleRef.current, target, -1) }
            else if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); stepStrip(peopleRef.current, target, 1) }
            else if (e.key === 'ArrowUp') {
              e.preventDefault(); e.stopPropagation()
              if (scrollRef.current) scrollRef.current.scrollTop = 0
              actionsRef.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true })
            } else if (e.key === 'ArrowDown') {
              const nextRail = railOrder[railOrder.indexOf('people') + 1]
              if (nextRail) { e.preventDefault(); e.stopPropagation(); focusRail(nextRail) }
            }
          }}>
          {d.people.slice(0, 18).map(person => (
            <button key={person.key} type="button" className="dc-person-chip" disabled={d.busy}
              onClick={() => d.openPerson(person)}>
              <strong>{person.title}</strong>
              {person.role && <span>{person.role}</span>}
            </button>
          ))}
        </div>
      </section>
    )}

    {/* Similar & Recommended rails */}
    {d.related.filter(r => r.items.length).map(row => {
      const idx = railOrder.indexOf(row.id)
      const prevRail = idx > 0 ? railOrder[idx - 1] : undefined
      const nextRail = railOrder[idx + 1]
      return <section key={row.id} className="dc-rail" aria-label={row.label}>
        <h2 className="dt-rail-title">{row.label}</h2>
        <div ref={node => { relatedRefs.current.set(row.id, node) }} className="dt-rail-strip"
          onKeyDown={e => {
            const target = e.target as HTMLElement
            if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); stepStrip(relatedRefs.current.get(row.id) ?? null, target, -1) }
            else if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); stepStrip(relatedRefs.current.get(row.id) ?? null, target, 1) }
            else if (e.key === 'ArrowUp') {
              e.preventDefault(); e.stopPropagation()
              if (prevRail) focusRail(prevRail)
              else {
                if (scrollRef.current) scrollRef.current.scrollTop = 0
                actionsRef.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true })
              }
            } else if (e.key === 'ArrowDown' && nextRail) {
              e.preventDefault(); e.stopPropagation()
              focusRail(nextRail)
            }
          }}>
          {row.items.map(card => (
            <button key={card.key} type="button" className="dt-rail-card" disabled={d.busy}
              aria-label={[card.title, card.year, card.status].filter(Boolean).join(', ')}
              onClick={() => d.openRelated(row.id, card)}>
              <DiscoverPoster item={card} />
            </button>
          ))}
        </div>
      </section>
    })}

    {/* Request Configuration Modal */}
    {requestOpen && !d.confirm && !d.cancelling && (
      <div className="tv-modal-shade" onClick={closeLocalModal}>
        <section ref={modalRef} className="qm-panel is-info" role="dialog" aria-modal="true" aria-label="Request title"
          onClick={e => e.stopPropagation()}
          onKeyDown={e => {
            e.stopPropagation()
            if (isBackKey(e)) { e.preventDefault(); closeLocalModal(); return }
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault()
              const btns = Array.from(modalRef.current?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? [])
              const idx = btns.indexOf(e.target as HTMLButtonElement)
              const next = btns[idx + (e.key === 'ArrowDown' ? 1 : -1)]
              next?.focus({ preventScroll: true })
              next?.scrollIntoView({ block: 'nearest' })
            }
          }}>
          <div className="qm-header">
            <h2>Request · {item.title}</h2>
            {d.requestSummary && <span className="qm-sub">{d.requestSummary}</span>}
          </div>

          <div className="qm-info-scroll">
            {d.options && (
              <div className="dc-req-section">
                {d.options.loading && <p className="qm-status">Loading request options…</p>}
                {d.options.error && (
                  <button type="button" className="qm-list-btn" onClick={d.options.load}>Retry request options</button>
                )}
                {d.options.ready && d.options.groups.map(group => (
                  <div key={group.id} className="qm-detail-block">
                    <h3>{group.label}</h3>
                    <div className="qm-chip-wrap">
                      {group.choices.map(choice => (
                        <button key={choice.id} type="button"
                          className={'qm-chip-btn' + (choice.selected ? ' is-selected' : '')}
                          aria-pressed={choice.selected}
                          onClick={() => d.options!.choose(group.id, choice.id)}>
                          {choice.selected ? '✓ ' : ''}{choice.label}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {tv && item.seasons.length > 0 && (
              <div className="qm-detail-block">
                <h3>Seasons</h3>
                {d.bulkLabel && (
                  <button type="button" className="qm-list-btn" onClick={d.toggleAll}>{d.bulkLabel}</button>
                )}
                <div className="dc-season-grid">
                  {item.seasons.map(season => {
                    const checked = d.chosen.includes(season.number)
                    return <button key={season.number} type="button"
                      disabled={season.disabled || d.busy}
                      aria-pressed={checked}
                      className={'dc-season-btn' + (checked ? ' is-selected' : '')}
                      onClick={() => d.toggleSeason(season.number)}>
                      <span>{checked ? '✓ ' : ''}{season.label}</span>
                      {(season.status || season.episodes) && <small>{season.status || season.episodes}</small>}
                    </button>
                  })}
                </div>
              </div>
            )}
          </div>

          <div className="dc-modal-actions">
            <button type="button" className="dc-fl-action is-primary" disabled={!allowed || d.busy} onClick={d.review}>
              Review request{tv && d.chosen.length > 0 ? ` (${d.chosen.length})` : ''}
            </button>
            <button type="button" className="dc-fl-action" onClick={closeLocalModal}>Cancel</button>
          </div>
        </section>
      </div>
    )}

    {/* Confirm Request Dialog */}
    {d.confirm && !d.submitted && (
      <div className="tv-modal-shade" onClick={closeLocalModal}>
        <section ref={modalRef} className="qm-panel" role="dialog" aria-modal="true" aria-label="Confirm request"
          onClick={e => e.stopPropagation()}
          onKeyDown={e => {
            e.stopPropagation()
            if (isBackKey(e)) { e.preventDefault(); closeLocalModal() }
          }}>
          <div className="qm-header">
            <h2>Confirm request</h2>
            <span className="qm-sub">{item.title}{item.year ? ` (${item.year})` : ''}</span>
          </div>
          {tv && d.chosen.length > 0 && (
            <p className="qm-detail-text">
              {d.chosen.map(n => item.seasons.find(s => s.number === n)?.label ?? 'Season ' + n).join(', ')}
            </p>
          )}
          {d.requestSummary && <p className="qm-sub">{d.requestSummary}</p>}
          {d.message && <p className="qm-error">{d.message}</p>}
          <div className="dc-modal-actions">
            <button type="button" className="dc-fl-action is-primary" disabled={d.busy || !allowed} onClick={d.submit}>
              {d.busy ? 'Sending…' : 'Confirm request'}
            </button>
            <button type="button" className="dc-fl-action" onClick={d.back}>Cancel</button>
          </div>
        </section>
      </div>
    )}

    {/* Cancellation Chooser & Confirmation */}
    {cancelPicker && !d.cancelling && (
      <div className="tv-modal-shade" onClick={closeLocalModal}>
        <section ref={modalRef} className="qm-panel" role="dialog" aria-modal="true" aria-label="Cancel request"
          onClick={e => e.stopPropagation()}
          onKeyDown={e => { e.stopPropagation(); if (isBackKey(e)) { e.preventDefault(); closeLocalModal() } }}>
          <div className="qm-header"><h2>Cancel request</h2></div>
          <div className="qm-list">
            {d.cancellations.map(req => (
              <button key={req.id} type="button" className="qm-list-btn"
                onClick={() => { setCancelPicker(false); d.reviewCancellation(req.id) }}>
                {req.label}
              </button>
            ))}
          </div>
          <div className="qm-footer">
            <button type="button" className="qm-cancel-btn" onClick={closeLocalModal}>Back</button>
          </div>
        </section>
      </div>
    )}

    {d.cancelling && !d.cancelled && (
      <div className="tv-modal-shade" onClick={closeLocalModal}>
        <section ref={modalRef} className="qm-panel" role="dialog" aria-modal="true" aria-label="Confirm cancellation"
          onClick={e => e.stopPropagation()}
          onKeyDown={e => { e.stopPropagation(); if (isBackKey(e)) { e.preventDefault(); closeLocalModal() } }}>
          <div className="qm-header">
            <h2>Cancel request</h2>
            <span className="qm-sub">{item.title} · {d.cancelling.label}</span>
          </div>
          <div className="dc-modal-actions">
            <button type="button" className="dc-fl-action" disabled={d.busy} onClick={d.back}>Keep request</button>
            <button type="button" className="dc-fl-action is-primary" disabled={d.busy} onClick={d.cancelRequest}>
              {d.busy ? 'Cancelling…' : 'Confirm cancellation'}
            </button>
          </div>
        </section>
      </div>
    )}

    {/* Trailers Modal */}
    {trailerPicker && (
      <div className="tv-modal-shade" onClick={closeLocalModal}>
        <section ref={modalRef} className="qm-panel" role="dialog" aria-modal="true" aria-label="Trailers"
          onClick={e => e.stopPropagation()}
          onKeyDown={e => { e.stopPropagation(); if (isBackKey(e)) { e.preventDefault(); closeLocalModal() } }}>
          <div className="qm-header"><h2>Trailers</h2></div>
          <div className="qm-list">
            {trailers.map(t => (
              <button key={t.url} type="button" className="qm-list-btn"
                onClick={() => { setTrailerPicker(false); openExternalUrl(t.url) }}>
                <span>{t.name}</span>
                <span className="qm-badge">YouTube</span>
              </button>
            ))}
          </div>
          <div className="qm-footer">
            <button type="button" className="qm-cancel-btn" onClick={closeLocalModal}>Cancel</button>
          </div>
        </section>
      </div>
    )}

    {/* More Synopsis & Genres Modal */}
    {moreOpen && (
      <div className="tv-modal-shade" onClick={closeLocalModal}>
        <section ref={modalRef} className="qm-panel is-info" role="dialog" aria-modal="true" aria-label="Title overview"
          onClick={e => e.stopPropagation()}
          onKeyDown={e => { e.stopPropagation(); if (isBackKey(e)) { e.preventDefault(); closeLocalModal() } }}>
          <div className="qm-header"><h2>{item.title}</h2></div>
          {item.overview && <p className="dc-full-overview">{item.overview}</p>}
          {item.genreItems && item.genreItems.length > 0 && (
            <div className="qm-detail-block">
              <h3>Genres</h3>
              <div className="qm-chip-wrap">
                {item.genreItems.map(g => (
                  <button key={g.id} type="button" className="qm-chip-btn"
                    onClick={() => { setMoreOpen(false); d.openDetailGenre(tv ? 'tv' : 'movies', g) }}>
                    {g.name}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="qm-footer">
            <button type="button" className="qm-cancel-btn" onClick={closeLocalModal}>Close</button>
          </div>
        </section>
      </div>
    )}
  </div>
}

export default function Discover({ d, settings, onSceneChange }: Props) {
  const memory = useRef<ShelfMemory>({ positions: new Map() }).current
  const subtabsRef = useRef<HTMLDivElement>(null)
  const pinnedAnchorRef = useRef<HTMLButtonElement | null>(null)
  const wallScrollRef = useRef<HTMLDivElement>(null)
  const filterBtnRef = useRef<HTMLButtonElement>(null)

  const [filterOpen, setFilterOpen] = useState(false)
  const [focusedPick, setFocusedPick] = useState<PickItem | undefined>(undefined)
  const [focusedIdx, setFocusedIdx] = useState(0)

  const metrics = posterMetrics(settings.posterSize)
  const cols = metrics.columns
  const browsing = !!d.shelves && !d.person && !d.detail
  const detail = d.detail
  const person = d.person

  // Build the exact 7-shelf Discover hub matching Android TV:
  // Trending, Movies, Genres in Movies, Upcoming Movies, TV Shows, Genres in TV Shows, Upcoming TV Shows
  const hubShelves = useMemo<Shelf[]>(() => {
    if (!d.shelves) return []
    const limit = settings.itemsPerRow || 25
    const shortcut = (id: string, name: string, metadata: string, type: 'Browse' | 'Genre', wide?: string): Card => ({
      id, type, title: name, name, wide, backdrop: wide, overview: '', metadata,
      genres: [], directors: [], cast: [], studios: [], favorite: false, played: false,
      playable: false, resume: 0, duration: 0, versionCount: 0
    })
    const out: Shelf[] = []
    for (const feed of d.shelves) {
      const label = d.sections.find(s => s.id === feed.id)?.label
      if (!label) continue
      const items = mergeSearch([], feed.items.slice(0, limit))
      if (feed.failed || feed.more || feed.items.length > limit) {
        items.push(shortcut('more:' + feed.id, feed.failed ? 'Retry ' + label : 'View more', label, 'Browse'))
      }
      if (items.length) out.push({ id: feed.id, label, items })
      if (feed.id !== 'movies' && feed.id !== 'tv') continue
      const gList = d.genres?.[feed.id]
      if (gList?.length) {
        out.push({
          id: 'genres:' + feed.id,
          label: feed.id === 'tv' ? 'Genres in TV Shows' : 'Genres in Movies',
          wide: true,
          items: gList.map(g => shortcut('genre:' + g.id, g.name, label, 'Genre', g.backdrop))
        })
      }
    }
    return out
  }, [d.shelves, d.sections, d.genres, settings.itemsPerRow])

  const selectedWallItem = d.items.find(i => i.key === focusedPick?.key) ?? d.items[0]

  useEffect(() => () => { onSceneChange?.({}) }, [])

  // Keep shared Library SceneBackdrop synchronized with Discover (backdrop artwork only on detail views!)
  useEffect(() => {
    if (!onSceneChange) return
    if (detail) {
      onSceneChange({ card: d.local ?? sceneCardFor(detail), backdropUri: detail.backdrop || d.local?.backdrop, detail: true })
    } else if (!browsing && selectedWallItem) {
      onSceneChange({ card: sceneCardFor(selectedWallItem), backdropUri: undefined, detail: false })
    }
  }, [detail?.key, browsing, selectedWallItem?.key])

  // Prefetch additional Seerr pages so Discover walls fill smoothly
  useEffect(() => {
    if (browsing || detail || d.busy || !d.more || d.message) return
    const row = Math.floor(focusedIdx / cols)
    const totalRows = Math.ceil(d.items.length / cols)
    if (d.items.length > 0 && (d.items.length < cols * 6 || row >= totalRows - 6)) d.loadMore()
  }, [browsing, detail, d.busy, d.more, d.message, d.items.length, focusedIdx, cols])

  // Initial focus inside Discover when entering, returning from detail, or changing sub-tab
  useLayoutEffect(() => {
    if (detail || filterOpen) return
    if (browsing && pinnedAnchorRef.current) {
      pinnedAnchorRef.current.focus({ preventScroll: true })
    } else if (!browsing && d.items.length > 0) {
      const targetIdx = d.selected ? Math.max(0, d.items.findIndex(item => item.key === d.selected)) : 0
      const btn = wallScrollRef.current?.querySelector<HTMLButtonElement>(`[data-wall-idx="${targetIdx}"]`)
        ?? wallScrollRef.current?.querySelector<HTMLButtonElement>('[data-wall-idx="0"]')
      if (btn) {
        btn.focus({ preventScroll: true })
        centerWallRow(btn, false)
      }
    }
  }, [browsing, d.section, person?.key, !!detail, hubShelves.length > 0])

  if (detail) {
    return <DiscoverDetailView d={d} item={detail} settings={settings} />
  }

  const subTabs: { id: 'discover' | 'movies' | 'tv' | 'requests'; label: string }[] = [
    { id: 'discover', label: 'Discover' },
    { id: 'movies', label: 'Movies' },
    { id: 'tv', label: 'TV Shows' },
    { id: 'requests', label: 'My Requests' }
  ]
  const activeSubTab = browsing || !['movies', 'tv', 'requests'].includes(d.section) ? 'discover' : d.section

  function openShelfCard(card: Card, rowId: string) {
    if (rowId === 'genres:movies' || rowId === 'genres:tv') {
      const kind = rowId === 'genres:movies' ? 'movies' : 'tv'
      const choice = d.genres?.[kind]?.find(entry => 'genre:' + entry.id === card.id)
      if (choice) {
        memory.row = rowId
        d.openGenre(kind, choice)
      }
      return
    }
    const source = d.shelves?.find(feed => feed.id === rowId)
    if (!source || (source.failed && d.busy)) return
    memory.row = source.id
    if (card.discovery) d.open(card.discovery)
    else d.expandShelf(source)
  }

  function centerWallRow(btn: HTMLElement, smooth = true) {
    const container = wallScrollRef.current
    if (!container) return
    const scale = getTvViewportScale() || 1
    const cRect = container.getBoundingClientRect()
    const bRect = btn.getBoundingClientRect()
    const relTop = (bRect.top - cRect.top) / scale + container.scrollTop
    const cardH = bRect.height / scale
    const viewH = container.clientHeight
    if (viewH <= 0 || cardH <= 0) return
    const target = relTop - (viewH - cardH) / 2
    const max = Math.max(0, container.scrollHeight - viewH)
    const clamped = Math.round(Math.max(0, Math.min(max, target)))
    if (Math.abs(container.scrollTop - clamped) < 1) return
    if (smooth && typeof container.scrollTo === 'function') {
      try {
        container.scrollTo({ top: clamped, behavior: 'smooth' })
        return
      } catch { /* fallback */ }
    }
    container.scrollTop = clamped
  }

  function focusWallIndex(idx: number) {
    const clamped = Math.max(0, Math.min(d.items.length - 1, idx))
    const btn = wallScrollRef.current?.querySelector<HTMLButtonElement>(`[data-wall-idx="${clamped}"]`)
    if (btn) {
      btn.focus({ preventScroll: true })
      centerWallRow(btn)
    }
  }

  const activeFilterCount = d.wall
    ? Number(d.wall.filters.sort !== 'popularity' || d.wall.filters.ascending)
      + d.wall.filters.genre.length + d.wall.filters.watchProviders.length
      + d.wall.filters.certification.length + d.wall.filters.status.length
      + Number(!!d.wall.filters.voteAverageGte)
    : 0

  return <div className="dc-surface"
    onKeyDown={e => {
      if (filterOpen) return
      if (isBackKey(e)) {
        e.preventDefault(); e.stopPropagation()
        if (e.repeat) return
        if (!person && (browsing || !d.linked)) {
          focusTopHeader()
          return
        }
        d.back()
      }
    }}>

    {/* Sub-navigation bar: underlined Discover / Movies / TV Shows / My Requests OR Person heading */}
    {person ? (
      <div className="dc-person-head">
        <button type="button" className="dt-hero-btn" onClick={d.back}>
          <TvIcon name="back" className="dt-btn-icon" /><span>Back</span>
        </button>
        <h1>{person.title}</h1>
      </div>
    ) : (
      <div ref={subtabsRef} className="dc-subtabs tv-subbar" role="tablist" aria-label="Discover sections"
        onKeyDown={e => {
          const target = e.target as HTMLElement
          if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); stepStrip(subtabsRef.current, target, -1) }
          else if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); stepStrip(subtabsRef.current, target, 1) }
          else if (e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); focusTopHeader() }
          else if (e.key === 'ArrowDown') {
            e.preventDefault(); e.stopPropagation()
            if (browsing) pinnedAnchorRef.current?.focus({ preventScroll: true })
            else if (filterBtnRef.current) filterBtnRef.current.focus({ preventScroll: true })
            else focusWallIndex(0)
          }
        }}>
        {subTabs.map(tab => {
          const selected = activeSubTab === tab.id
          return <button key={tab.id} type="button" role="tab" aria-selected={selected}
            className={'tv-underlined-tab is-compact' + (selected ? ' is-selected' : '')}
            onClick={() => {
              if (tab.id === 'discover') d.resumeBrowse()
              else d.navigate(tab.id)
            }}>
            {tab.label}
          </button>
        })}
        {d.wall?.locked && <span className="dc-locked-crumb">› {d.wall.locked.name}</span>}
      </div>
    )}

    {d.message && (
      <div className="tv-notice-bar" role="status">
        <span>{d.message}</span>
        <button type="button" className="tv-notice-btn" onClick={d.retry}>Retry</button>
      </div>
    )}

    {/* 7-Shelf Discover Home Hub via shared smooth PinnedRows */}
    {browsing ? (
      hubShelves.length > 0 ? (
        <PinnedRows
          rows={hubShelves}
          settings={settings}
          memory={memory}
          reservedTop={64}
          active={!filterOpen}
          busy={false}
          showStatusBadge
          onFocusItem={item => {
            onSceneChange?.({ card: item, backdropUri: undefined, detail: false })
          }}
          onSelectCard={(card, rowId) => openShelfCard(card, rowId)}
          onOpenDetails={(card, rowId) => openShelfCard(card, rowId)}
          onUp={() => subtabsRef.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus({ preventScroll: true })}
          anchorRef={pinnedAnchorRef}
        />
      ) : (
        <div className="tv-empty-state">
          {d.busy ? <SiarrWordmark animate className="tv-empty-logo" /> : (
            <>
              <h2>No titles to show</h2>
              <button type="button" className="dt-hero-btn" onClick={d.retry}>Retry</button>
            </>
          )}
        </div>
      )
    ) : (
      /* Edge-to-Edge Discover Browse Wall */
      <div className="wall-screen" style={{ '--poster-radius': metrics.radius + 'px' } as React.CSSProperties}>
        <div className="wall-top">
          <div className="wall-spotlight">
            {selectedWallItem ? (
              <CrossfadeSlot
                itemKey={selectedWallItem.key}
                item={selectedWallItem}
                render={shown => <>
                  <div className="wall-spot-title-slot">
                    <h1 className="wall-spot-title">{shown.title}</h1>
                  </div>
                  <DiscoverMeta item={shown} showRating={settings.showCommunityRating} />
                  <div className="wall-spot-copy">
                    <p className="wall-spot-overview">{shown.overview || ''}</p>
                  </div>
                </>}
              />
            ) : (
              <div className="wall-spot-title-slot">
                <h1 className="wall-spot-title">{person ? person.title : d.sections.find(s => s.id === d.section)?.label ?? 'Discover'}</h1>
              </div>
            )}
          </div>

          {d.wall && (
            <div className="wall-controls">
              <button ref={filterBtnRef} type="button" className={'wall-pill-btn' + (activeFilterCount > 0 ? ' is-selected' : '')}
                onKeyDown={e => {
                  if (e.key === 'ArrowUp') {
                    e.preventDefault(); e.stopPropagation()
                    subtabsRef.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus({ preventScroll: true })
                  } else if (e.key === 'ArrowDown') {
                    e.preventDefault(); e.stopPropagation()
                    focusWallIndex(0)
                  }
                }}
                onClick={() => setFilterOpen(true)}>
                <TvIcon name="filter" className="dc-filter-icon" />
                <span>{activeFilterCount > 0 ? `Filters (${activeFilterCount})` : 'Filters'}</span>
              </button>
            </div>
          )}
        </div>

        {d.items.length === 0 ? (
          <div className="tv-empty-state">
            {d.busy ? <SiarrWordmark animate className="tv-empty-logo" /> : (
              <>
                <h2>{d.section === 'requests' ? 'No requests yet' : 'No titles to show'}</h2>
                <p>{d.section === 'requests' ? 'Open any title in Discover to submit a request.' : 'Try adjusting your filters.'}</p>
              </>
            )}
          </div>
        ) : (
          <div ref={wallScrollRef} className="dc-wall-scroll"
            onKeyDown={e => {
              const target = e.target as HTMLElement
              const idxAttr = target.dataset.wallIdx
              if (idxAttr === undefined) return
              const idx = Number(idxAttr)
              if (isFastForward(e)) { e.preventDefault(); e.stopPropagation(); focusWallIndex(idx + cols * 3); return }
              if (isRewind(e)) { e.preventDefault(); e.stopPropagation(); focusWallIndex(idx - cols * 3); return }
              if (isBackKey(e) && idx >= cols) { e.preventDefault(); e.stopPropagation(); focusWallIndex(0); return }
              if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return
              e.preventDefault(); e.stopPropagation()
              const col = idx % cols
              if (e.key === 'ArrowLeft' && col > 0) focusWallIndex(idx - 1)
              else if (e.key === 'ArrowRight' && col < cols - 1 && idx + 1 < d.items.length) focusWallIndex(idx + 1)
              else if (e.key === 'ArrowUp') {
                if (idx >= cols) focusWallIndex(idx - cols)
                else if (filterBtnRef.current) filterBtnRef.current.focus({ preventScroll: true })
                else subtabsRef.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus({ preventScroll: true })
              } else if (e.key === 'ArrowDown') {
                if (idx + cols < d.items.length) focusWallIndex(idx + cols)
                else {
                  const row = Math.floor(idx / cols)
                  const lastRow = Math.floor((d.items.length - 1) / cols)
                  if (row < lastRow) focusWallIndex(d.items.length - 1)
                }
              }
            }}>
            <div className="dc-wall-grid" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
              {d.items.map((item, idx) => {
                const focusedRow = Math.floor(focusedIdx / cols)
                const itemRow = Math.floor(idx / cols)
                const deferImage = Math.abs(itemRow - focusedRow) > 3
                return <button key={item.key} type="button" className="dc-wall-card"
                  data-pick={item.key} data-wall-idx={idx}
                  aria-label={[item.title, item.year, item.status].filter(Boolean).join(', ')}
                  onFocus={e => {
                    setFocusedIdx(idx)
                    setFocusedPick(item)
                    centerWallRow(e.currentTarget)
                  }}
                  onClick={() => { if (!d.busy) d.open(item) }}>
                  <DiscoverPoster item={item} deferImage={deferImage} />
                </button>
              })}
            </div>
            {d.more && d.busy && <div className="wall-loading-more"><span className="tv-spinner" /></div>}
          </div>
        )}
      </div>
    )}

    {filterOpen && d.wall && <FilterModal wall={d.wall} close={() => setFilterOpen(false)} />}
  </div>
}
