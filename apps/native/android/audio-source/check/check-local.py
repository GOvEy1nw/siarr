"""Compile against cached dependencies and run pure routing checks, without Gradle/network."""
import argparse
from pathlib import Path
import shutil
import subprocess
from zipfile import ZipFile


def jar(cache, group, module, version=None):
    root = cache / group / module
    if version:
        root /= version
    candidates = sorted(p for p in root.rglob('*.jar') if not p.name.endswith(('-sources.jar', '-javadoc.jar')))
    if not candidates:
        raise FileNotFoundError(f'Cached artifact missing: {root}')
    return candidates[-1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--jdk', type=Path, required=True)
    parser.add_argument('--android-jar', type=Path, required=True)
    parser.add_argument('--cache', type=Path, required=True, help='Gradle modules-2/files-2.1 directory')
    parser.add_argument('--work', type=Path, required=True, help='Isolated compiler output directory')
    args = parser.parse_args()
    android = Path(__file__).resolve().parents[2]
    cp = args.work / 'classpath'
    classes = args.work / 'classes'
    cp.mkdir(parents=True, exist_ok=True)
    classes.mkdir(parents=True, exist_ok=True)
    version = '1.12.0-rc02'
    for module in ('media3-common', 'media3-decoder', 'media3-exoplayer', 'media3-extractor', 'media3-container', 'media3-datasource'):
        aar = next((args.cache / 'androidx.media3' / module / version).rglob('*.aar'))
        with ZipFile(aar) as z:
            (cp / (module + '.jar')).write_bytes(z.read('classes.jar'))
    hdr = args.cache / 'com.suyashbelekar/exoplayerhdrutils/0.4.1'
    with ZipFile(next(hdr.rglob('*.aar'))) as archive:
        (cp / 'hdr.jar').write_bytes(archive.read('classes.jar'))
    for group, module, v in [('androidx.annotation', 'annotation-jvm', None), ('com.google.guava', 'guava', None),
                             ('org.jetbrains.kotlin', 'kotlin-stdlib', '2.1.20'), ('org.jetbrains', 'annotations', None), ('org.jspecify', 'jspecify', None)]:
        shutil.copyfile(jar(args.cache, group, module, v), cp / (module + '.jar'))
    import os
    classpath = os.pathsep.join(map(str, [*cp.glob('*.jar'), classes, args.android_jar]))
    suffix = '.exe' if os.name == 'nt' else ''
    javac, java, javap = (str(args.jdk / 'bin' / (name + suffix)) for name in ('javac', 'java', 'javap'))
    sources = android / 'app/src/main/java'
    subprocess.run([javac, '-encoding', 'UTF-8', '-source', '17', '-target', '17', '-classpath', classpath,
                    '-d', str(classes), *map(str, (sources / 'androidx/media3/decoder/ffmpeg').glob('*.java'))], check=True)
    compiler = [jar(args.cache, group, module, v) for group, module, v in [
        ('org.jetbrains.kotlin', 'kotlin-compiler-embeddable', '2.1.20'), ('org.jetbrains.kotlin', 'kotlin-stdlib', '2.1.20'),
        ('org.jetbrains.kotlin', 'kotlin-script-runtime', '2.1.20'), ('org.jetbrains.kotlin', 'kotlin-reflect', '1.6.10'),
        ('org.jetbrains.kotlin', 'kotlin-daemon-embeddable', '2.1.20'), ('org.jetbrains.intellij.deps', 'trove4j', '1.0.20200330'),
        ('org.jetbrains.kotlinx', 'kotlinx-coroutines-core-jvm', '1.8.0'), ('org.jetbrains', 'annotations', None)]]
    subprocess.run([java, '-cp', os.pathsep.join(map(str, compiler)), 'org.jetbrains.kotlin.cli.jvm.K2JVMCompiler',
                    '-no-stdlib', '-no-reflect', '-jvm-target', '17', '-classpath', classpath, '-d', str(classes),
                    *[str(sources / 'com/siarr/app' / name) for name in
                      ('SiarrAudioOutput.kt', 'SiarrDolbyVision.kt', 'SiarrDolbyFrames.kt')],
                    str(android / 'audio-source/check/AudioRouteCheck.kt')], check=True)
    subprocess.run([java, '-cp', os.pathsep.join(map(str, [classes, cp / 'kotlin-stdlib.jar'])), 'com.siarr.app.AudioRouteCheckKt'], check=True)
    subprocess.run([javap, '-classpath', str(classes), 'com.siarr.app.SiarrAudioOutput'], check=True)
    import runpy
    runpy.run_path(str(android / 'audio-source/check/verify-payload.py'))['verify'](android)


if __name__ == '__main__':
    main()
