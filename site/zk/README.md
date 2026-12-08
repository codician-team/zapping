# zk: Zapping spend proofs in WebAssembly

Built by `prover/build-wasm.sh` from `prover/zap-spend-web`. Do not edit these files by hand.

```js
import init, { prove, verify, nullifier, info } from "/zk/zk.js";
await init(); // fetches /zk/zk_bg.wasm (743 KB, 254 KB gzipped)

// Prove: all 32-byte values are 64 lowercase hex characters.
const proof = prove(JSON.stringify({
  s, rho, c,          // note secret, blinder, condition hash (zeros if unconditional)
  d,                  // denomination: integer (or lowercase hex string of the u64)
  siblings,           // array of 20 sibling hashes, leaf level first
  index,              // leaf position, integer below 2^20 (bit i = right child at level i)
  root,               // tree root the note is under
  m,                  // transaction digest the proof is bound to
}));                  // -> Uint8Array (about 145 KB); throws if the note is not under root

// Verify: returns true or false; throws only on malformed JSON.
const ok = verify(JSON.stringify({ root, nf, d, c, m }), proof);

nullifier(s);         // -> nf as hex, same as core.js nullifier(s)
info();               // -> JSON string with the proof format and security parameters
```

* `prove(json: string): Uint8Array`, `verify(json: string, proof: Uint8Array): boolean`.
* Proving takes about 1 s on an M4 Max in Node and uses about 172 MB of WebAssembly
  memory, single-threaded. Run it in a Web Worker so the page stays responsive.
* Randomness comes from `crypto.getRandomValues`. Two proofs of the same spend differ.
* Requires WebAssembly SIMD (all current browsers; Safari 16.4 or later).
* The page's Content Security Policy must allow `'wasm-unsafe-eval'` in `script-src`.

The Worker (server) uses the verifier-only build in `worker/zk`, which has the same
`verify(json, proof): boolean` and `info()`:

```js
import mod from "./zk/zk_bg.wasm";          // a WebAssembly.Module in a Worker
import { initSync, verify } from "./zk/zk.js";
initSync({ module: mod });
```

See `prover/SOUNDNESS.md` for what the proof proves and `prover/RESULTS.md` for measurements.
