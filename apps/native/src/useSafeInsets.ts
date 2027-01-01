import React, { createContext, useContext, useEffect, useRef, useState } from 'react'
import { NativeEventEmitter, NativeModules, Platform } from 'react-native'

export type SafeInsets = { top: number; bottom: number; left: number; right: number }

const zero: SafeInsets = { top: 0, bottom: 0, left: 0, right: 0 }
const SafeInsetsContext = createContext<SafeInsets>(zero)

function insetsBridge() {
  if (Platform.isTV) return undefined
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') return undefined
  return NativeModules.SiarrInsets
}

function initialInsets(): SafeInsets {
  const raw = insetsBridge()?.getConstants?.()
  if (raw && typeof raw.top === 'number') {
    return { top: raw.top, bottom: raw.bottom ?? 0, left: raw.left ?? 0, right: raw.right ?? 0 }
  }
  return zero
}

export function isAndroidTablet(): boolean {
  if (Platform.OS !== 'android' || Platform.isTV) return false
  return NativeModules.SiarrInsets?.getConstants?.()?.isTablet === true
}

export function isAndroidPiPSupported(): boolean {
  if (Platform.OS !== 'android' || Platform.isTV) return false
  return NativeModules.SiarrInsets?.getConstants?.()?.pipSupported === true
}

export function enterAndroidPiP(width?: number, height?: number): Promise<boolean> {
  if (!isAndroidPiPSupported()) return Promise.resolve(false)
  return NativeModules.SiarrInsets.enterPictureInPicture(width ?? 16, height ?? 9).catch(() => false)
}

export function setAndroidAutoPiP(enabled: boolean, width?: number, height?: number) {
  if (!isAndroidPiPSupported()) return
  NativeModules.SiarrInsets.setAutoPiP?.(enabled, width ?? 16, height ?? 9)
}

let immersiveOwners = 0

export function useImmersivePlayback(active: boolean) {
  useEffect(() => {
    if (!active || Platform.OS !== 'android' || Platform.isTV) return
    const bridge = NativeModules.SiarrInsets
    if (!bridge?.setImmersive) return
    immersiveOwners += 1
    if (immersiveOwners === 1) bridge.setImmersive(true)
    return () => {
      immersiveOwners = Math.max(0, immersiveOwners - 1)
      if (immersiveOwners === 0) bridge.setImmersive(false)
    }
  }, [active])
}

export function usePictureInPicture(onDismiss?: () => void): boolean {
  const [inPiP, setInPiP] = useState(false)
  const dismissRef = useRef(onDismiss)
  dismissRef.current = onDismiss
  useEffect(() => {
    if (Platform.OS !== 'android' || Platform.isTV) return
    const bridge = NativeModules.SiarrInsets
    if (!bridge) return
    const emitter = new NativeEventEmitter(bridge)
    const sub = emitter.addListener('SiarrPiPChanged', (payload?: { inPiP?: boolean; dismissed?: boolean }) => {
      setInPiP(payload?.inPiP === true)
      if (payload?.dismissed) dismissRef.current?.()
    })
    return () => sub.remove()
  }, [])
  return inPiP
}

export function SafeInsetsProvider({ children }: { children: React.ReactNode }) {
  const [insets, setInsets] = useState<SafeInsets>(initialInsets)
  useEffect(() => {
    const bridge = insetsBridge()
    if (!bridge) return
    let alive = true
    const apply = (next: SafeInsets | undefined) => {
      if (!alive || !next) return
      setInsets(old => old.top === next.top && old.bottom === next.bottom &&
        old.left === next.left && old.right === next.right ? old : next)
    }
    void bridge.getInsets?.().then(apply).catch(() => {})
    const emitter = new NativeEventEmitter(bridge)
    const sub = emitter.addListener('SiarrSafeAreaInsets', apply)
    return () => { alive = false; sub.remove() }
  }, [])
  return React.createElement(SafeInsetsContext.Provider, { value: insets }, children)
}

export function useSafeInsets() {
  return useContext(SafeInsetsContext)
}
