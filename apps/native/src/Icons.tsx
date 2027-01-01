import React from 'react'
import { ActivityIndicator, Image, Platform, requireNativeComponent, StyleSheet, Text, UIManager, View, type StyleProp, type ViewStyle } from 'react-native'

export type IconName =
  | 'settings' | 'play' | 'play_arrow' | 'pause' | 'rewind' | 'forward' | 'prev' | 'next'
  | 'restart' | 'trailer' | 'more' | 'heart' | 'check' | 'star' | 'clock' | 'home' | 'tv'
  | 'user' | 'search' | 'arrow' | 'arrow_right' | 'chevron_down' | 'shuffle' | 'info' | 'captions' | 'volume' | 'queue'
  | 'video' | 'eye' | 'eye_off' | 'skip_circle' | 'rt_fresh' | 'rt_rotten' | 'gear'

const fallbackGlyphs: Record<IconName, string> = {
  settings: '⚙︎', play: '▶', play_arrow: '▶', pause: '❚❚', rewind: '«', forward: '»',
  prev: '⏮', next: '⏭', restart: '↺', trailer: '▶', more: '⋮', heart: '♥', check: '✓',
  star: '★', clock: '◷', home: '⌂', tv: 'TV', user: '○', search: '⌕', arrow: '→', arrow_right: '→', chevron_down: '▾',
  shuffle: '⇄', info: 'ⓘ', captions: 'CC', volume: '♪', queue: '≡', video: '▣',
  eye: '◉', eye_off: '○', skip_circle: '↻', rt_fresh: '🍅', rt_rotten: '🍅', gear: '⚙︎'
}

function nativeView<P>(name: string, ios = false) {
  return (Platform.OS === 'android' || (ios && Platform.OS === 'ios')) && UIManager.getViewManagerConfig?.(name)
    ? requireNativeComponent<P>(name)
    : undefined
}

const NativeIcon = nativeView<{ name: IconName; tintColor?: string; style?: StyleProp<ViewStyle> }>('SiarrIcon', true)
const NativeLoadingLogo = nativeView<{ color?: string; animate?: boolean; style?: StyleProp<ViewStyle> }>('SiarrLoadingLogo', true)
const NativeLogo = nativeView<{ uri: string; align?: 'start' | 'center' | 'end'; onLogoError?: () => void; style?: StyleProp<ViewStyle> }>('SiarrLogo')
const NativeBackdrop = nativeView<{ uri?: string; dim?: number; style?: StyleProp<ViewStyle> }>('SiarrBackdrop')
const NativePillIcon = nativeView<{ iconKey: string; tintColor?: string; style?: StyleProp<ViewStyle> }>('SiarrPillIcon')
const NativeImage = nativeView<{ uri?: string; resizeMode?: 'cover' | 'contain'; onImageError?: () => void; style?: StyleProp<ViewStyle> }>('SiarrImage')
const NativeFadeMask = nativeView<{ style?: StyleProp<ViewStyle>; children?: React.ReactNode }>('SiarrFadeMask', true)

export function SiarrIcon({ name, size = 14, color = '#f2f2f2', tint = true, style }: {
  name: IconName; size?: number; color?: string; tint?: boolean; style?: StyleProp<ViewStyle>
}) {
  if (NativeIcon) {
    return <NativeIcon name={name} tintColor={tint ? color : undefined} style={[{ width: size, height: size }, style]} />
  }
  return <Text accessible={false} style={[{ fontSize: size, lineHeight: Math.round(size * 1.15), color, textAlign: 'center' }]}>
    {fallbackGlyphs[name]}
  </Text>
}

export function SiarrLoadingLogo({ width = 160, height = 48, color = '#f2f2f2', animate = true }: {
  width?: number; height?: number; color?: string; animate?: boolean
}) {
  if (NativeLoadingLogo) {
    return <View accessible accessibilityLabel={animate ? 'Loading' : 'Siarr'} accessibilityRole={animate ? 'progressbar' : 'image'} style={{ width, height }}>
      <NativeLoadingLogo color={color} animate={animate} style={StyleSheet.absoluteFill} />
    </View>
  }
  return <View style={{ alignItems: 'center', gap: 10 }}>
    <Text style={{ fontSize: Math.round(height * 0.75), fontWeight: '700', letterSpacing: 4, color }}>siarr</Text>
    {animate && <ActivityIndicator color={color} />}
  </View>
}

export function SiarrTrimmedLogo({ uri, title, width = 240, height = 32, align = 'start', onError }: {
  uri: string; title: string; width?: number; height?: number; align?: 'start' | 'center' | 'end'; onError: () => void
}) {
  if (NativeLogo) {
    return <View accessible accessibilityLabel={title} style={{ width, height }}>
      <NativeLogo uri={uri} align={align} onLogoError={onError} style={StyleSheet.absoluteFill} />
    </View>
  }
  return <Image source={{ uri }} resizeMode="contain" accessibilityLabel={title}
    style={{ width, height }} onError={onError} />
}

export function SiarrFeatheredBackdrop({ uri, dim = 0.55, style }: {
  uri?: string; dim?: number; style?: StyleProp<ViewStyle>
}) {
  if (!uri) return null
  if (NativeBackdrop) {
    return <View pointerEvents="none" style={style}>
      <NativeBackdrop uri={uri} dim={dim} style={StyleSheet.absoluteFill} />
    </View>
  }
  return <View pointerEvents="none" style={style}>
    <Image key={uri} fadeDuration={450} style={[StyleSheet.absoluteFill, { opacity: 1 - dim }]} source={{ uri }} resizeMode="cover" accessible={false} />
  </View>
}

export function SiarrPillIcon({ iconKey, fallback, size = 16, color = '#f2f2f2', style }: {
  iconKey?: string; fallback?: string; size?: number; color?: string; style?: StyleProp<ViewStyle>
}) {
  if (!iconKey && !fallback) return null
  if (NativePillIcon && iconKey) {
    return <NativePillIcon iconKey={iconKey} tintColor={color} style={[{ width: size, height: size }, style]} />
  }
  return <Text accessible={false} style={{ fontSize: size - 1, lineHeight: Math.round(size * 1.15), color }}>{fallback ?? ''}</Text>
}

export function SiarrArtImage({ uri, resizeMode = 'cover', style, onError }: {
  uri: string; resizeMode?: 'cover' | 'contain'; style?: StyleProp<ViewStyle>; onError?: () => void
}) {
  if (NativeImage) {
    return <NativeImage uri={uri} resizeMode={resizeMode} onImageError={onError} style={style} />
  }
  return <Image source={{ uri }} resizeMode={resizeMode} fadeDuration={Platform.isTV ? 0 : undefined}
    style={style as any} accessible={false} onError={onError} />
}

export function SiarrBottomFade({ style, children }: { style?: StyleProp<ViewStyle>; children?: React.ReactNode }) {
  if (NativeFadeMask) {
    return <NativeFadeMask style={style}>{children}</NativeFadeMask>
  }
  return <View style={style}>{children}</View>
}

export const hasNativeBottomFade = !!NativeFadeMask
