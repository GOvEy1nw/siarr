import React, { useEffect, useRef, useState } from 'react'
import { findNodeHandle, NativeModules, Platform, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native'
import { changeSubtitleStyle, subtitleColours, androidSubtitleRows, subtitleValue, type SubtitleStyle } from '@siarr/playback/src/subtitleStyle'
import { useSafeInsets } from './useSafeInsets'

type ButtonProps = {
  label: string; onPress: () => void; accessibilityLabel?: string; disabled?: boolean
  preferred?: boolean; primary?: boolean; selected?: boolean; onFocus?: () => void
}
type Props = {
  value: SubtitleStyle; onChange: (value: SubtitleStyle) => void; saving: boolean; error: string
  separate: boolean; toggleSeparate: () => void; overrideHdr: boolean
  editingHdr: boolean; editHdr: (hdr: boolean) => void
  onSave: () => void; onReset: () => void; onCancel: () => void; action: React.ComponentType<ButtonProps>
}
const sample = 'A moment in the mountains.'
const outline = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]]

export default function SubtitleEditor({ value, onChange, saving, error, onSave, onReset, onCancel, action: Action,
  separate, toggleSeparate, editingHdr, editHdr, overrideHdr }: Props) {
  const { width, height } = useWindowDimensions()
  const insets = useSafeInsets()
  const list = useRef<ScrollView>(null)
  const offsets = useRef(new Map<keyof SubtitleStyle, number>())
  const entered = useRef(false)
  const panel = useRef<View>(null)
  const [hdrDisplay, setHdrDisplay] = useState(false)
  const hasHdr = Platform.OS === 'android' && (hdrDisplay || overrideHdr || separate)
  useEffect(() => {
    if (Platform.OS !== 'android') return
    const tag = findNodeHandle(panel.current)
    if (!tag) return
    let active = true
    void NativeModules.SiarrCodecs.subtitlePreview(tag, editingHdr).then((supported: boolean) => {
      if (active) setHdrDisplay(supported)
    }).catch(() => {})
    return () => { active = false }
  }, [editingHdr])
  const [imagePreview, setImagePreview] = useState(false)
  const [captionHeight, setCaptionHeight] = useState(0)
  const colours = subtitleColours(value)
  const compact = height < 420
  const previewHeight = Math.max(compact ? 64 : 100, Math.min(172, height * .24))
  const fontSize = Math.max(12, Math.min(value.size * .8, width < 500 ? 30 : 42, previewHeight * .22))
  const glyph = { fontSize, lineHeight: Math.ceil(fontSize * 1.25),
    fontWeight: value.bold ? 'bold' : 'normal', fontStyle: value.italic ? 'italic' : 'normal' } as const
  const stroke = value.outlineWidth / 2
  function reveal(key: keyof SubtitleStyle) {
    entered.current = true
    setImagePreview(key === 'imageOpacity')
    list.current?.scrollTo({ y: Math.max(0, (offsets.current.get(key) ?? 0) - 4), animated: false })
  }
  return <View ref={panel} collapsable={false} style={[s.panel, { height: Math.min(650, height - Math.max(44, insets.top + insets.bottom + 24)) }, compact && { padding: 8, gap: 4 }]}>
    <View style={s.heading}>
      <Text style={s.title} accessibilityRole="header">{editingHdr ? 'HDR subtitle style' : 'Subtitle appearance'}</Text>
      {hasHdr && !editingHdr && <Action label={(separate ? '✓ ' : '') + 'Different for HDR'}
        accessibilityLabel="Different for HDR" selected={separate} disabled={saving} onPress={toggleSeparate} />}
      {hasHdr && separate && <Action label={editingHdr ? '‹ Standard' : 'Edit HDR ›'} disabled={saving}
        accessibilityLabel={editingHdr ? 'Standard subtitle style' : 'HDR subtitle style'}
        onPress={() => editHdr(!editingHdr)} />}
    </View>
    <Text style={s.hint}>{imagePreview ? 'Image opacity applies to embedded PGS subtitles played on this device.' : 'Applies to plain text. Styled and server-rendered subtitles keep their own appearance.'}</Text>
    <View style={[s.preview, { height: previewHeight }]} accessible accessibilityLabel={'Subtitle preview: ' + sample}>
      <View pointerEvents="none" style={StyleSheet.absoluteFill} importantForAccessibility="no-hide-descendants">
        <View style={s.sun} />
        <View style={s.farMountain} />
        <View style={s.snow} />
        <View style={s.mist} />
        <View style={s.nearMountain} />
        {!compact && value.margin < 60 && <Text style={s.previewLabel}>LIVE PREVIEW</Text>}
      </View>
      {imagePreview ? <Text style={[s.imageSample, { opacity: value.imageOpacity / 100 }]}>{sample}</Text> :
      <View pointerEvents="none" onLayout={event => setCaptionHeight(event.nativeEvent.layout.height)}
        style={[s.caption, value.backgroundStyle === 'Boxed' && { left: 0, right: 0 },
          { bottom: 4 + Math.max(0, previewHeight - captionHeight - 8) * value.margin / 100 }]}>
        <View style={[s.captionBackground, value.backgroundStyle !== 'None' && { backgroundColor: colours.background },
          value.backgroundStyle === 'Boxed' && { width: '100%', borderRadius: 0 }]}>
          {value.edge === 'Outline' && outline.map(([x, y], index) => <Text key={index} accessible={false}
            allowFontScaling={false} style={[s.sample, glyph, { position: 'absolute', left: 8 + x * stroke, right: 8 - x * stroke,
              top: 3 + y * stroke, color: colours.edge }]}>{sample}</Text>)}
          <Text accessible={false} allowFontScaling={false} style={[s.sample, glyph, { color: colours.text },
            value.edge === 'Shadow' && { textShadowColor: colours.edge, textShadowRadius: 3,
              textShadowOffset: { width: 1, height: 2 } }]}>{sample}</Text>
        </View>
      </View>}
    </View>
    <ScrollView ref={list} style={s.list} contentContainerStyle={s.rows} keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator accessibilityLabel="Subtitle appearance adjustments">
      {androidSubtitleRows.map(({ key, label }, index) => {
        if (key === 'imageOpacity' && Platform.OS !== 'android') return null
        if (key === 'outlineWidth' && value.edge !== 'Outline') return null
        if ((key === 'background' || key === 'backgroundOpacity') && value.backgroundStyle === 'None') return null
        const previous = changeSubtitleStyle(value, key, -1)
        const next = changeSubtitleStyle(value, key, 1)
        const atStart = previous[key] === value[key]
        const atEnd = next[key] === value[key]
        const current = subtitleValue(value, key)
        const numeric = typeof value[key] === 'number'
        return <View key={key} style={s.row} onLayout={event => offsets.current.set(key, event.nativeEvent.layout.y)}>
          <View style={s.description}>
            <Text style={s.label}>{label}</Text>
            <Text style={s.value}>{current}</Text>
          </View>
          <Action label={numeric ? '−' : '‹'} disabled={saving || atStart}
            preferred={!entered.current && index === 0 && !atStart}
            accessibilityLabel={(numeric ? 'Decrease ' : 'Previous ') + label + ', current ' + current}
            onFocus={() => reveal(key)} onPress={() => onChange(previous)} />
          <Action label={numeric ? '+' : '›'} disabled={saving || atEnd}
            preferred={!entered.current && index === 0 && atStart && !atEnd}
            accessibilityLabel={(numeric ? 'Increase ' : 'Next ') + label + ', current ' + current}
            onFocus={() => reveal(key)} onPress={() => onChange(next)} />
        </View>
      })}
    </ScrollView>
    {!!error && <Text style={s.error} accessibilityLiveRegion="polite">{error}</Text>}
    <View style={s.footer}>
      <Action label={saving ? 'Saving…' : 'Save'} primary disabled={saving} onPress={onSave} />
      <Action label="Reset defaults" disabled={saving} onPress={onReset} />
      <Action label="Cancel" disabled={saving} onPress={onCancel} />
    </View>
  </View>
}

