# Soundness of the Zapping spend proof

This document states the relation the proof proves, lists every constraint of the AIR
(`zap-spend/src/air.rs`), and argues that any trace satisfying all of them yields a
witness for the relation. It then says what the proof system adds on top (zero
knowledge, Fiat-Shamir, proof decoding) and which tests back each claim.

The same AIR proves a second statement, membership of a list with one code per scope.
Sections 1 to 11 are about the spend; section 12 says what differs for the other.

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
2^-104 under the conjectured FRI soundness model (proven: 2^-59 with a refereed bound, 2^-61
with that of a 2026 preprint, both counting the proof of work; see `RESULTS.md`), the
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
* It accepts one encoding of a proof and no other (section 12.6), and refuses a commitment
  with more than one root. Plonky3 decodes a Merkle cap of any power of two and compares only
  the entry a path ends at, which in our trees is always the first. A prover could therefore
  add roots that nothing checks. That proved nothing false, since all of them are absorbed
  into the transcript and the first one is checked as ever, but such a proof is not in the
  published format, and two correct verifiers would have disagreed about it. Both checks have
  applied to spends since 22 December 2026. Honest provers never made such proofs: all 23 in
  the log of the test mint on that day pass before and after.
* The verifier evaluates its own copy of the AIR and its own periodic columns; nothing about
  the constraints comes from the proof.

### 7.1 The bytes of a spend proof

For whoever writes another verifier. The words are those of `docs/MEMBERSHIP.md`, "The proof":
what a list, an option, a digest, a root and a field element are, that every length is written in
as few bytes as it needs, and how the transcript runs. A spend differs in this:

| | Spend | Membership |
|---|---|---|
| First byte | 1 | 130 |
| Version string, absorbed first | `zapping/spend-proof/v1/plonky3-0.8.0/babybear4/sha256` | `zapping/member-proof/v2/plonky3-0.8.0/babybear5/sha256` |
| An extension element | 4 field elements, modulo X^4 - 11 | 5, modulo X^5 - 2 |
| Queries | 30 | 64 |
| Random codewords | 4 | 5 |
| Public values | 68 | 58 |

So a spend proof is, in order:

| Part | Encoding |
|---|---|
| version | the byte 1 |
| roots: trace, quotient, masking polynomial | root, root, option of a root (present) |
| trace at ζ; at the next point | list of 493 extension elements; option (present) of the same |
| preprocessed columns | two options, both absent |
| quotient chunks at ζ | list of 8 lists of 4 extension elements |
| masking polynomial at ζ | option (present) of a list of 4 |
| the hiding scheme's extra openings | list of 3; each a list of its matrices (1, 1, 8); each a list of its points (1, 2, 1); each a list of 4 extension elements |
| proof of work before batching | field element |
| FRI roots; proof of work per round | list of 2 roots; list of 2 field elements, both zero |
| opened rows of the masking polynomial, the trace and the quotient | list of 3, each: the rows, a list of 30 lists of 1, 1 or 8 lists of 8, 497 or 8 field elements; the salts, a list of 30 lists of 1, 1 or 8 lists of 4; a list of digests |
| openings of the folding rounds | list of 2, each: a list of 30 lists of 15 extension elements; the salts, a list of 30 lists of one list of 4 field elements; a list of digests |
| final polynomial | list of 32 extension elements |
| proof of work before the queries | field element |
| log2 of the committed trace height | varint, must be 13 |
| proof of work before ζ | field element, zero |

Every length is fixed but those of the five lists of digests, which follow from the query positions:
one digest for each neighbour on the way to the root that cannot be computed from other opened
leaves. They are at most 332, 332, 332, 212 and 92. Everything else is 107,244 bytes, so **no valid
spend proof is longer than 148,853 bytes**; measured proofs have 142.6 to 147.4 KB. The mint and the
poll server read up to 200,000. (For a membership proof the lists are at most 640, 640, 640, 384 and
128, the rest is 225,934 bytes, and the longest possible proof 303,768.)

The public values are `R || nf || u64be(d) || c || m` as 34 big-endian words, each as its low and then its
high 16 bits. The transcript labels have the names and numbers of a membership proof and these
fingerprints:

| Name | Fingerprint for a spend |
|---|---|
| `p3-uni-stark` | `daf4fdccde7fe487b47a8955d880d80d65c1df6d3266889959be6a8404b8ac14` |
| `p3-fri-pcs` | `c011330c80451c9d3753f43d2f71fd5ddfe11e938c4209e29f82241eeeeaa6c2` |
| `p3-fri` | `93262976c1a2af9ae010fe9e722b840a5b1c84cac9adb6ec33c3da0fc55fc438` |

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
| `one_form::*` | proofs of both statements with 2, 4 and 8 roots in every commitment, and with 2 in each of the five alone; spends with a length in 2 to 10 bytes. Each is accepted by Plonky3 itself and refused by `verify` |
| `tests/verifier.test.js` | the second verifier (section 11) gives the same answer as this one to honest proofs, to proofs of something else, and to at least 800 damaged ones in every run; each of its 745 constraints counts |
| `frozen::spend_proofs_are_byte_for_byte_what_they_were` | with fixed seeds, the spend prover still gives the very bytes it gave before the member statement existed |

