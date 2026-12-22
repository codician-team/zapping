#!/bin/sh
# Build the WebAssembly modules:
#
#   site     browser prover/verifier of spends      ../site/zk
#   worker   verifier-only module for the mint      ../worker/zk
#   member   membership prover/verifier, package    ../lib/zk
#
#   ./build-wasm.sh                 all three
#   ./build-wasm.sh member          only the ones named
#
# Needs the wasm32-unknown-unknown target and wasm-bindgen-cli 0.2.130 (same version
# as the wasm-bindgen crate).
#
# The Worker module is size-optimised by default (opt-level "z"). For a faster
# verifier (about 2 ms instead of 4.7 ms per proof, 149 KB instead of 112 KB
# gzipped) build it with:  WORKER_PROFILE=release ./build-wasm.sh worker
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

# build <crate> <profile> <output folder> [more wasm-bindgen options]
build() {
  crate=$1 profile=$2 out=$3
  shift 3
  cargo build -p "$crate" --target wasm32-unknown-unknown --profile "$profile"
  wasm-bindgen --target web --remove-name-section --remove-producers-section "$@" --out-dir "$out" --out-name zk \
    "target/wasm32-unknown-unknown/$profile/$(echo "$crate" | tr - _).wasm"
  f=$out/zk_bg.wasm
  printf '%s: %s bytes, %s gzipped\n' "$f" "$(wc -c < "$f" | tr -d ' ')" "$(gzip -9c "$f" | wc -c | tr -d ' ')"
  # The remapping above is a promise about a published file: check it.
  if strings "$f" | grep -F -e "$HOME" -e "/$(id -un)/"; then
    echo "$f names the machine it was built on" >&2
    exit 1
  fi
}

[ $# -gt 0 ] || set -- site worker member
for target in "$@"; do
  case $target in
    site) build zap-spend-web release ../site/zk ;;
    worker) build zap-spend-worker "$WORKER_PROFILE" ../worker/zk ;;
    # The extra option gives lib/index.js a way to start the module afresh.
    member) build zap-member-web release ../lib/zk --experimental-reset-state-function ;;
    *) echo "unknown target: $target (site, worker or member)" >&2; exit 2 ;;
  esac
done
