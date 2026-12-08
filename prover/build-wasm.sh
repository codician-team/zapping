#!/bin/sh
# Build the browser prover/verifier into ../site/zk and the verifier-only Worker
# module into ../worker/zk. Needs the wasm32-unknown-unknown target and
# wasm-bindgen-cli 0.2.130 (same version as the wasm-bindgen crate).
#
# The Worker module is size-optimised by default (opt-level "z"). For a faster
# verifier (about 2 ms instead of 4.7 ms per proof, 149 KB instead of 112 KB
# gzipped) build it with:  WORKER_PROFILE=release ./build-wasm.sh
set -eu
cd "$(dirname "$0")"
WORKER_PROFILE="${WORKER_PROFILE:-wasm-small}"

# Panic messages carry source paths. Rewrite the builder's own paths (home
# folder, cargo registry, this checkout) to neutral ones, so the published
# .wasm says nothing about the machine it was built on. RUSTFLAGS replaces
# the rustflags in .cargo/config.toml, so the SIMD flag is repeated here.
CARGO_HOME="${CARGO_HOME:-$HOME/.cargo}"
RUSTUP_HOME="${RUSTUP_HOME:-$HOME/.rustup}"
export RUSTFLAGS="-C target-feature=+simd128 --remap-path-prefix=$CARGO_HOME=/cargo --remap-path-prefix=$RUSTUP_HOME=/rustup --remap-path-prefix=$(pwd)=/zapping/prover --remap-path-prefix=$HOME=/home"

cargo build -p zap-spend-web --target wasm32-unknown-unknown --release
wasm-bindgen --target web --remove-name-section --remove-producers-section --out-dir ../site/zk --out-name zk \
  target/wasm32-unknown-unknown/release/zap_spend_web.wasm

cargo build -p zap-spend-worker --target wasm32-unknown-unknown --profile "$WORKER_PROFILE"
wasm-bindgen --target web --remove-name-section --remove-producers-section --out-dir ../worker/zk --out-name zk \
  "target/wasm32-unknown-unknown/$WORKER_PROFILE/zap_spend_worker.wasm"

for f in ../site/zk/zk_bg.wasm ../worker/zk/zk_bg.wasm; do
  printf '%s: %s bytes, %s gzipped\n' "$f" "$(wc -c < "$f" | tr -d ' ')" "$(gzip -9c "$f" | wc -c | tr -d ' ')"
done