The constraint toggles used by the mutant test exist only under the `constraint-toggles`
cargo feature; without it `ZapAir::on()` is the constant `true`. No shipped build enables it.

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
BabyBear and its degree-4 extension. Keccak-256 occurs only in three constants of the
transcript, the fingerprints of section 7.1, on whose strength nothing rests.

## 11. Known limitations

* Soundness rests on Plonky3 0.8.0 being a correct implementation; it is not audited to our
  knowledge. Its README says verifier panics on adversarial input are not yet ruled out.
  Natively `verify` catches panics and returns an error; in WebAssembly a panic traps (the
  JavaScript call throws). Our fuzzing found no panic.
* There is a second verifier, `verifier/verify.js`: one file of plain JavaScript for both
  statements that shares no code with Plonky3 or with this crate, down to its own SHA-256. The
  terminal's `audit` and `recount` check every proof with both. It guards against a mistake in one
  program, and writing it is how the unchecked roots of section 7 were found. It is **not an outside
  review**: the same project wrote it, from this crate and the source of Plonky3, so a mistake in
  the statement, in the constraints or in the protocol itself would be in both.
* The headline security figure is conjectured (104 bits). The proven figure for these
  parameters is 59 bits with the refereed bound of Ben-Sasson, Carmon, Ishai, Kopparty and
  Saraf (J. ACM 2023, ePrint 2020/654) and 61 bits with that of a 2026 preprint by Dao, Kominers
  and Thaler (ePrint 2026/2056). Both count 16 bits of proof of work before the queries and 8
  before batching; the refereed figure without them is 44 bits.
* `c` is public in this version; spending conditions are not evaluated by the proof.
* `m` is bound by Fiat-Shamir only. This prevents replaying a proof under another `m`; it
  is not a proof of simulation-extractability.
* Plonky3 0.8.0's hiding PCS and hiding Merkle tree hold the lock on their random generator
  while they start parallel work (Plonky3 issue 2363, fixed there after this release). A native
  build with the `parallel` feature can deadlock if one instance is used from several tasks of
  the thread pool. This crate makes a new instance for every proof, `parallel` is off by
  default, and we have not seen it happen; use it with care on a server. The WebAssembly
  builds are single-threaded and not affected.

## 12. The member statement

`zap-spend/src/member.rs` proves that an entry of a public list belongs to the prover, with
one code per scope. `docs/MEMBERSHIP.md` specifies it for other implementations.

### 12.1 The relation

Public: `R` (32 bytes), `code` (32), `t` (20), `m` (32). Secret: `s`, `rho`, `sib[0..20]`, `b[0..20]`.

```
cm   = SHA256("zap/note" || u64be(0) || s || rho || C)     C = SHA256("zap/memb")   (112 bytes)
n_i  as in section 1, from n_0 = cm to n_20 = R
code = SHA256(s || t)                                                                (52 bytes)
```

### 12.2 What differs in the AIR

The AIR is generic over a statement (`src/statement.rs`), which supplies four things: the
sixteen words of slot 0 on its first row, the two words of `d`, the eight of `c`, and where
`R` and the code stand among the public values. Slots, columns, periodic columns, all other
constraints, their number (745) and their degree are the same, so sections 3, 5.1 to 5.4 and
6 hold word for word. These families of section 4 change:

| Family | Rows | Constraint | Forgery if removed |
|---|---|---|---|
| C9 `MSG_NF` | row 0 | `win[0..8] = carry_s`, `win[13..16] = (0x80000000, 0, 416)` | `NfOtherS`, `NfLen`, each word |
| C9 `PUB_T` | row 0 | `win[8..13] = t` (public) | `CodeOtherScope`, each word |
| C9 `PUB_D` | row 64 | `win[2] = win[3] = 0` (constant) | `DOther`, each word |
| C9 `PUB_C` | row 128 | `win[4..12] = C` (constant) | `COther`, each word |
| C9 `PUB_NF` | row 64 | `dig = code` (public) | `NfClaimOther` |
| C9 `PUB_ROOT` | row 2752 | `dig = R` (public) | `RootClaimOther` |

### 12.3 The argument for it

