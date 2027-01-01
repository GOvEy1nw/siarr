export type SubtitleStyle = {
  size: number
  bold: boolean
  italic: boolean
  outlineWidth: number
  backgroundStyle: 'None' | 'Wrap' | 'Boxed'
  colour: string
  opacity: number
  imageOpacity: number
  edge: 'Outline' | 'Shadow' | 'None'
  edgeColour: string
  background: string
  backgroundOpacity: number
  margin: number
}

export const defaultSubtitleStyle: SubtitleStyle = {
  bold: false, italic: false, outlineWidth: 2, backgroundStyle: 'Wrap',
  size: 24, colour: 'White', opacity: 100, imageOpacity: 100, edge: 'Outline', edgeColour: 'Black',
  background: 'Black', backgroundOpacity: 0, margin: 8
}

const palette: Record<string, string> = {
  White: '255,255,255', Black: '0,0,0', 'Light grey': '192,192,192', 'Dark grey': '64,64,64',
  Red: '255,0,0', Yellow: '255,255,0', Green: '0,255,0', Cyan: '0,255,255', Blue: '0,0,255', Magenta: '255,0,255'
}
const colours = Object.keys(palette)
const range = (min: number, max: number, step: number) =>
  Array.from({ length: (max - min) / step + 1 }, (_, i) => min + i * step)

const choices: Record<keyof SubtitleStyle, readonly (string | number | boolean)[]> = {
  bold: [false, true], italic: [false, true], outlineWidth: range(.5, 16, .5), backgroundStyle: ['None', 'Wrap', 'Boxed'],
  size: range(8, 70, 2), colour: colours, opacity: range(10, 100, 10), imageOpacity: range(10, 100, 5),
  edge: ['Outline', 'Shadow', 'None'], edgeColour: colours,
  background: colours, backgroundOpacity: range(0, 100, 10), margin: range(0, 100, 1)
}

export const androidSubtitleRows: readonly { key: keyof SubtitleStyle; label: string; android?: boolean }[] = [
  { key: 'size', label: 'Text size' },
  { key: 'bold', label: 'Bold', android: true }, { key: 'italic', label: 'Italic', android: true },
  { key: 'colour', label: 'Text colour' },
  { key: 'opacity', label: 'Text opacity' }, { key: 'edge', label: 'Edge style' },
  { key: 'outlineWidth', label: 'Outline thickness', android: true },
  { key: 'edgeColour', label: 'Edge colour' },
  { key: 'backgroundStyle', label: 'Background style', android: true },
  { key: 'background', label: 'Background colour' },
  { key: 'backgroundOpacity', label: 'Background opacity' }, { key: 'margin', label: 'Bottom margin' },
  { key: 'imageOpacity', label: 'Image subtitle opacity', android: true }
]

export const subtitleRows = androidSubtitleRows.filter(row => !row.android)

export function parseSubtitleStyle(value?: Partial<SubtitleStyle> | null): SubtitleStyle {
  const style = { ...defaultSubtitleStyle }
  for (const { key } of androidSubtitleRows) {
    const input = value?.[key]
    if (input !== undefined && choices[key].includes(input)) Object.assign(style, { [key]: input })
  }
  return style
}

export function changeSubtitleStyle(style: SubtitleStyle, key: keyof SubtitleStyle, direction: number): SubtitleStyle {
  const values = choices[key]
  const next = values.indexOf(style[key]) + Math.sign(direction)
  const index = typeof style[key] === 'number'
    ? Math.max(0, Math.min(values.length - 1, next))
    : (next + values.length) % values.length
  return { ...style, [key]: values[index] }
}

export function subtitleValue(style: SubtitleStyle, key: keyof SubtitleStyle) {
  const unit = key === 'opacity' || key === 'imageOpacity' || key === 'backgroundOpacity' || key === 'margin' ? '%' : ''
  if (typeof style[key] === 'boolean') return style[key] ? 'On' : 'Off'
  return String(style[key]) + unit
}

export function subtitleColours(style: SubtitleStyle) {
  const rgba = (colour: string, opacity: number) => 'rgba(' + palette[colour] + ',' + opacity / 100 + ')'
  return {
    text: rgba(style.colour, style.opacity), edge: rgba(style.edgeColour, style.opacity),
    background: rgba(style.background, style.backgroundOpacity)
  }
}
