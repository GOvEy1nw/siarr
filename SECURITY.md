# Security Overview

Siarr is a self-hosted client: it contains **no hardcoded servers, API keys, or telemetry endpoints** and communicates only with the Jellyfin server and optional IPTV provider configured by the user.

## Transport Security

- **HTTPS by Default:** The sign-in screen defaults to `https://`. On Android and iOS, remote (non-LAN / non-Tailscale) Jellyfin and Siarr Manager API connections require HTTPS; plain `http://` is permitted for local LAN/Tailscale servers and direct IPTV streams, with explicit UI warnings whenever credentials are entered over `http://`.
- **Server Identity Pinning & Redirect Blocking:** Before sending a saved session token, Siarr verifies `/System/Info/Public` `ServerId` against the pinned server identity. Automatic HTTP redirect following is disabled on authenticated Jellyfin and Siarr Manager requests across Android, iOS, and Smart TV web builds so `Authorization` headers cannot be redirected cross-origin.
- **Siarr Manager Isolation:**
  - All `/SiarrLayout/v1/*` endpoints execute on the authenticated Jellyfin server origin.
  - Seerr API keys and session cookies remain strictly on the server; the client receives only numeric user/permission metadata and pins mutating requests with `X-Siarr-Seerr-User`.
  - Remote public Jellyfin servers are blocked from pushing private/loopback/link-local managed IPTV or XMLTV addresses (remote-to-LAN SSRF protection).
  - IPTV (`player_api.php`, `xmltv.php`, and live streams) uses a dedicated cookie-free HTTP client that never attaches Jellyfin `Authorization` headers.

## Local Credential & Cache Protection

| Platform | Saved Jellyfin Tokens & Manual IPTV Logins | EPG / XMLTV Database | External Players & Artwork Cache |
| :--- | :--- | :--- | :--- |
| **Android & Android TV** | `AndroidKeyStore` 256-bit `AES-GCM` with per-scope AAD in `noBackupFilesDir` (`allowBackup="false"`). Optional hardware-backed `HMAC-SHA256` Profile PIN + `FLAG_SECURE` on Android TV (3 failed attempts wipe the saved token). | XMLTV URL kept in RAM only; channel catalogue encrypted with `AndroidKeyStore` `AES-256-GCM` in `noBackupFilesDir`. | External players receive a temporary read-only `ProxyFileDescriptor` `content://` URI — never the server URL or token. Artwork cache strips credential query params and hashes filenames. |
| **iOS & iPadOS** | iOS Keychain (`kSecAttrAccessibleWhenUnlockedThisDeviceOnly` — excluded from iCloud sync and device backups), purged automatically on fresh reinstall. | XMLTV URL kept in RAM only; channel catalogue encrypted with Keychain-backed `AES-256-CBC` + `HMAC-SHA256` in a backup-excluded container. | Ephemeral URL sessions (`URLCache = nil`, no shared cookies, redirects blocked); artwork disk cache hashes filenames and strips credential params. |
| **Samsung Tizen & LG WebOS** | Encrypted in IndexedDB via `WebCrypto` `AES-GCM` when available; on packaged `file://` Smart TV WebViews where `SubtleCrypto` is disabled by the OS, tokens fall back to app-sandboxed TV WebView storage under SHA-256 hashed keys. | Guide owner and source keys are irreversibly SHA-256 hashed; IPTV passwords are never written to IndexedDB (managed IPTV credentials stay in RAM only). | Strict Content-Security-Policy (`CSP`), `no-referrer` meta policy, and token-redacting diagnostic logs. |

## Reporting a Vulnerability

If you discover a security issue, please report it privately via GitHub Security Advisories on this repository rather than opening a public issue with exploit details, and redact any personal server URLs, tokens, or IPTV credentials from logs.
