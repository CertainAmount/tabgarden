# PNG compression for Compress Image (Rust → WebAssembly)

Two formats on `/en/compress-image/`, each a WebAssembly module built from this crate:

| File | Format on the page | What it does |
|---|---|---|
| `png-same.wasm` | PNG, same pixels | Smallest exact colour type and bit depth, PNG filter choice per image, deflate. Every pixel stays the same (including the RGB of fully transparent pixels and 16-bit values). |
| `png-fewer.wasm` | PNG, fewer colours | At most 256 colours (no dithering), then the same writer. 16-bit and animated PNGs and PNGs with 256 colours or fewer are not reduced. |

Both keep `gAMA`, `cHRM`, `sRGB`, `iCCP`, `cICP`, `pHYs` byte for byte and drop every other ancillary chunk
(text, EXIF, time, background, and so on). Damaged PNGs (bad signature, CRC, chunk order, header values, zlib
data) and images over 40 megapixels are refused. Animated PNGs are given back unchanged.

Memory for a 40-megapixel image stays near two copies of its pixels: the file is read a row at a time (no copy of
the joined compressed data or of the whole inflated data), the file's bytes are freed once read, filter choices
are compared on bands of rows (only the chosen filtering is done for the whole image) and the compressed data is
written straight into the new file; the worker reads the File straight into the module's memory and sends the
result as a Blob made from it. Files given back unchanged (animated; 16-bit with fewer colours) are checked
the same way without keeping their pixels.

## Interface
No bindings generator: the modules export C functions on their own memory and import one function,
`env.tg_progress(thousandths)`, which the worker forwards to the page as progress.
`tg_alloc(n)` → pointer; copy the file there; `tg_run(ptr, n, mode)` (mode 0 same pixels, 1 fewer colours) →
status (the copy of the file is freed during the run); `tg_out_ptr()` / `tg_out_len()` → result; `tg_info(i)` →
width, height, colours, had metadata, reason; after a trap, `tg_oom()` is 1 when memory could not grow.
Status codes are in `rust/lib.rs` (`status`). The page runs them in a worker (`../png-worker.js`).

## Building
The site build does not compile Rust: `build.mjs` publishes the committed `.wasm` files. After changing
`rust/` or `Cargo.*`, run `./build.sh` and commit the `.wasm` files with `SHA256SUMS`; `./build.sh --check`
rebuilds into a temporary folder and compares with `SHA256SUMS`.

Recipe (what `build.sh` does): Rust 1.99.1 (`rust-toolchain.toml`) with the `wasm32-unknown-unknown` target,
`cargo build --locked --release` (profile in `Cargo.toml`: `opt-level = "z"`, `lto = true`, `codegen-units = 1`,
`panic = "abort"`, `strip = true`), once without and once with `--features lossy`, each in a new empty target
folder, `CARGO_INCREMENTAL=0`, and `--remap-path-prefix` for the cargo registry and this folder.

Same bytes need the same build host too. The order of functions inside a module follows the crates' symbol
hashes, and the fewer-colours build compiles derive macros (bytemuck, palette, ref-cast) for the build machine
itself, whose hashes include that machine's target name. Measured with the same Rust 1.99.1 and `Cargo.lock`:
`png-same.wasm` was byte-identical whether built on aarch64-apple-darwin or x86_64-apple-darwin, while
`png-fewer.wasm` differed (same length, same output on files; only the order of functions). The committed files
are built on **aarch64-apple-darwin** (macOS on Apple silicon); `./build.sh --check` there gives the hashes in
`SHA256SUMS`. On another host, compare `png-same.wasm` by hash and `png-fewer.wasm` by its results
(`tests/png-wasm.mjs` checks pixels and sizes against the development set).

Third-party crates in the modules and their licenses: `THIRD-PARTY.txt` (written by `node licenses.mjs`, checked
by `node licenses.mjs --check`), published as `/vendor/LICENSE-png-crates.txt` and listed on the terms and about
pages.

## Sources
Code comments name the sections followed: PNG (W3C PNG Third Edition / ISO/IEC 15948), zlib (RFC 1950), deflate
(RFC 1951), Oklab (Ottosson 2020), and the papers behind the quantizer and the parse. Main crates: miniz_oxide,
zopfli, and for fewer colours quantette and palette; every crate in the modules is in `THIRD-PARTY.txt`. The
fewer-colours build also runs derive macros at compile time (syn, quote, proc-macro2, unicode-ident); they are not
part of the module.
