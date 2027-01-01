# Native audio source and integration

This directory records the local source/provenance of the supplied FFmpeg JNI libraries. No AAR classes are bundled: the four Java sources under `../app/src/main/java/androidx/media3/decoder/ffmpeg` are compiled by the app against its pinned Media3 **1.12.0-rc02** dependency. Do not add a stock FFmpeg extension AAR alongside them.

## Entry points

- `com.siarr.app.SiarrAudioOutput.configure(mode, boostDb, decoder): Boolean` stores the output mode, boost (0..12 dB) and decoder preference together. Output modes are `auto`, `stereo` and `ac3`. Unknown values use `auto`. The return value indicates that FFmpeg is enabled and its JNI runtime can load. With FFmpeg disabled or unavailable, `canPassAc3` checks the current automatic or forced route before playback. Bluetooth, stereo mode and a previously rejected output prevent passthrough. A compatible receiver can use an existing AC-3 track or a server conversion without a local encoder.
- `SiarrAudioOutput.create(context): DefaultRenderersFactory` takes one immutable settings snapshot and detects current output capabilities. Call it **before** `ExoPlayer.Builder` constructs a player. Configuration changes apply to subsequent players, not already-created renderers. Recreate with position/track restoration when settings or the audio route change.
- The default `dynamic` mode puts processing-only FFmpeg before platform audio and general FFmpeg after it. `preferred` puts general FFmpeg first, `fallback` puts it last and `disabled` uses platform audio alone. Native AC-3/E-AC-3 is left to the platform when no boost/downmix is requested. With boost enabled, Dolby audio may be decoded/re-encoded as AC-3 5.1, losing the original bitstream/object metadata.
- Bluetooth overrides forced AC-3 and uses PCM stereo. Forced stereo also limits sink capabilities to stereo. Automatic follows detected AC-3 capability; only explicit `ac3` pins a missing reported AC-3 capability. Unknown route detection safely selects stereo.

The Java decoder/renderer and C++ DSP are copied unchanged from personal Siarr. They preserve real channel-layout mapping, centre contribution in downmix, linked limiting, 640 kbps AC-3 5.1 encoding, FIFO/resampler reset, buffer growth and the multi-syncframe audio-sink wrapper. Their source headers retain Apache-2.0 notices. Route/render-placement behavior follows personal `SurroundAudioPolicy.kt` and `PlayerFactory.kt`; the personal repository root declares GPLv2, supplied here for attribution/provenance. This change does not choose or alter the public repository's overall license.

## Integration owned by the primary

Wire the RNV renderer-factory hook to `create`, expose `configure` through the native bridge, and update **Android-only** stream negotiation to allow the multichannel source. The current shared stereo/AAC-only profile otherwise prevents AAC 5.1 reaching this renderer. Preserve web/Apple behavior and account conversion permissions.

`configure == false` means retain platform/permission-aware server fallback. Factory selection is not a midstream recovery system: JNI decoder or AudioTrack errors must still reach existing player-error handling. Gate local-to-server fallback once per playback generation, retain position/version/tracks, and stop with an actionable error when a replacement also fails. Do not silently claim success or retry indefinitely.

No bridge, MainApplication, RNV hook, JS, negotiation, Gradle build, device test or runtime playback was changed/run by this integration packet.

## Sources and licenses

- `PROVENANCE.json`: local source revision, original AAR hash, per-ABI binary hashes and complete payload identity.
- `ffmpeg-n9.0-source.tar.gz`: corresponding FFmpeg n9.0 source at `d32b387f2b0a484599d4587d651891f0c63c4238`, excluding the unrelated untracked `_build-x64` output.
- `ffmpeg_jni.cc`: exact corresponding local JNI source, including the original Apache-2.0 modification notice.
- `build-config/<abi>`: original configuration headers/make variables, including tool paths from the personal build. These are evidence, not portable environment configuration.
- `assets/siarr-audio`: full Apache-2.0, LGPL-2.1 and personal GPLv2 texts, FFmpeg licensing description and notices. Gradle packages these small attribution files in APK assets; the source archive/build evidence are not APK assets.
- The Media3 FFmpeg build declares LGPL-2.1-or-later with `CONFIG_GPL=0`, `CONFIG_NONFREE=0`, `CONFIG_VERSION3=0`. The separate GPL-enabled MPV libraries are only included in the optional local MPV variant. No new license acceptance or external request was performed. Headers/configuration/source delivery are provenance evidence, not independent binary compliance certification.

The archived build configurations use /siarr/ffmpeg for the original source tree and /siarr/build for local build outputs. These paths document the configuration without recording the developer’s home directory. The hashes in PROVENANCE.json cover these normalized copies.

The original build report's three JNI hashes match the supplied AAR. Each `input_sha256` identifies the original library. The packaged `sha256` covers the same library with local compiler paths normalized in static diagnostic strings. Reproduce the three outputs with `python import-audio.py <personal-aar> <new-output-directory>` and compare against `app/src/main/jniLibs`. Source-to-binary reproducibility has not been re-established by rebuilding native code in this task. Preserve this source directory with the native payload when preparing distribution/source bundles; do not publish binary-only artifacts while omitting their corresponding source and notices.

## Offline checks (no Gradle)

Run `python audio-source/check/check-local.py --jdk <existing-JDK-21> --android-jar <existing-platform-37/android.jar> --cache <Gradle/modules-2/files-2.1> --work <new-isolated-output-directory>` from this Android directory. The script uses only cached artifacts; it compiles Java and Kotlin, runs 24 pure route checks, prints the JVM contract and checks payload hashes, ABI machines, ELF LOAD alignment and every declared JNI export. Missing tools/artifacts fail without downloading anything. Java/Kotlin compiler output goes only to `--work`.

For static identity/ELF checks alone: `python audio-source/check/verify-payload.py`. Keep `PROVENANCE.json` in sync with intentional source/payload changes.

## Rebuild recipe

Extract `ffmpeg-n9.0-source.tar.gz` into a separate work directory. `rebuild-native.sh` uses an already-installed **NDK r29**, host build tools (`make`, host C compiler, and `nasm` for x86), and the packaged JNI source. Set `ANDROID_NDK_HOME`, `FFMPEG_SRC_DIR`, absolute `AUDIO_BUILD_DIR`; optionally set `HOST_CC` (the original Windows build used Zig) and `AUDIO_JOBS`. Run once for each `armeabi-v7a`, `arm64-v8a`, `x86_64` ABI. It does not install tools, accept licenses, invoke Gradle, copy outputs into the app or contact the network. This portable adaptation is supplied as a recipe and has not been run in this task; the exact original build configurations are retained separately.

The supplied native objects target API 21; public's app minSdk is higher. ARM64/x86_64 LOAD alignment is at least 16 KiB; ARMv7 is at least 4 KiB. Preserve exact JNI package/method names, the `growOutputBuffer` native callback, and `ffmpeg-jni.pro` when enabling R8. If dependencies change, recompile the Java sources against the new Media3 version rather than retaining old AAR bytecode.

## Primary runtime acceptance

Check AAC 5.1 and 7.1 → AC-3, native AC-3/E-AC-3 passthrough with boost Off, centre-only/dialogue fixtures at 0/6/12 dB, hot peaks, stereo downmix, 32/44.1/48 kHz sources, seeks/EOS, rapid version/audio switches, pause/resume/speed, Bluetooth/HDMI route changes, missing encoder/library, sink failures and permission-denied server fallback. Verify A/V sync and AC-3 multi-frame accounting. No device/runtime quality or performance claim is made by the offline checks.
