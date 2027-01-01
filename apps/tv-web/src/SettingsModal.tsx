import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Client } from '@siarr/playback'
import type { LibraryState } from '@siarr/playback/src/useLibrary'
import type { DiscoverState } from '@siarr/playback/src/useDiscover'
import type { IptvState } from '@siarr/playback/src/useIptv'
import {
  animationLabels, animationModes, backdropStyles, bitrateLabel, bufferSizes, changeBitrate, cycleHistory, mergeSettings,
  oneClickLabels, oneClickModes, scaleLabels, segmentLabels, segmentMode,
  segmentModeLabels, segmentModes, setSegmentMode, settingsTitles, subtitleModes, videoScales,
  type PlayerSettings, type SegmentMode, type SettingsSection
} from '@siarr/playback/src/controls'
import { orderedLibraries, visibleTab } from '@siarr/playback/src/library'
import { getTvViewportScale, isBackKey, isOkKey, tvRuntime, hasAvPlay } from './tvPlatform'
import {
  buildTvDiagnosticReport, clearTvLogs, isTvDebugEnabled, sendTvDiagnosticReport,
  setTvDebugEnabled, subscribeTvLogs
} from './tvDiagnostics'
import { formatCacheBytes, type TvArtworkCache } from './artCache'
import { posterMetrics } from './PinnedRows'
import { TvIcon } from './TvIcons'
import type { TvUpdateState } from './useTvUpdater'
import SubtitleEditor from './SubtitleEditor'
import './settings.css'

export type SettingsTab = SettingsSection | 'liveTv' | 'managed' | 'seerr' | 'diagnostics' | 'about' | 'aboutMenu' | 'quickConnect'

type Props = {
  mode?: 'settings' | 'profile'
  client?: Client
  initialSection?: SettingsTab
  library: LibraryState
  iptv: IptvState
  connection: DiscoverState['connection']
  linked: boolean
  discover: () => void
  user: string
  portrait?: string
  server?: string
  approval?: Client['quickConnect']
  busy: boolean
  forceHls: boolean
  toggleHls: () => void
  artwork?: TvArtworkCache
  updater?: TvUpdateState
  switchAccount: () => void
  logout: () => void
  close: () => void
}

// Match Android TV left-to-right Row Size progression: Small -> Medium -> Large
const ROW_SIZE_STEPS: readonly PlayerSettings['posterSize'][] = ['Small', 'Medium', 'Large']

const BACKDROP_LABELS: Record<PlayerSettings['backdropStyle'], string> = {
  dynamic: 'Artwork colours',
  image: 'Backdrop',
  none: 'Plain'
}

const SEEK_LABELS: Record<PlayerSettings['seekMode'], string> = {
  minimal: 'Minimal',
  trickplay: 'Preview',
  none: 'Skip only'
}

const SUBTITLE_MODE_LABELS: Record<PlayerSettings['subtitleMode'], string> = {
  profile: 'Jellyfin profile',
  default: 'Default',
  smart: 'Smart',
  forced: 'Forced only',
  always: 'Always',
  none: 'Off'
}

function SettingDropdown<T extends string | number>({
  label, value, options, disabled = false, onChange
}: {
  label: string
  value: T
  options: { value: T; label: string }[]
  disabled?: boolean
  onChange: (value: T) => void
}) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const current = options.find(o => o.value === value) ?? options[0]

  function step(delta: number) {
    if (disabled || !options.length) return
    const idx = Math.max(0, options.findIndex(o => o.value === value))
    onChange(options[(idx + delta + options.length) % options.length].value)
  }

  return <div className="st-dropdown">
    <div className="st-row" data-st-group>
      <span className="st-row-label">{label}</span>
      <button ref={trigger} type="button" className="st-drop-trigger" disabled={disabled}
        aria-expanded={open} aria-haspopup="listbox"
        onKeyDown={event => {
          if (!open && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
            event.preventDefault()
            event.stopPropagation()
            step(event.key === 'ArrowRight' ? 1 : -1)
          }
        }}
        onClick={() => setOpen(v => !v)}>
        <span>{current?.label ?? String(value)}</span>
        <TvIcon name="chevron_down" className={'st-chevron' + (open ? ' is-open' : '')} />
      </button>
    </div>
    {open && <div className="st-drop-list" role="listbox" aria-label={label}
      onKeyDown={event => {
        if (isBackKey(event)) {
          event.preventDefault()
          event.stopPropagation()
          setOpen(false)
          trigger.current?.focus()
        }
      }}>
      {options.map(option => <div key={String(option.value)} data-st-group>
        <button type="button" role="option" aria-selected={option.value === value}
          className={'st-drop-item' + (option.value === value ? ' is-selected' : '')}
          onClick={() => {
            onChange(option.value)
            setOpen(false)
            trigger.current?.focus()
          }}>
          <span>{option.label}</span>
          {option.value === value && <TvIcon name="check" className="st-check" />}
        </button>
      </div>)}
    </div>}
  </div>
}

function ToggleRow({ label, checked, disabled = false, onToggle }: {
  label: string; checked: boolean; disabled?: boolean; onToggle: () => void
}) {
  return <div className="st-row" data-st-group>
    <button type="button" className="st-toggle-btn" role="switch" aria-checked={checked} disabled={disabled} onClick={onToggle}>
      <span>{label}</span>
      <span className={'st-switch' + (checked ? ' is-on' : '')} aria-hidden="true">
        <span className="st-switch-thumb" />
      </span>
    </button>
  </div>
}

function SettingSlider({
  label, value, display, min, max, step = 1, ticks, disabled = false, onChange
}: {
  label: string
  value: number
  display: string
  min: number
  max: number
  step?: number
  ticks?: readonly string[]
  disabled?: boolean
  onChange: (next: number) => void
}) {
  const clamped = Math.max(min, Math.min(max, value))
  const span = Math.max(1, max - min)
  const pct = ((clamped - min) / span) * 100

  function move(delta: number) {
    if (disabled) return
    const next = Math.max(min, Math.min(max, clamped + delta * step))
    if (next !== clamped) onChange(next)
  }

  function cycle() {
    if (disabled) return
    const next = clamped + step > max ? min : clamped + step
    onChange(next)
  }

  return <div className="st-slider-block" data-st-group>
    <button type="button" className="st-slider-btn" role="slider" disabled={disabled}
      aria-label={label} aria-valuemin={min} aria-valuemax={max} aria-valuenow={clamped} aria-valuetext={display}
      onKeyDown={event => {
        if (event.key === 'ArrowLeft') {
          event.preventDefault(); event.stopPropagation()
          move(-1)
        } else if (event.key === 'ArrowRight') {
          event.preventDefault(); event.stopPropagation()
          move(1)
        }
      }}
      onClick={cycle}>
      <div className="st-slider-head">
        <span>{label}</span>
        <output>{display}</output>
      </div>
      <div className="st-slider-track-wrap" aria-hidden="true">
        <div className="st-slider-track">
          <div className="st-slider-fill" style={{ width: pct + '%' }} />
        </div>
        {ticks && ticks.length > 1 && (
          <div className="st-slider-dots">
            {ticks.map((_, i) => <span key={i} className="st-slider-dot" />)}
          </div>
        )}
        <span className="st-slider-thumb" style={{ left: pct + '%' }} />
      </div>
      {ticks && ticks.length > 0 && (
        <div className="st-ticks" aria-hidden="true">
          {ticks.map((t, i) => <span key={i}>{t}</span>)}
        </div>
      )}
    </button>
  </div>
}

