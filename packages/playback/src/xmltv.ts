import { SaxesParser } from 'saxes'

export type Programme = { start: number; stop: number; title: string; subtitle?: string; description?: string }
export type XmltvReader = (url: string, signal: AbortSignal, accept: (chunk: string) => void) => Promise<void>

function xmlTime(raw: string) {
  const m = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)?(?:\s*([+-])(\d\d)(\d\d)|\s*Z)?$/.exec(raw)
  if (!m) return NaN
  const offset = m[7] ? (m[7] === '-' ? -1 : 1) * (+m[8] * 60 + +m[9]) : 0
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5] - offset, Number(m[6] ?? 0))
}

// Filter before retaining any programme text. Publish only after a complete XML document.
export function guideParser(ids: Set<string>, now = Date.now(), margin = 0) {
  const parser = new SaxesParser({ position: false, xmlns: false } as const)
  const guide = new Map<string, Programme[]>()
  let depth = 0
  let channel = ''
  let entry: Programme | undefined
  let field = ''
  let value = ''
  let count = 0
  let chars = 0
  let unparsed = 0
  function invalid(): never { throw new Error('Unsupported XMLTV guide') }
  parser.on('error', invalid)
  parser.on('doctype', declaration => {
    // Some providers reference xmltv.dtd. Never resolve it or accept entity declarations.
    if (declaration.includes('[')) invalid()
  })
  parser.on('opentag', tag => {
    unparsed = 0
    if (++depth > 32 || (depth === 1 && tag.name !== 'tv')) invalid()
    if (depth === 2 && tag.name === 'programme') {
      channel = (tag.attributes.channel || '').trim().toLowerCase()
      if (!ids.has(channel)) return
      const start = xmlTime(tag.attributes.start || '')
      const stop = xmlTime(tag.attributes.stop || '')
      if (stop > now - margin && stop > start && start < now + 86_400_000 + margin) {
        entry = { start, stop, title: '' }
      }
    } else if (depth === 3 && entry && (tag.name === 'title' || tag.name === 'sub-title' || tag.name === 'desc')) {
      field = tag.name
      value = ''
    }
  })
  function append(chunk: string) {
    if (field) value = (value + chunk).slice(0, field === 'desc' ? 1200 : 256)
  }
  parser.on('text', append)
  parser.on('cdata', append)
  parser.on('closetag', () => {
    unparsed = 0
    if (depth === 3 && entry && field) {
      if (field === 'title' && !entry.title) entry.title = value.trim()
      if (field === 'sub-title' && !entry.subtitle) entry.subtitle = value.trim() || undefined
      if (field === 'desc' && !entry.description) entry.description = value.trim()
      field = ''
    }
    if (depth === 2 && entry) {
      if (entry.title) {
        chars += entry.title.length + (entry.subtitle?.length ?? 0) + (entry.description?.length ?? 0)
        // ponytail: cap the in-memory TV guide -> page very large lineups from a disk index.
        if (++count > 120_000 || chars > 16_000_000) invalid()
        const entries = guide.get(channel) ?? []
        entries.push(entry)
        guide.set(channel, entries)
      }
      entry = undefined
    }
    depth--
  })
  return {
    write(chunk: string) {
      for (let i = 0; i < chunk.length; i += 65536) {
        unparsed += Math.min(65536, chunk.length - i)
        if (unparsed > 1_048_576) invalid()
        parser.write(chunk.slice(i, i + 65536))
      }
    },
    finish() {
      parser.close()
      for (const entries of guide.values()) entries.sort((a, b) => a.start - b.start)
      return guide
    }
  }
}
