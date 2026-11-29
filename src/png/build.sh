#!/bin/sh
# Rebuilds png-same.wasm ("PNG, same pixels") and png-fewer.wasm ("PNG, fewer colours") from this crate and
# writes SHA256SUMS. The site build (build.mjs) does not run this: it publishes the committed .wasm files, so
# building the site needs no Rust. Run this after changing anything under rust/ or Cargo.*, then commit all.
#   ./build.sh          build in a new, empty target folder and replace the .wasm files and SHA256SUMS
#   ./build.sh --check  build the same way into a temporary folder and compare with SHA256SUMS (exit 1 if different)
# Needs: the Rust toolchain named in rust-toolchain.toml (rustup installs it) with the wasm32-unknown-unknown
# target; Cargo.lock pins every crate. Paths are remapped so the files hold no local folder names.
# Same bytes need the same build host as well (README.md "Building"): png-fewer.wasm differs between hosts.
set -eu
cd "$(dirname "$0")"
here=$(pwd)
check=0; [ "${1:-}" = "--check" ] && check=1
reg="${CARGO_HOME:-$HOME/.cargo}/registry/src"
# a new folder every time: nothing from an earlier build (or another toolchain) is reused
target=$(mktemp -d "${TMPDIR:-/tmp}/tabgarden-png.XXXXXX")
trap 'rm -rf "$target"' EXIT
export RUSTFLAGS="--remap-path-prefix=$reg=/cargo-registry --remap-path-prefix=$here=/png"
export CARGO_INCREMENTAL=0
unset CARGO_BUILD_RUSTFLAGS CARGO_ENCODED_RUSTFLAGS CARGO_TARGET_DIR || true
echo "rustc: $(rustc -vV | tr '\n' ' ')"
cargo build --locked --release -j "${JOBS:-2}" --target wasm32-unknown-unknown --target-dir "$target/same"
cargo build --locked --release -j "${JOBS:-2}" --target wasm32-unknown-unknown --features lossy --target-dir "$target/fewer"
out=.; [ $check = 1 ] && out="$target"
cp "$target/same/wasm32-unknown-unknown/release/tabgarden_png.wasm" "$out/png-same.wasm"
cp "$target/fewer/wasm32-unknown-unknown/release/tabgarden_png.wasm" "$out/png-fewer.wasm"
if grep -c -a -e "$HOME" -e "$here" "$out/png-same.wasm" "$out/png-fewer.wasm" | grep -v ':0$'; then echo "local path inside a .wasm file" >&2; exit 1; fi
for f in png-same.wasm png-fewer.wasm; do echo "$f $(wc -c < "$out/$f") bytes, gzip -9 $(gzip -9 -c "$out/$f" | wc -c) bytes"; done
if [ $check = 1 ]; then
  (cd "$target" && sha256sum -c "$here/SHA256SUMS") || { echo "rebuilt modules differ from SHA256SUMS (see README.md \"Building\" for the build host)" >&2; exit 1; }
  echo "rebuilt modules match SHA256SUMS"
else
  sha256sum png-same.wasm png-fewer.wasm > SHA256SUMS
  cat SHA256SUMS
fi
