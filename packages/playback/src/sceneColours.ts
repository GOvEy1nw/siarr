import { decode } from 'blurhash'
import { useEffect, useState } from 'react'
import type { Card } from './library.ts'

export type SceneSurface = 'hub' | 'wall' | 'detail'

// Use Jellyfin's tag-matched BlurHash directly without extra image downloads:
// - Hubs (Home & Library) -> Thumb (matches the wide thumb shown when focused)
// - Poster Walls -> Primary (matches the poster shown)
// - Movie & Series Detail Views -> Backdrop
export function scenePreview(item: Card | undefined, surface: boolean | SceneSurface) {
  if (!item) return undefined
  if (surface === true || surface === 'detail') {
    return item.backdropHash || item.posterHash
  }
  if (surface === 'hub') {
    return item.thumbHash || item.backdropHash || item.posterHash
  }
  return item.posterHash
}

export function scenePalette(hash?: string): number[] {
  if (!hash || hash.length < 6 || hash.length > 166 || /[^0-9A-Za-z#$%*+,.:;=?@\[\]^_{|}~-]/.test(hash)) return []
  let pixels: Uint8ClampedArray
  try { pixels = decode(hash, 6, 6) } catch { return [] }

  return paletteFromPixels(pixels)
}

export function paletteFromPixels(pixels: Uint8ClampedArray) {
  if (pixels.length < 4) return []
  // Follow personal Siarr's cool upper left, dark lower right and vibrant upper right.
  let cool = 0, dark = 0, bright = 0
  let coolScore = -Infinity, darkScore = -Infinity, brightScore = -Infinity
  for (let i = 0; i < pixels.length; i += 4) {
    const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2]
    const chroma = Math.max(r, g, b) - Math.min(r, g, b)
    const light = (r + 2 * g + b) / 4
    const vibrant = chroma - Math.abs(light - 140) * .5
    const blue = vibrant + (b > r && b + g > r * 1.5 ? 100 : 0)
    const muted = chroma * .5 - Math.abs(light - 65)
    if (blue > coolScore) { cool = i; coolScore = blue }
    if (muted > darkScore) { dark = i; darkScore = muted }
    if (vibrant > brightScore) { bright = i; brightScore = vibrant }
  }
  // A preview may be almost white. Preserve hue but limit light behind text.
  function swatch(i: number, ceiling: number) {
    const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2]
    const factor = Math.min(1, ceiling / Math.max(1, .21 * r + .72 * g + .07 * b))
    return Math.round(r * factor) << 16 | Math.round(g * factor) << 8 | Math.round(b * factor)
  }
  return [swatch(cool, 110), swatch(dark, 90), swatch(bright, 185)]
}

export function sceneGradient(hash?: string): string {
  return paletteGradient(scenePalette(hash))
}

export function paletteGradient(palette: number[]) {
  const [cool, dark, bright] = palette
  if (cool == null) return ''
  function glow(at: string, colour: number, alpha: number) {
    const rgb = [colour >> 16, colour >> 8 & 255, colour & 255].join(',')
    return 'radial-gradient(circle at ' + at + ', rgba(' + rgb + ',' + alpha + ') 0%, rgba(' + rgb + ',0) 70%)'
  }
  return [glow('100% 0%', bright, .35), glow('0% 100%', 0, 1),
    glow('100% 100%', dark, .4), glow('0% 0%', cool, .4)].join(', ')
}

export function useSceneColours(item: Card | undefined, surface: boolean | SceneSurface) {
  const detail = surface === true || surface === 'detail'
  const hash = scenePreview(item, surface)
  const [layers, setLayers] = useState(() => ({ previous: '', current: sceneGradient(hash) }))
  useEffect(() => {
    const timeout = setTimeout(() => {
      const current = sceneGradient(hash)
      setLayers(old => old.current === current ? old : { previous: old.current, current })
    }, detail ? 0 : 300)
    return () => clearTimeout(timeout)
  }, [hash, detail])
  return layers
}
