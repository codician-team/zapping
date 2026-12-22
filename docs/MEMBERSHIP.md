# Membership proofs: the specification

A public list holds one commitment per person. A person on it can prove "one of these entries is mine, and I sign this message", without saying which entry. Each proof carries a **code**. One identity has one code per **scope**, so a scope can refuse a second proof, and nothing visible connects its codes in different scopes.

This page, together with [`air.rs`](../prover/zap-spend/src/air.rs) and the source of Plonky3 0.8.0, is enough for a second implementation. For everything but the proof itself (identities, lists, codes, digests) the page alone is enough. The JavaScript library is [`lib/`](../lib/README.md), the statement and its prover are in [`prover/zap-spend`](../prover/zap-spend/src/member.rs), the argument is [`prover/SOUNDNESS.md`](../prover/SOUNDNESS.md), section 12, and the test vectors are [`lib/vectors.json`](../lib/vectors.json). A second verifier, in plain JavaScript and in one file, is [`verifier/verify.js`](../verifier/verify.js); it shares no code with Plonky3, but the same project wrote it. Nobody outside the project has reviewed any of it.

Version string: `zapping/member-proof/v2/plonky3-0.8.0/babybear5/sha256`

## Hashes

`H` is SHA-256. `‖` joins bytes. `u64(n)` is `n` as 8 bytes, big-endian. Text in quotes is its ASCII bytes: every tag is exactly 8 bytes long. Hashes are written as 64 lowercase hex characters.

| Value | Bytes hashed | Length |
|---|---|---|
| `secret` | 32 random bytes; not a hash | 32 |
| `s` | `H("zap/iden" ‖ u64(0) ‖ secret)` | 48 |
| `rho` | `H("zap/iden" ‖ u64(1) ‖ secret)` | 48 |
| `C` | `H("zap/memb")` = `06d1c037a442a4be38c1d8e950afd0250eb204ba3dd7df65908f0f9d129fcac1` | 8 |
| commitment `cm` | `H("zap/note" ‖ u64(0) ‖ s ‖ rho ‖ C)` | 112 |
| tree node | `H("zap/node" ‖ left ‖ right)` | 72 |
| scope hash `S` | `H("zap/scop" ‖ u64(length of scope) ‖ scope)` | 16 + scope |
| scope tag `t` | the first 20 bytes of `S` | |
| `code` | `H(s ‖ t)` | 52 |
| digest `m` | `H("zap/sign" ‖ S ‖ u64(length of message) ‖ message)` | 48 + message |

Scopes and messages are text, hashed as UTF-8; lengths count bytes. The text is taken exactly as given: no Unicode normalisation, no trimming, no removal of a byte order mark. `é` as one character and `é` as two are different scopes. Text that has no UTF-8 encoding (half a surrogate pair) is refused. To sign bytes, write them as hex.

How `s` and `rho` come from `secret` is a convention between a person's own devices. The proof does not depend on it.

**The list** is a sequence of at most 2^20 = 1,048,576 commitments; its order counts. Its root is the top of a binary tree of depth 20 whose leaves are the commitments, in order from the left, and 32 zero bytes in every other place. The root of the empty list is `7516103550e547ba611618348ddcf1ef64de43a36bfe33c26a314c7c84cc6065`. An entry of 32 zero bytes is refused, so that two different lists cannot have the same root. The same commitment may stand in a list more than once. That gives its owner no second code, since the code depends on `s` and the scope only.

## The statement

Public: the root `R` (32 bytes), `code` (32), `t` (20), `m` (32).
Secret: `s` and `rho` (32 bytes each), an index below 2^20, 20 siblings (32 bytes each).

```
n_0     = H("zap/note" ‖ u64(0) ‖ s ‖ rho ‖ H("zap/memb"))
n_{i+1} = H("zap/node" ‖ n_i ‖ sibling_i)     if bit i of the index is 0 (bit 0 is the lowest)
        = H("zap/node" ‖ sibling_i ‖ n_i)     if it is 1
n_20    = R
code    = H(s ‖ t)
```

