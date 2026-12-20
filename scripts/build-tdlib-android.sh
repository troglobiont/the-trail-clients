#!/usr/bin/env bash
# Build the official TDLib source, with one ABI per CI job.
set -euo pipefail
abi=${1:?ABI required}
work=${2:?Temporary build directory required}
out=${3:?Output directory required}
case "$abi" in arm64-v8a|armeabi-v7a|x86_64|x86) ;; *) exit 2 ;; esac
sdk=${ANDROID_SDK_ROOT:?Android SDK required}
ndk=28.2.13676358
td_commit=b04fce43724cbbe58646f8a1966bb8fc9c3c2a6d
openssl_tag=openssl-3.5.10
openssl_commit=938b2b47eb2a7c2d12fd0f23aa14b560249883ca
mkdir -p "$work" "$out"
git clone --depth 1 --branch v1.8.71 https://github.com/tdlib/td.git "$work/td"
test "$(git -C "$work/td" rev-parse HEAD)" = "$td_commit"
git ls-remote https://github.com/openssl/openssl.git "refs/tags/$openssl_tag" "refs/tags/$openssl_tag^{}" | grep -q "^$openssl_commit[[:space:]]"
cd "$work/td/example/android"
# Each matrix job builds only its own OpenSSL and TDLib target; the code is unmodified.
sed -i "s/for ABI in arm64-v8a armeabi-v7a x86_64 x86 ; do/for ABI in $abi ; do/" build-openssl.sh
# Skip deliberately unshipped debug-symbol archives.
sed -i '/jar -cMf tdlib-debug.zip tdlib || exit 1/d;s/mv tdlib.zip tdlib-debug.zip tdlib/mv tdlib.zip tdlib/' build-tdlib.sh
export CMAKE_BUILD_PARALLEL_LEVEL=3
bash ./build-openssl.sh "$sdk" "$ndk" "$work/openssl" "$openssl_tag"
bash ./build-tdlib.sh "$sdk" "$ndk" "$work/openssl" c++_static JSONJava 24 "$abi"
mkdir -p "$out/$abi" "$out/java/org/drinkless/tdlib" "$out/licenses"
cp "tdlib/libs/$abi/libtdjsonjava.so" "$out/$abi/"
cp tdlib/java/org/drinkless/tdlib/JsonClient.java "$out/java/org/drinkless/tdlib/"
cp "$work/td/LICENSE_1_0.txt" "$out/licenses/TDLib-LICENSE.txt"
curl -fsSL "https://raw.githubusercontent.com/openssl/openssl/$openssl_commit/LICENSE.txt" -o "$out/licenses/OpenSSL-LICENSE.txt"
printf 'TDLib commit: %s\nOpenSSL commit: %s\nNDK: %s\nABI: %s\n' "$td_commit" "$openssl_commit" "$ndk" "$abi" > "$out/build-info.txt"
(cd "$out" && sha256sum "$abi/libtdjsonjava.so" java/org/drinkless/tdlib/JsonClient.java > SHA256SUMS)
