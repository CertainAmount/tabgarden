#!/bin/sh
# Builds jpegtran.wasm (lossless JPEG crop / rotate / flip for /en/crop-image/, Crop & Rotate Image) from the Independent JPEG
# Group's libjpeg 10 and tg_jpeg.c, and writes SHA256SUMS. The site build (build.mjs) does not run this: it
# publishes the committed jpegtran.wasm, so building the site needs no C compiler.
#   WASI_SDK=/path/to/wasi-sdk-34.0-arm64-macos ./build.sh          build, replace jpegtran.wasm and SHA256SUMS
#   WASI_SDK=/path/to/wasi-sdk-34.0-arm64-macos ./build.sh --check  build into a temporary folder and compare
# Needs: wasi-sdk 34 (README.md "Building" gives the download and its SHA-256) and the IJG source archive
# jpegsrc.v10.tar.gz. The archive is downloaded from https://www.ijg.org/files/ unless JPEGSRC names a local copy;
# either way its SHA-256 must match JPEGSRC_SHA256 below, or the build stops.
set -eu
cd "$(dirname "$0")"
here=$(pwd)
JPEGSRC_SHA256=8b9eaa13242690ebd03e1728ab1edf97a81a78ed6e83624d493655f31ac95ab5
check=0; [ "${1:-}" = "--check" ] && check=1
: "${WASI_SDK:?set WASI_SDK to the unpacked wasi-sdk-34.0 folder}"
CC="$WASI_SDK/bin/clang"
"$CC" --version | head -1 | grep -q 'clang version 23.1.0-wasi-sdk' || { echo "wasi-sdk 34 (clang 23.1.0-wasi-sdk) expected: $("$CC" --version | head -1)" >&2; exit 1; }
work=$(mktemp -d "${TMPDIR:-/tmp}/tabgarden-jpegtran.XXXXXX")
trap 'rm -rf "$work"' EXIT
if [ -n "${JPEGSRC:-}" ]; then cp "$JPEGSRC" "$work/jpegsrc.v10.tar.gz"; else curl -sSfL -o "$work/jpegsrc.v10.tar.gz" https://www.ijg.org/files/jpegsrc.v10.tar.gz; fi
got=$(shasum -a 256 "$work/jpegsrc.v10.tar.gz" | cut -d' ' -f1)
[ "$got" = "$JPEGSRC_SHA256" ] || { echo "jpegsrc.v10.tar.gz SHA-256 $got, expected $JPEGSRC_SHA256" >&2; exit 1; }
mkdir "$work/src" && tar -xzf "$work/jpegsrc.v10.tar.gz" -C "$work/src"
J="$work/src/jpeg-10"
cp jconfig.h "$J/jconfig.h"
# the library modules (Makefile.am libjpeg_la_SOURCES) with the no-backing-store memory manager, plus transupp.c
LIB="jaricom jcapimin jcapistd jcarith jccoefct jccolor jcdctmgr jchuff jcinit jcmainct jcmarker jcmaster jcomapi
  jcparam jcprepct jcsample jctrans jdapimin jdapistd jdarith jdatadst jdatasrc jdcoefct jdcolor jddctmgr jdhuff
  jdinput jdmainct jdmarker jdmaster jdmerge jdpostct jdsample jdtrans jerror jfdctflt jfdctfst jfdctint jidctflt
  jidctfst jidctint jquant1 jquant2 jutils jmemmgr jmemnobs transupp"
CFLAGS="-O2 -DNDEBUG -DNO_GETENV -ffunction-sections -fdata-sections -ffile-prefix-map=$J=/jpeg-10 -ffile-prefix-map=$here=/jpegtran -I$J"
objs=""
for m in $LIB; do "$CC" $CFLAGS -c "$J/$m.c" -o "$work/$m.o"; objs="$objs $work/$m.o"; done
"$CC" $CFLAGS -c tg_jpeg.c -o "$work/tg_jpeg.o"
out=.; [ $check = 1 ] && out="$work"
"$CC" -O2 -nostartfiles -Wl,--no-entry -Wl,--gc-sections -Wl,--strip-all -Wl,-z,stack-size=1048576 \
  -Wl,--initial-memory=2097152 -Wl,--max-memory=2147483648 -o "$out/jpegtran.wasm" "$work/tg_jpeg.o" $objs
if grep -c -a -e "$HOME" -e "$here" -e "$work" "$out/jpegtran.wasm" | grep -v '^0$'; then echo "local path inside jpegtran.wasm" >&2; exit 1; fi
echo "jpegtran.wasm $(wc -c < "$out/jpegtran.wasm") bytes, gzip -9 $(gzip -9 -n -c "$out/jpegtran.wasm" | wc -c) bytes"
if [ $check = 1 ]; then
  (cd "$work" && shasum -a 256 -c "$here/SHA256SUMS") || { echo "rebuilt jpegtran.wasm differs from SHA256SUMS" >&2; exit 1; }
  echo "rebuilt jpegtran.wasm matches SHA256SUMS"
else
  shasum -a 256 jpegtran.wasm > SHA256SUMS
  cat SHA256SUMS
fi
