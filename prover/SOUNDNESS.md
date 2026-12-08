# Soundness of the Zapping spend proof

This document states the relation the proof proves, lists every constraint of the AIR
(`zap-spend/src/air.rs`), and argues that any trace satisfying all of them yields a
witness for the relation. It then says what the proof system adds on top (zero
knowledge, Fiat-Shamir, proof decoding) and which tests back each claim.

## 1. The relation

Public: `R` (32 bytes), `nf` (32 bytes), `d` (u64), `c` (32 bytes), `m` (32 bytes).
Secret: `s`, `rho` (32 bytes each), siblings `sib[0..20]` (32 bytes each), direction bits `b[0..20]`.

The prover claims:

```
cm   = SHA256("zap/note" || u64be(d) || s || rho || c)                       (112 bytes)
n_0  = cm
n_{i+1} = SHA256("zap/node" || n_i || sib_i)   if b_i = 0                     (72 bytes)
        = SHA256("zap/node" || sib_i || n_i)   if b_i = 1
n_20 = R
nf   = SHA256("zap/null" || s)                                                (40 bytes)
```

This is exactly `commitment`, `nullifier` and `Tree` in `site/js/core.js`: bit `i` of the
leaf index is `b_i`, and empty siblings are the zero-subtree hashes, which are just
particular sibling values to the proof. `m` is not part of the relation; it is bound to
the proof through the Fiat-Shamir transcript (section 7).

## 2. What the proof system gives us

The proof is a Plonky3 0.8.0 univariate STARK (`p3-uni-stark`) over BabyBear with the
hiding FRI PCS. If the verifier accepts, then, except with probability about
2^-104 under the conjectured FRI soundness model (2^-61 proven; see `RESULTS.md`), the
prover knows a trace of 4096 rows over BabyBear that satisfies every constraint below
on every row, cyclically (the row after the last is the first), for the public values
the verifier itself derived from `R, nf, d, c, m`. The rest of this document is about that
trace.

Everything below is plain algebra over BabyBear, `p = 2^31 - 2^27 + 1`.

## 3. Layout

* 64 **slots** of 64 rows; slot `k` is one SHA-256 compression, row `t` of the slot is
  round `t`.
* Slot plan: slot 0 = **NF** (nullifier block), 1 = **CM1**, 2 = **CM2** (commitment
  blocks), `3+2i` = **NODE1**(level i), `4+2i` = **NODE2**(level i). Levels 0..19 are the
  path. Slots 43..63 continue the node pattern as *phantom* levels 20..30, so the node
  selectors can have period 128; nothing they compute is checked (section 6).
* Columns (493 per row, `cols.rs`). Bits are little-endian. A "word" in limbs is
  `[lo, hi]`, each meant to be a 16-bit value.

| Column | Form | Meaning on row t of a slot |
|---|---|---|
| `st[0..8]` | 8 x 32 bits | working variables a, b, c, d, e, f, g, h before round t |
| `na`, `ne` | 32 bits each | new a and new e produced by round t |
| `sig1, ch, tmp1, t1, sig0, maj` | limbs | Σ1(e), Ch, h+Σ1+Ch, T1, Σ0(a), Maj |
| `win[0..16]` | limbs | schedule window W[t .. t+16] |
| `wb`, `w14b` | 32 bits each | bits of `win[0]` and of `win[14]` |
| `ssig0, ssig1, stmp, nw` | limbs | σ0(W[t+1]), σ1(W[t+14]), σ1+W[t+9], W[t+16] |
| `hin[0..8]` | limbs | chaining input of this compression |
| `dig[0..8]` | limbs | first row only: output of the previous compression |
| `xfer[0..2]` | limbs | first row only: `carry_r` of the previous compression |
| `carry_r[0..2]` | limbs | words 6, 7 of the right child (NODE1 to NODE2) |
| `carry_s[0..8]` | limbs | the secret `s` |
| `dir` | 1 | Merkle direction bit |

