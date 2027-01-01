import type { IptvStorage } from '@siarr/playback/src/iptvPreferences'
import { sha256Hex } from './sha256'

type EncryptedRecord = { key: CryptoKey; iv: Uint8Array<ArrayBuffer>; ciphertext: ArrayBuffer }
type PlainRecord = { plain: string }
type RecordData = EncryptedRecord | PlainRecord

const localPrefix = 'siarr.acc.'

function hasSubtleCrypto() {
  return typeof window !== 'undefined' && !!window.crypto?.subtle
}

async function storageKey(scope: string) {
  return 'k1.' + await sha256Hex('siarr.account.v1:' + scope)
}

// IndexedDB can clone a non-exportable CryptoKey. On Tizen file:// origins
// (Chromium M63) where SubtleCrypto is unavailable, fall back to plain IndexedDB
// or localStorage so accounts, settings, and hub caches still survive restarts.
function transaction<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('Account storage unavailable'))
    const open = indexedDB.open('siarr-accounts', 1)
    open.onupgradeneeded = () => {
      if (!open.result.objectStoreNames.contains('records')) {
        open.result.createObjectStore('records')
      }
    }
    open.onerror = open.onblocked = () => reject(new Error('Account storage unavailable'))
    open.onsuccess = () => {
      const db = open.result
      try {
        const tx = db.transaction('records', mode)
        tx.onabort = () => reject(tx.error)
        const request = operation(tx.objectStore('records'))
        tx.oncomplete = () => resolve(request.result)
      } catch (error) { reject(error) }
      finally { db.close() }
    }
  })
}

export const webAccountStorage: IptvStorage = {
  async read(scope) {
    const hashed = await storageKey(scope)
    try {
      let record = await transaction<RecordData | undefined>('readonly', store => store.get(hashed))
      if (!record) {
        // Migrate legacy unhashed scope key if present.
        record = await transaction<RecordData | undefined>('readonly', store => store.get(scope))
      }
      if (!record) return null
      if ('plain' in record) return record.plain
      if (!hasSubtleCrypto()) return null
      const data = await crypto.subtle.decrypt({
        name: 'AES-GCM', iv: record.iv, additionalData: new TextEncoder().encode(scope)
      }, record.key, record.ciphertext)
      return new TextDecoder().decode(data)
    } catch {
      try {
        return localStorage.getItem(localPrefix + hashed) ?? localStorage.getItem(localPrefix + scope)
      } catch { return null }
    }
  },
  async write(scope, value) {
    const hashed = await storageKey(scope)
    if (value === null) {
      try { await transaction('readwrite', store => store.delete(hashed)) } catch { /* fall through */ }
      try { await transaction('readwrite', store => store.delete(scope)) } catch { /* fall through */ }
      try {
        localStorage.removeItem(localPrefix + hashed)
        localStorage.removeItem(localPrefix + scope)
      } catch { /* ignore */ }
      return
    }
    try {
      if (hasSubtleCrypto()) {
        const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
        const iv = crypto.getRandomValues(new Uint8Array(12))
        const ciphertext = await crypto.subtle.encrypt({
          name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(scope)
        }, key, new TextEncoder().encode(value))
        await transaction('readwrite', store => store.put({ key, iv, ciphertext }, hashed))
      } else {
        await transaction('readwrite', store => store.put({ plain: value }, hashed))
      }
      try { await transaction('readwrite', store => store.delete(scope)) } catch { /* ignore */ }
      try {
        localStorage.removeItem(localPrefix + hashed)
        localStorage.removeItem(localPrefix + scope)
      } catch { /* ignore */ }
    } catch {
      try {
        localStorage.setItem(localPrefix + hashed, value)
        localStorage.removeItem(localPrefix + scope)
      } catch { /* ignore */ }
    }
  }
}
