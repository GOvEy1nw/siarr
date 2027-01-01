"""Build the optional local TV bridge against explicitly supplied libmpv inputs."""
import argparse
import hashlib
import os
from pathlib import Path
import re
import subprocess
import zipfile

root = Path(__file__).resolve().parent
targets = {"arm64-v8a": "aarch64", "armeabi-v7a": "armv7a", "x86_64": "x86_64"}
libraries = ["avcodec", "avdevice", "avfilter", "avformat", "avutil", "swresample", "swscale", "mpv", "c++_shared"]


def verify(path, sha):
    if hashlib.sha256(path.read_bytes()).hexdigest() != sha:
        raise ValueError(f"Unexpected input: {path.name}")


def remove_paths(data):
    # Normalize the local FFmpeg build directory in static diagnostic strings.
    # Keep the same length including the prefix so interior offsets stay valid.
    pattern = rb"C:/Users/[a-zA-Z0-9_./-]+/build/(?:native-ac3|toolchain)/(?:linux/[a-zA-Z0-9_./-]+/build/libmpv/deps/ffmpeg/)?"
    def normalize(match):
        return b"siarr/media/".rjust(len(match[0]), b"/")
    data = re.sub(pattern, normalize, data)
    if b"C:/Users/" in data:
        raise ValueError("Unrecognized private build path")
    return data


parser = argparse.ArgumentParser()
parser.add_argument("aar", type=Path)
parser.add_argument("header", type=Path)
parser.add_argument("--ndk", type=Path, default=Path(os.environ["ANDROID_HOME"]) / "ndk/27.1.12297006")
args = parser.parse_args()
verify(args.aar, "9d57c24e9088a34f4541f556de018265236ba5362afc462e887eb30fd5dd9825")
verify(args.header, "3c073236a09cb456c6e80587d5523c8771c32fb22ca014e0f99cc3d43905b75c")
clang = next((args.ndk / "toolchains/llvm/prebuilt").glob("*/bin/clang" + (".exe" if os.name == "nt" else "")))
with zipfile.ZipFile(args.aar) as source:
    for abi, arch in targets.items():
        out = root / "build" / "jniLibs" / abi
        out.mkdir(parents=True, exist_ok=True)
        for name in libraries:
            lib = "lib" + name + ".so"
            (out / lib).write_bytes(remove_paths(source.read("jni/" + abi + "/" + lib)))
        subprocess.run([clang, "--target=" + arch + "-linux-android" + ("eabi" if arch == "armv7a" else "") + "26",
                        "-shared", "-fPIC", "-O2", "-Wall", "-Werror", "-I", args.header.parent,
                        root / "bridge.c", "-L", out, "-lmpv", "-lavcodec", "-lavformat", "-lm", "-Wl,--no-undefined",
                        "-Wl,-z,max-page-size=16384", "-o", out / "libsiarrmpv.so"], check=True)
        print("Prepared", abi)