* **Periodic columns** (computed by the verifier from `air.rs`, never part of the proof):
  `K_LO, K_HI` (period 64, the round constant of row t), `LAST` (period 64, 1 on t = 63),
  `ODD, EVEN` (period 128, 1 on the first row of odd / even slots), `NF, CM1, CM2, ROOT`
  (period 4096, 1 on the first row of slot 0, 1, 2 and 43). Derived selectors:
  `first = ODD + EVEN`, `not_last = 1 - LAST`, `node1 = ODD - CM1`,
  `node2 = EVEN - NF - CM2`, `iv_start = NF + ODD`, `chain_start = EVEN - NF`.
  `tests/constraints.rs::selectors_match_the_slot_plan` checks every one of these on all
  4096 rows.
* **Public values** (68 field elements): the big-endian words of `R`, `nf`, `u64be(d)`, `c`,
  `m`, each split into two 16-bit limbs. The verifier builds them from bytes, so every
  public limb is an integer in `[0, 2^16)`.

Notation: `pk(x)` packs 32 bit columns into two limbs, `pk(x) = [Σ_{i<16} 2^i x_i, Σ_{i<16} 2^i x_{16+i}]`.
`V(w) = w.lo + 2^16 w.hi` is the value of a limb pair. "a = b" between words means both limbs are equal.

## 4. The constraints

Each family has a name in `air::group`. Max degree is 3 (checked by
`tests/constraints.rs::degree_is_three`). The column "Forgery if removed" names the
mutant in `tests/mutants.rs` that the full AIR rejects and the AIR without that family
accepts (section 8).

