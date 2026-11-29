# jpegtran.wasm: lossless JPEG crop, turn and flip for Crop & Rotate Image

`jpegtran.wasm` is the Independent JPEG Group's libjpeg, release 10 (jpegsrc.v10, 25-Jan-2026), with its
`transupp.c` (the code behind `jpegtran`) and the wrapper `tg_jpeg.c`, compiled to WebAssembly. It reads a JPEG's
DCT coefficients, moves and cuts them (crop with the top-left corner on the iMCU grid, 90° turns, flips, `-trim` of
partly filled edge blocks that would have to move) and writes them with optimized Huffman tables. Nothing is decoded
to pixels. All APPn and COM markers are left out here; `src/crop-engine.js` decides which metadata goes back.
The module also holds parts of wasi-libc (allocation, string and formatting functions), used under the MIT License: `LICENSE-wasi-libc.txt` (published as `/vendor/LICENSE-wasi-libc.txt`; texts from the wasi-libc repository at tag wasi-sdk-34, since the wasi-sdk archive carries none). compiler-rt builtins from wasi-sdk are under Apache-2.0 with LLVM Exceptions, which asks for no notice in compiled code.
License of libjpeg: `LICENSE-IJG.txt` (published as `/vendor/LICENSE-libjpeg.txt`; "This software is based in part on the work
of the Independent JPEG Group.").

## Interface
No bindings generator. Exports: `tg_alloc`, `tg_free`, `tg_header(ptr, n)`, `tg_run(ptr, n, xform, crop, x, y, w,
h)`, `tg_out_ptr`, `tg_out_len`, `tg_out_w`, `tg_out_h`, `tg_info(i)` (comment at the top of `tg_jpeg.c`). Imports:
`env.tg_fail(status, code)`, which must throw (libjpeg's error exit; corrupt-data warnings are fatal too), and five
`wasi_snapshot_preview1` functions that libc's stdio and clock pull in but that are never called
(`src/crop-engine.js` makes each throw). One instance per file, dropped afterwards, so its memory is released.

## Building
The site build does not compile C: `build.mjs` publishes the committed `jpegtran.wasm`. After changing `tg_jpeg.c`,
`jconfig.h` or `build.sh`, run `./build.sh` and commit `jpegtran.wasm` with `SHA256SUMS`; `./build.sh --check`
rebuilds in a temporary folder and compares with `SHA256SUMS`.

Recipe (what `build.sh` does):
- wasi-sdk 34 for macOS arm64: https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-34/wasi-sdk-34.0-arm64-macos.tar.gz,
  SHA-256 `9c59398106b417f8f14913380fdf0097a8cc0ff4af9eb3ce0065a859e88d49e9` (downloaded 2026-11-30); its
  `bin/clang` reports `clang version 23.1.0-wasi-sdk`. Point `WASI_SDK` at the unpacked folder.
- IJG source: https://www.ijg.org/files/jpegsrc.v10.tar.gz, SHA-256
  `8b9eaa13242690ebd03e1728ab1edf97a81a78ed6e83624d493655f31ac95ab5` (downloaded 2026-11-30; `build.sh` checks it,
  `JPEGSRC=<file>` uses a local copy). No IJG file is changed; `jconfig.h` here replaces the one `configure` would write.
- The library modules of `Makefile.am` with `jmemnobs.c` (no temporary files), plus `transupp.c` and `tg_jpeg.c`,
  each `clang -O2 -DNDEBUG -DNO_GETENV -ffunction-sections -fdata-sections` with `-ffile-prefix-map` so no local
  folder name is inside; linked with `-nostartfiles -Wl,--no-entry -Wl,--gc-sections -Wl,--strip-all`, a 1 MiB
  stack, 2 MiB initial and 2 GiB maximum memory.
- Result on 2026-11-30: 164,981 bytes, 53,764 bytes with `gzip -9`.

Not used: the `@chimok/jpegtran-js` npm package (a recent one-person package; this module is built from the IJG
release instead) and libjpeg-turbo (its jpegtran is used only by the tests, as a second implementation).

## Tests
`tests/crop.mjs` (run by `tests/e2e.cjs`): the development set of round 16 against libjpeg-turbo's `jpegtran`
and the round's judge script; `research/crop-image/` for the published measurements.
