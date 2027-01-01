import type { XmltvReader } from './xmltv.ts'

// HTTP content encoding has already been decoded by fetch. Some providers serve a gzip file instead.
async function xmlBytes(body: ReadableStream<Uint8Array<ArrayBuffer>>) {
  const source = body.getReader()
  const prefix: Uint8Array<ArrayBuffer>[] = []
  let length = 0
  while (length < 2) {
    const part = await source.read()
    if (part.done) break
    if (part.value.length) prefix.push(part.value)
    length += part.value.length
  }
  const bytes = new ReadableStream<Uint8Array<ArrayBuffer>>({
    async pull(controller) {
      if (prefix.length) return controller.enqueue(prefix.shift()!)
      const part = await source.read()
      if (part.done) controller.close()
      else controller.enqueue(part.value)
    },
    cancel() { return source.cancel() }
  })
  if (prefix[0]?.[0] !== 0x1f || (prefix[0]?.[1] ?? prefix[1]?.[0]) !== 0x8b) return bytes
  if (typeof DecompressionStream === 'undefined') {
    await bytes.cancel()
    throw new Error('Compressed guide unsupported')
  }
  return bytes.pipeThrough(new DecompressionStream('gzip'))
}

export const readWebXmltv: XmltvReader = async (url, signal, accept) => {
  const response = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', signal })
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw new Error('Guide unavailable')
  }
  const reader = (await xmlBytes(response.body)).getReader()
  const decoder = new TextDecoder()
  let total = 0
  let lastYield = Date.now()
  try {
    while (!signal.aborted) {
      const part = await reader.read()
      if (part.done) {
        accept(decoder.decode())
        return
      }
      total += part.value.byteLength
      if (total > 128 * 1024 * 1024) throw new Error('Guide too large')
      for (let i = 0; i < part.value.length && !signal.aborted; i += 65536) {
        accept(decoder.decode(part.value.subarray(i, i + 65536), { stream: true }))
        if (Date.now() - lastYield >= 16) {
          await new Promise(resolve => setTimeout(resolve, 0))
          lastYield = Date.now()
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}