| Family | Rows | Constraint | Forgery if removed |
|---|---|---|---|
| C1 `BOOL` | all | every column of `st`, `na`, `ne`, `wb`, `w14b` and `dir` is 0 or 1 | (argued, section 5.1) |
| C2 `SIG1` | all | `sig1 = pk(Σ1 bits of e)`, each bit an XOR3 polynomial of rotated bits of e (6, 11, 25) | `BigSigma1Rot` |
| C2 `CH` | all | `ch = pk(e_i f_i + (1-e_i) g_i)` | `ChXor` |
| C2 `SIG0` | all | `sig0 = pk(Σ0 bits of a)` (2, 13, 22) | `BigSigma0Rot` |
| C2 `MAJ` | all | `maj = pk(a_i b_i + c_i (a_i + b_i - 2 a_i b_i))` | `MajXor` |
| C2 `ADD_TMP1` | all | `tmp1 = pk(h) + sig1 + ch` (add, 3 terms) | `Tmp1NoH` |
| C2 `ADD_T1` | all | `t1 = tmp1 + [K_LO, K_HI] + win[0]` | `T1NoK`, `T1NextW` |
| C2 `ADD_NA` | all | `pk(na) = t1 + sig0 + maj` | `NaPlusOne` |
| C2 `ADD_NE` | all | `pk(ne) = pk(d) + t1` (2 terms) | `NeFromC` |
| C3 `SHIFT` | t ≤ 62 | next `(a..h) = (na, a, b, c, ne, e, f, g)` as packed equalities | `ShiftDFromB`, `StateSplice` |
| C4 `W0_BRIDGE` | all | `win[0] = pk(wb)` | `Sigma0ViaWb` |
| C4 `W14_BRIDGE` | all | `win[14] = pk(w14b)` | `W14FromW13` |
| C4 `SSIG0` | all | `ssig0 = pk(σ0 bits of next.wb)` (7, 18, shift 3) | `Sigma0ViaSsig0`, `SmallSigma0Rot` |
| C4 `SSIG1` | all | `ssig1 = pk(σ1 bits of w14b)` (17, 19, shift 10) | `SmallSigma1Rot` |
| C4 `ADD_STMP` | all | `stmp = ssig1 + win[9]` | `StmpW8`, `ScheduleXor` |
| C4 `ADD_NW` | all | `nw = stmp + ssig0 + win[0]` | `NwW1` |
| C4 `WIN_SHIFT` | t ≤ 62 | next `win[i] = win[i+1]` (i < 15), next `win[15] = nw` | `WinSplice` |
| C5 `HIN_FIRST` | t = 0 | `hin[j] = pk(st[j])` | `HinNotInit` |
| C5 `HIN_COPY` | t ≤ 62 | next `hin = hin` | `HinDrift` |
| C5 `CARRY_R_COPY` | t ≤ 62 | next `carry_r = carry_r` | `CarryRDrift` |
| C6 `DIGEST` | t = 63 | next `dig[j] = hin[j] + pk(fin_j)`, `fin = (na, a, b, c, ne, e, f, g)` (add, 2 terms) | `NoFeedForward`, `SkipLevel` |
| C6 `XFER` | t = 63 | next `xfer = carry_r` | `XferOther` |
| C7 `CARRY_S` | all (cyclic) | next `carry_s = carry_s` | `CarrySDrift` |
| C8 `IV_START` | first row of slots 0, 1 and every odd slot | `pk(st[j]) = IV[j]` | `OtherIv` |
| C8 `CHAIN_START` | first row of slot 2 and every even slot ≥ 4 | `pk(st[j]) = dig[j]` | `Cm2FromIv` |
| C9 `MSG_NF` | row 0 | `win = ("zap/", "null", carry_s[0..8], 0x80000000, 0, 0, 0, 0, 320)` | `NfTag`, `NfLen`, `NfOtherS` |
| C9 `MSG_CM1` | row 64 | `win[0..2] = ("zap/", "note")`, `win[4..12] = carry_s` | `Cm1Tag`, `Cm1OtherS` |
| C9 `PUB_D` | row 64 | `win[2], win[3]` = the two words of `u64be(d)` (public) | `DOther` |
| C9 `PUB_NF` | row 64 | `dig = nf` (public) | `NfClaimOther` |
| C9 `MSG_CM2` | row 128 | `win[12..16] = (0x80000000, 0, 0, 896)` | `Cm2Len` |
| C9 `PUB_C` | row 128 | `win[4..12] = c` (public) | `COther` |
| C9 `NODE1_TAG` | first row of NODE1 slots | `win[0..2] = ("zap/", "node")` | `NodeTag` |
| C9 `MUX` | first row of NODE1 slots | `(1 - dir)(win[2+j] - dig[j]) = 0` for j < 8; `dir (R_j - dig[j]) = 0` with `R_j = win[10+j]` (j < 6), `carry_r[j-6]` (j = 6, 7) | `MuxIgnored`, `MuxTailFromSibling` |
| C9 `MSG_NODE2` | first row of NODE2 slots | `win = (xfer[0], xfer[1], 0x80000000, 0 x 12, 576)` | `Node2Tail`, `Node2Len` |
| C9 `PUB_ROOT` | row 2752 (slot 43) | `dig = R` (public) | `RootClaimOther` |

The words `win[12..16]` of CM1 and `win[0..4]` of CM2 are deliberately free: they are `rho`.
The other half of each NODE1 block (and `carry_r` when `dir = 0`) is deliberately free: it is
the sibling.

The add constraint (`assert_add`) for `out = in_1 + ... + in_k mod 2^32`, k ∈ {2, 3}, is

```
acc16 = out.lo - Σ in.lo          acc = acc16 + 2^16 (out.hi - Σ in.hi) = V(out) - Σ V(in)
Π_{j<k} (acc + j 2^32) = 0        Π_{j<k} (acc16 + j 2^16) = 0
```

## 5. From constraints to SHA-256

A limb is **ranged** if it is an integer in `[0, 2^16)`; a word is ranged if both limbs are.

### 5.1 Bits and packing

