# Building & Testing Siarr on Samsung Tizen and LG WebOS

`apps/tv-web` packages the 10-foot Siarr TV interface for **Samsung Tizen** (Tizen 5.0+ / Chromium M63 baseline) and **LG WebOS** Smart TVs.

## 1. Samsung Tizen (`.wgt`)

### Prepare TV Developer Mode & Certificate Profile

1. Connect your computer and Samsung TV to the same local network, and install [Tizen Studio](https://developer.samsung.com/smarttv/develop/getting-started/setting-up-sdk/installing-tv-sdk.html) with the TV Extensions and **Samsung Certificate Extension**.
2. On the Samsung TV, open **Apps**, press **12345** on the remote (or open **App Settings**), enable **Developer Mode**, enter your computer's LAN IPv4 address, and reboot the TV.
3. Open **Tizen Device Manager → Remote Device Manager**, add your TV's LAN IP address, and connect.
4. In **Certificate Manager**, create a Samsung **TV** certificate profile containing an Author certificate and a Distributor certificate listing your connected TV's DUID. Keep all `.p12` certificates and passwords outside the repository.

### Build, Sign, and Install

From the repository root:

```sh
pnpm --filter @siarr/tv-web run build:tizen
cd apps/tv-web
tizen package -t wgt -s YOUR_TV_PROFILE -- build/tizen
tizen install -n Siarr.wgt -d build/tizen -t YOUR_TV_TARGET
tizen run -p SiarrTV001.Siarr -t YOUR_TV_TARGET
```

## 2. LG WebOS (`.ipk`)

1. Install the **Developer Mode** app from the LG Content Store on your TV, sign in with an LG Developer account, turn on **Dev Mode Status** and **Key Server**, and reboot the TV.
2. Configure your TV target with `ares-setup-device` (via `@webos-tools/cli`).
3. From the repository root, build and package `com.siarr.app_0.1.0_all.ipk`:

```sh
pnpm package:webos
npx --package=@webos-tools/cli@3.2.6 ares-install --device YOUR_LG_TV apps/tv-web/build/com.siarr.app_0.1.0_all.ipk
npx --package=@webos-tools/cli@3.2.6 ares-launch --device YOUR_LG_TV com.siarr.app
```

## Verification Checklist

- Verify HTTPS sign-in and Quick Connect, D-pad hub and episode row navigation, poster walls, **Animations** (`Full` / `Reduced` / `Off`, defaulting to `Reduced` on Tizen), Settings modal (including **Image cache**, **About Siarr** update check, and **Live TV** settings with `TS` default on Tizen), direct play and HLS VOD playback, subtitle selection, EPG caching across restarts, and clean playback stop reporting on Back/Exit.
- Disable TV Developer Mode once testing is complete if you no longer need sideload access.
