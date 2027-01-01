# Local embedded MPV build

The standard APK uses Media3. This optional Android TV experiment links the Siarr bridge to the MPV 0.41.0 and FFmpeg 9 libraries supplied with the personal Siarr build. The runtime includes GPL-enabled code. Keep these builds local pending review of the complete source, notices, licence compatibility and device page-size support. No MPV runtime or vendor wrapper is checked in here.

From `apps/native/android` with Python 3, JDK 17, ANDROID_HOME and NDK 27.1.12297006 installed, supply the local personal build's `siarr-mpv-release.aar` and corresponding `include/mpv/client.h`.

```powershell
python mpv/prepare.py <path-to-aar> <path-to-client.h>
.\gradlew.bat :app:assembleRelease -PsiarrMpv=true
```

The script verifies the two pinned SHA-256 values, extracts only the shared dependencies for the three app ABIs, normalizes compiler paths in diagnostic strings and compiles the new JNI bridge. MPV requires the matching C++ runtime. The vendor Java classes and JNI wrapper are excluded. The generated directory is ignored by Git. Omit the Gradle property to exclude these libraries and the preference.

Android TV 8+ uses a seekable private descriptor backed by the same authenticated range reader as the external player. The descriptor stays inside Siarr. MPV never receives a server URL or token. The player supports direct SDR MP4 or MKV files with known dimensions and supported mono, stereo or 5.1 audio. Above 2560 × 1440 it requires an Android 10+ hardware decoder for the source format, dimensions and frame rate. The bridge disables software fallback and checks the active MediaCodec decoder. The current MPV surface uses Android TextureView so the shared playback controls render above it. For subtitles, HDR processing, unsupported resolutions and HLS the app uses ExoPlayer. MPV verifies the embedded audio ordinal, source stream index and channel count on playback. If MPV cannot play a selected track, Siarr requests the same track and version from Jellyfin for ExoPlayer, preserving the last observed position and pause state. This requires permission to remux or convert that track.

For AAC 5.1 on an AC-3 output, MPV encodes on the device at 640 kbps. It can pass supported Dolby tracks through unchanged when boost is off. MPV uses the same output preferences as ExoPlayer and checks that Android can actually open the encoded audio track. Bluetooth, stereo and rejected outputs receive a stereo downmix. The diagnostics panel reports the negotiated output independently of the source track.

**Centre channel boost** applies 0–12 dB to the centre channel of decoded 5.1 audio before limiting peaks and encoding or downmixing. Gain changes replace the active filter. Changing to or from Dolby passthrough restarts playback at the same position. Selecting audio or subtitle tracks that require a new stream uses Siarr’s existing track negotiation and ExoPlayer.

To verify on an emulator, select **Prefer MPV**, save, then start an eligible title. Enable **Show diagnostics** in playback settings and confirm **Player** reads **MPV**. Check pause, seek, replay and the return to the same card at end of file. A successful picture alone does not establish which engine played the video.