C1 makes every bit column 0 or 1. Then `pk(x)` of a bit vector is ranged, and
`pk(x) = pk(y)` for bit vectors implies `x = y` bit by bit: both sides are integers below
`2^16 < p`, so equality mod p is equality of integers, and binary representation is unique.
So every packed equality in C3 (SHIFT) copies whole words of bits.

On 0/1 inputs the polynomials `b1+b2+b3-2(b1b2+b1b3+b2b3)+4b1b2b3`, `e f + (1-e) g` and
`a b + c (a + b - 2ab)` equal XOR3, Ch and Maj of the bits, so C2 SIG1/CH/SIG0/MAJ and C4
SSIG0/SSIG1 force those columns to equal Σ1(e), Ch(e,f,g), Σ0(a), Maj(a,b,c), σ0, σ1 as
ranged words. The rotation and shift amounts are those of FIPS 180-4 (`ROTR_n` bit i is
input bit `(i+n) mod 32`, `SHR_n` bit i is input bit `i+n` or 0).

Without C1 a bit column could hold any field element, the XOR/Ch/Maj polynomials would no
longer compute boolean functions, and packing would not be injective. C1 is not covered by
the mutant test (building a consistent non-boolean trace is a different exercise), but it
is a plain list in `air.rs` that covers exactly the bit columns of `SpendCols`.

### 5.2 Additions

**Ranged addition.** If `out` and all `k ≤ 3` inputs are ranged, C(add) implies
`V(out) = Σ V(in) mod 2^32`. Proof: `acc16` is an integer in `(-3·2^16, 2^16)`, a range
narrower than p, so the second constraint pins it over the integers to `0, -2^16` or `-2^17`;
hence `acc ≡ 0 (mod 2^16)` over the integers. The first constraint gives
`acc ≡ -j 2^32 (mod p)` for some `j < k`. Since `gcd(p, 2^16) = 1`, `acc ≡ -j 2^32 (mod 2^16 p)`,
and `|acc + j 2^32| < 2^35 < 2^16 p`, so `acc = -j 2^32` over the integers.
This is the argument in `p3_air::utils::add2/add3`.

**Chains with unranged intermediates.** `tmp1`, `t1` (round) and `stmp` (schedule) are not
range-checked themselves. Each is consumed only by further additions whose final outputs
are ranged. Summing the constraint equations along a chain eliminates the intermediates:
for the new `a`,

```
V(na) ≡ V(h) + V(sig1) + V(ch) + K + V(win0) + V(sig0) + V(maj) - c 2^32   (mod p), c ≤ 6
na.lo  = h.lo + sig1.lo + ... + maj.lo - e 2^16                            (integers), e ≤ 6
```

The second line holds over the integers because both sides lie in `(-6·2^16, 7·2^16)`, a range
narrower than p. Then `V(na) - Σ ≡ 0 (mod 2^16)` and `≡ -c 2^32 (mod p)`, and
`|V(na) - Σ + c 2^32| < 14·2^32 < 2^16 p`, so `V(na) = Σ mod 2^32`. The same argument gives
`V(ne) = V(d) + V(h) + Σ1 + Ch + K + W mod 2^32` (6 ranged terms) and, for the schedule,
`V(nw) = σ1 + W[t+9] + σ0 + W[t] mod 2^32` (4 ranged terms) whenever `nw` is ranged.
These are exactly SHA-256's `a' = T1 + T2`, `e' = d + T1` and the schedule recurrence.

Which inputs are ranged: `pk(...)` of bits; `sig1, ch, sig0, maj, ssig0, ssig1` (5.1); `K`
(constants below 2^16 per limb); `win[0]` by W0_BRIDGE; `win[9]` and `nw` as below; `hin`
by HIN_FIRST/HIN_COPY; public limbs by construction.

### 5.3 The message schedule of one slot

