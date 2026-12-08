# Zapping: Spend-Proof Survey and Estimate

The Zapping project · zapp.ing

**8 December 2026. Nothing was measured for this document.** Every number below comes from someone else's published benchmark, read at its source on this date. The estimates for our own statement are extrapolations and are labelled as such.

## Bottom line

- **Speed is very likely fine.** Two SHA-256-based, zero-knowledge provers handle a statement of our size in 70 to 270 ms on a laptop-class processor. A few seconds on a phone (hypothesis H1) looks comfortable, but nobody has published a phone measurement for our kind of statement.
- **Under 45 KB is not achievable.** No hash-based zero-knowledge prover in the published data comes close. A spend proof cannot ride inside an unmodified Fedimint transaction, which is capped at about 50 KB.
- **Proof size depends on the family of prover.** The fastest one gives about 430 KB. A slower-growing design from Google gives about 140 KB for a comparable statement. A commonly quoted range of 50–200 KB holds only for the second kind.

## 1. How big our statement is

The spend proof in Section 5 of the whitepaper is almost entirely SHA-256. Counting calls to the SHA-256 compression function (one per 64-byte block, including padding):

| Part | Blocks |
|---|---|
| Commitment `cm` (about 110 bytes of input) | 2 |
| Nullifier `nf` (38 bytes of input) | 1 |
| Each Merkle level (64 bytes of input plus padding) | 2 |
| **Total at tree depth 20** | **43** |
| **Total at tree depth 32** | **67** |

If a Merkle node were hashed with a single compression and no padding, as Zcash's first shielded pool did, the totals would be 23 and 35. The public benchmarks below prove SHA-256 over a 2,048-byte input, which is 33 blocks. That is between half of and the same as our statement.

## 2. Which provers meet our two requirements

The requirements are: (A) no elliptic curves anywhere, with the prover's own internal hash set to SHA-256; (B) real zero knowledge. Each prover's current repository was checked on 8 December 2026.

| Prover | (A) Internal hash | (B) Zero knowledge | Ready-made SHA-256 circuit | How it installs |
|---|---|---|---|---|
| **Binius64** | SHA-256 by default | Yes, by switching to `ZKProver` | Yes | Rust, from its git repository only |
| **Plonky3** | SHA-256 available, also Keccak and BLAKE3 | Yes, with `HidingFriPcs` and a salted Merkle tree | Yes, one compression per row; chaining them is our work | Rust, from crates.io |
| **Longfellow (Google)** | SHA-256 Merkle tree. Version 1 also uses AES for challenges; version 2 is SHA-256 only but marked "not final" | Yes | Yes | C++ with CMake; the Rust version is unpublished and in flux |
| RISC Zero | No. The prover now rejects every internal hash except Poseidon2 | Claimed, with no written proof | Yes | Separate installer that downloads binaries |
| Winterfell | SHA3 or BLAKE3, no SHA-256 | No, by its own README | No | Rust, from crates.io |
| Stwo | Blake2s, Blake3 or Keccak, no SHA-256 | Not in the core library | No | Rust, pinned nightly compiler |
| Ligetron | SHA-256 | Not stated in its documentation | Yes | Heavy source build |

Three provers meet both requirements with SHA-256: **Binius64, Plonky3 and Longfellow**. Two caveats on them:

- **Plonky3:** no example in its repository combines the SHA-256 circuit, a SHA-256 Merkle tree and the zero-knowledge setting. That they fit together is our inference from the code's interfaces, not something seen running. Its documentation also warns that the hiding setting alone does not establish zero knowledge of the whole protocol.
- **Binius64:** zero knowledge comes from wrapping the base prover in a second proof system. The published benchmark runs it at 96-bit security.

Longfellow is not a STARK. It is a different hash-based design (Ligero with sumcheck). The whitepaper therefore asks for a "transparent, hash-based proof system" and does not require a STARK.

## 3. Published measurements

### Ethereum Foundation client-side proving benchmark

SHA-256 over a 2,048-byte input (33 blocks), Apple M1 with 8 cores and 16 GB, results dated 2 November 2026. Only hash-based provers are shown.

| Prover | Zero knowledge | Proving time | Proof size | Peak memory | Verifying time | Security bits |
|---|---|---|---|---|---|---|
| Flock | No | 34 ms | 538 KB | 54 MB | 6 ms | 100 |
| **Binius64** | **Yes** | **67 ms** | **425 KB** | **260 MB** | **59 ms** | **96** |
| ProveKit (WHIR) | Yes | 1.97 s | 3,228 KB | 1.2 GB | 389 ms | 128 |
| Stark-V | No | 2.18 s | 1,760 KB | 2.2 GB | 16 ms | 94 |
| Cairo-M | No | 2.51 s | 1,101 KB | 2.7 GB | 11 ms | 88 |
| Ligetron | No | 5.72 s | 7,593 KB | 151 MB | 1.55 s | 128 |
| RISC Zero | No | 18.5 s | 223 KB | 1.6 GB | 13 ms | 96 |
| Plonky2 | Yes | 24.4 s | 183 KB | 9.8 GB | 820 ms | 97 |
| Miden | No | 60.6 s | 283 KB | 11.4 GB | 3 ms | 94 |

The zero-knowledge column is the benchmark's own label. The benchmark does not say which internal hash each prover was run with, apart from what Section 2 establishes for Binius64. Plonky3 is not in the SHA-256 results.

Binius64 at 128 bytes of input (3 blocks) takes 47 ms, 395 KB and 143 MB. Going from 3 to 33 blocks adds 21 ms, 30 KB and 117 MB.

### Google Longfellow

