#!/usr/bin/env bash
# Rebuilds the signer (wasm) that the vendored LSP client library loads, with the change that lets a host
# register an invoice for a payment hash without knowing the secret.
#   build.sh <work-dir>      needs rustup with the wasm32 target and wasm-bindgen 0.2.126 on PATH
# Result: <work-dir>/pkg, to copy into ../fiber-lsp-sdk/dist/wasm
set -euo pipefail
WORK="${1:?work dir}"
HERE="$(cd "$(dirname "$0")" && pwd)"
FIBER_TAG="0.11.0-rc2"
SDK_REPO=https://github.com/joii2020/fiber-lsp-sdk-ts.git
SDK_REV=ea859f9

mkdir -p "$WORK"
[ -d "$WORK/fiber" ] || git clone -q --depth 1 --branch "v${FIBER_TAG}" https://github.com/nervosnetwork/fiber.git "$WORK/fiber"
[ -d "$WORK/sdk" ] || { git clone -q "$SDK_REPO" "$WORK/sdk"; git -C "$WORK/sdk" checkout -q "$SDK_REV"; }

git -C "$WORK/fiber" apply "$HERE/signer.patch"
git -C "$WORK/sdk" apply "$HERE/adapter.patch"

# Build the adapter against our checkout of the node's signer crates.
CRATE="$WORK/crate"
rm -rf "$CRATE"; mkdir -p "$CRATE"
cp -r "$WORK/sdk/wasm/src" "$CRATE/src"
sed -e 's#crate-type = \["cdylib"\]#crate-type = ["cdylib"]\npath = "src/lib.rs"#' \
    -E -e "s#(fiber-lsp-sdk|fiber-types|fiber-json-types) = \{ git = \"[^\"]+\", rev = \"[^\"]+\"#\1 = { path = \"$WORK/fiber/crates/\1\"#" \
    "$WORK/sdk/wasm/Cargo.toml" > "$CRATE/Cargo.toml"

cargo build --manifest-path "$CRATE/Cargo.toml" --target wasm32-unknown-unknown --release --target-dir "$WORK/target"
mkdir -p "$WORK/pkg"
wasm-bindgen "$WORK/target/wasm32-unknown-unknown/release/fiber_lsp_sdk_wasm.wasm" \
  --target web --out-dir "$WORK/pkg" --out-name fiber_lsp_sdk_wasm
ls -la "$WORK/pkg"
