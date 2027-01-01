# Building & Testing Siarr on iOS and iPadOS

Siarr shares its React Native UI and `@siarr/playback` core across iPhone and iPad, paired with native Objective-C/Swift modules in `apps/native/apple` for Keychain storage, WebP/ImageIO disk artwork caching, encrypted SQLite XMLTV storage, and KSPlayer Live TV playback.

## Prerequisites (macOS)

Install Xcode (with an iOS/iPadOS simulator runtime), Node.js `>= 24.3`, pnpm `12.18.0`, [XcodeGen](https://github.com/yonaskolb/XcodeGen), and CocoaPods.

From the repository root:

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter @siarr/native run ios:prepare
open apps/native/ios/Siarr.xcworkspace
```

`ios:prepare` generates `Siarr.xcodeproj` from `apps/native/ios/project.yml` and runs `pod install` using prebuilt React Native frameworks. Re-run `ios:prepare` whenever `project.yml` or native dependencies change, and always open `Siarr.xcworkspace`.

## Running in Simulator or on Device

1. **Simulator (Debug with Metro):** Choose the **Siarr** scheme and an iPhone or iPad simulator in Xcode, run `pnpm start` at the repository root, and press **Run**.
2. **Physical iPhone or iPad (Standalone Release):**
   - Open **Siarr → Signing & Capabilities**, select your Apple Developer Team, and adjust the **Bundle Identifier** (default `com.siarr.ios`) if your personal team requires a unique identifier.
   - Keep **Edit Scheme → Run → Build Configuration** set to **Release** to embed the precompiled Hermes JS bundle and assets directly into the app so no Metro server is needed.
3. **Command-Line Simulator Build:**
   ```sh
   xcodebuild -workspace apps/native/ios/Siarr.xcworkspace \
     -scheme Siarr -configuration Release -sdk iphonesimulator \
     -destination 'platform=iOS Simulator,name=iPad Air 11-inch (M4)' \
     CODE_SIGN_IDENTITY=- build
   ```
   *(Keep ad-hoc signing `CODE_SIGN_IDENTITY=-` enabled for Simulator builds so iOS grants the application-identifier entitlement required by Keychain.)*

## Sideloading Prebuilt Releases (SideStore / AltStore)

Unsigned Release `.ipa` packages (`siarr-ios.ipa`) are published on [GitHub Releases](https://github.com/GOvEy1nw/siarr/releases/latest) along with an AltStore / SideStore source feed:

```text
https://raw.githubusercontent.com/GOvEy1nw/siarr/main/altstore-source.json
```

When a newer GitHub Release is published, Siarr notifies you under **Settings → About → About Siarr** with one-tap SideStore and AltStore update buttons.

## Verification Checklist

- **Authentication & Keychain:** Test HTTPS password sign-in and Quick Connect (and local LAN HTTP if applicable). Force-quit and relaunch with Auto Sign-In enabled, then verify **Switch account**, **Sign out**, and **Remove** clear session state cleanly.
- **Form-Factor Layouts:** Verify compact bottom navigation, inline Library & Categories dropdowns, pull-to-refresh, and swipe channel switching on iPhone, plus wide multi-column navigation and Split View resizing on iPad.
- **VOD & Live TV Playback:** Verify direct play (MP4/MOV, H.264/HEVC/AV1 where hardware-supported) and Jellyfin HLS transcoding, audio/subtitle switching, intro/credits skip prompts, and Live TV HLS/MPEG-TS playback via KSPlayer.
