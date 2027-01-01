#!/usr/bin/env bash
# Offline recipe adapted from personal Siarr tools/native-ffmpeg-exo/build-ffmpeg.sh.
# Uses FFmpeg n9.0 source and an already-installed NDK r29; does not install or download tools.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
abi=${1:?Usage: rebuild-native.sh armeabi-v7a|arm64-v8a|x86_64}
: "${ANDROID_NDK_HOME:?Point to an existing Android NDK r29}"
: "${FFMPEG_SRC_DIR:?Extract ffmpeg-n9.0-source.tar.gz and point here to its ffmpeg directory}"
: "${AUDIO_BUILD_DIR:?Choose a separate absolute build output directory}"
case "$(uname -s)" in
  Linux*) host=linux-x86_64 ;;
  MINGW*|MSYS*|CYGWIN*) host=windows-x86_64 ;;
  *) echo 'This recipe supports Linux or Windows/MSYS; no tool installation is performed.' >&2; exit 2 ;;
esac
case "$abi" in
  armeabi-v7a) target=armv7a-linux-androideabi21; arch=arm; cpu=armv7-a; cflags='-march=armv7-a -mfloat-abi=softfp -mfpu=neon'; ldflags='-Wl,--fix-cortex-a8'; pageflags='' ;;
  arm64-v8a) target=aarch64-linux-android21; arch=aarch64; cpu=armv8-a; cflags=''; ldflags=''; pageflags='-Wl,-z,max-page-size=16384' ;;
  x86_64) target=x86_64-linux-android21; arch=x86_64; cpu=x86-64; cflags='-msse4.2 -mpopcnt -m64'; ldflags=''; pageflags='-Wl,-z,max-page-size=16384' ;;
  *) echo "Unsupported ABI: $abi" >&2; exit 2 ;;
esac
export PATH="$ANDROID_NDK_HOME/toolchains/llvm/prebuilt/$host/bin:$PATH"
out="$AUDIO_BUILD_DIR/$abi"
mkdir -p "$out/ffmpeg" "$out/prefix" "$out/lib"
native_path() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else printf '%s\n' "$1"; fi; }
prefix=$(native_path "$out/prefix")
source=$(native_path "$FFMPEG_SRC_DIR")
jni=$(native_path "$here/ffmpeg_jni.cc")
library=$(native_path "$out/lib/libffmpegJNI.so")
test "$(cat "$FFMPEG_SRC_DIR/RELEASE")" = '9.0'
decoders=(vorbis opus flac alac pcm_mulaw pcm_alaw mp3 amrnb amrwb aac ac3 eac3 dca mlp truehd)
decoder_flags=()
for decoder in "${decoders[@]}"; do decoder_flags+=("--enable-decoder=$decoder"); done
cd "$out/ffmpeg"
bash "$FFMPEG_SRC_DIR/configure" \
  --target-os=android --enable-cross-compile \
  --cc="clang --target=$target" --cxx="clang++ --target=$target" --host-cc="${HOST_CC:-cc}" \
  --ar=llvm-ar --ranlib=llvm-ranlib --nm=llvm-nm --strip=llvm-strip \
  --arch="$arch" --cpu="$cpu" --prefix="$prefix" \
  --extra-cflags="-O2 -fPIC $cflags" --extra-ldflags="$ldflags" \
  --enable-static --disable-shared --enable-pic --disable-doc --disable-programs --disable-everything \
  --disable-avdevice --disable-avformat --disable-swscale --disable-avfilter --disable-symver \
  --disable-v4l2-m2m --disable-vulkan --enable-swresample --enable-encoder=ac3 "${decoder_flags[@]}"
for flag in GPL NONFREE VERSION3; do grep -q "#define CONFIG_$flag 0" config.h; done
grep -q '#define CONFIG_AC3_ENCODER 1' config_components.h
grep -q '#define CONFIG_AAC_DECODER 1' config_components.h
make -j"${AUDIO_JOBS:-4}"
make install-libs install-headers
clang++ --target="$target" -shared -fPIC -O2 -std=c++17 \
  -I"$prefix/include" -I"$source" "$jni" \
  -Wl,--start-group "$prefix/lib/libavcodec.a" "$prefix/lib/libswresample.a" "$prefix/lib/libavutil.a" -Wl,--end-group \
  -llog -lm -lz -Wl,-Bsymbolic $ldflags $pageflags -Wl,--gc-sections -o "$library"
llvm-strip --strip-unneeded "$library"
echo "Built $library; inspect hashes, exports and LOAD alignment before replacing the supplied payload."