const s = StyleSheet.create({
  panel: { width: 560, maxWidth: '100%', backgroundColor: '#19191b', borderRadius: 18, padding: 16, gap: 9 },
  heading: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { flex: 1, color: 'white', fontSize: 22, fontWeight: '700' },
  hint: { color: '#c3c3cb', fontSize: 12, lineHeight: 17 },
  preview: { flexShrink: 0, overflow: 'hidden', borderRadius: 10, backgroundColor: '#496777',
    experimental_backgroundImage: 'linear-gradient(115deg, #e5dfc9 0%, #8aa6ae 44%, #223b52 100%)' },
  sun: { position: 'absolute', width: 42, height: 42, borderRadius: 21, left: '17%', top: 15, backgroundColor: '#fff3cc88' },
  farMountain: { position: 'absolute', left: '-8%', top: 54, width: '75%', height: 230,
    backgroundColor: '#718e96', transform: [{ rotate: '38deg' }], borderRadius: 5 },
  snow: { position: 'absolute', left: '27%', top: 44, width: 60, height: 60, backgroundColor: '#dbe5de88', transform: [{ rotate: '45deg' }] },
  mist: { position: 'absolute', left: 0, right: 0, top: 90, height: 40, backgroundColor: '#d5e5dc22' },
  nearMountain: { position: 'absolute', right: '-18%', top: 65, width: '75%', height: 250,
    backgroundColor: '#172d3b', transform: [{ rotate: '-34deg' }], borderRadius: 6 },
  imageSample: { position: 'absolute', bottom: 14, alignSelf: 'center', color: 'white', fontSize: 18,
    fontWeight: '700', textShadowColor: 'black', textShadowRadius: 3, textShadowOffset: { width: 1, height: 2 } },
  previewLabel: { position: 'absolute', top: 9, right: 10, color: '#ffffffb3', fontSize: 9, letterSpacing: 1.5 },
  caption: { position: 'absolute', left: 8, right: 8, alignItems: 'center' },
  captionBackground: { maxWidth: '100%', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 2 },
  sample: { textAlign: 'center' },
  list: { flex: 1, minHeight: 42 },
  rows: { gap: 4, paddingBottom: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: Platform.isTV ? 6 : 4,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#ffffff12' },
  description: { flex: 1, minWidth: 0, gap: 3 },
  label: { color: '#d3d3db', fontSize: 12 },
  value: { color: 'white', fontSize: 14, fontWeight: '600' },
  error: { color: '#ffd1c9', fontSize: 12, lineHeight: 17 },
  footer: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingTop: 2 },
})
