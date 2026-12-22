# Prove you are on a list

One identity, any number of scopes, a different code in each. The proof says "one of these entries is mine, and I sign this message" without saying which entry. It rests on SHA-256 alone: no elliptic curve, no trusted setup, no proving key to fetch.

```js
import { identity, rootOf, prove, verify } from "zapping"; // npm install github:codician-team/zapping

const me = identity();              // { secret, commitment }; the secret stays on the device
list.push(me.commitment);           // public: an array of everybody's commitments
const root = rootOf(list);          // compare it with the root everybody sees, before you prove

const { code, proof } = prove({ list, identity: me, scope: "acme/vote-7", message: "yes" });

const ok = verify({ root, scope: "acme/vote-7", message: "yes", code, proof }); // then store the code, see below
```

| Call | Gives |
|---|---|
| `identity()` | `{ secret, commitment }`, new and random |
| `identity(secret)` | the same identity again, from 32 random bytes or 64 lowercase hex characters. `undefined` and `null` throw: a secret that was never stored must not turn into somebody new |
| `prove({ list, identity, scope, message })` | `{ code, proof }`, the proof as a `Uint8Array`. Throws if the identity is not on the list. Takes about a second and blocks: in a page, use [`zapping/browser`](#in-a-page) |
| `verify({ list or root, scope, message, code, proof })` | `true` or `false`, at once. Malformed input is `false`, never an exception, and every input has one accepted form |
| `rootOf(list)` | the 32 bytes that stand for a whole list, order included |
| `codeFor(identity, scope)` | the code `prove` would give, without the proof |

Scopes and messages are strings, hashed as UTF-8 exactly as given; write bytes as hex. Codes, roots and commitments are 64 lowercase hex characters. `console.log(me)` prints the secret, and so does any error report that includes the object: keep it out of both.

**Loading.** Importing the package loads and compiles about 700 KB of WebAssembly (683 KB, 234 KB compressed), once. Import it when it is needed rather than with the rest of the page: `const { verify } = await import("zapping")`. Engines finish compiling during the first proof, so that one takes a little longer.

It runs in Node 20 or later and in browsers with WebAssembly SIMD and top-level `await`. A page's Content Security Policy needs `'wasm-unsafe-eval'` in `script-src`.

## In a page

```js
import { proveInWorker, closeWorker } from "zapping/browser";

const { code, proof } = await proveInWorker({ list, identity: me, scope: "acme/vote-7", message: "yes" });
closeWorker(); // gives back about 180 MB; the next proof starts a new worker
```

`proveInWorker` takes what `prove` takes and does it in a Web Worker, so the page stays responsive. The first call starts the worker, later calls use the same one, in order. It rejects where `prove` throws, and if the worker cannot start or is closed.

If you write a worker yourself, do not import the package at its top. The package waits for its WebAssembly while it loads, a worker that waits there is not listening yet, and the first message is lost without an error. Set `onmessage` first and load the package with `import()`, as [`prove-worker.js`](prove-worker.js) does.

There is no asynchronous `verify`, on purpose. It would return a promise, a promise counts as true, and one forgotten `await` would accept every proof.

**With Vite:**

```js
export default {
  worker: { format: "es" },                 // to build at all
  build: { target: "es2022" },              // Vite 5 and 6: top-level await
  optimizeDeps: { exclude: ["zapping"] },   // Vite 7 and earlier, development server
};
```

**What was tested where.** `proveInWorker` is tested in Node, with a small stand-in for `Worker`. In browsers it was tested in Chrome 159 from a plain folder, and with Vite 5.4, 6.4, 7.1, 8.3 and 8.4, both the development server and a build (`node prover/check-browser.mjs`). It was also tested in Safari 26 on a simulated iPhone, from a plain folder. Firefox, real phones and other bundlers were not tested. The type declarations were checked under strict settings with TypeScript 5.1 to 7.1.

## What a verifier must do

`verify` answers one question: did somebody on this list prove this message, in this scope, with this code? The rest is yours.

1. **Use one list for everybody**, closed before the first proof, and show everybody its root. A person who is given a list of their own is recognised by it. So whoever proves should compare `rootOf(list)` with the root everyone else sees, and whoever verifies should compute the root from a list they have checked, never take it from the sender of a proof.
2. **Count a code once, in one step.** Looking whether a code is there and then storing it lets two requests at the same moment both pass. Give the table a unique key of scope and code, insert, and count the answer only if a row was added:

   ```sql
   INSERT INTO used (scope, code) VALUES (?, ?) ON CONFLICT DO NOTHING; -- with PRIMARY KEY (scope, code)
   ```

   Do this after `verify` says `true`. Compare codes, not proofs: one person can make many different proofs with the same code.
3. **Put your application's name in the scope.** The code depends on the identity and the scope only, so two applications, or two lists, that use the same scope see the same codes. Never let another application choose the scope that a person proves in.
4. **Decide who gets on the list.** Someone with two identities on it has two codes. The same commitment twice gives only one.
5. **Limit the size of requests.** A proof has about 295 KB. `verify` refuses anything above 1 MiB, but by then your server has already received it.

**Sending a proof.** Send the bytes as they are, `fetch(url, { method: "POST", body: proof })`, or as base64 (about 395 KB). Do not put the array through `JSON.stringify`: that gives an object with 295,000 numbered fields, twelve times the size, which is not a `Uint8Array` when it arrives, and `verify` answers `false`.

## Coming from Semaphore v4

| Semaphore 4.14 | Here |
|---|---|
| `new Identity()` | `identity()` |
| `new Identity(privateKey)`, `Identity.import(text)` | `identity(secret)`: 32 random bytes, never a password |
| `identity.export()` | `me.secret` |
| `identity.commitment` (a bigint) | `me.commitment` (64 hex characters) |
| `new Group(members)`, `group.addMember(c)` | an array, `list.push(c)` |
| `group.root` | `rootOf(list)` |
| `await generateProof(identity, group, message, scope)` | `await proveInWorker({ list, identity, scope, message })`, or `prove(...)` without a promise |
| `proof.nullifier` | `code` |
| `await verifyProof(proof)` | `verify({ root, scope, message, code, proof })`, without a promise |
| `identity.signMessage(m)`, `Identity.verifySignature` | nothing |
| `SemaphoreVerifier` and the other contracts | nothing: a proof is too large to check on a blockchain |

What changes besides the names:

* **Everybody needs a new identity.** A Semaphore commitment is made from a public key on a curve and cannot be converted. Collect new commitments and start a new list.
* **You say what you expect.** A Semaphore proof carries its own root, scope and message, which you then compare with yours. Here `verify` takes them from you, and there is nothing in the proof to trust by mistake.
* **Numbers are not scopes.** Semaphore turns `1`, `"1"` and `"0x01"` into the same scope. Here a scope is a string, taken as it is, and those two strings differ: write numbers one way, such as `String(n)`.
* **Keep the order of the list.** Everybody must use the same commitments in the same order. Sorting them is the easy way.
* **It is slower and larger.** See the next table.

## Limits, and honest numbers

| | Here | Semaphore |
|---|---|---|
| Size of a proof | about 295 KB | a few hundred bytes |
| Making one, on an Apple M4 Max | about 1 s in WebAssembly, one thread | about 0.1 s (79 ms measured) |
| Checked by a smart contract | not practical | yes |
| Rests on | SHA-256 | the curve BN254 and a trusted setup |
| Outside review | **none**, nor of the Plonky3 release it is built on, as far as we know | audited |

| | |
|---|---|
| Memory for proving | 178 MB at the peak, held until the page or worker is closed: call `closeWorker()` when you are done. Phones were not measured |
| Verifying | about 4 ms and 3 MB, plus the root: 2 ms for 1,000 entries, 1.8 s for a full list |
| Entries on a list | up to 1,048,576 |
| Soundness, proven | **100 bits** for the weakest step, about 99 with the errors of all steps added up, with the refereed bound of [Ben-Sasson, Carmon, Ishai, Kopparty and Saraf](https://doi.org/10.1145/3614423) (J. ACM, 2023); 111 bits with that of a 2026 preprint by [Dao, Kominers and Thaler](https://eprint.iacr.org/2026/2056). Both count the proof of work in a proof (16 bits before the queries, 8 before batching). Without it they are 89.2 and 95.9 bits ([the calculation](https://github.com/codician-team/zapping/blob/main/prover/RESULTS.md#security-step-by-step)) |
| Soundness, conjectured | 128 bits, under the usual conjecture for this kind of proof |

* Whoever gets hold of a secret can find every proof its owner ever made, in every scope.
* A small list, the time a proof arrives or the network address it comes from can give a person away. The proof does not help with that.
* Do not use it where a mistake would cost someone their safety or a public election its result.

The specification is [`docs/MEMBERSHIP.md`](https://github.com/codician-team/zapping/blob/main/docs/MEMBERSHIP.md), with test vectors in [`vectors.json`](vectors.json). The argument for the proof is [`prover/SOUNDNESS.md`](https://github.com/codician-team/zapping/blob/main/prover/SOUNDNESS.md), section 12. `lib/zk/` is built by `prover/build-wasm.sh member`; do not edit it by hand.

The polls on [zapp.ing](https://zapp.ing) use an older form in which an entry belongs to one scope: `import { entry, prove, verify } from "zapping/member"`.
