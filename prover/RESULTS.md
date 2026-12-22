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
  No elliptic curves, pairings, Poseidon or BLAKE3 anywhere. Keccak-256 occurs in one place:
  Plonky3 begins each of its three layers by absorbing a label, and part of that is the
  Keccak-256 of a text that lists the layer's steps. These are three constants. They keep
  protocols apart, and the security of a proof does not rest on Keccak
  (`docs/MEMBERSHIP.md`, "Transcript labels").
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
| Proven, refereed bound (Ben-Sasson, Carmon, Ishai, Kopparty, Saraf, J. ACM 2023, ePrint 2020/654; computed as in [the last section](#security-step-by-step)) | 59.2 | FRI low-degree test |
| Proven, 2026 preprint (Dao, Kominers, Thaler, ePrint 2026/2056; what `p3-security` computes) | 61.0 | FRI low-degree test |

The target of at least 100 bits of conjectured security is met. The proven bound is much
lower, as it is for every FRI-based system at these parameters. All figures count the proof of
work; without it the refereed one is 44.3 bits.

## Measurements

| | Native, 1 thread | Native, 16 threads | WebAssembly in Node 26 |
|---|---|---|---|
| Proving, median (min) | 229 ms (220 ms) | 69 ms (65 ms) | 1,002 ms (994 ms) |
| Verifying, median | 1.4 ms | 1.7 ms | 2.1 ms (browser build and the Worker build in use; rebuilt 22 December) |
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

The files in use, built on 22 December 2026:

| File | Bytes | Gzipped |
|---|---|---|
| `site/zk/zk_bg.wasm` (prover + verifier, opt-level 3) | 742,365 | 257,253 |
| `worker/zk/zk_bg.wasm` (verifier only, opt-level 3: `WORKER_PROFILE=release ./build-wasm.sh`) | 440,852 | 152,583 |
| `lib/zk/zk_bg.wasm` (membership proofs, opt-level 3) | 682,788 | 234,307 |

Without `WORKER_PROFILE=release` the script makes the Worker's file with opt-level "z". Measured on
8 December, for the verifier only: "z" 308,979 bytes (112,482 gzipped), 4.7 ms per proof and 16 ms on
the first call; "s" 383,283 (130,560), 2.7 ms and 12 ms; opt-level 3 428,913 (148,558), 2.0 ms and
10 ms. All are far below the 3 MB (gzipped) Worker limit.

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
* one form (`tests/one_form.rs`): proofs of both statements whose commitments have 2, 4 or 8 roots, all
  of them or one at a time, and spends with a length written in 2 to 10 bytes, are refused, though
  Plonky3 and postcard by themselves accept them, as this crate did until 22 December 2026;
* a second verifier in JavaScript (`verifier/verify.js`, `tests/verifier.test.js`) gives the same answers;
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
WORKER_PROFILE=release ./build-wasm.sh                          # site/zk, worker/zk and lib/zk as in use
cd .. && node prover/check.mjs --bench 10                       # WebAssembly check and timing
```

## Notes for the integrator

* **CPU limit on Workers.** The Workers free plan allows 10 ms of CPU per request. The verifier in
  use (opt-level 3) needs about 2 ms warm and about 10 ms on the first call in a fresh isolate; the
  size-optimised one, which the build script makes by default, 4.7 ms and 16 ms.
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

## The member statement

Measured on 22 December 2026 on the same machine. It has the shape of a spend (4,096 rows, 493
columns, 745 constraints) and its parameters, with three exceptions: the challenge field is the
extension of degree 5 (about 154.5 bits), there are 64 queries, and there are 5 random codewords.

| 30 runs, median (WebAssembly: 15) | Native, 1 thread | WebAssembly in Node 26 |
|---|---|---|
| Proving | 245 ms | 1,050 ms (first call 1,186 ms) |
| Verifying | 2.0 ms | 3.8 ms |
| Proof size | 295.7 KB (293.0 to 298.1) | 295.4 KB (292.2 to 297.8) |
| Peak memory while proving | not measured | 177.6 MB of WebAssembly memory; the whole Node process, 263 MB |
| Memory for verifying only | not measured | 2.8 MB of WebAssembly memory |

WebAssembly memory never shrinks, so 177.6 MB is the peak, and it stays the same over 16 proofs. It
is given back when the page or the Web Worker that proved is closed. A spend needs 172 MB in the
same setting. In Chrome 159, two proofs in a worker, started from nothing, took 2.3 s. Phones were
not measured.

### Security, step by step

| | Counting the proof of work | Without it |
|---|---|---|
| **Proven, refereed bound** | **100.5 bits** (m = 4) | 89.2 bits (m = 7) |
| Proven, 2026 preprint | 111.3 bits (m = 68) | 95.9 bits (m = 584) |
| Conjectured | 128 bits | 128 bits |

A proof contains 16 bits of proof of work before the queries are drawn and 8 bits before the
batching challenge. The figures in the first column count both.

Notation: `|F|` is the size of the challenge field, `log2 |F| = 5 · log2(2^31 − 2^27 + 1) = 154.53`;
`k = 2^13` is the height of the masked trace, `n = 2^16` the FRI domain, `rho = k/n = 1/8`; 1,086
openings are batched with the powers of one challenge; two folding rounds, each by 16; `m` is a
free parameter of the argument, and the best one counts. `tests/security.rs` computes every number.

**Refereed bound.** E. Ben-Sasson, D. Carmon, Y. Ishai, S. Kopparty and S. Saraf, "Proximity Gaps for
Reed-Solomon Codes", J. ACM 70(5), 2023 (ePrint 2020/654). For one line on a domain of size `n` it
allows `E(n) = (m + 1/2)^7 n^2 / (3 rho^1.5)` exceptional challenges (Theorem 5.1), for a curve of degree `l`
`l` times as many (Theorem 6.2). With `m = 4`: `log2 E(2^16) = 15.19 + 32 − 1.58 + 4.5 = 50.10`.

| Term | Formula | Bits | Without proof of work, m = 4 | Without, m = 7 |
|---|---|---|---|---|
| Queries (Theorem 8.3) | `16 + 64 · log2( sqrt(8) / (1 + 1/(2m)) ) = 16 + 64 · 1.33008` | 101.12 | 85.12 | 89.63 |
| Batching (Theorem 6.2) | `154.53 − log2(1085) − log2 E(2^16) + 8` | 102.35 | 94.35 | **89.19** |
| Commit phase: each folding round (Theorem 7.2), charged on the first domain | `154.53 − log2(15) − log2 E(2^16)` | **100.52** | 100.52 | 95.36 |
| The same, charged on the domain it folds to, as in the paper's Lemma 8.2 | `154.53 − log2(15) − log2 E(2^12)`; second round `E(2^8)` | 108.52; 116.52 | 108.52; 116.52 | 103.36; 111.36 |
| Out-of-domain point (DEEP) | `154.53 − 2 · log2( (m + 1/2) sqrt(8) ) − log2(9k + 1)` | 131.02 | 131.02 | 129.55 |
| Constraints | `154.53 − log2( (m + 1/2) sqrt(8) ) − log2(744)` | 141.33 | 141.33 | 140.59 |
| Hash collisions | SHA-256 | 128 | 128 | 128 |

The commit phase also has a term `15 (2m + 1)(n + 1) / (sqrt(rho) |F|)`, 130 bits, too small to show. The
published figure is the stricter reading, 100.52. Read as the paper does, it is 101.12, and even the
sum of all errors is below `2^-100` (100.60).

How many queries that takes, with the best `m` for each:

| Queries | 56 | 60 | 61 | 62 | 63 | **64** | 65 | 66 | 67 | no limit |
|---|---|---|---|---|---|---|---|---|---|---|
| Folding charged on the first domain | 94.43 | 97.75 | 98.50 | 98.50 | 99.79 | **100.52** | 100.52 | 100.52 | 101.60 | 103.06 |
| Folding charged as in the paper | 95.10 | 98.63 | 99.11 | 100.32 | 100.32 | **101.12** | 102.35 | 102.35 | 102.35 | 104.88 |

So queries alone are enough. The last column is where the other terms, first the folding or the
batching, would stop them.

**Preprint.** Dao, Kominers and Thaler, "Reed-Solomon Codes Beyond Johnson", ePrint 2026/2056,
Theorem 5.12, as Plonky3's own calculator `p3-security` 0.8.0 applies it. It allows
`C = 8 n (m + 1/2)^3 / (3 rho')` exceptional challenges for a line, `rho' = (k − 1)/n`. The calculator takes a
whole number of bits for the field; these are for 154, the smaller result, and `m = 68`, where
`log2 C = 38.71`. (With 155 it is 111.45.)

| Term | Formula | Bits |
|---|---|---|
| Queries | `16 + 64 · log2( sqrt(8) / (1 + 1/(2m)) )` | 111.32 |
| Commit phase: each folding round | `154 − log2(15) − log2 C` | 111.38 |
| Batching | `154 − log2(1085) − log2 C + 8` | 113.21 |
| Out-of-domain point, constraints | | 130.23, 136.86 |

**Conjectured** (random words, ePrint 2025/2010), list size 1, same calculator and field of 154 bits: queries
205.37, commit phase 134.09, batching 135.92, out-of-domain point 137.83, constraints 144.46, hash
collisions **128**.

### The alternatives

Native, 1 thread, medians of 15 proofs of the member statement. All rows keep the proof of work. These were
chosen for the preprint's bound, before the refereed one was made the measure; the last row is in use.

| Challenge field | Blowup | Queries | Conjectured | Proven, preprint | Proven, refereed | Proof size | Proving | Verifying |
|---|---|---|---|---|---|---|---|---|
| degree 4 (as a spend) | 8 | 30 | 104 | 61 | 59 | 145 KB | 238 ms | 1.4 ms |
| degree 4 | 8 | 102 | 104 | 100.7 | 100.7 (unique decoding) | 422 KB | 239 ms | 2.3 ms |
| degree 4 | 4 | 126 | 105 | 101.4 | 101.4 (unique decoding) | 494 KB | 157 ms | 2.6 ms |
| degree 5 | 4 | 85 | 128 | 100.9 | 95.0 | 368 KB | 168 ms | 2.3 ms |
| degree 5 | 8 | 56 | 128 | 100.0 | 94.4 | 263 KB | 260 ms | 1.8 ms |
| degree 5 | 16 | 42 | 128 | 100.0 | 94.2 | 212 KB | 449 ms | 1.7 ms |
| **degree 5** | **8** | **64** | **128** | **111.3** | **100.5** | **295 KB** | **245 ms** | **2.0 ms** |

```sh
cargo test --release --test security -- --nocapture                    # every term
cargo run --release --example bench -- 30 member                       # native timing
cargo test --release --test member -- --ignored                        # a bit flipped at every byte
./build-wasm.sh member && node --test ../tests/lib.test.js             # lib/zk
node check-browser.mjs                                                 # lib/ in Chrome
```
