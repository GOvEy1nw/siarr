import React, { useEffect, useRef, useState } from 'react'
import { findNodeHandle, NativeModules, View, type StyleProp, type ViewStyle } from 'react-native'
import type { Stream } from '@siarr/playback'

export const mpvAvailable = NativeModules.SiarrMpv?.available === true

export type MpvControls = { seek: (time: number) => void; boost: () => Promise<boolean> }

type Props = {
  stream: Stream
  style: StyleProp<ViewStyle>
  paused: boolean
  rate: number
  resizeMode: string
  buffer: number
  start: number
  onOutput: (description: string) => void
  controls: React.RefObject<MpvControls | null>
  onReady: (duration: number, width: number, height: number) => void
  onProgress: (time: number, paused: boolean, buffer: number, buffering: boolean) => void
  onEnd: () => void
  onFallback: () => void
}

export function MpvSurface(props: Props) {
  const host = useRef<View>(null)
  // During a track handoff the replacement native host may mount after the effect.
  const [mounted, setMounted] = useState(false)
  const current = useRef(props)
  current.current = props
  const { stream, paused, rate, resizeMode, controls } = props

  useEffect(() => {
    if (!mounted) return
    const id = findNodeHandle(host.current)
    const bridge = NativeModules.SiarrMpv
    if (!id || !bridge) { current.current.onFallback(); return }
    let active = true
    let ready = false
    let lastOutput = 0
    let lastGain = -1
    let timer: ReturnType<typeof setTimeout>
    const fail = () => {
      if (!active) return
      active = false
      current.current.onFallback()
    }
    const deadline = setTimeout(fail, 12000)
    const apply = (time: number) => {
      const { paused, rate, resizeMode } = current.current
      if (active) bridge.controls(id, paused, rate, resizeMode === 'cover' ? 1 : resizeMode === 'stretch' ? 2 : 0, time)
    }
    async function poll() {
      const sample: number[] | null = await bridge.sample(id)
      if (!active) return
      if (!sample || sample[0] === -1) return fail()
      const [state, time, duration, width, height, ahead, waiting, output, held, boost, passthrough] = sample
      if (state === 2) {
        if (!ready) return fail()
        current.current.onEnd()
        return
      }
      if (state === 1) {
        if (output !== lastOutput || boost !== lastGain) {
          lastGain = boost
          lastOutput = output
          const name = output < 0 ? (output === -2 ? 'E-AC-3' : 'AC-3') +
            (passthrough ? ' passthrough' : ' 5.1 · 640 kbps') : output === 2 ? 'PCM stereo' : 'PCM · ' + output + ' ch'
          current.current.onOutput(name + (boost ? ' · Centre +' + boost + ' dB' : ''))
        }
        if (!ready) {
          ready = true
          clearTimeout(deadline)
          current.current.onReady(duration, width, height)
        }
        current.current.onProgress(time, !!held, time + ahead, !!waiting)
      }
      timer = setTimeout(() => { void poll().catch(fail) }, ready ? 250 : 80)
    }
    async function start() {
      const { nativeSource } = stream
      const ok = await bridge.open(id, nativeSource.uri, nativeSource.headers.Authorization, stream.mpvContainer,
        current.current.start, current.current.paused, current.current.buffer, stream.mpvAudio, stream.selection.audio, stream.mpvHardwareOnly)
      if (!active) return
      if (!ok) return fail()
      controls.current = { seek: apply, boost: () => bridge.boost(id) }
      apply(-1)
      await poll()
    }
    void start().catch(fail)
    return () => {
      active = false
      clearTimeout(timer)
      clearTimeout(deadline)
      controls.current = null
      bridge.release(id)
    }
  }, [mounted, stream, controls])

  useEffect(() => { controls.current?.seek(-1) }, [paused, rate, resizeMode, controls])
  return <View ref={host} collapsable={false} style={props.style}
    onLayout={({ nativeEvent: { layout } }) => { if (layout.width && layout.height) setMounted(true) }} />
}
