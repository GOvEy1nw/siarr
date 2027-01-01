import React from 'react'
import { androidSubtitleRows, changeSubtitleStyle, subtitleValue, subtitleColours, type SubtitleStyle } from '@siarr/playback/src/subtitleStyle'

// Exclude imageOpacity (native Media3 PGS only); support every text subtitle option on TV web.
const tvSubtitleRows = androidSubtitleRows.filter(row => row.key !== 'imageOpacity')

// Both the live preview and the client-side WebVTT overlay use the exact same validated style rules.
export function subtitleCss(style: SubtitleStyle) {
  const colours = subtitleColours(style)
  const edge = colours.edge
  const w = Math.max(0.5, style.outlineWidth ?? 2) * 0.03
  const textShadow = style.edge === 'Outline'
    ? [
        `${-w}em ${-w}em`, `0 ${-w}em`, `${w}em ${-w}em`,
        `${-w}em 0`, `${w}em 0`,
        `${-w}em ${w}em`, `0 ${w}em`, `${w}em ${w}em`
      ].map(offset => offset + ' 0 ' + edge).join(',')
    : style.edge === 'Shadow'
      ? `0 ${Math.max(0.06, w)}em ${Math.max(0.12, w * 1.8)}em ${edge}, 0 ${Math.max(0.03, w * 0.5)}em ${Math.max(0.06, w)}em ${edge}`
      : 'none'
  const showBg = style.backgroundStyle !== 'None' && style.backgroundOpacity > 0
  return {
    color: colours.text,
    backgroundColor: showBg ? colours.background : 'transparent',
    backgroundStyle: style.backgroundStyle,
    fontWeight: style.bold ? 700 : 400,
    fontStyle: style.italic ? 'italic' as const : 'normal' as const,
    textShadow,
    size: style.size,
    margin: style.margin
  }
}

export default function SubtitleEditor({ value, change, disabled }: {
  value: SubtitleStyle; change: (value: SubtitleStyle) => void; disabled: boolean
}) {
  const css = subtitleCss(value)
  const boxed = css.backgroundStyle === 'Boxed' && css.backgroundColor !== 'transparent'
  return <div className="subtitle-editor">
    <div className="subtitle-preview" role="img" aria-label="Live subtitle preview: A moment in the mountains.">
      <svg viewBox="0 0 800 240" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <linearGradient id="subtitle-sky"><stop stopColor="#b5c6cb" /><stop offset=".45" stopColor="#596f87" /><stop offset="1" stopColor="#101d34" /></linearGradient>
          <linearGradient id="subtitle-mist" x2="0%" y2="100%"><stop stopColor="#93aeb9" stopOpacity="0" /><stop offset="1" stopColor="#101b29" stopOpacity=".85" /></linearGradient>
        </defs>
        <path fill="url(#subtitle-sky)" d="M0 0h800v240H0z" />
        <circle cx="680" cy="43" r="15" fill="#d8e1e5" opacity=".7" />
        <path fill="#637e91" d="M0 150L95 45l110 110L333 36l121 135L610 64l190 102v74H0z" />
        <path fill="#a8bbc4" opacity=".65" d="M95 45l-22 50 24-12 25 20zM333 36l-34 59 32-19 22 24z" />
        <path fill="#304d63" d="M0 190l180-88 148 110L495 94l168 108 137-89v127H0z" />
        <path fill="#1c3448" d="M0 212l140-43 220 60 195-69 245 45v35H0z" />
        <path fill="url(#subtitle-mist)" d="M0 80h800v160H0z" />
      </svg>
      {css.margin < 60 && <span className="subtitle-preview-label" aria-hidden="true">LIVE PREVIEW</span>}
      <div className="subtitle-preview-caption" style={{
        bottom: Math.min(82, Math.max(2, css.margin)) + '%',
        fontSize: Math.max(12, Math.min(40, css.size * 0.72)) + 'px'
      }}>
        <span style={{
          color: css.color,
          backgroundColor: css.backgroundColor,
          fontWeight: css.fontWeight,
          fontStyle: css.fontStyle,
          textShadow: css.textShadow,
          display: boxed ? 'inline-block' : 'inline',
          padding: boxed ? '0.2em 0.55em' : '0.05em 0.2em',
          borderRadius: boxed ? '0.22em' : '0.1em'
        }}>A moment in the mountains.</span>
      </div>
    </div>
    <div className="subtitle-style-rows">
      {tvSubtitleRows.filter(row => {
        if (row.key === 'outlineWidth' && value.edge !== 'Outline') return false
        if ((row.key === 'background' || row.key === 'backgroundOpacity') && value.backgroundStyle === 'None') return false
        return true
      }).map(row => <div className="subtitle-style-row" data-st-group role="group" aria-label={row.label} key={row.key}>
        <span className="subtitle-style-label">{row.label}</span>
        <div className="subtitle-style-stepper">
          <button type="button" className="st-step-btn" aria-label={'Previous ' + row.label} disabled={disabled}
            onClick={() => !disabled && change(changeSubtitleStyle(value, row.key, -1))}>−</button>
          <output className="subtitle-style-val" aria-live="polite">{subtitleValue(value, row.key)}</output>
          <button type="button" className="st-step-btn" aria-label={'Next ' + row.label} disabled={disabled}
            onClick={() => !disabled && change(changeSubtitleStyle(value, row.key, 1))}>+</button>
        </div>
      </div>)}
    </div>
  </div>
}
