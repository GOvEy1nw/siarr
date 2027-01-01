"""Offline identity/ELF/JNI checks. Does not load or execute Android native libraries."""
from pathlib import Path
import hashlib
import json
import re
import struct


def verify(android):
    provenance = json.loads((android / 'audio-source/PROVENANCE.json').read_text())
    for name, expected in provenance['files'].items():
        actual = hashlib.sha256((android / name).read_bytes()).hexdigest()
        assert actual == expected, f'Changed payload: {name}'
    java = android / 'app/src/main/java/androidx/media3/decoder/ffmpeg'
    required = set()
    for source in java.glob('*.java'):
        for method in re.findall(r'\bnative\s+\w+(?:\[\])?\s+(\w+)\s*\(', source.read_text()):
            required.add(f'Java_androidx_media3_decoder_ffmpeg_{source.stem}_{method}')
    for abi, expected in provenance['abis'].items():
        data = (android / f'app/src/main/jniLibs/{abi}/libffmpegJNI.so').read_bytes()
        assert hashlib.sha256(data).hexdigest() == expected['sha256'], abi
        assert b'C:/Users/' not in data and b'siarr/ffmpeg/' in data, f'{abi}: diagnostic paths'
        assert data[:4] == b'\x7fELF' and data[5] == 1, abi
        wide = data[4] == 2
        header = struct.unpack_from('<HHIQQQIHHHHHH' if wide else '<HHIIIIIHHHHHH', data, 16)
        _, machine, _, _, phoff, shoff, _, _, phsize, phnum, shsize, shnum, _ = header
        assert machine == expected['elf_machine'], f'{abi}: wrong machine'
        alignments = []
        for i in range(phnum):
            ph = struct.unpack_from('<IIQQQQQQ' if wide else '<IIIIIIII', data, phoff + i * phsize)
            if ph[0] == 1:
                alignments.append(ph[-1])
        assert alignments and min(alignments) >= (4096 if not wide else 16384), f'{abi}: LOAD alignment'
        sections = [struct.unpack_from('<IIQQQQIIQQ' if wide else '<IIIIIIIIII', data, shoff + i * shsize) for i in range(shnum)]
        exports = set()
        needed = []
        for section in sections:
            if section[1] not in (6, 11):
                continue
            strings = sections[section[6]]
            table = data[strings[4]:strings[4] + strings[5]]
            def name(offset):
                return table[offset:table.index(b'\0', offset)].decode()
            if section[1] == 11:
                for offset in range(section[4], section[4] + section[5], section[9]):
                    sym = struct.unpack_from('<IBBHQQ' if wide else '<IIIBBH', data, offset)
                    if sym[3 if wide else 5] != 0:
                        exports.add(name(sym[0]))
            else:
                for offset in range(section[4], section[4] + section[5], section[9]):
                    tag, value = struct.unpack_from('<qQ' if wide else '<iI', data, offset)
                    if tag == 1:
                        needed.append(name(value))
        assert required <= exports, f'{abi}: missing JNI {required - exports}'
        assert set(needed) <= {'libc.so', 'libm.so', 'liblog.so', 'libz.so', 'libdl.so', 'libc++_shared.so'}, f'{abi}: unexpected dependencies {needed}'
        config = (android / f'audio-source/build-config/{abi}/config.h').read_text()
        components = (android / f'audio-source/build-config/{abi}/config_components.h').read_text()
        for flag in ('GPL', 'NONFREE', 'VERSION3'):
            assert f'#define CONFIG_{flag} 0' in config
        assert '#define CONFIG_AAC_DECODER 1' in components and '#define CONFIG_AC3_ENCODER 1' in components
        print(f'{abi}: hash/ELF/alignment/{len(required)} JNI exports OK; needs {", ".join(needed)}')
    print(f'Payload identity: {len(provenance["files"])} files OK')


if __name__ == '__main__':
    verify(Path(__file__).resolve().parents[2])
