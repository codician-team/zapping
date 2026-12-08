# Zapping spend proof: measured results

Measured on 8 December 2026 on an Apple M4 Max (16 cores), macOS, rustc 1.100.1,
Node.js 26.8.2, Plonky3 0.8.0 from crates.io. Every proof is of the full statement: the
commitment, the nullifier and a depth-20 Merkle path, which is 43 SHA-256 compressions.

## Prover and configuration

* **Proof system:** Plonky3 `p3-uni-stark` with `HidingFriPcs` (zero knowledge),
  `MerkleTreeHidingMmcs` (salted Merkle trees) and a SHA-256 transcript. Plonky3 met both hard
  requirements (SHA-256 everywhere, real zero knowledge), so Binius64 was not needed.
* **AIR:** custom, written for this statement (`zap-spend/src/air.rs`). It does not use
  `p3-sha256-air`, which puts a whole compression on one row: that layout is 7,700 columns wide,
  and with FRI every query opens a full row, which would make proofs of 0.5 to 1 MB. Here one
  SHA-256 round is one row: 4,096 rows (64 compressions of 64 rows, 43 used), 493 columns,
  745 constraints of degree at most 3, 9 periodic columns, 68 public values.
* **Field:** BabyBear, p = 2^31 − 2^27 + 1. **Challenge field:** its degree-4 binomial
  extension (about 2^124 elements).
* **Hashes:** SHA-256 for Merkle leaves, Fiat-Shamir challenges and proof of work; the
  SHA-256 compression function (standard IV, one 64-byte block) for Merkle internal nodes.
  No elliptic curves, pairings, Poseidon, Keccak or BLAKE3 anywhere.
* **Zero knowledge:** 4 random codewords in the hiding PCS (trace doubled to 8,192 rows),
  4 random field elements of salt per Merkle leaf, ChaCha20 seeded from OS entropy for every proof.

### Security parameters

| Parameter | Value |
|---|---|
| FRI blowup | 8 (log_blowup = 3, rate 1/8) |
| FRI queries | 30 |
| Proof of work before queries | 16 bits |
| Proof of work before the PCS batching challenge | 8 bits |
| Proof of work before folding challenges / before zeta | 0 / 0 bits |
| FRI final polynomial | 32 coefficients (log 5) |
| FRI folding arity | up to 16 (log 4) |
| Quotient chunks | 8 |
| Batched openings | 1,066 |

Security computed by Plonky3's own calculator, `p3-security` 0.8.0 (`tests/security.rs`
prints every term):

| Model | Bits | Binding term |
|---|---|---|
| **Conjectured** (random-words regime, ePrint 2025/2010) | **104.1** | FRI commit phase 104.1; FRI queries 104.5; batching 105.9; DEEP-ALI 107.8; ALI 114.5; hash collisions 128 |
| Legacy ethSTARK (queries × log_blowup + PoW) | 105.9 | batching 105.9; queries 106.0 |
| Proven (best of unique- and list-decoding) | 61.0 | FRI low-degree test |

The target of at least 100 bits of conjectured security is met. The proven bound is much
lower, as it is for every FRI-based system at these parameters.

## Measurements

| | Native, 1 thread | Native, 16 threads | WebAssembly in Node 26 |
|---|---|---|---|
| Proving, median (min) | 229 ms (220 ms) | 69 ms (65 ms) | 1,002 ms (994 ms) |
| Verifying, median | 1.4 ms | 1.7 ms | 2.3 ms (browser build); 4.7 ms (Worker build, first call 16 ms) |
| Peak memory while proving | 178 MB heap | 178 MB heap | 172 MB WebAssembly memory (Node process: 261 MB RSS) |

* Native: `cargo run --release --example bench -- 30` (add `--features parallel` for
  threads), 30 proofs after a warm-up. Peak heap is measured by a counting allocator
  (`examples/memcheck.rs`); live heap returns to zero after each proof, so there is no leak.
  On macOS the process RSS still climbs across many consecutive proofs because the system
  allocator keeps freed pages.
* WebAssembly: `node prover/check.mjs --bench 10` (single thread, 128-bit SIMD). WebAssembly
  memory stays at 172 MB across repeated proofs. A build without SIMD proves in 1.25 s.
* Worker runtime: the verifier-only build, bundled by wrangler 4.171.1 and served by
  `wrangler dev --local` (workerd), verified in 17 ms on the first request and about 6 ms after.
  Nothing was deployed.
* Proof size over 30 proofs: **142.6 KB to 147.4 KB, median 145.1 KB**. It varies because the
  Merkle multiproof is pruned and its size depends on which random query positions share
  paths. For one 142,581-byte proof: commitments 100 B, out-of-domain openings 16,370 B,
  PCS opening proof (opened rows with salts, Merkle paths, FRI layers) 126,105 B
  (`examples/breakdown.rs`).

Other parameter sets measured during tuning (native, 1 thread; final polynomial 8, arity 8,
batching PoW 4 bits, so the figures differ slightly from the chosen configuration):