- **SHA-256 in zero knowledge, version 1 (C++), Mac M4, one thread:** 5.3 ms for 1 block, 125 ms for 32 blocks, 133 ms for 33 blocks. That is about 4 ms per block. No proof size is published for this case. The test uses parameters commented as "109+ bits of security".
- **Complete credential presentation, version 2 (Rust), one core of a Ryzen 9 9950X, dated 20 November 2026:** proving 134 ms, verifying 75 ms, proof 138,272 bytes, prover memory 42 MiB. This statement checks signatures and hashes a credential; it is a different statement from ours but of the same general weight. The stated ideal-model error is at most 2^-128.
- **On phones:** the paper behind this system reports a few hundred milliseconds on mobile devices for the credential flow; its journal version gives 437 ms and 931 ms on two recent phones.

## 4. Estimate for our statement

These are extrapolations from the numbers above, not measurements.

| | Binius64 (zero knowledge) | Longfellow |
|---|---|---|
| Basis | Linear growth between its 3-block and 33-block results | 4 ms per block for time; the credential proof for size |
| Proving, depth 20 (43 blocks) | about 75 ms on an 8-core M1 | about 170 ms on one M4 core |
| Proving, depth 32 (67 blocks) | about 90 ms on an 8-core M1 | about 270 ms on one M4 core |
| Proof size | about 430–460 KB | roughly 100–250 KB; not published for a SHA-only statement |
| Prover memory | about 300–400 MB | tens of MB |
| Verifying | about 60 ms | about 75 ms for the credential statement |
| Security level of the source numbers | 96 bits | 109 bits or more (version 1 test); 2^-128 ideal-model error (version 2) |

**Phone estimate.** There is no published phone measurement of SHA-256 proving for either prover. If a mid-range phone core is two to four times slower than one M4 core, Longfellow's numbers suggest roughly 0.4 to 1.1 seconds for our statement. Google's published phone figures for the credential statement, 437 ms and 931 ms, are consistent with that. For Binius64, which uses all cores, there is no sound basis for a phone number. Its memory use of 300 to 400 MB is high for a phone app but not disqualifying.

## 5. What this means for the whitepaper

| Question | Answer from published data |
|---|---|
| Can a mid-range phone prove in a few seconds? (H1) | Supported indirectly. Likely about one second with a Longfellow-type prover. Not measured. |
| How large is a spend proof? (H2) | About 140 KB for a comparable statement with a Longfellow-type prover; 180–540 KB with the fast FRI- and BaseFold-based provers. |
| Can a proof fit a 50 KB transaction, the limit in unmodified Fedimint? | No. Nothing hash-based and zero-knowledge is near that size. |
| How long does a guardian take to verify? (H5) | Tens of milliseconds: 59 to 75 ms per proof in the published data. |
| How much history does a million spends produce? | Roughly 140–450 GB. |
| Must the proof system be a STARK? | No. The smallest proofs come from a hash-based system that is not one. |

Two consequences for the plan:

- **A module inside unmodified Fedimint cannot carry a proof in a transaction.** It would have to verify proofs outside the ordered transaction, which the whitepaper treats as a last resort. This is a main reason the whitepaper specifies a purpose-built federation.
- **Size and speed pull in different directions.** Binius64 is the fastest and has the largest proofs. Longfellow has the smallest proofs and tiny memory, but its SHA-256-only version is unfinished. Plonky3 is the unknown. All three should be measured.

## 6. What was not done

- No code was written and nothing was run.
- No proof of our exact statement exists anywhere; every figure is for a neighbouring statement.
- No phone was measured, by us or in the sources, for SHA-256 with these provers.
- Plonky3 with SHA-256 and zero knowledge has no published number at all.
- The benchmark numbers are at 96 bits of security for Binius64. A 128-bit target would make proofs larger; by how much is not published.
- The survey of requirements (Section 2) was done by reading repositories. Three of its claims were re-checked at the source; the rest were not.

## Sources

- Ethereum Foundation client-side proving benchmarks: [ethproofs.org/csp-benchmarks](https://ethproofs.org/csp-benchmarks), with code and results at [privacy-ethereum/csp-benchmarks](https://github.com/privacy-ethereum/csp-benchmarks) and its [security-bit report](https://github.com/privacy-ethereum/csp-benchmarks/blob/main/results/stark_fri_security_report.md).
- [ZK Client-Side Proving: Myth or Imminent Reality?](https://hackmd.io/@QmCYMVNVQuqRJhiqMlXVdA/Sya1ewPA-e), the write-up of that benchmark.
- Google Longfellow: [benchmarks](https://github.com/google/longfellow-zk/blob/main/docs/content/en/docs/benchmarks.md), [Rust README with the version 2 performance table](https://github.com/google/longfellow-zk/blob/main/rust/README.md), [specification](https://github.com/google/longfellow-zk/blob/main/docs/specs/libzk.md), and the paper [Anonymous credentials from ECDSA](https://eprint.iacr.org/2024/2010.pdf).
- Binius64: [hash configuration](https://github.com/binius-zk/binius64/blob/main/crates/hash/src/lib.rs) and [architecture](https://github.com/binius-zk/binius64/blob/main/ARCHITECTURE.md).
- Plonky3: [repository](https://github.com/Plonky3/Plonky3), including `sha256-air` and `fri/src/hiding_pcs.rs`.
- RISC Zero: [prover source](https://github.com/risc0/risc0/blob/main/risc0/zkvm/src/host/server/prove/prover_impl.rs) and [security model](https://dev.risczero.com/api/security-model).
- [Winterfell](https://github.com/facebook/winterfell), [Stwo](https://github.com/starkware-libs/stwo), [Ligetron](https://github.com/ligeroinc/ligero-prover).
