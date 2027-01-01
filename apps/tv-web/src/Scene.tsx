import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { Card } from '@siarr/playback/src/library'
import { scenePalette, scenePreview, type SceneSurface } from '@siarr/playback/src/sceneColours'
import type { PlayerSettings } from '@siarr/playback/src/controls'

// Compact 256x144 ambient canvas (56x fewer pixels than 1080p):
// Computed in floating point with baked sub-LSB 4x4 Bayer ordered dithering ONCE on settle —
// eliminates 8-bit gradient banding/Mach blocks on 65" TVs with zero shaders, zero grain layers,
// and zero per-frame GPU work.
const GLOW_W = 256
const GLOW_H = 144

const BAYER4 = new Float32Array([
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5
].map(v => (v + 0.5) / 16 - 0.5))

const paletteCache = new Map<string, number[]>()
function cachedPalette(hash?: string): number[] {
  if (!hash) return []
  const hit = paletteCache.get(hash)
  if (hit) return hit
  const pal = scenePalette(hash)
  if (paletteCache.size >= 240) {
    const oldest = paletteCache.keys().next().value
    if (oldest !== undefined) paletteCache.delete(oldest)
  }
  paletteCache.set(hash, pal)
  return pal
}

function hexToInt(hex?: string): number | undefined {
  if (!hex) return undefined
  const clean = hex.replace('#', '').trim()
  if (clean.length !== 6) return undefined
  const n = parseInt(clean, 16)
  return Number.isNaN(n) ? undefined : n
}

let sharedImageData: ImageData | undefined

function paintGlowCanvas(canvas: HTMLCanvasElement, palette: number[], tintInt?: number) {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  if (!sharedImageData || sharedImageData.width !== GLOW_W || sharedImageData.height !== GLOW_H) {
    sharedImageData = ctx.createImageData(GLOW_W, GLOW_H)
  }
  const data = sharedImageData.data
  const radius = GLOW_W * 0.8

  // Build up to 4 radial spots matching Android TV SiarrSceneManager.kt 1:1
  type Spot = [cx: number, cy: number, invR: number, sr: number, sg: number, sb: number, alpha: number]
  const spots: Spot[] = []
  const addSpot = (cx: number, cy: number, r: number, colour: number, alpha: number) => {
    spots.push([cx, cy, 1 / r, (colour >> 16) & 255, (colour >> 8) & 255, colour & 255, alpha])
  }

  if (tintInt !== undefined) {
    addSpot(0, 0, radius * 0.92, tintInt, 0.24)
    addSpot(GLOW_W, 0, radius * 0.95, tintInt, 0.36)
    addSpot(0, GLOW_H, radius, 0x000000, 0.95)
  } else if (palette[0] != null) {
    const [cool, dark, bright] = palette
    addSpot(0, 0, radius, cool, 0.40)
    addSpot(GLOW_W, GLOW_H, radius, dark ?? cool, 0.40)
    addSpot(0, GLOW_H, radius, 0x000000, 1.0)
    addSpot(GLOW_W, 0, radius, bright ?? cool, 0.35)
  }

  const spotCount = spots.length
  let offset = 0
  for (let y = 0; y < GLOW_H; y++) {
    const bayerRow = (y & 3) << 2
    const py = y + 0.5
    for (let x = 0; x < GLOW_W; x++) {
      let r = 5
      let g = 5
      let b = 6
      const px = x + 0.5
      for (let s = 0; s < spotCount; s++) {
        const sp = spots[s]
        const dx = px - sp[0]
        const dy = py - sp[1]
        const t = 1 - Math.sqrt(dx * dx + dy * dy) * sp[2]
        if (t > 0) {
          const a = sp[6] * t
          const inv = 1 - a
          r = sp[3] * a + r * inv
          g = sp[4] * a + g * inv
          b = sp[5] * a + b * inv
        }
      }
      const d = BAYER4[bayerRow | (x & 3)]
      const ir = (r + d + 0.5) | 0
      const ig = (g + d + 0.5) | 0
      const ib = (b + d + 0.5) | 0
      data[offset] = ir < 0 ? 0 : ir > 255 ? 255 : ir
      data[offset + 1] = ig < 0 ? 0 : ig > 255 ? 255 : ig
      data[offset + 2] = ib < 0 ? 0 : ib > 255 ? 255 : ib
      data[offset + 3] = 255
      offset += 4
    }
  }
  ctx.putImageData(sharedImageData, 0, 0)
}

