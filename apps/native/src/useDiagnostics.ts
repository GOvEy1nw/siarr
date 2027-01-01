import { useEffect, useRef, useState } from 'react'
import { DeviceEventEmitter, findNodeHandle, NativeModules, Platform, type View } from 'react-native'
import type { Client } from '@siarr/playback'
import type { CrashReason, NavigationPress } from '@siarr/playback/src/diagnostics'

type Options = { session: number; debug: boolean; reports: boolean; pending?: CrashReason }
type Action = 'start' | 'stop' | 'debug' | 'reports' | 'dismiss'
const native = Platform.isTV && Platform.OS === 'android' && NativeModules.SiarrDiagnostics

let latest: NavigationPress | undefined

export function navigationPress(key: string) {
  if (!latest || latest.key !== key) return
  const press = latest
  latest = undefined
  if (native.uptime() - press.start < 5000) return press
}

export function navigationAction(press: NavigationPress | undefined, action: NavigationPress['action']) {
  if (!press) return
  press.action = action
  press.accepted = native.uptime()
}

export function navigationMotion(press: NavigationPress | undefined, view: View | null, distance: number) {
  if (!press) return
  press.animation = native.uptime()
  const tag = findNodeHandle(view)
  if (tag) native.motion(press.id, tag, press.action === 'row', Math.abs(distance))
}

export function navigationTime() { return native.uptime() as number }

export function useDiagnostics(client: Client | undefined) {
  const [state, setState] = useState<{ owner: Client; options: Options; prompt: boolean }>()
  const current = useRef<Client | undefined>(undefined)
  async function configure(owner: Client, action: Action) {
    const options: Options = await native.configure(owner.iptvProfile, action)
    if (current.current !== owner) return
    owner.diagnostics.setDebug(options.debug)
    setState({ owner, options, prompt: action === 'start' && !!options.pending })
  }
  useEffect(() => {
    if (!native || !client) return
    current.current = client
    client.diagnostics.record('session')
    void configure(client, 'start').catch(() => {})
    return () => {
      current.current = undefined
      client.diagnostics.stop()
      setState(undefined)
      void native.configure(client.iptvProfile, 'stop').catch(() => {})
    }
  }, [client])
  const session = state?.owner === client ? state?.options.session : undefined
  useEffect(() => {
    if (!session || !client) return
    const sub = DeviceEventEmitter.addListener('siarrNavigation', (event: NavigationPress & { session: number; stage?: string }) => {
      if (event.session !== session) return
      if (event.stage) client.diagnostics.mark(event.id, event.stage, event.time)
      else latest = client.diagnostics.press({ ...event, js: navigationTime() })
    })
    return () => { sub.remove(); latest = undefined }
  }, [client, session])
  if (!client || state?.owner !== client) return
  return {
    ...state.options,
    prompt: state.prompt,
    prompted: () => setState(value => value && { ...value, prompt: false }),
    update: (action: 'debug' | 'reports' | 'dismiss') => configure(client, action),
    preview: (crash?: CrashReason) => client.diagnostics.preview(NativeModules.SiarrCodecs.versionCode, Number(Platform.Version), crash)
  }
}

export type Diagnostics = NonNullable<ReturnType<typeof useDiagnostics>>