`m` is not part of the relation. It goes into the transcript from which every challenge is drawn, so a proof made for one `m` fails for any other.

Three choices that may look odd:

* **The 0 and `H("zap/memb")` are constants.** An entry has the form of a note of the Zapping mint, with a denomination the mint does not have. The verifier has no input for either value, so an entry can never be a note, nor a note an entry.
* **`code` has no tag.** The message is `s ‖ t` and nothing else because 52 bytes fit in one SHA-256 block and 60 do not. Its first 32 bytes are secret and look random, and every other hash over `s` has another length.
* **`t` has 20 bytes, `m` has all of `S`.** Two scopes with the same tag give everybody the same code in both. Finding such a pair takes about 2^80 hashes, and what it buys is that whoever named both scopes can connect the codes used in them. A proof still fits only one of the two, because `m` differs.

## The proof

A proof is a byte string of about 295 KB (292 to 298 KB). Its size depends on random positions, and only through the lists of digests of the Merkle paths: everything else is 225,934 bytes, and no valid proof is longer than 303,768. A verifier may refuse anything above 1 MiB, as the library does.

The first byte is **130**. The rest is a Plonky3 0.8.0 `p3_uni_stark::Proof`, encoded with [postcard](https://postcard.jamesmunns.com/wire-format) 1.x, with nothing after it. It must be the one encoding postcard produces: postcard's decoder also reads a length written with needless extra bytes (`81 00` for `01`), and a verifier must refuse such a proof. Decoding, encoding again and comparing does that. The proofs that spend the mint's notes begin with 1 and have their own version string; neither kind verifies as the other. Their bytes are described in [`prover/SOUNDNESS.md`](../prover/SOUNDNESS.md), section 7.1.

**Encoding.** A *list* is its length as a varint (7 bits per byte, lowest first), then its items. An *option* is one byte 0, or 1 and then the value. A *digest* is 32 bytes, and a *root* is a list of one digest, never more: Plonky3's decoder also reads 2, 4, 8 or more there, and its verifier then checks the first and ignores the rest, so a verifier built on it has to refuse such a proof itself, for each of the five roots. A *field element* is 4 bytes, little-endian, holding `x · 2^32 mod p`, and must be below `p = 2^31 − 2^27 + 1`. An *extension element* is 5 field elements, the coefficients of 1, X, X², X³, X⁴ modulo X⁵ − 2.

| In order | Encoding |
|---|---|
| version | the byte 130 |
| roots: trace, quotient, masking polynomial | root, root, option of a root (present) |
| trace at ζ | list of 493 extension elements |
| trace at the next point, ζ · g with g of order 4,096 | option (present) of a list of 493 |
| preprocessed columns | two options, both absent |
| quotient chunks at ζ | list of 8 lists of 5 |
| masking polynomial at ζ | option (present) of a list of 5 |
| the hiding scheme's extra openings | list of 3, for the masking polynomial, the trace and the quotient; each a list of its matrices (1, 1 and 8); each of those a list of its points (1, 2 and 1); each of those a list of 5 extension elements. Every level has its own length |
| proof of work before batching | field element |
| FRI roots | list of roots, one per folding round (2) |
| proof of work per folding round | list of field elements (2, both zero) |
| opened rows of the masking polynomial, the trace and the quotient | list of 3, each: the rows, a list per query of a list per matrix (1, 1 and 8 matrices) of a list of 10, 498 and 10 elements; the salts, a list per query of a list per matrix of a list of 4 elements; the list of digests of the pruned Merkle paths |
| openings of the folding rounds | list of 2, each: the siblings, a list per query of a list of 15 extension elements; the salts, a list per query of a list with one matrix of a list of 4 elements; the list of digests |
| final polynomial | list of 32 extension elements |
| proof of work before the queries | field element |
| log2 of the committed trace height | varint, must be 13 |
| proof of work before ζ | field element, zero |

**Parameters.**

| | |
|---|---|
| Field; challenge field | BabyBear; its extension of degree 5, modulo X⁵ − 2 |
| Trace | 4,096 rows of 493 columns, one SHA-256 round per row; doubled to 8,192 rows by the zero-knowledge mode |
| Constraints | 745, of degree at most 3; 9 periodic columns; 8 quotient chunks |
| FRI | blowup 8, 64 queries, folding by up to 16, final polynomial of 32 coefficients |
| Proof of work | 16 bits before the queries, 8 before batching, none elsewhere |
| Zero knowledge | `HidingFriPcs` with 5 random codewords; 4 random field elements of salt per Merkle leaf |
| Merkle trees of the proof | leaf: SHA-256 of each matrix's row followed by its salt, in the encoding above; node: one SHA-256 compression of `left ‖ right` from the standard initial state, without padding |
| Transcript | `SerializingChallenger32` over `HashChallenger` with SHA-256, whose first input is the version string (54 bytes) |

**Transcript labels.** Plonky3 has three layers, and each absorbs a label of its own before anything else. Without them every challenge comes out different. A label is these bytes:

| Bytes | |
|---|---|
| 64 | the byte 1, the name in ASCII, zeros, and in the last byte the length of the name |
| 32 | the fingerprint |
| 4 | the length of the next part, big-endian |
| 12 per number | the numbers, each as `00 00 00 08` and 8 bytes, big-endian |
| 1 | `80` |

It is absorbed as field elements: first its length in bytes, then its bytes in groups of three, each group read as a number with the lowest byte first. Like all field elements they go into the hash in the encoding above.

| Name | Absorbed before | Numbers | Fingerprint |
|---|---|---|---|
| `p3-uni-stark` | the trace root | 13, 12, 493, 0, 9, 8, 1, 0: log2 of the committed and of the real height, columns, preprocessed columns, periodic columns, quotient chunks, and whether the next row is opened, of the trace and of the preprocessed columns | `f9fe9cc8ee87d28ca3580d6f8432e9751c4eb3596cc5289af0005f114124baf3` |
| `p3-fri-pcs` | the values at ζ | 3, 1, 1, 1, 2, 8, 1, 1, 1, 1, 1, 1, 1, 1: the number of trees, and for each its number of matrices and the number of points of each matrix | `60742f355d92ce66b0fded57b9ff3600d615288589fdfd4ac18f8dc17bf80871` |
| `p3-fri` | the root of the first folding round | 3, 4, 4, 4: log2 of the blowup, of the largest fold, and of the fold of each round | `85090bdac97150e67b6689643b99e094f739e106e0e09dfcaccb5e51cf2f1988` |

A fingerprint is the Keccak-256 of a text in which Plonky3 lists the steps of that layer. The steps never change, so the fingerprints are constants, and nothing depends on their secrecy or on Keccak being strong. `tests/verifier.test.js` writes the three texts out and computes them.

The whole transcript, with → for what is drawn from it: version string, first label, trace root, public values → α; quotient root, root of the masking polynomial → ζ; second label, the opened values (masking polynomial, trace at ζ, trace at the next point, the eight chunks, each followed by its extra openings), proof of work → the batching challenge; third label, and for each folding round its root → its challenge; the final polynomial, proof of work → 64 positions of 16 bits.

**Public values.** 58 field elements, each a number below 2^16. Take `R ‖ code ‖ t ‖ m` as 29 big-endian 32-bit words; each word gives its low 16 bits, then its high 16 bits. Limbs 0 to 15 are `R`, 16 to 31 `code`, 32 to 41 `t`, 42 to 57 `m`.

**The constraints** are those of `prover/SOUNDNESS.md`, sections 3, 4 and 12. A verifier combines them in the order in which [`air.rs`](../prover/zap-spend/src/air.rs) states them. For how challenges are drawn from the transcript, the quotient, the opening argument and the pruned Merkle paths, the source of Plonky3 0.8.0 is the specification; this page only says how it is used. Sections 3, 5, 7 and 8 of [`verifier/verify.js`](../verifier/verify.js) show the same in some 200 lines with comments.

**To verify:**

1. Refuse a proof whose first byte is not 130, which does not decode, has bytes left over, is not encoded the one way described above, has a commitment of more than one root, contains a field element of `p` or more, or whose committed height is not 2^13.
2. Compute `R` from the list, and `t` and `m` from the scope and the message. Never take them from whoever sent the proof.
3. Run the Plonky3 verifier with the parameters, constraints and public values above.

## What a verifier must do

* **Everyone proves against the same list.** Someone who is shown a list of their own gives themselves away by proving against it. Publish the list in a fixed order (sorted, for example), close it before the first proof, and let everyone compare its root with their own before they prove.
* **Remember the codes of each scope** and refuse a second one, in one atomic step: insert the pair of scope and code under a unique key, and count the answer only if the insert succeeds. Verification alone does not notice a repeat. Compare codes, never proofs: the same person can make any number of different proofs with one code.
* **Accept one spelling of every input.** If `AB…` and `ab…` both passed as a code, one person could answer twice. A code, a root and an entry are 64 lowercase hex characters and nothing else; a scope and a message are text and never the bytes of a text; a proof has one encoding.
* **Name scopes so that nobody else would use them**, with the name of the application in them. The code depends on the identity and the scope, not on the list or the application: two applications with the scope `vote-1` see the same codes. For the same reason a person's own software should show the scope it is asked to prove in, and never let one application ask for a proof in another's scope.
* **Decide who gets on the list.** The proof shows that an entry is on it, not that a person has only one. Two identities have two codes.

## Numbers

| | |
|---|---|
| Security, proven, for the weakest step (about 99 bits if the errors of all steps are added up) | 100.5 bits with the refereed bound of Ben-Sasson, Carmon, Ishai, Kopparty and Saraf (J. ACM 70(5), 2023, [ePrint 2020/654](https://eprint.iacr.org/2020/654)); 111.3 bits with that of a 2026 preprint by Dao, Kominers and Thaler ([ePrint 2026/2056](https://eprint.iacr.org/2026/2056)) |
| The same without the proof of work (16 bits before the queries, 8 before batching) | 89.2 and 95.9 bits |
| Security, conjectured | 128 bits: the collision resistance of SHA-256 is the smallest term |
| Size of a proof | about 295 KB |
| Proving, WebAssembly in Node 26, Apple M4 Max | about 1.05 s, one thread, 178 MB of WebAssembly memory at the peak |
| Verifying, same machine | about 4 ms and 3 MB of memory, plus the root of the list (1,000 entries: 2 ms; 100,000: 0.2 s; 1,048,576: 1.8 s) |

## What is not covered

* **Outside review.** There has been none, of this statement or of Plonky3 0.8.0 as far as we know.
* **A proof of zero knowledge for the whole protocol.** The mode used hides statistically, and its authors give no proof for all of it (`SOUNDNESS.md`, section 9).
* **Non-malleability.** Whether someone can turn a valid proof into another valid proof of the same statement is not argued. It would carry the same code and the same message. What a verifier does rule out is a second encoding of the same decoded proof.
* **A lost or stolen secret.** Whoever has the secret can compute every code the identity ever had or will have, and so find all its proofs. There is no way to replace a secret on a list except to change the list.
* **A guessable secret.** The commitment is a hash of it. A secret made from a password can be found by trying passwords.
* **Everything around the proof**: network addresses, the time a proof arrives, a small list, a message that gives its author away.
* **Side channels.** Neither the prover nor the JavaScript hashing runs in constant time, and secrets are not wiped from memory.
* **Checking on a blockchain.** At this size it is not practical.

## Test vectors

`lib/vectors.json` has eleven cases (text beyond ASCII, two spellings of one letter, empty inputs, zero bytes and line ends, a list of one) with every intermediate value, three Merkle paths that include the first and the last place, and one proof. They were computed by [`prover/member-vectors.mjs`](../prover/member-vectors.mjs), which was written from this page and shares no code with the library or the prover. `tests/lib.test.js` checks them from JavaScript and `prover/zap-spend/tests/vectors.rs` from Rust. An independent Python version, written from this page during a review inside the project, gives the same values.
