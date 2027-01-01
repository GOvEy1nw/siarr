# Siarr

A fast, multi-platform Jellyfin client built for **Android TV**, **Android Mobile & Tablet**, **iOS & iPadOS**, **Samsung Tizen**, and **LG WebOS**.

Siarr works out of the box with any standard Jellyfin server and optionally pairs with **[Siarr Manager](https://github.com/GOvEy1nw/siarr-manager)** for server-managed hub layouts, Seerr-powered **Discover** & media requests, and managed **Live TV (IPTV)**.

---

## Screenshots

### 10-Foot TV (Android TV, Samsung Tizen & LG WebOS)

| Home Hub | Library Poster Wall |
| :---: | :---: |
| ![Siarr TV Home Hub](docs/screenshots/tv-home.png) | ![Siarr TV Library Poster Wall](docs/screenshots/tv-library.png) |
| **Series Details & Episodes** | **Movie Details & Similar** |
| ![Siarr TV Series Details](docs/screenshots/tv-series.png) | ![Siarr TV Movie Details](docs/screenshots/tv-details.png) |
| **Live TV & EPG Guide** | **Split-Section Search** |
| ![Siarr TV Live TV Guide](docs/screenshots/tv-livetv.png) | ![Siarr TV Search](docs/screenshots/tv-search.png) |

### Mobile & Tablet (iOS, iPadOS & Android)

| Library & Categories | Series & Episodes | Live TV & EPG |
| :---: | :---: | :---: |
| <img src="docs/screenshots/mobile-library.png" alt="Siarr Mobile Library" width="240" /> | <img src="docs/screenshots/mobile-series.png" alt="Siarr Mobile Series" width="240" /> | <img src="docs/screenshots/mobile-livetv.png" alt="Siarr Mobile Live TV" width="240" /> |

---

## Features

- **Modern Interface Across TV & Mobile:**
  - **10-Foot TV UI (Android TV, Samsung Tizen, LG WebOS):** Pinned-edge modern hub rows with wide active thumbnails, centered poster walls with genre & sort controls, smooth Bayer-dithered dynamic artwork colour backdrops, configurable `On` / `Off` animations, and household Profile PIN protection on Android TV.
  - **Touch UI (iOS, iPadOS, Android Phone & Tablet):** Compact bottom navigation bar, inline Library & Categories dropdowns, pull-to-refresh, tap-to-expand synopses, and swipe-driven fullscreen Live TV channel switching.
  - **Instant Library State & Split Search:** Watched status and Continue Watching rows update immediately after playback; Search filters by individual libraries and Discover, splitting results into Movies, Shows, Episodes, and Discover.
- **Direct Play & Codec Support:**
  - Hardware-accelerated **H.264**, **HEVC (8/10-bit)**, and **AV1** decoding (with software `dav1d` AV1 fallback on Android).
  - **HDR10**, **HDR10+**, **HLG**, and **Dolby Vision** (including optional on-device Profile 7 → 8.1 base-layer conversion via `libdovi` on Android).
  - Multi-channel **AAC**, **AC-3**, **E-AC-3**, **FLAC**, **DTS**, and **TrueHD** audio handling, with optional on-device FFmpeg stereo downmix, dialogue boost (0–12 dB), and AC-3 5.1 transcoding on Android.
  - Styled **ASS/SSA** (`libass` on Android), embedded **PGS** bitmap subtitles, adjustable caption styling & HDR subtitle profiles, and configurable skip/binge controls (`Off` / `Ask` / `Auto`).
- **Live TV (Xtream Codes & XMLTV):**
  - Configure directly on device or sync automatically from **Siarr Manager**, with encrypted channel catalogue caching, background EPG refresh, custom channel group pills, favourites, 16:9 inline preview, and mini-guide overlay.
  - Powered by **Media3 / ExoPlayer** on Android, **KSPlayer (Metal)** on iOS/iPadOS, **Samsung AVPlay** (defaulting to MPEG-TS) on Tizen, and native media/HLS on LG WebOS.
- **Unified Artwork Cache:**
  - Standardized WebP artwork requests (`280×420` posters, `747×420` wide/episode thumbs, `1344×756` backdrops, quality `75`) paired with a configurable rolling on-device disk cache and background pre-caching.
- **Built-in GitHub Release Updates:**
  - Checks [GitHub Releases](https://github.com/GOvEy1nw/siarr/releases) every 12 hours (and on demand under **Settings → About → About Siarr**) with an unobtrusive update dot on the Settings icon.

---

## Installation & Updates

Download the latest release package for your platform from **[GitHub Releases](https://github.com/GOvEy1nw/siarr/releases/latest)**:

| Platform | Release Asset | Installation | In-App Updates |
| :--- | :--- | :--- | :--- |
| **Android TV, Phone & Tablet** | `siarr-android.apk` | Single universal APK (auto-detects TV vs touch UI). Sideload via ADB, Downloader, or file manager. | **One-click self-update:** Downloads the signed APK from GitHub Releases and launches Android's package installer directly. |
| **iOS & iPadOS** | `siarr-ios.ipa` | Unsigned IPA for sideloading via **SideStore** or **AltStore** (or add our source feed below), or build directly from Xcode. | **SideStore / AltStore deep-links:** Notifies in-app and opens one-tap `sidestore://` or `altstore://` install links. |
| **Samsung Tizen (5.0+)** | `siarr-tizen.wgt` | Unsigned WGT package — re-sign with your Samsung TV certificate profile and install via `apps2samsung` or Tizen Studio CLI. | **Update notifications:** Shows release badge, changelog, and release URL in **About Siarr**. |
| **LG WebOS** | `siarr-lg.ipk` | Install via [webOS Dev Manager](https://github.com/webosbrew/dev-manager-desktop), `ares-install`, or Homebrew Channel. | **Update notifications:** Shows release badge, changelog, and release URL in **About Siarr**. |

### AltStore / SideStore Source (iOS & iPadOS)

Add this source URL in SideStore or AltStore to install and receive Siarr updates automatically:

```text
https://raw.githubusercontent.com/GOvEy1nw/siarr/main/altstore-source.json
```

---

## Repository Layout

| Path | Description |
| :--- | :--- |
| `packages/playback` | Shared TypeScript core: Jellyfin auth & Quick Connect, hub/detail caching, playback & track negotiation, binge/segment controls, Seerr Discover client, IPTV/XMLTV state, and GitHub Release updater. |
| `apps/native` | React Native app powering **Android TV**, **Android Mobile & Tablet** (`apps/native/android`, `com.siarr.app`), and **iOS / iPadOS** (`apps/native/ios` & `apps/native/apple`, `com.siarr.ios`). |
| `apps/tv-web` | Lightweight React + Vite 10-foot TV app packaged for **Samsung Tizen** (`platforms/tizen`) and **LG WebOS** (`platforms/webos`). |

---

## Building from Source

### Prerequisites

- **Node.js** `>= 24.3` and **pnpm** `12.18.0`
- **Android:** JDK 17 or 21, Android SDK Platform 36/37, Build Tools 36+, NDK `27.1.12297006`
- **iOS / iPadOS:** macOS with Xcode, [XcodeGen](https://github.com/yonaskolb/XcodeGen), and CocoaPods
- **Samsung Tizen:** [Tizen Studio CLI](https://developer.samsung.com/smarttv/develop/getting-started/using-sdk/command-line-interface.html) with a TV certificate profile
- **LG WebOS:** `@webos-tools/cli` (invoked automatically by `pnpm package:webos`)

### Typecheck & Unit Tests

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm check
pnpm test
```

### Android (Universal TV + Mobile APK)

```sh
# Development with Metro
pnpm start
pnpm android

# Release APK (from apps/native/android)
cd apps/native/android
./gradlew :app:assembleRelease
```

### iOS & iPadOS

See [docs/testing-ipad.md](docs/testing-ipad.md) for Xcode signing, Simulator builds, and device testing:

```sh
pnpm --filter @siarr/native run ios:prepare
open apps/native/ios/Siarr.xcworkspace
```

### Samsung Tizen & LG WebOS

See [docs/testing-samsung.md](docs/testing-samsung.md) for TV Developer Mode, certificate signing, and deployment:

```sh
# LG WebOS (.ipk written to apps/tv-web/build/)
pnpm package:webos

# Samsung Tizen (.wgt signed with your Tizen Studio certificate profile)
pnpm --filter @siarr/tv-web run build:tizen
cd apps/tv-web
tizen package -t wgt -s YOUR_TV_PROFILE -- build/tizen
```

---

## Security & Privacy

Siarr ships with **no hardcoded servers, API keys, or telemetry**. Remote Jellyfin servers require **HTTPS** (`http://` is permitted for local LAN/Tailscale servers and direct IPTV streams, with explicit UI warnings). Saved credentials are protected using **Android Keystore** (`AES-256-GCM`) on Android, **iOS Keychain** (`WhenUnlockedThisDeviceOnly`) on iOS, and WebCrypto/sandboxed storage on Smart TVs. See [SECURITY.md](SECURITY.md) for full details.

---

## License

Siarr is licensed under the [GNU General Public License v3.0 or later](LICENSE) (`GPL-3.0-or-later`). Third-party notices for Media3/FFmpeg audio decoding and `dav1d` AV1 decoding are included under `apps/native/android/audio-source/assets/siarr-audio/` and `apps/native/android/app/src/main/assets/siarr-av1/`.
