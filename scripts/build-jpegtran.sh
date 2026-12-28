#!/bin/sh
# Requires activated Emscripten 7.0.5, CMake 3.31 and make. Not part of the Pages build.
set -eu
out="$(cd "$(dirname "$0")/.." && pwd)/vendor/jpegtran"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git clone --branch v4.1.5 --depth 1 https://github.com/mozilla/mozjpeg.git "$tmp/src"
test "$(git -C "$tmp/src" rev-parse HEAD)" = 6c9f0897afa1c2738d7222a0a9ab49e8b536a267
cd "$tmp"
mkdir build
cd build
emcmake cmake ../src -DWITH_SIMD=FALSE -DENABLE_SHARED=FALSE -DPNG_SUPPORTED=FALSE \
  -DWITH_TURBOJPEG=FALSE -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_EXE_LINKER_FLAGS="-sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORTED_RUNTIME_METHODS=callMain,FS -sINVOKE_RUN=0 -sALLOW_MEMORY_GROWTH=1 -sENVIRONMENT=web,worker -O3"
emmake make -j4 jpegtran-static
mkdir -p "$out"
cp jpegtran-static.js jpegtran-static.wasm ../src/LICENSE.md ../src/README.ijg "$out/"
