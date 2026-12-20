"""Combine four official TDLib workflow artifacts after verifying their identities."""
from hashlib import sha256
from pathlib import Path
import struct
import sys
import zipfile

ABIS = {'arm64-v8a': (2, 183), 'armeabi-v7a': (1, 40), 'x86_64': (2, 62), 'x86': (1, 3)}
TDLIB = 'b04fce43724cbbe58646f8a1966bb8fc9c3c2a6d'
OPENSSL = '938b2b47eb2a7c2d12fd0f23aa14b560249883ca'
ROOT = Path(__file__).resolve().parent.parent


def validate_elf(data, abi):
    elf_class, machine = ABIS[abi]
    assert data[:4] == b'\x7fELF' and data[4] == elf_class and data[5] == 1, abi
    assert struct.unpack_from('<H', data, 18)[0] == machine, abi
    if elf_class == 2:
        phoff = struct.unpack_from('<Q', data, 32)[0]
        entry_size, count = struct.unpack_from('<HH', data, 54)
        for index in range(count):
            pos = phoff + index * entry_size
            if struct.unpack_from('<I', data, pos)[0] == 1:
                assert struct.unpack_from('<Q', data, pos + 48)[0] >= 16384, '16 KiB alignment: ' + abi


def main():
    directory, output = map(Path, sys.argv[1:])
    files, info = {}, []
    java = 'java/org/drinkless/tdlib/JsonClient.java'
    official_java = (ROOT / 'mobile/android/app/src/main/java/org/drinkless/tdlib/JsonClient.java').read_bytes()
    for abi in ABIS:
        artifact = directory / ('tdlib-android-' + abi)
        manifest = (artifact / 'build-info.txt').read_text()
        assert TDLIB in manifest and OPENSSL in manifest and 'NDK: 28.2.13676358' in manifest and 'ABI: ' + abi in manifest
        info.append(manifest)
        checks = dict((name, digest) for line in (artifact / 'SHA256SUMS').read_text().splitlines() for digest, name in [line.split()])
        binary_name = abi + '/libtdjsonjava.so'
        assert set(checks) == {java, binary_name}
        for name, digest in checks.items():
            assert sha256((artifact / name).read_bytes()).hexdigest() == digest
        assert (artifact / java).read_bytes() == official_java
        data = (artifact / binary_name).read_bytes()
        validate_elf(data, abi)
        files['jniLibs/' + binary_name] = data
        for name in ['TDLib-LICENSE.txt', 'OpenSSL-LICENSE.txt']:
            path = 'licenses/' + name
            license_bytes = (artifact / path).read_bytes()
            assert path not in files or files[path] == license_bytes
            files[path] = license_bytes
    files['build-info.txt'] = '\n'.join(info).encode()
    with zipfile.ZipFile(output, 'w') as archive:
        for name, data in sorted(files.items()):
            entry = zipfile.ZipInfo(name, (2020, 1, 1, 0, 0, 0))
            archive.writestr(entry, data, compress_type=zipfile.ZIP_DEFLATED)
    print(f'{sha256(output.read_bytes()).hexdigest()}  {output.name}')


if __name__ == '__main__':
    main()
