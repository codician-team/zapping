# The heist's key finder

The engine behind [zapp.ing/heist](https://zapp.ing/heist/). A toy ecash mint signs tokens the way Cashu's secp256k1 keysets do (a blind signature under one secret key k, public key K = kG). The visitor's browser finds k from K, prints tokens the mint accepts, and then finds there is nothing to steal from Zapping, which has no key.

The curves are toys: the same equation as secp256k1, y² = x³ + 7, with a prime number of points, but 32 to 64 bits instead of 256. The search needs about √n steps, so a 64-bit toy takes seconds to minutes, and secp256k1 would take about 2^127 steps. This shows why a mint's whole security rests on one discrete logarithm; it does not show that secp256k1 can be broken today. A large quantum computer is the threat to it, not this search.

## Files

- `src/lib.rs`: the search in Rust, compiled to `site/js/heist/crack.wasm` (raw `extern "C"` exports, no dependencies, no bindings).
- `gen-curves.py`: regenerates `site/js/heist/curves.js`. It counts points from p = a² + 3b² (Cornacchia), and checks that p and n are prime, n ≠ p, nG = O, and that the embedding degree is not small.
- `site/js/heist/toymint.js`: the toy mint in BigInt (BDHKE as in Cashu NUT-00).
- `site/js/heist/cracker.js` and `crack-worker.js`: run the search on every core and solve the collision.

## Method

Parallel Pollard rho with distinguished points (van Oorschot and Wiener). Each walk steps P → P + M_j through 64 fixed points M_j = c_j G + d_j K chosen by P's x-coordinate (an r-adding walk), so every point is a G + b K with known a, b. Walks report points whose x ends in a run of zero bits and keep going; the page keeps them in a Map keyed by x, and two with the same x give k = (a − a') / (b' − b) mod n. Each thread moves all its walks a step at a time and shares one field inversion (a branch-free binary GCD) among them. Field elements are Montgomery-form u64s. No negation map, so the expected work is √(πn/2) steps. The batch size and the share of distinguished points are chosen per curve and core count so that a run draws a few thousand trails and the wait for the last distinguished point adds little.

On a 16-core M4 Max (15 threads) it does about 25 million steps per second per thread: 48 bits in about 0.1 s, 56 bits in about 1 s, 64 bits in about 15 s on average.

## Build and test

```sh
./build-wasm.sh                      # Rust with the wasm32-unknown-unknown target; writes ../site/js/heist/crack.wasm
cargo test --release                 # the arithmetic, on the host
python3 gen-curves.py                # only to regenerate the curves
npm test                             # from the repository root: tests/heist.test.js
```

The build script rewrites the builder's paths and drops the module's custom sections, so the published `.wasm` says nothing about the machine it was built on.
