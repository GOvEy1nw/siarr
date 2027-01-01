import { useState } from 'react'

type Protocol = 'https' | 'http'

export function serverInput(value: string, selected: Protocol = 'https') {
  const text = value.trim()
  const prefix = /^(https?):\/\//i.exec(text)
  const protocol: Protocol = prefix ? (prefix[1].toLowerCase() === 'http' ? 'http' : 'https') : selected
  const address = text.slice(prefix?.[0].length ?? 0)
  // Never reinterpret an unsupported or duplicated scheme as a hostname.
  const invalid = /^(?:\/|[a-z][\w+.-]*:\/)/i.test(address)
  return { protocol, address, server: address && !invalid ? protocol + '://' + address : '' }
}

export function useServerAddress() {
  const [input, setInput] = useState(() => serverInput(''))
  return {
    ...input,
    setServer: (value: string) => setInput(current => serverInput(value, current.protocol)),
    resetServer: () => setInput(serverInput('')),
    toggleProtocol: () => setInput(current => serverInput(current.address, current.protocol === 'https' ? 'http' : 'https'))
  }
}