* **Slot 0.** On row 0 every word of `win` is fixed, by `carry_s`, a public limb or a constant.
  By 5.4 the slot's output is the compression function of the IV and
  `s || t || 0x80000000 || 0 || 416`, which is SHA-256 of the 52-byte message `s || t`: the
  padding is one bit, zeros up to 448 bits, and the length 416 as 64 bits, whose high word is
  word 14. `PUB_NF` binds it to `code`.
* **Nothing else leans on the old block.** The spend's `MSG_NF` pins `carry_s` to window
  words 2 to 9 and so also shows that `carry_s` is ranged; here words 0 to 7 do it, and
  `MSG_CM1` does it independently in both statements. All sixteen words are consumed as `win[0]`
  on rows 0 to 15 and ranged there. From outside slot 0, its first row is read only by
  constraints of row 4095. `CARRY_S` is the same in both. `SSIG0` reads `next.wb` and so fixes
  `ssig0` of the last phantom row, whatever `W[0]` is (section 6). `DIGEST` and `XFER` write
  `dig` and `xfer` of row 0, which neither statement reads.
* **The commitment.** With `d = 0` and `c = C` as constants, slots 1 and 2 compute exactly `cm`.
  There is no public value for either, so no verifier can be made to pass another one.
* **One `s`.** `CARRY_S` makes the `s` in slot 0 the `s` in slot 1, as for the nullifier.

So a satisfying trace yields `s, rho, sib, b` that satisfy every line of 12.1.

### 12.4 What the relation gives

* **One code per entry and scope.** Two openings of one `cm` with different `s` would be a
  collision of SHA-256, and `(s, t)` has fixed length, so one entry has exactly one code for
  each `t`. Several entries can share an `s`; they then share their codes, which costs only
  their owner.
* **Nobody else's code.** To prove with an entry one needs an opening `s, rho` of it. A code
  does not reveal `s`, and a code for another `t` is a hash of another message.
* **Unlinkable codes.** That the codes of one `s` for different `t`, and its `cm`, look
  unrelated is an assumption about SHA-256: that it behaves as a pseudo-random function keyed
  by the first 32 bytes of a single block. It is the same kind of assumption as for the
  nullifier. Extending a code to the hash of a longer message is possible, as with any
  SHA-256 output, but useless: nothing in the system hashes `s || t || padding || ...`.
* **No tag, and why that is safe.** The other hashes over a secret `s` have 40 bytes
  (`"zap/null"`) and 112 bytes (`"zap/note"`). Tree nodes have 72. The derivation of `s` has
  48. Some hashes of public text can have 52 bytes (`"zap/scop"` with a scope of 36 bytes,
  `"zap/sign"` with a message of 4, and untagged hashes of request bodies). For an honest `s`
  such a coincidence would mean guessing it. A dishonest owner may choose an `s` that begins
  with a tag; the code is then also the hash of some public text, is still the only code of
  that entry in that scope, and gains its owner nothing. The compressions inside Plonky3 never
  see `s` outside the committed trace.
* **160 bits of scope.** Two scopes with one tag take about 2^80 hashes to find, and matter
  only to whoever named both: the codes of the two can then be connected. A tag equal to that
  of a scope somebody else chose takes about 2^160. Neither lets a proof move between scopes:
  `m` contains all 32 bytes of the scope hash.
* **Entries are not notes.** The mint has no denomination 0 and refuses one before looking at
  a proof (`worker/index.js`), so an entry cannot be spent; a note has `d >= 1`, and `PUB_D`
  refuses it as an entry. The entries of `site/js/member.js`, used by the polls, are notes of
  denomination 1 and are refused for the same reason.

`m = SHA256("zap/sign" || S || u64be(len) || message)` with `S` the scope hash. The polls'
`site/js/member.js` hashes messages under `"zap/said"` in another layout, without `S`. The two could
only be confused by a scope whose hash begins with a chosen 64-bit number, and only across
two proof systems that do not accept each other's proofs, but a tag should have one layout,
so this one has its own.

### 12.5 The two statements do not pass for each other

* The transcript starts with `"zapping/member-proof/v2/plonky3-0.8.0/babybear5/sha256"`. It
  differs from the spend's in its ninth byte, so the two transcripts never agree on their
  input, and every challenge differs. This matters: Plonky3 binds the shape of an AIR into
  the transcript but not its constraints.
* The number of public values (58 and 68) and the degree of the challenge field (5 and 4)
  differ too, and are part of what Plonky3 binds.
* The first byte of a proof is 130 here and 1 there. That is only for a quick, clear refusal.

Section 7 otherwise applies as it stands, with 58 public values for 68, `m` in the last 16.

### 12.6 Parameters

Three parameters differ from those of a spend, to bring the proven security to 100 bits. The
trace, the blowup of 8, the folding, the final polynomial, the proof of work and the salts are
the same. `RESULTS.md` shows the calculation, and `tests/security.rs` repeats it.

