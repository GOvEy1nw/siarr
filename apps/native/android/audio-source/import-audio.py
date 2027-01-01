"""Reproduce the packaged Media3 FFmpeg binaries from the pinned personal AAR."""
import argparse
import hashlib
import json
from pathlib import Path
import re
from zipfile import ZipFile


def packaged(data):
    # These absolute paths are diagnostic strings. Keep offsets and lengths intact.
    prefix = rb'C:/Users/[\w./-]+/build/native-ac3/linux/upstream/[\w-]+/build/libmpv/deps/ffmpeg/'
    clean, count = re.subn(prefix, lambda m: b'siarr/ffmpeg/'.rjust(len(m[0]), b'/'), data)
    if not count or b'C:/Users/' in clean or len(clean) != len(data):
        raise ValueError('Unexpected diagnostic strings')
    return clean


def verify(data, expected):
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError('Unexpected binary identity')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('aar', type=Path)
    parser.add_argument('output', type=Path, help='New directory for comparison with app/src/main/jniLibs')
    args = parser.parse_args()
    info = json.loads(Path(__file__).with_name('PROVENANCE.json').read_text())
    verify(args.aar.read_bytes(), info['personal_aar_sha256'])
    args.output.mkdir(parents=True)
    with ZipFile(args.aar) as archive:
        for abi, record in info['abis'].items():
            path = abi + '/libffmpegJNI.so'
            original = archive.read('jni/' + path)
            verify(original, record['input_sha256'])
            normalized = packaged(original)
            verify(normalized, record['sha256'])
            (args.output / abi).mkdir()
            (args.output / path).write_bytes(normalized)
            print(abi, 'OK')
