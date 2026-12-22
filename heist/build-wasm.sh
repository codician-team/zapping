#!/bin/sh
# Build the heist's key finder into ../site/js/heist/crack.wasm.
# Needs Rust with the wasm32-unknown-unknown target; no other tools. The
# module has no bindings: crack-worker.js calls its five exports directly.
set -eu
cd "$(dirname "$0")"

# Any path the compiler embeds (panic locations, mostly) is rewritten to a
# neutral one, so the published .wasm says nothing about the machine it was
# built on. The custom sections (names, producers, target features) are
# dropped as well; the browser needs none of them.
CARGO_HOME="${CARGO_HOME:-$HOME/.cargo}"
RUSTUP_HOME="${RUSTUP_HOME:-$HOME/.rustup}"
export RUSTFLAGS="--remap-path-prefix=$CARGO_HOME=/cargo --remap-path-prefix=$RUSTUP_HOME=/rustup --remap-path-prefix=$(pwd)=/zapping/heist --remap-path-prefix=$HOME=/home"

cargo build --target wasm32-unknown-unknown --release

python3 - target/wasm32-unknown-unknown/release/heist.wasm ../site/js/heist/crack.wasm <<'EOF'
import sys
src, dst = sys.argv[1], sys.argv[2]
data = open(src, "rb").read()
assert data[:8] == b"\0asm\1\0\0\0"
out, i = bytearray(data[:8]), 8
while i < len(data):
    start, kind = i, data[i]
    i += 1
    size = shift = 0
    while True:
        byte = data[i]
        i += 1
        size |= (byte & 0x7F) << shift
        shift += 7
        if byte < 0x80:
            break
    i += size
    if kind != 0:  # keep every section but the custom ones
        out += data[start:i]
open(dst, "wb").write(out)
EOF

f=../site/js/heist/crack.wasm
if strings "$f" | grep -q -e "$HOME" -e "$(id -un)"; then
  echo "$f mentions this machine's home folder or user name" >&2
  exit 1
fi
printf '%s: %s bytes, %s gzipped\n' "$f" "$(wc -c < "$f" | tr -d ' ')" "$(gzip -9c "$f" | wc -c | tr -d ' ')"