export const SceneBackdrop = React.memo(function SceneBackdrop({
  item,
  detail = false,
  surface,
  backdropUri,
  dim = 0.48,
  backdropStyle = 'dynamic',
  animate = true,
  tintHex
}: {
  item?: Card
  detail?: boolean
  surface?: SceneSurface
  backdropUri?: string
  dim?: number
  backdropStyle?: PlayerSettings['backdropStyle']
  animate?: boolean
  tintHex?: string
}) {
  const activeSurface: SceneSurface = surface ?? (detail ? 'detail' : 'wall')
  const isDetail = activeSurface === 'detail'
  // Match Android TV exact settle delays: 0ms on detail, 90ms on Live TV channel tint, 300ms on hubs/walls.
  const [settledItem, setSettledItem] = useState<Card | undefined>(item)
  const [settledTint, setSettledTint] = useState<string | undefined>(tintHex)
  const [settledBackdrop, setSettledBackdrop] = useState<string | undefined>(backdropUri)
  const canvasA = useRef<HTMLCanvasElement>(null)
  const canvasB = useRef<HTMLCanvasElement>(null)
  const activeSlot = useRef<0 | 1>(0)
  const lastSig = useRef<string | null>(null)
  const fadeRaf1 = useRef<number | undefined>(undefined)
  const fadeRaf2 = useRef<number | undefined>(undefined)

  useEffect(() => {
    if (isDetail) {
      setSettledItem(item)
      return
    }
    const timer = window.setTimeout(() => {
      setSettledItem(prev => prev?.id === item?.id ? prev : item)
    }, 300)
    return () => window.clearTimeout(timer)
  }, [item, isDetail])

  useEffect(() => {
    if (tintHex === undefined) {
      setSettledTint(undefined)
      return
    }
    const timer = window.setTimeout(() => {
      setSettledTint(prev => prev === tintHex ? prev : tintHex)
    }, 90)
    return () => window.clearTimeout(timer)
  }, [tintHex])

  useEffect(() => {
    if (isDetail) {
      setSettledBackdrop(backdropUri)
      return
    }
    if (!backdropUri) {
      setSettledBackdrop(undefined)
      return
    }
    const timer = window.setTimeout(() => {
      setSettledBackdrop(prev => prev === backdropUri ? prev : backdropUri)
    }, 360)
    return () => window.clearTimeout(timer)
  }, [backdropUri, isDetail])

  const activeItem = isDetail ? item : settledItem
  const activeBackdrop = isDetail ? backdropUri : settledBackdrop
  const showGlow = backdropStyle !== 'none'
  const tintInt = useMemo(() => showGlow ? hexToInt(settledTint) : undefined, [showGlow, settledTint])
  const previewHash = showGlow && tintInt === undefined ? scenePreview(activeItem, activeSurface) : undefined
  const palette = useMemo(() => cachedPalette(previewHash), [previewHash])

  const glowSig = !showGlow
    ? 'plain'
    : tintInt !== undefined
      ? 'tint:' + tintInt
      : palette.length ? 'pal:' + palette.join(',') : 'plain'

  // Double-buffered GPU opacity crossfade matching Android TV's SiarrSceneManager.kt:
  // 600ms cubic-bezier(0.4, 0, 0.2, 1) with zero per-frame canvas repaints (96x54 painted once per settle).
  // When animations are Off, paint immediately onto slot A with zero crossfade transition.
  useEffect(() => {
    const a = canvasA.current
    const b = canvasB.current
    if (!a || !b) return
    if (lastSig.current === glowSig) return

    if (fadeRaf1.current !== undefined) window.cancelAnimationFrame(fadeRaf1.current)
    if (fadeRaf2.current !== undefined) window.cancelAnimationFrame(fadeRaf2.current)

    const paintPalette = showGlow ? palette : []
    const paintTint = showGlow ? tintInt : undefined

    if (lastSig.current === null || !animate) {
      lastSig.current = glowSig
      activeSlot.current = 0
      paintGlowCanvas(a, paintPalette, paintTint)
      a.style.transition = 'none'
      a.style.zIndex = '1'
      a.style.opacity = '1'
      b.style.transition = 'none'
      b.style.zIndex = '0'
      b.style.opacity = '0'
      return
    }

    lastSig.current = glowSig
    const prevEl = activeSlot.current === 0 ? a : b
    const nextSlot: 0 | 1 = activeSlot.current === 0 ? 1 : 0
    const nextEl = nextSlot === 0 ? a : b
    activeSlot.current = nextSlot

    paintGlowCanvas(nextEl, paintPalette, paintTint)

    // Pin previous layer underneath at full opacity, place newly painted layer on top at opacity 0,
    // then animate opacity 0 -> 1 over 600ms cubic-bezier(0.4, 0, 0.2, 1) on the GPU compositor.
    prevEl.style.transition = 'none'
    prevEl.style.zIndex = '0'
    prevEl.style.opacity = '1'

    nextEl.style.transition = 'none'
    nextEl.style.zIndex = '1'
    nextEl.style.opacity = '0'

    fadeRaf1.current = window.requestAnimationFrame(() => {
      fadeRaf2.current = window.requestAnimationFrame(() => {
        nextEl.style.transition = 'opacity 600ms cubic-bezier(0.4, 0, 0.2, 1)'
        nextEl.style.opacity = '1'
      })
    })
  }, [glowSig, showGlow, palette, tintInt, animate])

  useEffect(() => () => {
    if (fadeRaf1.current !== undefined) window.cancelAnimationFrame(fadeRaf1.current)
    if (fadeRaf2.current !== undefined) window.cancelAnimationFrame(fadeRaf2.current)
  }, [])

  const showImage = backdropStyle !== 'none' && !!activeBackdrop && (isDetail || backdropStyle === 'image' || (backdropStyle === 'dynamic' && dim <= 0.52))
  const [failedArt, setFailedArt] = useState('')
  const artVisible = showImage && activeBackdrop !== failedArt

  return <div className={'scene-backdrop' + (isDetail ? ' scene-detail' : '')} aria-hidden="true">
    <div className="scene-glow-layer">
      <canvas ref={canvasA} className="scene-canvas" width={GLOW_W} height={GLOW_H} />
      <canvas ref={canvasB} className="scene-canvas" width={GLOW_W} height={GLOW_H} />
    </div>
    {artVisible && (
      <div className="scene-art-wrap">
        <div className="scene-art-mask-x">
          <div className="scene-art-mask-y">
            <img src={activeBackdrop} alt="" decoding="async"
              style={{ opacity: Math.max(0.15, Math.min(0.85, 1 - dim)) }}
              onError={() => setFailedArt(activeBackdrop!)} />
          </div>
        </div>
      </div>
    )}
  </div>
})