function DiagnosticsView({ client, forceHls, toggleHls, back }: { client?: Client; forceHls: boolean; toggleHls: () => void; back: () => void }) {
  const [debugOn, setDebugOn] = useState(isTvDebugEnabled)
  const [, setTick] = useState(0)
  const [sending, setSending] = useState(false)
  const [status, setStatus] = useState('')
  const [statusErr, setStatusErr] = useState(false)

  useEffect(() => subscribeTvLogs(() => setTick(t => t + 1)), [])

  const report = buildTvDiagnosticReport(client)
  const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1920
  const viewportH = typeof window !== 'undefined' ? window.innerHeight : 1080
  const scale = getTvViewportScale()

  async function sendLog() {
    if (!client || sending) return
    setSending(true)
    setStatus('')
    setStatusErr(false)
    try {
      const result = await sendTvDiagnosticReport(client)
      if (result.status === 'sent') {
        setStatus('Sent log to server: ' + result.fileName)
      } else {
        setStatus('Server declined log upload (enable Client Log Upload in Jellyfin).')
        setStatusErr(true)
      }
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Could not upload diagnostic log.')
      setStatusErr(true)
    } finally {
      setSending(false)
    }
  }

  return <div className="st-sub">
    <div className="st-head" data-st-group>
      <button type="button" className="st-back-btn" onClick={back}>
        <TvIcon name="back" /><span>App diagnostics</span>
      </button>
    </div>
    <div className="st-scroll-list">
      <dl className="st-dl">
        <div><dt>Platform</dt><dd>{tvRuntime === 'tizen' ? 'Samsung Tizen TV' : tvRuntime === 'webos' ? 'LG webOS TV' : 'Web TV'}</dd></div>
        <div><dt>Display</dt><dd>{viewportW}×{viewportH} ({Math.round(scale * 100)}%)</dd></div>
        <div><dt>Video Engine</dt><dd>{hasAvPlay() ? 'Samsung AVPlay (Hardware)' : 'HTML5 Video + HLS.js'}</dd></div>
      </dl>
      <ToggleRow label="Debug logging" checked={debugOn} onToggle={() => {
        const next = !debugOn
        setDebugOn(next)
        setTvDebugEnabled(next)
        client?.diagnostics.setDebug(next)
      }} />
      <ToggleRow label="Force HLS (1 Mbps diagnostic)" checked={forceHls} onToggle={toggleHls} />
      <div className="st-inline-actions" data-st-group>
        <button type="button" className="st-chip-btn" disabled={!client} aria-disabled={sending || undefined}
          onClick={() => { if (!sending) void sendLog() }}>
          {sending ? 'Sending log…' : 'Send diagnostic log to server'}
        </button>
        <button type="button" className="st-chip-btn" onClick={() => { clearTvLogs(); setStatus('Local log cleared.'); setStatusErr(false) }}>
          Clear log
        </button>
      </div>
      {status && <p className={statusErr ? 'st-error' : 'st-muted'} role="status">{status}</p>}
      <div className="st-group-title">Recent log</div>
      <pre className="st-log-box">{report}</pre>
    </div>
  </div>
}

function StepperRow({ label, display, disabled = false, canDec = true, canInc = true, onStep }: {
  label: string; display: string; disabled?: boolean; canDec?: boolean; canInc?: boolean; onStep: (delta: number) => void
}) {
  return <div className="st-row st-stepper-row" data-st-group role="group" aria-label={label}>
    <span className="st-row-label">{label}</span>
    <div className="st-stepper">
      <button type="button" aria-label={'Decrease ' + label} disabled={disabled || !canDec} onClick={() => onStep(-1)}>−</button>
      <output aria-live="polite">{display}</output>
      <button type="button" aria-label={'Increase ' + label} disabled={disabled || !canInc} onClick={() => onStep(1)}>+</button>
    </div>
  </div>
}