Let `B` be the block `win[0..16]` on row 0 of a slot and `W[0..64]` its SHA-256 schedule.
Claim: on row t (0 ≤ t ≤ 63) `win[i] = W[t+i]` whenever `t + i ≤ 63`.

Induction on t. Row 0: definition. Row t → t+1 (t ≤ 62): WIN_SHIFT gives
`win'[i] = win[i+1] = W[t+1+i]` for i < 15, and `win'[15] = nw(t)`. If `t + 16 ≤ 63` then
`nw(t) = W[t+16]`: W14_BRIDGE makes `w14b` the bits of `win[14] = W[t+14]`; W0_BRIDGE on row
t+1 makes `next.wb` the bits of `win'[0] = W[t+1]`; so `ssig1 = σ1(W[t+14])` and
`ssig0 = σ0(W[t+1])`. `win[9] = W[t+9]` is ranged because WIN_SHIFT carries it to `win[0]`
on row `t+9 ≤ 56` where W0_BRIDGE ranges it; `nw(t)` is ranged because it is carried to
`win[0]` on row `t+16 ≤ 63`. By 5.2, `nw(t) = W[t+16]`. Entries with `t + i ≥ 64` are never
read as `win[0]`, `win[9]` or `win[14]` on a row where they matter, so their (prover-chosen)
values are irrelevant. In particular **round t consumes `win[0] = W[t]`**.

### 5.4 The rounds and the output of one slot

Let `S_t` be `st` on row t. By 5.1 and 5.2, `na` and `ne` on row t are the new a and e of
SHA-256 round t applied to `S_t` with `K[t]` (the periodic column has period 64, so row t of
every slot sees `K[t]`) and `W[t]`. SHIFT gives `S_{t+1} = round_t(S_t)` for t ≤ 62, so
`(na, a, b, c, ne, e, f, g)` on row 63 is the state after all 64 rounds. HIN_FIRST and
HIN_COPY make `hin` on row 63 equal to `S_0`. DIGEST then makes the next row's `dig` equal
to `S_0 + state_64 mod 2^32` word by word, i.e. **the SHA-256 compression function of
(`S_0`, `B`)**, provided that `dig` word is ranged (5.2). Section 5.6 shows it is ranged at
every place it is read.

### 5.5 Slots, blocks and chaining

Write `F(S, B)` for the compression function and `out_k` for slot k's output.

* **NF (slot 0):** IV_START sets `S_0 = IV`; MSG_NF sets `B = "zap/null" || s || pad(40 bytes)`
  where `s = carry_s` (as 8 big-endian words). So `out_0 = SHA256("zap/null" || s)`.
  PUB_NF on row 64 compares `dig = out_0` with the public `nf`. **Nullifier bound.**
* **CM1 (slot 1):** IV start; `B = "zap/note" || u64be(d) || s || rho[0..16]` with `d` from the
  public values (PUB_D) and `s = carry_s`. **d bound.**
* **CM2 (slot 2):** CHAIN_START sets `S_0 = dig = out_1` (**block-1 state chained into block 2**);
  `B = rho[16..32] || c || 0x80000000 || 0 || 0 || 896` with `c` public (PUB_C).
  So `out_2 = SHA256(112-byte commitment message) = cm`, with
  `rho` = CM1's `win[12..16]` followed by CM2's `win[0..4]`. **c bound, padding fixed.**
* **s is shared:** CARRY_S makes `carry_s` one value on all 4096 rows (the constraint also
  holds from the last row to the first), so NF and CM1 hash the same `s`.
* **NODE1 (slot 3+2i):** IV start; `B = "zap/node" || L || R[0..24]`. On its first row
  `dig = out_{prev}` is the running node `n_i` (for i = 0, `out_2 = cm`: **the leaf is the
  commitment output**). `dir` is a bit (C1). MUX: if `dir = 0` then `L = n_i`, and
  `R = win[10..16] || carry_r` is free (the sibling); if `dir = 1` then
  `R = win[10..16] || carry_r = n_i`, and `L` is free. **Conditional swap by a boolean bit.**
