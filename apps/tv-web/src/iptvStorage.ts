import { profileGuides } from '@siarr/playback/src/accounts'
import { sha256Hex } from './sha256'

// Hash before forming a storage key so URLs and provider account names stay out of it.
async function key(scope: string) {
  return 'siarr.iptv.' + await sha256Hex('siarr.iptv.v1:' + scope)
}

// Neither the provider login nor a Jellyfin session token is passed to this adapter.
export const webGuideStorage = profileGuides({
  async read(scope) {
    try { return localStorage.getItem(await key(scope)) } catch { return null }
  },
  async write(scope, value) {
    const id = await key(scope)
    try {
      if (value === null) localStorage.removeItem(id)
      else localStorage.setItem(id, value)
    } catch { /* ignore quota failures on restricted TV webviews */ }
  }
}, key)