function LanguagePicker({ label, value, profileDefault, languages, disabled, onChange }: {
  label: string; value: string; profileDefault?: string; languages: { code: string; name: string }[]; disabled: boolean; onChange: (code: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const trigger = useRef<HTMLButtonElement>(null)
  const profileLabel = profileDefault ? 'Jellyfin profile · ' + (languages.find(l => l.code === profileDefault)?.name ?? profileDefault.toUpperCase()) : 'Jellyfin profile'
  const display = value === 'profile' ? profileLabel : value === 'any' ? 'Any' : languages.find(l => l.code === value)?.name ?? value.toUpperCase()
  const filtered = languages.filter(l => !filter.trim() || l.name.toLowerCase().includes(filter.trim().toLowerCase()) || l.code.toLowerCase().includes(filter.trim().toLowerCase()))

  return <div className="st-dropdown">
    <div className="st-row" data-st-group>
      <span className="st-row-label">{label}</span>
      <button ref={trigger} type="button" className="st-drop-trigger" disabled={disabled} aria-expanded={open}
        onClick={() => { setFilter(''); setOpen(v => !v) }}>
        <span>{display}</span>
        <TvIcon name="chevron_down" className={'st-chevron' + (open ? ' is-open' : '')} />
      </button>
    </div>
    {open && <div className="st-drop-list st-lang-list"
      onKeyDown={event => {
        if (isBackKey(event, !(event.target instanceof HTMLInputElement))) {
          event.preventDefault(); event.stopPropagation()
          setOpen(false); trigger.current?.focus()
        }
      }}>
      <div data-st-group>
        <input className="st-search-input" type="text" placeholder="Filter language…" value={filter}
          onChange={e => setFilter(e.currentTarget.value)} />
      </div>
      {[{ code: 'profile', name: profileLabel }, { code: 'any', name: 'Any' }, ...filtered].map(entry =>
        <div key={entry.code} data-st-group>
          <button type="button" className={'st-drop-item' + (entry.code === value ? ' is-selected' : '')}
            onClick={() => { onChange(entry.code); setOpen(false); trigger.current?.focus() }}>
            <span>{entry.name}</span>
            {entry.code === value && <TvIcon name="check" className="st-check" />}
          </button>
        </div>
      )}
    </div>}
  </div>
}

// TV-friendly text input: keeps <input readOnly> during D-pad navigation so Samsung Tizen
// never auto-opens the on-screen keyboard on focus. Pressing OK unlocks editing; pressing Back
// or Done closes the keyboard without exiting the settings page.
function TvTextField({
  label, type = 'text', value, placeholder, required = false, disabled = false, onChange, onImeClose
}: {
  label: string
  type?: string
  value: string
  placeholder?: string
  required?: boolean
  disabled?: boolean
  onChange: (next: string) => void
  onImeClose: () => void
}) {
  const requireOkToEdit = tvRuntime !== 'browser'
  const [editing, setEditing] = useState(!requireOkToEdit)
  const inputRef = useRef<HTMLInputElement>(null)

  function startEdit() {
    const el = inputRef.current
    if (!el || disabled || editing) return
    el.readOnly = false
    setEditing(true)
    el.focus()
    try { el.setSelectionRange(el.value.length, el.value.length) } catch { /* unsupported on some input types */ }
  }

  function stopEdit(refocus = true) {
    const el = inputRef.current
    if (el && requireOkToEdit) el.readOnly = true
    if (requireOkToEdit) setEditing(false)
    onImeClose()
    if (el && refocus) {
      el.blur()
      window.requestAnimationFrame(() => el.focus({ preventScroll: true }))
    }
  }

  return <div data-st-group>
    <label className={'st-field' + (editing && requireOkToEdit ? ' is-editing' : '')}>
      <span className="st-field-head">
        <span>{label}</span>
        {requireOkToEdit && (
          <span className="st-field-hint">{editing ? 'Back / Done to finish' : 'OK to edit'}</span>
        )}
      </span>
      <input ref={inputRef} type={type} required={required} disabled={disabled}
        readOnly={requireOkToEdit && !editing}
        data-tv-editing={editing ? 'true' : undefined}
        value={value} placeholder={placeholder}
        onChange={e => onChange(e.currentTarget.value)}
        onClick={() => { if (requireOkToEdit && !editing) startEdit() }}
        onBlur={() => {
          if (requireOkToEdit && editing) {
            if (inputRef.current) inputRef.current.readOnly = true
            setEditing(false)
            onImeClose()
          }
        }}
        onKeyDown={e => {
          if (requireOkToEdit && !editing) {
            if (isOkKey(e)) {
              e.preventDefault()
              e.stopPropagation()
              if (!e.repeat) startEdit()
            }
            return
          }
          // Editing active: Back / Escape / Tizen IME Done (65376) / Cancel (65385) / Enter closes keyboard ONLY
          if (isBackKey(e, false) || e.keyCode === 65376 || e.keyCode === 65385 || e.key === 'Enter') {
            e.preventDefault()
            e.stopPropagation()
            if (!e.repeat) stopEdit(true)
          }
        }} />
    </label>
  </div>
}

function LiveTvSettingsView({ tv, back, onImeClose, subBackRef }: {
  tv: IptvState
  back: () => void
  onImeClose: () => void
  subBackRef: React.MutableRefObject<(() => boolean) | null>
}) {
  const defaultFormat: 'AUTO' | 'HLS' | 'TS' | 'FMP4' = hasAvPlay() ? 'TS' : 'AUTO'
  const subRootRef = useRef<HTMLDivElement>(null)
  const [sub, setSub] = useState<'main' | 'account' | 'categories' | 'groups'>('main')
  const [confirmDisconnect, setConfirmDisconnect] = useState(false)
  const draft = tv.providerDraft()
  const [serverUrl, setServerUrl] = useState(draft?.serverUrl ?? '')
  const [username, setUsername] = useState(draft?.username ?? '')
  const [password, setPassword] = useState(draft?.password ?? '')
  const [streamFormat, setStreamFormat] = useState<'AUTO' | 'HLS' | 'TS' | 'FMP4'>(draft?.streamFormat ?? defaultFormat)
  const [customEpgUrl, setCustomEpgUrl] = useState(draft?.customEpgUrl ?? '')
  const [remember, setRemember] = useState(tv.savedLogin || tv.canRemember)
  const [saving, setSaving] = useState(false)
  const [accountError, setAccountError] = useState('')

  useEffect(() => { tv.loadForSettings() }, [])

  useEffect(() => {
    subBackRef.current = sub !== 'main' ? () => { setSub('main'); return true } : null
    return () => { subBackRef.current = null }
  }, [sub, subBackRef])

  useLayoutEffect(() => {
    const target = subRootRef.current?.querySelector<HTMLElement>(
      sub === 'account' ? 'input:enabled, button:enabled' : 'button:enabled, input:enabled'
    )
    target?.focus({ preventScroll: true })
  }, [sub])

  function openAccountEditor() {
    const cur = tv.providerDraft()
    setServerUrl(cur?.serverUrl ?? '')
    setUsername(cur?.username ?? '')
    setPassword(cur?.password ?? '')
    setStreamFormat(cur?.streamFormat ?? defaultFormat)
    setCustomEpgUrl(cur?.customEpgUrl ?? '')
    setRemember(tv.savedLogin || tv.canRemember)
    setAccountError('')
    setConfirmDisconnect(false)
    setSub('account')
  }

  async function saveAccount(event: React.FormEvent) {
    event.preventDefault()
    if (saving || !serverUrl.trim() || !username.trim() || !password) return
    setSaving(true)
    setAccountError('')
    const input = {
      serverUrl: serverUrl.trim(),
      username: username.trim(),
      password,
      streamFormat,
      customEpgUrl: customEpgUrl.trim() || undefined
    }
    try {
      if (tv.connected && !tv.managed && tv.providerDraft()) {
        await tv.saveProvider(input, remember)
      } else {
        tv.login(input, remember)
      }
      setSub('main')
    } catch {
      setAccountError('Could not save provider account.')
    } finally {
      setSaving(false)
    }
  }

  const offsetOptions: { value: number; label: string }[] = []
  for (let m = -tv.guideOffsetLimit; m <= tv.guideOffsetLimit; m += 30) {
    if (m === 0) {
      offsetOptions.push({ value: 0, label: '0m' })
    } else {
      const sign = m > 0 ? '+' : '−'
      const abs = Math.abs(m)
      const h = Math.floor(abs / 60)
      const rem = abs % 60
      offsetOptions.push({ value: m, label: sign + (h ? h + 'h' + (rem ? ' ' + rem + 'm' : '') : rem + 'm') })
    }
  }

  const syncOptions = [
    { value: 0, label: 'Manual' },
    { value: 6, label: 'Every 6 hours' },
    { value: 12, label: 'Every 12 hours' },
    { value: 24, label: 'Every 24 hours' }
  ]

  const formatOptions: { value: 'AUTO' | 'HLS' | 'TS' | 'FMP4'; label: string }[] = hasAvPlay()
    ? [
        { value: 'AUTO', label: 'Auto' },
        { value: 'HLS', label: 'HLS (.m3u8)' },
        { value: 'TS', label: 'MPEG-TS (.ts)' },
        { value: 'FMP4', label: 'fMP4 (.fmp4)' }
      ]
    : [
        { value: 'AUTO', label: 'Auto (HLS)' },
        { value: 'HLS', label: 'HLS (.m3u8)' },
        { value: 'FMP4', label: 'fMP4 (.fmp4)' }
      ]
  const managedFormatOptions: { value: 'MANAGER' | 'AUTO' | 'HLS' | 'TS' | 'FMP4'; label: string }[] = [
    { value: 'MANAGER', label: 'Manager' },
    ...formatOptions
  ]

  const playlistAge = tv.playlistTime
    ? (() => {
        const mins = Math.max(0, Math.round((Date.now() - tv.playlistTime) / 60000))
        return mins < 1 ? 'Just now' : mins < 60 ? mins + 'm ago' : Math.round(mins / 60) + 'h ago'
      })()
    : 'Not synced'

  if (sub === 'account') {
    return <div ref={subRootRef} className="st-sub">
      <div className="st-head" data-st-group>
        <button type="button" className="st-back-btn" onClick={() => setSub('main')}><TvIcon name="back" /><span>XC Account</span></button>
      </div>
      {tv.managed ? <div className="st-info-card">
        <p className="st-info-title">Managed by Siarr Manager</p>
        {tv.accountInfo?.status && <p className="st-info-line">Status: {tv.accountInfo.status}</p>}
        {tv.accountInfo?.expiresAt && <p className="st-info-line">Expires: {new Date(tv.accountInfo.expiresAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}</p>}
        {tv.accountInfo?.activeConnections && <p className="st-info-line">Connections: {tv.accountInfo.activeConnections}{tv.accountInfo.maxConnections ? ' / ' + tv.accountInfo.maxConnections : ''}</p>}
      </div> : <form className="st-form" onSubmit={saveAccount}>
        <TvTextField label="Server URL" type="url" required value={serverUrl} placeholder="https://provider.example"
          disabled={saving} onChange={setServerUrl} onImeClose={onImeClose} />
        <TvTextField label="Username" required value={username}
          disabled={saving} onChange={setUsername} onImeClose={onImeClose} />
        <TvTextField label="Password" type="password" required value={password}
          disabled={saving} onChange={setPassword} onImeClose={onImeClose} />
        <SettingDropdown label="Stream format" value={streamFormat} options={formatOptions} disabled={saving} onChange={setStreamFormat} />
        <TvTextField label="Custom EPG URL (optional)" type="url" value={customEpgUrl}
          disabled={saving} onChange={setCustomEpgUrl} onImeClose={onImeClose} />
        {tv.canRemember && <ToggleRow label="Remember on this device" checked={remember} disabled={saving} onToggle={() => setRemember(r => !r)} />}
        {accountError && <p className="st-error" role="alert">{accountError}</p>}
        <div className="st-footer" data-st-group>
          <button type="submit" className="st-btn-primary" disabled={saving || tv.busy}>{saving ? 'Connecting…' : 'Save & connect'}</button>
          <button type="button" className="st-btn-secondary" onClick={() => setSub('main')}>Cancel</button>
        </div>
        {tv.connected && !tv.managed && <div className="st-danger-zone" data-st-group>
          {confirmDisconnect ? <>
            <button type="button" className="st-btn-danger" onClick={() => { tv.disconnect(); setConfirmDisconnect(false); setSub('main') }}>Confirm disconnect</button>
            <button type="button" className="st-btn-secondary" onClick={() => setConfirmDisconnect(false)}>Keep</button>
          </> : <button type="button" className="st-btn-secondary" onClick={() => setConfirmDisconnect(true)}>Disconnect account</button>}
        </div>}
      </form>}
    </div>
  }

  if (sub === 'categories') {
    return <div ref={subRootRef} className="st-sub">
      <div className="st-head" data-st-group>
        <button type="button" className="st-back-btn" onClick={() => setSub('main')}><TvIcon name="back" /><span>Manage Categories</span></button>
      </div>
      <div className="st-inline-actions" data-st-group>
        <button type="button" className="st-chip-btn" onClick={() => tv.showCategories(true)}>Show all</button>
        <button type="button" className="st-chip-btn" onClick={() => tv.showCategories(false)}>Hide all</button>
        <button type="button" className="st-chip-btn" onClick={tv.resetGuide}>Reset</button>
      </div>
      <div className="st-scroll-list">
        {!tv.categories.length && <p className="st-muted">No categories loaded yet.</p>}
        {tv.categories.map((cat, idx) => {
          const shown = !tv.hidden.has(cat.id)
          return <div key={cat.id} className="st-order-row" data-st-group>
            <button type="button" className={'st-order-toggle' + (shown ? ' is-on' : '')} onClick={() => tv.toggleCategory(cat.id)}>
              <TvIcon name={shown ? 'eye' : 'eye_off'} className="st-mini-ic" />
              <span>{cat.label}</span>
            </button>
            <button type="button" className="st-icon-mini" aria-label={'Move ' + cat.label + ' up'} disabled={idx === 0} onClick={() => tv.moveCategory(idx, -1)}>↑</button>
            <button type="button" className="st-icon-mini" aria-label={'Move ' + cat.label + ' down'} disabled={idx + 1 === tv.categories.length} onClick={() => tv.moveCategory(idx, 1)}>↓</button>
          </div>
        })}
      </div>
    </div>
  }

  if (sub === 'groups') {
    return <div ref={subRootRef} className="st-sub">
      <div className="st-head" data-st-group>
        <button type="button" className="st-back-btn" onClick={() => setSub('main')}><TvIcon name="back" /><span>Reorder Groups</span></button>
      </div>
      <div className="st-inline-actions" data-st-group>
        <button type="button" className="st-chip-btn" onClick={tv.resetGroups}>Reset group order</button>
      </div>
      <div className="st-scroll-list">
        {!tv.channelGroups.length && <p className="st-muted">No channel groups configured.</p>}
        {tv.channelGroups.map((group, idx) => <div key={group.id} className="st-order-row" data-st-group>
          <span className="st-order-name">{group.label}</span>
          <button type="button" className="st-icon-mini" aria-label={'Move ' + group.label + ' up'} disabled={idx === 0} onClick={() => tv.moveGroup(idx, -1)}>↑</button>
          <button type="button" className="st-icon-mini" aria-label={'Move ' + group.label + ' down'} disabled={idx + 1 === tv.channelGroups.length} onClick={() => tv.moveGroup(idx, 1)}>↓</button>
        </div>)}
      </div>
    </div>
  }

  return <div ref={subRootRef} className="st-sub">
    <div className="st-head" data-st-group>
      <button type="button" className="st-back-btn" onClick={back}><TvIcon name="back" /><span>Live TV</span></button>
    </div>

    <div className="st-group-title">XC Account</div>
    <div className="st-row" data-st-group>
      <button type="button" className="st-nav-btn" onClick={openAccountEditor}>
        <span>{tv.managed ? 'Managed by Siarr Manager' : tv.connected ? 'Edit XC Account' : 'Set up XC Account'}</span>
        <TvIcon name="chevron_right" className="st-mini-ic" />
      </button>
    </div>

    {(tv.connected || tv.configured) && <>
      <div className="st-group-title">Categories</div>
      <div className="st-row" data-st-group>
        <button type="button" className="st-nav-btn" onClick={() => setSub('categories')}>
          <span>Manage Categories{tv.categories.length ? ` (${tv.categories.length - tv.hidden.size}/${tv.categories.length})` : ''}</span>
          <TvIcon name="chevron_right" className="st-mini-ic" />
        </button>
      </div>
      {tv.channelGroups.length > 1 && <div className="st-row" data-st-group>
        <button type="button" className="st-nav-btn" onClick={() => setSub('groups')}>
          <span>Reorder Channel Group Pills</span>
          <TvIcon name="chevron_right" className="st-mini-ic" />
        </button>
      </div>}

      <div className="st-group-title">Playlist &amp; EPG</div>
      <div className="st-row" data-st-group>
        <button type="button" className="st-nav-btn" aria-disabled={tv.busy || undefined}
          onClick={() => { if (!tv.busy) tv.refresh() }}>
          <span>{tv.busy || tv.loadingGuide ? 'Syncing…' : 'Sync Playlist & EPG'}</span>
          <span className="st-val-muted">{playlistAge}</span>
        </button>
      </div>
      <p className="st-meta-line">{tv.channelCount} channels · {tv.programmeCount} listings</p>

      <SettingDropdown label="Auto-Sync Interval" value={tv.refreshHours} options={syncOptions} disabled={tv.busy}
        onChange={val => tv.setRefreshHours(val)} />
      {tv.managed ? (
        <SettingDropdown label="Stream Format" value={tv.managedFormat ?? 'MANAGER'} options={managedFormatOptions} disabled={tv.busy}
          onChange={val => tv.setManagedFormat(val === 'MANAGER' ? undefined : val)} />
      ) : tv.manualFormat ? (
        <SettingDropdown label="Stream Format" value={tv.manualFormat} options={formatOptions} disabled={tv.busy}
          onChange={val => tv.setManualFormat(val)} />
      ) : null}
      <SettingDropdown label="EPG Time Offset" value={tv.offset} options={offsetOptions} disabled={tv.busy}
        onChange={val => tv.setOffset(val)} />

      <ToggleRow label="Show Channel Names" checked={tv.showNames} onToggle={tv.toggleNames} />
      <ToggleRow label="Show Channel Logos" checked={tv.showLogos} onToggle={tv.toggleLogos} />
      <ToggleRow label="Show Category Colours" checked={tv.showColours} onToggle={tv.toggleColours} />
    </>}
    {tv.storageNotice && <p className="st-error" role="status">{tv.storageNotice}</p>}
  </div>
}

const QUICK_CONNECT_MESSAGES: Record<string, string> = {
  checking: 'Checking Quick Connect…',
  ready: 'Enter the 6-digit code shown on the other device.',
  sending: 'Approving sign-in…',
  approved: 'Sign-in approved.',
  invalid: 'Code not accepted. Check the digits and try again.',
  disabled: 'Quick Connect is disabled on this Jellyfin server.',
  unavailable: 'Could not check Quick Connect. Check your connection and try again.',
  denied: 'Jellyfin denied approval. Check your account and Quick Connect settings.'
}

function QuickConnectView({ approval, user, server, back }: {
  approval: NonNullable<Client['quickConnect']>; user: string; server?: string; back: () => void
}) {
  const [stage, setStage] = useState<string>('checking')
  const [code, setCode] = useState('')
  const [attempt, setAttempt] = useState(0)
  const controllerRef = useRef<AbortController | null>(null)
  const submitting = useRef(false)

  useEffect(() => {
    const controller = new AbortController()
    controllerRef.current = controller
    submitting.current = false
    setStage('checking')
    setCode('')
    void approval.check(controller.signal).then(res => {
      if (!controller.signal.aborted) setStage(res)
    }).catch(() => {
      if (!controller.signal.aborted) setStage('unavailable')
    })
    return () => controller.abort()
  }, [approval, attempt])

  async function submit() {
    const signal = controllerRef.current?.signal
    if (!signal || signal.aborted || submitting.current || code.length !== 6) return
    submitting.current = true
    setStage('sending')
    const submitted = code
    setCode('')
    try {
      const res = await approval.approve(submitted, signal)
      if (!signal.aborted) setStage(res)
    } catch {
      if (!signal.aborted) setStage('unavailable')
    } finally {
      submitting.current = false
    }
  }

  const entering = stage === 'ready'
  const pending = stage === 'checking' || stage === 'sending'

  return <div className="st-sub">
    <div className="st-head" data-st-group>
      <button type="button" className="st-back-btn" onClick={back}>
        <TvIcon name="back" /><span>Quick Connect</span>
      </button>
    </div>
    <div className="st-scroll-list">
      <p className="st-meta-line">{user}{server ? ' · ' + server : ''}</p>
      <p className="st-muted" role="status">{QUICK_CONNECT_MESSAGES[stage] ?? QUICK_CONNECT_MESSAGES.unavailable}</p>
      {entering && <>
        <div className="st-digits" aria-label={code.length + ' of 6 digits entered'}>
          {Array.from({ length: 6 }, (_, i) => (
            <span key={i} className={'st-digit' + (i === code.length ? ' is-next' : '')}>{code[i] || '·'}</span>
          ))}
        </div>
        {[['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9'], ['Clear', '0', 'Del']].map(row => (
          <div key={row[0]} className="st-keypad-row" data-st-group>
            {row.map(key => (
              <button key={key} type="button"
                onClick={() => setCode(cur => key === 'Clear' ? '' : key === 'Del' ? cur.slice(0, -1) : (cur + key).slice(0, 6))}>
                {key}
              </button>
            ))}
          </div>
        ))}
        <div className="st-footer" data-st-group>
          <button type="button" className="st-btn-primary" disabled={code.length !== 6} onClick={() => void submit()}>
            Approve sign-in
          </button>
          <button type="button" className="st-btn-secondary" onClick={back}>Cancel</button>
        </div>
      </>}
      {!entering && !pending && stage !== 'approved' && (
        <div className="st-inline-actions" data-st-group>
          <button type="button" className="st-chip-btn" onClick={() => setAttempt(n => n + 1)}>
            {stage === 'invalid' ? 'Enter another code' : 'Try again'}
          </button>
        </div>
      )}
      {stage === 'approved' && (
        <div className="st-inline-actions" data-st-group>
          <button type="button" className="st-chip-btn" onClick={back}>Done</button>
        </div>
      )}
    </div>
  </div>
}

export default function SettingsModal({
  mode = 'settings', client, initialSection, library: l, iptv, connection, linked, discover, user, portrait, server, approval, busy, forceHls, toggleHls, artwork, updater, switchAccount, logout, close
}: Props) {
  const [section, setSection] = useState<SettingsTab | null>(initialSection ?? null)
  const [parentSection, setParentSection] = useState<SettingsTab | null>(null)
  const parentDraftRef = useRef<PlayerSettings | null>(null)
  const [draft, setDraft] = useState<PlayerSettings>(() => ({ ...l.playerSettings }))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [showOpen, setShowOpen] = useState(false)
  const [libsOpen, setLibsOpen] = useState(false)
  const [cacheOpen, setCacheOpen] = useState(false)
  const [confirmClearCache, setConfirmClearCache] = useState(false)
  const [languages, setLanguages] = useState<{ code: string; name: string }[]>([])
  const [avatarFailed, setAvatarFailed] = useState(false)
  useEffect(() => { setAvatarFailed(false) }, [portrait])
  const panel = useRef<HTMLElement>(null)
  const returnFocus = useRef<string>('appearance')
  const imeClosedAt = useRef(0)
  const liveTvSubBackRef = useRef<(() => boolean) | null>(null)
  const markImeClosed = () => { imeClosedAt.current = Date.now() }

  useEffect(() => {
    if (parentDraftRef.current && section === 'languages') {
      setDraft(parentDraftRef.current)
      parentDraftRef.current = null
    } else {
      setDraft({ ...l.playerSettings })
    }
    setError('')
    setConfirmClearCache(false)
    if (section === 'appearance' || section === 'cache') void artwork?.refresh()
  }, [section, l.playerSettings])

  useEffect(() => {
    if (section !== 'languages' || !l.trackLanguages) return
    const controller = new AbortController()
    void l.trackLanguages.load(controller.signal).then(list => {
      if (!controller.signal.aborted) setLanguages(list.map(x => ({ code: x.code, name: x.label })))
    }).catch(() => {})
    return () => controller.abort()
  }, [section, l.trackLanguages])

  useLayoutEffect(() => {
    const node = panel.current
    if (!node) return
    if (section === null || section === 'aboutMenu') {
      const target = node.querySelector<HTMLElement>('[data-st-section="' + returnFocus.current + '"]')
        ?? node.querySelector<HTMLElement>('button:enabled')
      target?.focus()
    } else {
      const target = node.querySelector<HTMLElement>('button:enabled, input:enabled')
      target?.focus()
    }
  }, [section])

  const editable = section === 'appearance' || section === 'languages' || section === 'cache' ||
    section === 'player' || section === 'subtitles' || section === 'binge' || section === 'oneClick' || section === 'nextUp'

  async function saveSection() {
    if (!editable || saving || !section) return
    setSaving(true)
    setError('')
    const merged = mergeSettings(section, l.playerSettings, draft)
    let ok = false
    try { ok = await l.savePlayerSettings(merged) } catch { ok = false }
    setSaving(false)
    if (ok) {
      if (parentSection) {
        if (parentDraftRef.current) {
          parentDraftRef.current = mergeSettings(section, parentDraftRef.current, merged)
        }
        const backTo = parentSection
        setParentSection(null)
        setSection(backTo)
      } else {
        setSection(null)
      }
    }
    else setError('Could not save settings. Try again.')
  }

  function resetSection() {
    if (!editable || saving || !section) return
    setDraft(cur => mergeSettings(section, cur, l.playerDefaults))
    setError('')
  }

  function handleBack() {
    if (section === 'liveTv' && liveTvSubBackRef.current?.()) {
      return
    }
    if (parentSection) {
      const backTo = parentSection
      setParentSection(null)
      if (section) returnFocus.current = section
      setSection(backTo)
      return
    }
    if (section !== null && !initialSection) {
      setSection(null)
    } else {
      close()
    }
  }

  const handleBackRef = useRef(handleBack)
  handleBackRef.current = handleBack

  // TV focus rescue: if a focused button inside Settings temporarily disables or unmounts
  // (dropping focus onto document.body), recover focus immediately on the next remote key
  // so the modal can never become unresponsive.
  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent) => {
      const node = panel.current
      if (!node || node.contains(document.activeElement)) return
      if (isBackKey(event)) {
        event.preventDefault()
        event.stopPropagation()
        if (Date.now() - imeClosedAt.current < 400) return
        if (!event.repeat) handleBackRef.current()
        return
      }
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', 'Tab'].includes(event.key)) {
        event.preventDefault()
        event.stopPropagation()
        const target = node.querySelector<HTMLElement>('button:enabled, input:enabled')
        target?.focus()
        target?.scrollIntoView({ block: 'nearest' })
      }
    }
    window.addEventListener('keydown', onWindowKeyDown, true)
    return () => window.removeEventListener('keydown', onWindowKeyDown, true)
  }, [])

  function onKeyDown(event: React.KeyboardEvent) {
    event.stopPropagation()
    const target = event.target as HTMLElement
    const inputEl = target.tagName === 'INPUT' ? (target as HTMLInputElement) : null
    const inEditableInput = !!inputEl && inputEl.type !== 'range' && !inputEl.readOnly
    if (isBackKey(event, !inEditableInput)) {
      event.preventDefault()
      if (Date.now() - imeClosedAt.current < 400) return
      if (inEditableInput && inputEl) {
        markImeClosed()
        inputEl.blur()
        return
      }
      if (!event.repeat) handleBack()
      return
    }
    const isRange = (inputEl && inputEl.type === 'range')
      || target.getAttribute('role') === 'slider'
    const horiz = event.key === 'ArrowLeft' || event.key === 'ArrowRight'
    const vert = event.key === 'ArrowUp' || event.key === 'ArrowDown'
    if ((horiz && (isRange || inEditableInput)) || (vert && inEditableInput) || (!horiz && !vert && event.key !== 'Tab')) return

    const node = panel.current!
    const groups = Array.from(node.querySelectorAll('[data-st-group]')).map(g =>
      Array.from(g.querySelectorAll<HTMLElement>('button:enabled, input:enabled'))
    ).filter(g => g.length > 0)
    const all = groups.flat()
    if (!all.length) return

    if (event.key === 'Tab') {
      event.preventDefault()
      const idx = all.indexOf(target)
      const next = all[(idx + (event.shiftKey ? -1 : 1) + all.length) % all.length]
      next?.focus()
      next?.scrollIntoView({ block: 'nearest' })
      return
    }

    const gIdx = groups.findIndex(g => g.includes(target))
    if (gIdx < 0) return
    event.preventDefault()
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1
    let next: HTMLElement | undefined
    if (horiz) {
      const pos = groups[gIdx].indexOf(target)
      next = groups[gIdx][pos + step]
    } else {
      const nextGroup = groups[gIdx + step]
      next = nextGroup?.[0]
    }
    if (next) {
      next.focus()
      next.scrollIntoView({ block: 'nearest' })
    }
  }

  const orderedLibs = orderedLibraries(l.serverLibraries, draft.libraryOrder)
  function moveLibrary(index: number, delta: number) {
    const ids = orderedLibs.map(lib => lib.id)
    const to = index + delta
    if (!ids[index] || !ids[to]) return
    ids.splice(to, 0, ...ids.splice(index, 1))
    setDraft(cur => ({ ...cur, libraryOrder: ids }))
  }

  const rowSizeIdx = Math.max(0, ROW_SIZE_STEPS.indexOf(draft.posterSize))
  const rowMetrics = posterMetrics(draft.posterSize)
  const cacheStats = artwork?.stats
  const cacheLimitBytes = draft.imageCacheMB * 1024 * 1024
  const cacheUnchanged = draft.imageCacheMB === l.playerSettings.imageCacheMB

  return <div className="st-backdrop" onClick={close}>
    <aside ref={panel} className="st-drawer" role="dialog" aria-modal="true" aria-label={mode === 'profile' ? 'Profile' : 'Settings'}
      onClick={e => e.stopPropagation()} onKeyDown={onKeyDown}>
      {section === 'quickConnect' ? (
        approval ? <QuickConnectView approval={approval} user={user} server={server} back={handleBack} /> : null
      ) : section === null && mode === 'profile' ? <div className="st-root">
        <div className="st-profile-head">
          <div className="st-profile-avatar">
            {portrait && !avatarFailed ? (
              <img src={portrait} alt="" decoding="async" onError={() => setAvatarFailed(true)} />
            ) : (
              <TvIcon name="user" />
            )}
          </div>
          <div className="st-profile-meta">
            <h2>{user}</h2>
            {server && <p>{server}</p>}
          </div>
        </div>
        <div className="st-scroll-list">
          {approval && <div className="st-row" data-st-group>
            <button type="button" className="st-nav-btn" data-st-section="quickConnect"
              onClick={() => { returnFocus.current = 'quickConnect'; setParentSection(null); setSection('quickConnect') }}>
              <span>Quick Connect</span><TvIcon name="chevron_right" className="st-mini-ic" />
            </button>
          </div>}
          <div className="st-row" data-st-group>
            <button type="button" className="st-nav-btn" onClick={() => { close(); switchAccount() }}>
              <span>Switch account</span><TvIcon name="user" className="st-mini-ic" />
            </button>
          </div>
          <div className="st-row" data-st-group>
            <button type="button" className="st-nav-btn" onClick={() => { close(); logout() }}>
              <span>Sign out</span>
            </button>
          </div>
          <div className="st-row" data-st-group>
            <button type="button" className="st-nav-btn" onClick={close}><span>Close</span></button>
          </div>
        </div>
      </div> : section === null ? <div className="st-root">
        <div className="st-root-header">
          <TvIcon name="settings" className="st-title-ic" />
          <h2>Settings</h2>
        </div>
        <div className="st-scroll-list">
          <div className="st-row" data-st-group>
            <button type="button" className="st-nav-btn" data-st-section="refresh" onClick={() => { l.refresh(); close() }}>
              <span>Refresh library</span><TvIcon name="refresh" className="st-mini-ic" />
            </button>
          </div>
          {([
            ['appearance', 'Interface'],
            ['languages', settingsTitles.languages],
            ['player', 'Player settings'],
            ['binge', 'Binge controls'],
            ['liveTv', iptv.configured ? 'Live TV' : 'Set up Live TV'],
            ['aboutMenu', updater?.hasUnskippedUpdate ? 'About · Update available' : 'About']
          ] as [SettingsTab, string][]).map(([id, title]) => <div key={id} className="st-row" data-st-group>
            <button type="button" className="st-nav-btn" data-st-section={id}
              onClick={() => { returnFocus.current = id; setParentSection(null); setSection(id) }}>
              <span>{title}</span><TvIcon name="chevron_right" className="st-mini-ic" />
            </button>
          </div>)}
          <div className="st-divider" />
          <div className="st-row" data-st-group>
            <button type="button" className="st-nav-btn" onClick={close}><span>Close</span></button>
          </div>
        </div>
      </div> : section === 'aboutMenu' ? <div className="st-sub">
        <div className="st-head" data-st-group>
          <button type="button" className="st-back-btn" onClick={handleBack}><TvIcon name="back" /><span>About</span></button>
        </div>
        <div className="st-scroll-list">
          {([
            ['about', updater?.hasUnskippedUpdate ? 'About Siarr · Update available' : 'About Siarr'],
            ['seerr', 'Seerr connection'],
            ['diagnostics', 'App diagnostics']
          ] as [SettingsTab, string][]).map(([id, title]) => <div key={id} className="st-row" data-st-group>
            <button type="button" className="st-nav-btn" data-st-section={id}
              onClick={() => { returnFocus.current = id; setParentSection('aboutMenu'); setSection(id) }}>
              <span>{title}</span><TvIcon name="chevron_right" className="st-mini-ic" />
            </button>
          </div>)}
        </div>
      </div> : section === 'liveTv' ? <LiveTvSettingsView tv={iptv} back={handleBack} onImeClose={markImeClosed} subBackRef={liveTvSubBackRef} />
      : section === 'managed' ? <div className="st-sub">
        <div className="st-head" data-st-group>
          <button type="button" className="st-back-btn" onClick={handleBack}><TvIcon name="back" /><span>Managed layout</span></button>
        </div>
        <div className="st-inline-actions" data-st-group>
          <button type="button" className="st-chip-btn" aria-disabled={l.layoutStatus.refreshing || undefined} onClick={() => { if (!l.layoutStatus.refreshing) l.refresh() }}>
            {l.layoutStatus.refreshing ? 'Refreshing…' : 'Refresh layout'}
          </button>
        </div>
        <dl className="st-dl">{l.layoutStatus.fields.map((f, i) => <div key={i}><dt>{f.label}</dt><dd>{f.value}</dd></div>)}</dl>
        {l.layoutStatus.message && <p className="st-muted">{l.layoutStatus.message}</p>}
      </div> : section === 'seerr' ? <div className="st-sub">
        <div className="st-head" data-st-group>
          <button type="button" className="st-back-btn" onClick={handleBack}><TvIcon name="back" /><span>Seerr connection</span></button>
        </div>
        <div className="st-inline-actions" data-st-group>
          <button type="button" className="st-chip-btn" aria-disabled={connection.checking || undefined} onClick={() => { if (!connection.checking) connection.check() }}>
            {connection.checking ? 'Checking…' : 'Check connection'}
          </button>
          {linked && <button type="button" className="st-chip-btn" disabled={busy} onClick={() => { close(); discover() }}>Open Discover</button>}
        </div>
        <dl className="st-dl">
          <div><dt>Status</dt><dd>{connection.status}</dd></div>
          {connection.features && <div><dt>Features</dt><dd>{connection.features}</dd></div>}
        </dl>
        {connection.message && <p className="st-muted">{connection.message}</p>}
      </div> : section === 'diagnostics' ? <DiagnosticsView client={client} forceHls={forceHls} toggleHls={toggleHls} back={handleBack} />
      : section === 'about' ? <div className="st-sub">
        <div className="st-head" data-st-group>
          <button type="button" className="st-back-btn" onClick={handleBack}><TvIcon name="back" /><span>About Siarr</span></button>
        </div>
        <div className="st-scroll-list">
          <dl className="st-dl">
            <div><dt>Version</dt><dd>{updater?.installedVersion ?? '0.1.0'}</dd></div>
            <div><dt>Platform</dt><dd>{tvRuntime === 'tizen' ? 'Samsung Tizen TV' : tvRuntime === 'webos' ? 'LG webOS TV' : 'Siarr Web TV'}</dd></div>
            <div><dt>Releases</dt><dd>github.com/GOvEy1nw/siarr</dd></div>
            {updater && (
              <div>
                <dt>Update status</dt>
                <dd>
                  {updater.phase === 'checking' ? 'Checking GitHub Releases…'
                    : updater.phase === 'available' && updater.release ? `Update available · v${updater.release.version}`
                    : updater.phase === 'up-to-date' ? 'Up to date'
                    : updater.phase === 'no-releases' ? 'No public GitHub Releases published yet'
                    : updater.phase === 'error' ? (updater.error || 'Check failed')
                    : 'Not checked yet'}
                </dd>
              </div>
            )}
          </dl>
          {updater?.phase === 'available' && updater.release && (
            <div className="st-cache-card">
              <div className="st-group-title" style={{ marginTop: 0 }}>{updater.release.name}</div>
              {updater.release.notes.map((line, idx) => (
                <p key={idx} className="st-hint" style={{ marginTop: 4, marginBottom: 0 }}>{line}</p>
              ))}
              <p className="st-meta-line" style={{ marginTop: 10, marginBottom: 0 }}>
                {tvRuntime === 'tizen'
                  ? `Download ${updater.release.assets.wgtName || 'Siarr.wgt'} from ${updater.releasesUrl} to install via apps2samsung or Tizen CLI.`
                  : tvRuntime === 'webos'
                    ? `Download ${updater.release.assets.ipkName || 'com.siarr.app.ipk'} from ${updater.releasesUrl} to install via webOS Dev Manager.`
                    : `Latest release available at ${updater.releasesUrl}`}
              </p>
            </div>
          )}
          {updater && (
            <div className="st-inline-actions" data-st-group>
              <button type="button" className="st-chip-btn"
                aria-disabled={updater.phase === 'checking' || undefined}
                onClick={() => { if (updater.phase !== 'checking') void updater.checkNow() }}>
                {updater.phase === 'checking' ? 'Checking…' : 'Check for updates'}
              </button>
              {updater.phase === 'available' && updater.release && updater.skippedVersion !== updater.release.version && (
                <button type="button" className="st-chip-btn" onClick={updater.skipCurrentRelease}>
                  Skip this version
                </button>
              )}
            </div>
          )}

          <div className="st-group-title">Managed layout</div>
          <dl className="st-dl">{l.layoutStatus.fields.map((f, i) => <div key={i}><dt>{f.label}</dt><dd>{f.value}</dd></div>)}</dl>
          {l.layoutStatus.message && <p className="st-muted">{l.layoutStatus.message}</p>}
          <div className="st-inline-actions" data-st-group>
            <button type="button" className="st-chip-btn"
              aria-disabled={l.layoutStatus.refreshing || undefined}
              onClick={() => { if (!l.layoutStatus.refreshing) l.refresh() }}>
              {l.layoutStatus.refreshing ? 'Refreshing…' : 'Refresh layout'}
            </button>
          </div>
        </div>
      </div> : <div className="st-sub">
        <div className="st-head" data-st-group>
          <button type="button" className="st-back-btn" onClick={handleBack}><TvIcon name="back" /><span>{settingsTitles[section]}</span></button>
        </div>
        <div className="st-scroll-list">
          {section === 'appearance' && <>
            <SettingSlider label="Row size" value={rowSizeIdx} display={draft.posterSize}
              min={0} max={2} step={1} ticks={ROW_SIZE_STEPS} disabled={saving}
              onChange={idx => setDraft(c => ({ ...c, posterSize: ROW_SIZE_STEPS[idx] ?? 'Medium' }))} />
            <p className="st-hint">{rowMetrics.columns} posters · {Math.floor(rowMetrics.episodeVisible)} episodes across</p>
            <SettingSlider label="Items per row" value={draft.itemsPerRow} display={String(draft.itemsPerRow)}
              min={5} max={50} step={1} disabled={saving}
              onChange={next => setDraft(c => ({ ...c, itemsPerRow: next }))} />
            <p className="st-hint">Server layout can override per row.</p>
            <SettingDropdown label="Background" value={draft.backdropStyle} disabled={saving}
              options={backdropStyles.map(v => ({ value: v, label: BACKDROP_LABELS[v] }))}
              onChange={v => setDraft(c => ({ ...c, backdropStyle: v }))} />
            <SettingDropdown label="Animations" value={draft.animations} disabled={saving}
              options={animationModes.map(v => ({ value: v, label: animationLabels[v] }))}
              onChange={v => setDraft(c => ({ ...c, animations: v }))} />
            <p className="st-hint">
              {draft.animations === 'off' ? 'Instant snap with no slide or fade transitions.'
                : 'Smooth glides with lightweight focus transitions.'}
            </p>

            <div className="st-row" data-st-group>
              <button type="button" className="st-collapse-btn" aria-expanded={showOpen} onClick={() => setShowOpen(v => !v)}>
                <span>Show</span>
                <TvIcon name="chevron_down" className={'st-chevron' + (showOpen ? ' is-open' : '')} />
              </button>
            </div>
            {showOpen && <div className="st-collapse-body">
              <ToggleRow label="Show title logos" checked={draft.showLogos} disabled={saving} onToggle={() => setDraft(c => ({ ...c, showLogos: !c.showLogos }))} />
              <ToggleRow label="Age ratings" checked={draft.showCertificate} disabled={saving} onToggle={() => setDraft(c => ({ ...c, showCertificate: !c.showCertificate }))} />
              <ToggleRow label="Community ratings" checked={draft.showCommunityRating} disabled={saving} onToggle={() => setDraft(c => ({ ...c, showCommunityRating: !c.showCommunityRating }))} />
              <ToggleRow label="Critic ratings" checked={draft.showCriticRating} disabled={saving} onToggle={() => setDraft(c => ({ ...c, showCriticRating: !c.showCriticRating }))} />
              <ToggleRow label="Show clock" checked={draft.showClock} disabled={saving} onToggle={() => setDraft(c => ({ ...c, showClock: !c.showClock }))} />
            </div>}

            {orderedLibs.length > 0 && <>
              <div className="st-row" data-st-group>
                <button type="button" className="st-collapse-btn" aria-expanded={libsOpen} onClick={() => setLibsOpen(v => !v)}>
                  <span>Libraries</span>
                  <TvIcon name="chevron_down" className={'st-chevron' + (libsOpen ? ' is-open' : '')} />
                </button>
              </div>
              {libsOpen && <div className="st-collapse-body">
                <p className="st-hint">Hidden tabs stay in Home and Search.</p>
                {orderedLibs.map((lib, idx) => {
                  const shown = visibleTab(lib, draft)
                  return <div key={lib.id} className="st-order-row" data-st-group>
                    <button type="button" className={'st-order-toggle' + (shown ? ' is-on' : '')}
                      onClick={() => setDraft(c => ({ ...c, libraryVisibility: { ...c.libraryVisibility, [lib.id]: !shown } }))}>
                      <TvIcon name={shown ? 'eye' : 'eye_off'} className="st-mini-ic" />
                      <span>{lib.label}</span>
                    </button>
                    <button type="button" className="st-icon-mini" aria-label={'Move ' + lib.label + ' up'} disabled={idx === 0} onClick={() => moveLibrary(idx, -1)}>↑</button>
                    <button type="button" className="st-icon-mini" aria-label={'Move ' + lib.label + ' down'} disabled={idx + 1 === orderedLibs.length} onClick={() => moveLibrary(idx, 1)}>↓</button>
                  </div>
                })}
                <div className="st-inline-actions" data-st-group>
                  <button type="button" className="st-chip-btn" onClick={() => setDraft(c => ({ ...c, libraryOrder: [] }))}>Use server order</button>
                </div>
              </div>}
            </>}

            <div className="st-row" data-st-group>
              <button type="button" className="st-collapse-btn" aria-expanded={cacheOpen} onClick={() => {
                setCacheOpen(v => {
                  const next = !v
                  if (next) void artwork?.refresh()
                  return next
                })
              }}>
                <span>Image cache</span>
                <TvIcon name="chevron_down" className={'st-chevron' + (cacheOpen ? ' is-open' : '')} />
              </button>
            </div>
            {cacheOpen && <div className="st-collapse-body">
              <SettingSlider label="Device storage limit" value={draft.imageCacheMB} display={draft.imageCacheMB + ' MB'}
                min={25} max={2000} step={25} disabled={saving}
                onChange={next => setDraft(c => ({ ...c, imageCacheMB: next }))} />
              {cacheStats && (
                <p className="st-hint">
                  {formatCacheBytes(cacheStats.used)} used · {cacheUnchanged
                    ? formatCacheBytes(cacheStats.remaining) + ' free'
                    : cacheStats.used > cacheLimitBytes ? 'Will trim on save.' : 'Applies on save.'}
                </p>
              )}
              <div className="st-cache-card">
                <div className="st-group-title" style={{ marginTop: 0 }}>Rolling cache · 12 months</div>
                <p className="st-hint" style={{ marginTop: 0 }}>Protects recent releases, favourites, Continue Watching and Next Up.</p>
                {cacheStats && (
                  <p className="st-meta-line" style={{ marginBottom: 4 }}>
                    Account: {cacheStats.images} images ({formatCacheBytes(cacheStats.bytes)})<br />
                    Rolling: {cacheStats.rollingImages} ({formatCacheBytes(cacheStats.rollingBytes)}) · Regular: {cacheStats.images - cacheStats.rollingImages} ({formatCacheBytes(Math.max(0, cacheStats.bytes - cacheStats.rollingBytes))})
                  </p>
                )}
                <p className="st-hint" style={{ marginBottom: 0 }}>
                  {artwork?.message || (artwork?.available ? 'Stored locally in TV storage.' : 'Save account to enable caching.')}
                </p>
              </div>
              <div className="st-inline-actions" data-st-group>
                <button type="button" className="st-chip-btn"
                  disabled={saving || !artwork?.available || artwork.clearing}
                  aria-disabled={artwork?.warming || undefined}
                  onClick={() => { if (!artwork?.warming) artwork?.warm() }}>
                  {artwork?.warming ? 'Pre-caching…' : 'Pre-cache key artwork'}
                </button>
                {!confirmClearCache ? (
                  <button type="button" className="st-chip-btn"
                    disabled={saving || !artwork?.available || artwork.clearing}
                    onClick={() => setConfirmClearCache(true)}>
                    {artwork?.clearing ? 'Clearing…' : 'Clear image cache'}
                  </button>
                ) : (
                  <>
                    <button type="button" className="st-chip-btn is-danger"
                      disabled={saving || artwork?.clearing}
                      onClick={() => { setConfirmClearCache(false); void artwork?.clear() }}>
                      Confirm clear for this account
                    </button>
                    <button type="button" className="st-chip-btn" onClick={() => setConfirmClearCache(false)}>
                      Keep images
                    </button>
                  </>
                )}
              </div>
            </div>}
          </>}

          {section === 'languages' && <>
            <LanguagePicker label="Audio language" value={draft.audioLanguage} profileDefault={l.trackLanguages?.profile?.audio}
              languages={languages} disabled={saving}
              onChange={code => setDraft(c => ({ ...c, audioLanguage: code }))} />
            <LanguagePicker label="Subtitle language" value={draft.subtitleLanguage} profileDefault={l.trackLanguages?.profile?.subtitle}
              languages={languages} disabled={saving}
              onChange={code => setDraft(c => ({ ...c, subtitleLanguage: code }))} />
            <SettingDropdown label="Subtitle mode" value={draft.subtitleMode} disabled={saving}
              options={subtitleModes.map(m => ({
                value: m,
                label: m === 'profile' && l.trackLanguages?.profile?.mode
                  ? 'Jellyfin profile · ' + (SUBTITLE_MODE_LABELS[l.trackLanguages.profile.mode as PlayerSettings['subtitleMode']] ?? l.trackLanguages.profile.mode)
                  : SUBTITLE_MODE_LABELS[m]
              }))}
              onChange={v => setDraft(c => ({ ...c, subtitleMode: v }))} />
            <div className="st-row" data-st-group>
              <button type="button" className="st-nav-btn" disabled={saving}
                onClick={() => { parentDraftRef.current = draft; setParentSection('languages'); setSection('subtitles') }}>
                <span>Subtitle appearance</span><TvIcon name="chevron_right" className="st-mini-ic" />
              </button>
            </div>
          </>}

          {section === 'cache' && <>
            <SettingSlider label="Device storage limit" value={draft.imageCacheMB} display={draft.imageCacheMB + ' MB'}
              min={25} max={2000} step={25} disabled={saving}
              onChange={next => setDraft(c => ({ ...c, imageCacheMB: next }))} />
            {cacheStats && (
              <p className="st-hint">
                {formatCacheBytes(cacheStats.used)} used · {cacheUnchanged
                  ? formatCacheBytes(cacheStats.remaining) + ' free'
                  : cacheStats.used > cacheLimitBytes ? 'Will trim on save.' : 'Applies on save.'}
              </p>
            )}

            <div className="st-cache-card">
              <div className="st-group-title" style={{ marginTop: 0 }}>Rolling cache · 12 months</div>
              <p className="st-hint" style={{ marginTop: 0 }}>Protects recent releases, favourites, Continue Watching and Next Up.</p>
              {cacheStats && (
                <p className="st-meta-line" style={{ marginBottom: 4 }}>
                  Account: {cacheStats.images} images ({formatCacheBytes(cacheStats.bytes)})<br />
                  Rolling: {cacheStats.rollingImages} ({formatCacheBytes(cacheStats.rollingBytes)}) · Regular: {cacheStats.images - cacheStats.rollingImages} ({formatCacheBytes(Math.max(0, cacheStats.bytes - cacheStats.rollingBytes))})
                </p>
              )}
              <p className="st-hint" style={{ marginBottom: 0 }}>
                {artwork?.message || (artwork?.available ? 'Stored locally in TV storage.' : 'Save account to enable caching.')}
              </p>
            </div>

            <div className="st-inline-actions" data-st-group>
              <button type="button" className="st-chip-btn"
                disabled={saving || !artwork?.available || artwork.clearing}
                aria-disabled={artwork?.warming || undefined}
                onClick={() => { if (!artwork?.warming) artwork?.warm() }}>
                {artwork?.warming ? 'Pre-caching…' : 'Pre-cache key artwork'}
              </button>
              {!confirmClearCache ? (
                <button type="button" className="st-chip-btn"
                  disabled={saving || !artwork?.available || artwork.clearing}
                  onClick={() => setConfirmClearCache(true)}>
                  {artwork?.clearing ? 'Clearing…' : 'Clear image cache'}
                </button>
              ) : (
                <>
                  <button type="button" className="st-chip-btn is-danger"
                    disabled={saving || artwork?.clearing}
                    onClick={() => { setConfirmClearCache(false); void artwork?.clear() }}>
                    Confirm clear for this account
                  </button>
                  <button type="button" className="st-chip-btn" onClick={() => setConfirmClearCache(false)}>
                    Keep images
                  </button>
                </>
              )}
            </div>
          </>}

          {section === 'player' && <>
            <SettingSlider label="Skip forward" value={draft.forward} display={draft.forward + 's'}
              min={5} max={300} step={5} disabled={saving}
              onChange={next => setDraft(c => ({ ...c, forward: next }))} />
            <SettingSlider label="Skip back" value={draft.back} display={draft.back + 's'}
              min={5} max={300} step={5} disabled={saving}
              onChange={next => setDraft(c => ({ ...c, back: next }))} />
            <SettingSlider label="Rewind on unpause" value={draft.resumeBack}
              display={draft.resumeBack === 0 ? 'Off' : draft.resumeBack + 's'}
              min={0} max={10} step={1} disabled={saving}
              onChange={next => setDraft(c => ({ ...c, resumeBack: next }))} />
            <SettingSlider label="Hide controls after" value={draft.controllerTimeoutMs}
              display={(draft.controllerTimeoutMs / 1000).toFixed(1) + 's'}
              min={500} max={15000} step={100} disabled={saving}
              onChange={next => setDraft(c => ({ ...c, controllerTimeoutMs: next }))} />
            <StepperRow label="Maximum bitrate" display={bitrateLabel(draft.maxBitrate)} disabled={saving}
              onStep={d => setDraft(c => ({ ...c, maxBitrate: changeBitrate(c.maxBitrate, d, l.playerDefaults) }))} />
            <p className="st-hint">Lower limits may transcode.</p>
            <SettingSlider label="Playback buffer" value={Math.max(0, bufferSizes.indexOf(draft.bufferSize))}
              display={draft.bufferSize} min={0} max={bufferSizes.length - 1} step={1} ticks={bufferSizes} disabled={saving}
              onChange={idx => setDraft(c => ({ ...c, bufferSize: bufferSizes[idx] ?? 'Medium' }))} />
            <SettingDropdown label="D-pad mode" value={draft.seekMode} disabled={saving}
              options={(['minimal', 'trickplay', 'none'] as const).map(m => ({ value: m, label: SEEK_LABELS[m] }))}
              onChange={v => setDraft(c => ({ ...c, seekMode: v }))} />
            <SettingDropdown label="Default scale" value={draft.scale} disabled={saving}
              options={videoScales.map(sc => ({ value: sc, label: scaleLabels[sc] }))}
              onChange={v => setDraft(c => ({ ...c, scale: v }))} />
            <ToggleRow label="One-click pause" checked={draft.oneClickPause} disabled={saving}
              onToggle={() => setDraft(c => ({ ...c, oneClickPause: !c.oneClickPause }))} />
            <ToggleRow label="Playback diagnostics" checked={draft.showDebugInfo} disabled={saving}
              onToggle={() => setDraft(c => ({ ...c, showDebugInfo: !c.showDebugInfo }))} />
          </>}

          {section === 'subtitles' && <SubtitleEditor value={draft.subtitles} disabled={saving}
            change={subtitles => setDraft(c => ({ ...c, subtitles }))} />}

          {section === 'binge' && <>
            <p className="st-hint">Off disables · Ask prompts 15s · Auto skips after 5s.</p>
            {(['Intro', 'Recap', 'Outro', 'Commercial', 'Preview'] as const).map(type => (
              <SettingDropdown key={type} label={segmentLabels[type]}
                value={segmentMode(type, draft.autoSkip, draft.skipOff)} disabled={saving}
                options={segmentModes.map(m => ({ value: m, label: segmentModeLabels[m] }))}
                onChange={m => setDraft(c => ({ ...c, ...setSegmentMode(c, type, m as SegmentMode) }))} />
            ))}
            <SettingSlider label="Stop autoplay after inactivity" value={draft.inactivityHours}
              display={draft.inactivityHours === 0 ? 'Off' : draft.inactivityHours + 'h'}
              min={0} max={3} step={1} ticks={['Off', '1h', '2h', '3h']} disabled={saving}
              onChange={next => setDraft(c => ({ ...c, inactivityHours: next }))} />
            <SettingDropdown label="One Click Play" value={draft.oneClick} disabled={saving}
              options={oneClickModes.map(m => ({ value: m, label: oneClickLabels[m] }))}
              onChange={v => setDraft(c => ({ ...c, oneClick: v }))} />
            <p className="st-hint">Hold a card or press Info for Details.</p>
            <ToggleRow label="Enable rewatching in Next Up" checked={draft.rewatchNextUp} disabled={saving}
              onToggle={() => setDraft(c => ({ ...c, rewatchNextUp: !c.rewatchNextUp }))} />
            <StepperRow label="Next Up history" display={draft.nextUpDays === -1 ? 'No limit' : draft.nextUpDays + ' days'}
              disabled={saving} onStep={d => setDraft(c => ({ ...c, nextUpDays: cycleHistory(c.nextUpDays, d) }))} />
          </>}

          {section === 'oneClick' && <div className="st-choice-list">
            <p className="st-hint">Hold a card or press Info for Details.</p>
            {oneClickModes.map(mode => <div key={mode} className="st-row" data-st-group>
              <button type="button" className={'st-choice-btn' + (draft.oneClick === mode ? ' is-selected' : '')}
                aria-pressed={draft.oneClick === mode} disabled={saving}
                onClick={() => setDraft(c => ({ ...c, oneClick: mode }))}>
                <span>{oneClickLabels[mode]}</span>
                {draft.oneClick === mode && <TvIcon name="check" className="st-check" />}
              </button>
            </div>)}
          </div>}

          {section === 'nextUp' && <>
            <ToggleRow label="Enable rewatching in Next Up" checked={draft.rewatchNextUp} disabled={saving}
              onToggle={() => setDraft(c => ({ ...c, rewatchNextUp: !c.rewatchNextUp }))} />
            <StepperRow label="Next Up history" display={draft.nextUpDays === -1 ? 'No limit' : draft.nextUpDays + ' days'}
              disabled={saving} onStep={d => setDraft(c => ({ ...c, nextUpDays: cycleHistory(c.nextUpDays, d) }))} />
          </>}
        </div>

        {error && <p className="st-error" role="status">{error}</p>}
        <div className="st-footer" data-st-group>
          <button type="button" className="st-btn-primary" disabled={saving} onClick={() => void saveSection()}>{saving ? 'Saving…' : 'Save'}</button>
          <button type="button" className="st-btn-secondary" disabled={saving} onClick={resetSection}>Reset</button>
          <button type="button" className="st-btn-secondary" onClick={handleBack}>Cancel</button>
        </div>
      </div>}
    </aside>
  </div>
}