* **NODE2 (slot 4+2i):** chained (`S_0 = out` of NODE1); CARRY_R_COPY carries `carry_r` to
  the last row of NODE1, XFER moves it to `xfer` on NODE2's first row, MSG_NODE2 makes
  `B = carry_r || 0x80000000 || 0 x 12 || 576`. So `out = SHA256("zap/node" || L || R) = n_{i+1}`.
* **Root:** slot 42 is NODE2(19); its output reaches `dig` on the first row of slot 43,
  where PUB_ROOT compares it with the public `R`. **Final node bound to R.**

Defining `b_i = dir` on NODE1(i)'s first row and `sib_i` as the free half, the trace
yields `s, rho, sib, b` satisfying every line of the relation in section 1.

### 5.6 Every `dig` that is read is ranged

`dig` is read on the first rows of slots 1 (PUB_NF: equal to public limbs), 2 and NODE2
slots (CHAIN_START: equal to `pk` of bits), NODE1 slots (MUX: each word equals a `win`
word that is consumed as `win[0]` on rows 0..15 of that slot, or, for words 6 and 7 when
`dir = 1`, equals `carry_r`, which becomes NODE2's `win[0..2]` and is consumed there), and
slot 43 (PUB_ROOT: public limbs). In every case it is ranged, so 5.2 applies to DIGEST.

## 6. Cells and slots that are free by design

* `dig` and `xfer` on rows other than the first row of a slot, and `dir` outside the first
  row of NODE1 slots, appear in no constraint except C1 for `dir`.
  `tests/constraints.rs::every_non_free_cell_is_pinned` changes every other cell of ~100
  rows one at a time and checks that some constraint breaks.
* Words `W[64..80]` in the window and `nw` on rows t ≥ 48 are computed but never consumed.
* **Phantom slots 43..63.** The checked outputs (`dig` on rows 64 and 2752) depend, through
  the chains of section 5.5, only on slots 0..42. The phantom slots touch the real ones only
  through DIGEST/XFER into slot 43's first row (whose `dig` is *checked against* R, not
  altered), through `carry_s` (one value everywhere), and through the wrap from slot 63 to
  row 0 (DIGEST/XFER write row 0's `dig`/`xfer`, which NF never reads; SSIG0 on row 4095
  reads row 0's `wb`, constraining only row 4095). An honest prover fills them with
  sibling 0 and direction 0.

## 7. Fiat-Shamir, `m`, and proof decoding

* The transcript is `SerializingChallenger32<BabyBear, HashChallenger<u8, Sha256, 32>>`,
  initialised with the domain separator
  `"zapping/spend-proof/v1/plonky3-0.8.0/babybear4/sha256"`. Plonky3's uni-STARK absorbs
  the trace commitment and then all 68 public values before drawing the first challenge
  `alpha`; every later challenge (zeta, FRI folding, query indices) follows from that
  sponge state. `m` occupies 16 of those public values, so a proof made for `m` replays a
  different transcript under any other `m` and fails (`tests/spend.rs` checks `m`, `R`, `nf`,
  `d` and `c` one at a time). The AIR does not use `m` (`public_inputs_are_constrained`
  checks that changing `m` does not affect the constraints, and changing any other public
  limb breaks them).
* The verifier checks the version byte, decodes with postcard (field elements must be
  canonical, below p), rejects trailing bytes, and requires `degree_bits = 13` (the trace
  height is fixed at 4096; the hiding PCS doubles it once), so a prover cannot pick a
  different trace length and thereby a different period structure.
* The verifier evaluates its own copy of the AIR and its own periodic columns; nothing about
  the constraints comes from the proof.

## 8. Evidence (tests)

| Test | What it shows |
|---|---|
| `sha::tests::*`, `spend::reproduces_core_js_vectors`, `check.mjs` | native hashing reproduces the core.js vectors; the hand-written compression matches the `sha2` crate |
| `constraints::honest_traces_satisfy_all_constraints` | completeness, including d = 2^64-1, index = 2^20-1 and all-zero inputs |
| `mutants::every_mutant_is_rejected_and_needs_its_guard` | for 44 deviations from SHA-256 or from the statement (table in section 4), the full AIR rejects the trace, and the AIR with only the named family switched off accepts it; every family except C1 has at least one such forgery |
| `mutants::independent_generator_matches_trace_rs` | a second, independently written trace generator produces the identical trace |
| `constraints::every_non_free_cell_is_pinned` | every cell outside section 6 is read by some constraint |
| `constraints::leaf_not_in_tree_is_rejected`, `arbitrary_leaf_injection_is_rejected`, `nullifier_from_other_secret_is_rejected`, `public_inputs_are_constrained` | specific cheating traces fail exactly where expected |
| `spend::*` | real proofs: honest verifies; each public input altered fails; truncation, extension and bit flips fail; cheating witnesses give no verifying proof (refused in debug builds, rejected by the verifier in release builds) |
| `spend::flipped_proof_bytes_fail_exhaustive` (ignored by default) | one bit flipped at **every** byte of a 145 KB proof: never accepted, never a verifier panic |
| `shape_fuzz` | 3,056 proofs with vectors shortened, lengthened or emptied: all rejected, no panics |

The constraint toggles used by the mutant test exist only under the `constraint-toggles`
cargo feature; without it `SpendAir::on()` is the constant `true`. No shipped build enables it.

## 9. Zero knowledge

* `HidingFriPcs` with 4 random codewords: each committed trace column is extended to degree
  < 2N with N fresh random values, and a random polynomial masks the FRI batch.
  Plonky3 enforces its hiding budget `N ≥ 2 (queries + 4·opening points)`:
  4096 ≥ 2 (30 + 8).
* `MerkleTreeHidingMmcs` salts every Merkle leaf (trace, quotient and FRI layers) with 4
  random BabyBear elements (about 124 bits).
* Both random streams are ChaCha20 seeded from 64 bytes of operating-system entropy
  (`getrandom`; in the browser build `crypto.getRandomValues` through getrandom's `wasm_js`
  backend). A new configuration, hence new randomness, is created for every proof; Plonky3
  refuses to open hiding prover data twice. Fixed seeds appear only in the verifier, which
  never draws randomness.
* Caveats from Plonky3 itself: its code notes that the randomization is statistically (not
  perfectly) zero knowledge, and that the hiding PCS alone is not a proof of zero knowledge
  for the whole protocol. This construction follows the library's intended ZK
  configuration; there is no independent ZK proof of Plonky3's uni-STARK.

## 10. Hash-only

No elliptic curves, pairings or algebraic hashes are used. Merkle leaves are SHA-256 of the
serialized row and salt; Merkle internal nodes are the SHA-256 compression function
applied to `left || right` from the standard IV (`p3_sha256::Sha256Compress`, a single
64-byte block without length padding, which is fixed-length and therefore not subject to
extension); Fiat-Shamir challenges and proof-of-work use SHA-256. Field arithmetic is in
BabyBear and its degree-4 extension.

## 11. Known limitations

* Soundness rests on Plonky3 0.8.0 being a correct implementation; it is not audited to our
  knowledge. Its README says verifier panics on adversarial input are not yet ruled out.
  Natively `verify` catches panics and returns an error; in WebAssembly a panic traps (the
  JavaScript call throws). Our fuzzing found no panic.
* The headline security figure is conjectured (104 bits). The proven figure for these
  parameters is 61 bits.
* `c` is public in this version; spending conditions are not evaluated by the proof.
* `m` is bound by Fiat-Shamir only. This prevents replaying a proof under another `m`; it
  is not a proof of simulation-extractability.