| log_blowup, queries | Conjectured bits | Proof size | Proving |
|---|---|---|---|
| 1, 86 | 99.6 (too low) | 334 KB | ~200 ms |
| 2, 44 | 102.3 | 194 KB | 170 ms |
| **3, 30** (chosen) | 104.1 | 145 KB | 229 ms |
| 4, 23 | 100.9 | 124 KB | 415 ms |

## WebAssembly sizes

| File | Bytes | Gzipped |
|---|---|---|
| `site/zk/zk_bg.wasm` (prover + verifier, opt-level 3) | 743,661 | 254,471 |
| `worker/zk/zk_bg.wasm` (verifier only, opt-level "z", shipped) | 308,979 | 112,482 |
| Verifier only, opt-level "s" | 383,283 | 130,560 |
| Verifier only, opt-level 3 (`WORKER_PROFILE=release ./build-wasm.sh`) | 428,913 | 148,558 |

Verification time of the three verifier builds in Node: 4.7 ms, 2.7 ms and 2.0 ms (median);
16 ms, 12 ms and 10 ms on the first call. All are far below the 3 MB (gzipped) Worker limit.

## Tests

All pass with `cargo test --release --features json,constraint-toggles` and in the default
test profile (debug assertions on):

* hashing: core.js vectors (cm, nf, one-leaf root, empty root); hand-written compression vs `sha2`;
* constraints: honest traces (including d = 2^64−1, index = 2^20−1, all-zero input) satisfy the
  AIR; every non-free cell is pinned; leaf not in tree, nullifier from another `s`, arbitrary
  leaf injected into level 0, and every public input changed are all rejected;
* semantic mutants: 44 deviations from SHA-256 or from the statement, each rejected, and each
  accepted when only its guarding constraint family is switched off (`SOUNDNESS.md`, section 4);
  a second, independent trace generator reproduces the trace bit for bit;
* proofs: honest proofs verify; R, nf, d (both words), c and m altered each fail; truncated,
  extended and empty proofs fail; 528 sampled bit flips fail; cheating witnesses yield no
  verifying proof; 3,056 reshaped proofs are rejected without a panic;
* exhaustive (`--ignored`): a bit flipped at every one of ~145,000 byte positions; none accepted,
  no panic (14 s on 16 threads);
* `node prover/check.mjs`: browser build proves and verifies the core.js vector (tree built
  with core.js `Tree`) and a note at index 3 of 5 with a condition hash; tampering rejected;
  the Worker build verifies the same proof.

## Reproduce

```sh
export PATH="/opt/homebrew/opt/rustup/bin:$HOME/.cargo/bin:$PATH"
cd prover
cargo test --release --features json,constraint-toggles          # all tests
cargo test --release --test security -- --nocapture             # security report
cargo test --release --test spend -- --ignored                  # exhaustive bit flips
cargo run --release --example bench -- 30                       # native timing
cargo run --release --features parallel --example bench -- 30   # native timing, threads
./build-wasm.sh                                                 # site/zk and worker/zk
cd .. && node prover/check.mjs --bench 10                       # WebAssembly check and timing
```

## Notes for the integrator

* **CPU limit on Workers.** The Workers free plan allows 10 ms of CPU per request. The shipped
  verifier needs about 4.7 ms warm and about 16 ms on the first call in a fresh isolate. If that
  matters, build the opt-level 3 variant (2 ms warm, 10 ms first call, 149 KB gzipped).
* **Proving blocks for about a second** on a fast desktop (single thread). Run `prove` in a Web
  Worker. Phones were not measured.
* **Errors.** `prove` throws a JavaScript `Error` for malformed input or a note that is not under
  `root` (it checks the witness natively before proving). `verify` returns `false` for any bad
  proof and throws only for malformed public JSON. A Rust panic in WebAssembly would surface as
  a thrown `RuntimeError`; none was found in fuzzing, but if one occurs, discard and re-create the
  module instance rather than reusing it.
* **Fixed sizes.** The statement is fixed at depth 20 and the trace at 4,096 rows; the verifier
  rejects any other trace height. Changing the depth, tags or parameters changes the proof
  format; bump `PROOF_VERSION` (first byte of every proof, currently 1) and the transcript domain
  separator in `config.rs` when doing so.
* **Public inputs.** `nf` is not an input to `prove`; it is computed from `s`. The verifier needs
  `root, nf, d, c, m`. `c` is public in this version.
* **Proof size.** About 145 KB per spend, so a proof cannot ride inside a 50 KB Fedimint
  transaction (consistent with the survey).
* **Threads.** Native proving uses all cores with the `parallel` feature; the WebAssembly builds
  are single-threaded.
* **Content Security Policy (action needed).** `site/_headers` sets
  `script-src 'self' 'unsafe-inline'`. Browsers refuse to compile WebAssembly under a CSP
  unless `script-src` also contains `'wasm-unsafe-eval'`, so the browser build will not load on
  the site until that token is added. (I did not edit `_headers`.) Workers are not affected.
* **Serving.** `site/zk/zk_bg.wasm` must be served as `application/wasm` for streaming
  compilation (Cloudflare static assets do this). `site/sw.js` fetches network-first; add the
  `/zk/` files to its `SHELL` list if proving should work offline.
