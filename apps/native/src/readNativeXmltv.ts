import { NativeModules } from 'react-native'
import type { XmltvReader } from '@siarr/playback/src/xmltv'

let sequence = 0

export const readNativeXmltv: XmltvReader = async (url, signal, accept) => {
  const transport = NativeModules.SiarrXmltv
  const id = String(++sequence)
  const close = () => { void transport.close(id).catch(() => {}) }
  if (signal.aborted || !transport) throw new Error('Guide unavailable')
  signal.addEventListener('abort', close)
  try {
    await transport.open(id, url)
    while (!signal.aborted) {
      const chunk = await transport.read(id)
      if (chunk === null) return
      if (!signal.aborted) accept(chunk)
    }
  } finally {
    signal.removeEventListener('abort', close)
    close()
  }
}