| Security of a membership proof | Counting the proof of work | Without it |
|---|---|---|
| Proven, refereed bound: Ben-Sasson, Carmon, Ishai, Kopparty, Saraf, "Proximity Gaps for Reed-Solomon Codes", J. ACM 70(5), 2023 (ePrint 2020/654) | **100.5 bits** | 89.2 bits |
| Proven, preprint: Dao, Kominers, Thaler, "Reed-Solomon Codes Beyond Johnson", ePrint 2026/2056, as Plonky3's `p3-security` applies it | 111.3 bits | 95.9 bits |
| Conjectured (random words, ePrint 2025/2010) | 128 bits, the collision resistance of SHA-256 | the same |

The proof of work is 16 bits before the queries are drawn and 8 bits before the batching
challenge: a cheating prover has to spend 2^16 or 2^8 hashes on every attempt at that step.
The figures are those of the weakest step (round-by-round soundness), as is usual after
Fiat-Shamir.

* **Challenge field of degree 5**, `BabyBear[X] / (X^5 - 2)`, about 2^154.5 elements. It is a
  field because 5 divides `p - 1` and 2 is not a fifth power modulo p. It is one of the three
  extensions Plonky3 0.8.0 defines and tests for BabyBear. All challenges after the trace
  commitment (`alpha`, `zeta`, batching, folding) come from it: five coefficients, each
  sampled by rejection from the SHA-256 sponge, as four are for a spend. With degree 4,
  at this blowup and proof of work, the list-decoding argument cannot reach 100 bits however
  many queries there are.
* **64 queries** instead of 30, the fewest that give 100 bits with the refereed bound when every
  folding round is charged on the first, largest domain. Charged as that paper does, 62 would.
* **5 random codewords** instead of 4: Plonky3 requires at least the degree of the challenge
  field, and refuses to prove or to verify with fewer.

Section 9 holds with these numbers. Plonky3's hiding budget is `N >= 2 (queries + 5·points)`;
the trace is opened at two points and everything else at one, so the largest demand is
`2 (64 + 10) = 148`, and N is 4096.

**One encoding.** postcard's decoder reads a length written with needless extra bytes, up to 5 on
a 32-bit target such as WebAssembly and 10 on a 64-bit one, so a decoded proof does not determine
the bytes it came from. `verify` therefore encodes the proof again and refuses it unless the bytes
are the same. With field elements below p, no bytes left over and unused proof-of-work fields
pinned to zero (Plonky3 checks the last), no second encoding of the same decoded proof is
accepted. That is all it says. Non-malleability in general, that nobody can turn a valid proof
into a different valid proof of the same statement, is not argued; such a proof would carry the
same code and message. The same holds for spends since 22 December 2026. Before, their verifier
read such lengths, and a native build read longer ones than a WebAssembly build.

### 12.7 Evidence

| Test | What it shows |
|---|---|
| `mutants::*` | every deviation of section 8 is tried on this statement as well, with the code of another scope in place of a wrong nullifier tag: 44, each rejected, each accepted without its family; the independent generator gives the same trace |
| `mutants::every_fixed_word_of_the_member_statement_is_needed` | the 16 words of slot 0, 2 of `d` and 8 of `C`, changed one at a time: each is stopped by its own family and by no other |
| `member_constraints::*` | honest traces at the first and last place; every non-free cell pinned; every limb of `R`, `code` and `t` constrained and `m` not; an entry not on the list, someone else's leaf, another secret's code, another scope's code, wrong padding, the spend's block and a real note each fail on the row where they should |
| `member::*` | real proofs: one identity in two scopes; every public input altered; first and last place; truncation, extension, bit flips (every byte with `--ignored`); cheating provers |
| `member::statements_do_not_pass_for_each_other` | proofs of each statement given to the other verifier, as they are and with the version byte changed, a spend proof about the very same entry included |
| `member::the_domain_separator_alone_keeps_them_apart` | with identical constraints, public values, field and parameters, the version string alone decides |
| `member::a_proof_with_other_parameters_fails` | proofs honestly made with 1, 30, 63 or 65 queries are refused |
| `member::a_proof_has_one_encoding` | lengths written with an extra byte, at about 1,000 places: all refused, though several decode to a proof that would verify |
| `member::published_parameters` | the numbers in 12.6, that `X^5 - 2` is irreducible, and the hiding budget |
| `security::member_security_under_the_refereed_bound` | every term of the refereed figure; 64 queries reach 100 bits and 63 do not |
| `security::member_security_as_plonky3_computes_it` | the preprint and conjectured figures, for a field of 154 and of 155 bits |
| `shape_fuzz::reshaped_membership_proofs_...` | reshaped proofs: none accepted, no panics |
| `vectors::*`, `tests/lib.test.js` | hashing agrees with an implementation written from the specification with another SHA-256; a proof made in WebAssembly verifies natively |
