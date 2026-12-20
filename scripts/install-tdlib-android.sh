#!/usr/bin/env bash
# Install the release of the pinned, source-built Android dependency.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
asset=tdlib-android-v1.8.71.zip
curl --retry 3 -fsSL "https://github.com/troglobiont/the-trail-clients/releases/download/tdlib-v1.8.71-android/$asset" -o "$work/$asset"
python3 - "$root" "$work/$asset" <<'PY'
from pathlib import Path
import hashlib, sys, zipfile
root, archive = map(Path, sys.argv[1:])
expected = (root / 'scripts/tdlib-android.sha256').read_text().strip().split()[0]
actual = hashlib.sha256(archive.read_bytes()).hexdigest()
if actual != expected:
    raise SystemExit('TDLib Android archive checksum mismatch')
app = root / 'mobile/android/app/src/main'
abis = ['arm64-v8a', 'armeabi-v7a', 'x86_64', 'x86']
with zipfile.ZipFile(archive) as bundle:
    files = [f'jniLibs/{abi}/libtdjsonjava.so' for abi in abis]
    licenses = ['TDLib-LICENSE.txt', 'OpenSSL-LICENSE.txt']
    if sorted(bundle.namelist()) != sorted(files + ['licenses/' + name for name in licenses] + ['build-info.txt']):
        raise SystemExit('Unexpected TDLib archive contents')
    for relative in files:
        file = app / relative
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(bundle.read(relative))
    for name in licenses:
        file = app / 'assets/tdlib-licenses' / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(bundle.read('licenses/' + name))
print('Installed verified official TDLib Android binaries')
PY
