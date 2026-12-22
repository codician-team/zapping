//! The AIR, shared by the spend statement and the member statement (`statement.rs`).
//!
//! The trace has `N = 4096` rows split into 64 *slots* of 64 rows. Every slot is one
//! SHA-256 compression and every row is one round of it, so every row carries the same
//! round and message-schedule constraints. What differs between slots (which message
//! block, which starting state, which output check) is selected by periodic columns,
//! which the verifier computes itself from this file; they are not part of the proof.
//!
//! Slot plan (see `SOUNDNESS.md` for the full argument):
//!
//! ```text
//!   slot 0         NF     nf  = SHA256("zap/null" || s)                 one block, from IV
//!                         (member: code = SHA256(s || t), also one block)
//!   slot 1         CM1    cm, block 1 ("zap/note" || d || s || rho[0..16])   from IV
//!   slot 2         CM2    cm, block 2 (rho[16..32] || c || padding)    chained from slot 1
//!   slot 3 + 2i    NODE1  level i, block 1 ("zap/node" || left || right[0..24])  from IV
//!   slot 4 + 2i    NODE2  level i, block 2 (right[24..32] || padding)   chained
//! ```
//!
//! Levels 0..19 are the real path. Slots 43..63 continue the same NODE1/NODE2 pattern
//! (phantom levels 20..30) so that the node selectors have period 128; they hash
//! whatever the prover likes and no output of theirs is checked. The output of level 19
//! (slot 42) reaches the first row of slot 43, where it is checked against the public
//! root. The output of slot 0 reaches the first row of slot 1, where it is checked
//! against the public nullifier. In the member statement `d` and `c` are constants.

use alloc::borrow::Cow;
use alloc::vec;
use alloc::vec::Vec;
use core::borrow::Borrow;
use core::marker::PhantomData;

use p3_air::{Air, AirBuilder, BaseAir, WindowAccess};
use p3_field::{Field, PrimeCharacteristicRing};

use crate::cols::{NUM_COLS, SpendCols};
use crate::sha::{DEPTH, IV, K, LEN_CM_BITS, LEN_NODE_BITS, PAD, TAG_NODE, TAG_NOTE, TAG_ZAP};
use crate::statement::{Member, Spend, Statement, konst, pv_word};

pub use crate::statement::{NUM_PUBLIC, PV_C, PV_D, PV_M, PV_NF, PV_ROOT};

/// log2 of the trace height.
pub const LOG_N: usize = 12;
/// Trace height.
pub const N: usize = 1 << LOG_N;
/// Rows per compression.
pub const SLOT_ROWS: usize = 64;
/// Compressions in the trace.
pub const NUM_SLOTS: usize = N / SLOT_ROWS;

pub const SLOT_NF: usize = 0;
pub const SLOT_CM1: usize = 1;
pub const SLOT_CM2: usize = 2;
/// First slot of Merkle level `i`.
pub const fn slot_node1(level: usize) -> usize {
    3 + 2 * level
}
/// Second slot of Merkle level `i`.
pub const fn slot_node2(level: usize) -> usize {
    4 + 2 * level
}
/// The slot whose first row receives the root (the output of level DEPTH-1).
pub const SLOT_ROOT_CHECK: usize = slot_node1(DEPTH);

// Periodic columns.
pub const PER_K_LO: usize = 0; // period 64: low 16 bits of K[t]
pub const PER_K_HI: usize = 1; // period 64: high 16 bits of K[t]
pub const PER_LAST: usize = 2; // period 64: 1 on the last row of a slot
pub const PER_ODD: usize = 3; // period 128: 1 on the first row of an odd slot
pub const PER_EVEN: usize = 4; // period 128: 1 on the first row of an even slot
pub const PER_NF: usize = 5; // period N: 1 on the first row of slot 0
pub const PER_CM1: usize = 6; // period N: 1 on the first row of slot 1
pub const PER_CM2: usize = 7; // period N: 1 on the first row of slot 2
pub const PER_ROOT: usize = 8; // period N: 1 on the first row of slot 43
pub const NUM_PERIODIC: usize = 9;

/// Constraint families, named as in SOUNDNESS.md. Used only by the test-only toggles.
pub mod group {
    pub const BOOL: u32 = 0;
    pub const SIG1: u32 = 1;
    pub const CH: u32 = 2;
    pub const SIG0: u32 = 3;
    pub const MAJ: u32 = 4;
    pub const ADD_TMP1: u32 = 5;
    pub const ADD_T1: u32 = 6;
    pub const ADD_NA: u32 = 7;
    pub const ADD_NE: u32 = 8;
    pub const SHIFT: u32 = 9;
    pub const W0_BRIDGE: u32 = 10;
    pub const W14_BRIDGE: u32 = 11;
    pub const SSIG0: u32 = 12;
    pub const SSIG1: u32 = 13;
    pub const ADD_STMP: u32 = 14;
    pub const ADD_NW: u32 = 15;
    pub const WIN_SHIFT: u32 = 16;
    pub const HIN_FIRST: u32 = 17;
    pub const HIN_COPY: u32 = 18;
    pub const CARRY_R_COPY: u32 = 19;
    pub const DIGEST: u32 = 20;
    pub const XFER: u32 = 21;
    pub const CARRY_S: u32 = 22;
    pub const IV_START: u32 = 23;
    pub const CHAIN_START: u32 = 24;
    pub const MSG_NF: u32 = 25;
    pub const MSG_CM1: u32 = 26;
    pub const PUB_D: u32 = 27;
    pub const PUB_NF: u32 = 28;
    pub const MSG_CM2: u32 = 29;
    pub const PUB_C: u32 = 30;
    pub const NODE1_TAG: u32 = 31;
    pub const MUX: u32 = 32;
    pub const MSG_NODE2: u32 = 33;
    pub const PUB_ROOT: u32 = 34;
    /// Families of the spend statement: 0..COUNT.
    pub const COUNT: u32 = 35;
    /// The scope tag in slot 0. Only the member statement has it; there `MSG_NF` pins the
    /// other eleven words of that block.
    pub const PUB_T: u32 = 35;
}

/// The AIR of one statement. Holds the periodic table so it can hand out a borrowed view.
#[derive(Clone, Debug)]
pub struct ZapAir<F, S> {
    periodic: Vec<Vec<F>>,
    statement: PhantomData<S>,
    /// Test-only: constraint families switched off (bit `g` for `group::*`). Compiled
    /// only with the `constraint-toggles` feature, which no shipped build enables.
    #[cfg(feature = "constraint-toggles")]
    pub disabled: u64,
}

/// The AIR behind the mint's spend proofs.
pub type SpendAir<F> = ZapAir<F, Spend>;
/// The AIR behind membership proofs.
pub type MemberAir<F> = ZapAir<F, Member>;

impl<F: Field, S: Statement> Default for ZapAir<F, S> {
    fn default() -> Self {
        Self::new()
    }
}

impl<F: Field, S: Statement> ZapAir<F, S> {
    pub fn new() -> Self {
        let mut k_lo = vec![F::ZERO; SLOT_ROWS];
        let mut k_hi = vec![F::ZERO; SLOT_ROWS];
        let mut last = vec![F::ZERO; SLOT_ROWS];
        for t in 0..SLOT_ROWS {
            k_lo[t] = F::from_u32(K[t] & 0xffff);
            k_hi[t] = F::from_u32(K[t] >> 16);
        }
        last[SLOT_ROWS - 1] = F::ONE;
        let mut odd = vec![F::ZERO; 2 * SLOT_ROWS];
        let mut even = vec![F::ZERO; 2 * SLOT_ROWS];
        odd[SLOT_ROWS] = F::ONE;
        even[0] = F::ONE;
        let one_at = |slot: usize| {
            let mut v = vec![F::ZERO; N];
            v[slot * SLOT_ROWS] = F::ONE;
            v
        };
        let periodic = vec![
            k_lo,
            k_hi,
            last,
            odd,
            even,
            one_at(SLOT_NF),
            one_at(SLOT_CM1),
            one_at(SLOT_CM2),
            one_at(SLOT_ROOT_CHECK),
        ];
        debug_assert_eq!(periodic.len(), NUM_PERIODIC);
        Self {
            periodic,
            statement: PhantomData,
            #[cfg(feature = "constraint-toggles")]
            disabled: 0,
        }
    }

    #[inline(always)]
    fn on(&self, _g: u32) -> bool {
        #[cfg(feature = "constraint-toggles")]
        {
            self.disabled & (1u64 << _g) == 0
        }
        #[cfg(not(feature = "constraint-toggles"))]
        {
            true
        }
    }
}

impl<F: Field, S: Statement> BaseAir<F> for ZapAir<F, S> {
    fn width(&self) -> usize {
        NUM_COLS
    }

    fn num_public_values(&self) -> usize {
        S::NUM_PUBLIC
    }

    fn num_periodic_columns(&self) -> usize {
        NUM_PERIODIC
    }

    fn periodic_columns(&self) -> Cow<'_, [Vec<F>]> {
        Cow::Borrowed(&self.periodic)
    }

    fn max_constraint_degree(&self) -> Option<usize> {
        Some(3)
    }
}

// ------------------------------------------------------------------ helpers

/// Limbs of a packed column pair as expressions.
fn limbs<B: AirBuilder>(x: &[B::Var; 2]) -> [B::Expr; 2] {
    [x[0].into(), x[1].into()]
}

/// Pack 32 bit-valued expressions (bit 0 first) into two 16-bit limbs.
fn pack_exprs<E: PrimeCharacteristicRing + Clone>(bits: [E; 32]) -> [E; 2] {
    let mut out = [E::ZERO, E::ZERO];
    for (l, slot) in out.iter_mut().enumerate() {
        let mut acc = E::ZERO;
        for i in (0..16).rev() {
            acc = acc.double() + bits[16 * l + i].clone();
        }
        *slot = acc;
    }
    out
}

/// Pack 32 boolean columns into two 16-bit limbs.
fn pack<B: AirBuilder>(bits: &[B::Var; 32]) -> [B::Expr; 2] {
    pack_exprs::<B::Expr>(core::array::from_fn(|i| bits[i].into()))
}

/// `x == y` limb by limb (two degree-1 constraints).
fn assert_word<B: AirBuilder>(b: &mut B, x: [B::Expr; 2], y: [B::Expr; 2]) {
    let [x0, x1] = x;
    let [y0, y1] = y;
    b.assert_zeros([x0 - y0, x1 - y1]);
}

/// `out == sum(ins) mod 2^32` for two or three addends.
///
/// Precondition for soundness (see SOUNDNESS.md, "Additions"): every limb of `out` and
/// of every addend is an integer in `[0, 2^16)`, or the value is an intermediate whose
/// only consumers are further additions ending in a range-checked output.
///
/// With `acc16 = out.lo - sum(in.lo)` and `acc = acc16 + 2^16 (out.hi - sum(in.hi))`
/// the constraints are
///
/// ```text
///     prod_{j < k} (acc   + j * 2^32) = 0
///     prod_{j < k} (acc16 + j * 2^16) = 0
/// ```
///
/// which have degree `k`.
fn assert_add<B: AirBuilder>(b: &mut B, out: [B::Expr; 2], ins: &[[B::Expr; 2]]) {
    let k = ins.len();
    assert!(k == 2 || k == 3);
    let two16 = B::Expr::from_u32(1 << 16);
    let two32 = B::Expr::from_u64(1u64 << 32);
    let [out_lo, out_hi] = out;
    let mut acc16 = out_lo;
    let mut acc_hi = out_hi;
    for x in ins {
        acc16 -= x[0].clone();
        acc_hi -= x[1].clone();
    }
    let acc = acc16.clone() + acc_hi * two16.clone();
    let mut c32 = acc.clone();
    let mut c16 = acc16.clone();
    for j in 1..k {
        let j = B::Expr::from_usize(j);
        c32 *= acc.clone() + two32.clone() * j.clone();
        c16 *= acc16.clone() + two16.clone() * j;
    }
    b.assert_zeros([c32, c16]);
}

/// Bits of `ROTR_r1(x) ^ ROTR_r2(x) ^ (ROTR|SHR)_r3(x)` as degree-3 expressions.
fn sigma_bits<B: AirBuilder>(x: &[B::Var; 32], r1: usize, r2: usize, r3: usize, shift: bool) -> [B::Expr; 32] {
    core::array::from_fn(|i| {
        let b1: B::Expr = x[(i + r1) % 32].into();
        let b2: B::Expr = x[(i + r2) % 32].into();
        let b3: B::Expr = if shift {
            if i + r3 < 32 { x[i + r3].into() } else { B::Expr::ZERO }
        } else {
            x[(i + r3) % 32].into()
        };
        // XOR of three bits: b1 + b2 + b3 - 2(b1b2 + b1b3 + b2b3) + 4 b1b2b3.
        let p12 = b1.clone() * b2.clone();
        let p13 = b1.clone() * b3.clone();
        let p23 = b2.clone() * b3.clone();
        let p123 = p12.clone() * b3.clone();
        b1 + b2 + b3 - (p12 + p13 + p23).double() + p123.double().double()
    })
}

impl<AB: AirBuilder, S: Statement> Air<AB> for ZapAir<AB::F, S>
where
    AB::F: Field,
{
    fn eval(&self, builder: &mut AB) {
        use group as G;

        let main = builder.main();
        let local: &SpendCols<AB::Var> = main.current_slice().borrow();
        let next: &SpendCols<AB::Var> = main.next_slice().borrow();

        let per: [AB::Expr; NUM_PERIODIC] = {
            let p = builder.periodic_values();
            core::array::from_fn(|i| p[i].into())
        };
        let pv: Vec<AB::Expr> = builder.public_values().iter().map(|&x| x.into()).collect();

        let one = AB::Expr::ONE;
        let last = per[PER_LAST].clone();
        let not_last = one.clone() - last.clone();
        let odd = per[PER_ODD].clone();
        let even = per[PER_EVEN].clone();
        let first = odd.clone() + even.clone();
        let s_nf = per[PER_NF].clone();
        let s_cm1 = per[PER_CM1].clone();
        let s_cm2 = per[PER_CM2].clone();
        let s_root = per[PER_ROOT].clone();
        // First rows of NODE1 slots: odd slots except slot 1.
        let s_node1 = odd.clone() - s_cm1.clone();
        // First rows of NODE2 slots: even slots except slots 0 and 2.
        let s_node2 = even.clone() - s_nf.clone() - s_cm2.clone();
        // Compressions that start from the IV: NF, CM1 and NODE1 (= every odd slot).
        let s_iv = s_nf.clone() + odd.clone();
        // Compressions chained from the previous slot: CM2 and NODE2.
        let s_chain = even.clone() - s_nf.clone();

        let st = &local.st;
        let (a, b, c, d, e, f, g, h) = (&st[0], &st[1], &st[2], &st[3], &st[4], &st[5], &st[6], &st[7]);

        // ---------------------------------------------------------- C1 booleans
        if self.on(G::BOOL) {
            for word in st.iter() {
                builder.assert_bools(*word);
            }
            builder.assert_bools(local.na);
            builder.assert_bools(local.ne);
            builder.assert_bools(local.wb);
            builder.assert_bools(local.w14b);
            builder.assert_bool(local.dir);
        }

        // ---------------------------------------------------------- C2 one round
        // Sigma1(e), Ch(e,f,g), Sigma0(a), Maj(a,b,c), each bound to its packed column.
        if self.on(G::SIG1) {
            assert_word(
                builder,
                limbs::<AB>(&local.sig1),
                pack_exprs(sigma_bits::<AB>(e, 6, 11, 25, false)),
            );
        }
        if self.on(G::CH) {
            let ch_bits: [AB::Expr; 32] = core::array::from_fn(|i| {
                let ei: AB::Expr = e[i].into();
                ei.clone() * f[i].into() + (one.clone() - ei) * g[i].into()
            });
            assert_word(builder, limbs::<AB>(&local.ch), pack_exprs(ch_bits));
        }
        if self.on(G::SIG0) {
            assert_word(
                builder,
                limbs::<AB>(&local.sig0),
                pack_exprs(sigma_bits::<AB>(a, 2, 13, 22, false)),
            );
        }
        if self.on(G::MAJ) {
            let maj_bits: [AB::Expr; 32] = core::array::from_fn(|i| {
                let ai: AB::Expr = a[i].into();
                let bi: AB::Expr = b[i].into();
                let ci: AB::Expr = c[i].into();
                let ab = ai.clone() * bi.clone();
                ab.clone() + ci * (ai + bi - ab.double())
            });
            assert_word(builder, limbs::<AB>(&local.maj), pack_exprs(maj_bits));
        }
        // tmp1 = h + Sigma1 + Ch
        if self.on(G::ADD_TMP1) {
            assert_add(
                builder,
                limbs::<AB>(&local.tmp1),
                &[pack::<AB>(h), limbs::<AB>(&local.sig1), limbs::<AB>(&local.ch)],
            );
        }
        // T1 = tmp1 + K[t] + W[t]
        if self.on(G::ADD_T1) {
            assert_add(
                builder,
                limbs::<AB>(&local.t1),
                &[
                    limbs::<AB>(&local.tmp1),
                    [per[PER_K_LO].clone(), per[PER_K_HI].clone()],
                    limbs::<AB>(&local.win[0]),
                ],
            );
        }
        // new a = T1 + Sigma0 + Maj
        if self.on(G::ADD_NA) {
            assert_add(
                builder,
                pack::<AB>(&local.na),
                &[
                    limbs::<AB>(&local.t1),
                    limbs::<AB>(&local.sig0),
                    limbs::<AB>(&local.maj),
                ],
            );
        }
        // new e = d + T1
        if self.on(G::ADD_NE) {
            assert_add(builder, pack::<AB>(&local.ne), &[pack::<AB>(d), limbs::<AB>(&local.t1)]);
        }

        // ---------------------------------------------------------- C3 state shift within a slot
        if self.on(G::SHIFT) {
            let mut w = builder.when(not_last.clone());
            let nst = &next.st;
            assert_word(&mut w, pack::<AB>(&nst[0]), pack::<AB>(&local.na));
            assert_word(&mut w, pack::<AB>(&nst[1]), pack::<AB>(a));
            assert_word(&mut w, pack::<AB>(&nst[2]), pack::<AB>(b));
            assert_word(&mut w, pack::<AB>(&nst[3]), pack::<AB>(c));
            assert_word(&mut w, pack::<AB>(&nst[4]), pack::<AB>(&local.ne));
            assert_word(&mut w, pack::<AB>(&nst[5]), pack::<AB>(e));
            assert_word(&mut w, pack::<AB>(&nst[6]), pack::<AB>(f));
            assert_word(&mut w, pack::<AB>(&nst[7]), pack::<AB>(g));
        }

        // ---------------------------------------------------------- C4 message schedule
        // W[t] and W[t+14] are range-checked by their bits.
        if self.on(G::W0_BRIDGE) {
            assert_word(builder, limbs::<AB>(&local.win[0]), pack::<AB>(&local.wb));
        }
        if self.on(G::W14_BRIDGE) {
            assert_word(builder, limbs::<AB>(&local.win[14]), pack::<AB>(&local.w14b));
        }
        // sigma0(W[t+1]): the next row's W[t] is this row's W[t+1] within a slot.
        if self.on(G::SSIG0) {
            assert_word(
                builder,
                limbs::<AB>(&local.ssig0),
                pack_exprs(sigma_bits::<AB>(&next.wb, 7, 18, 3, true)),
            );
        }
        // sigma1(W[t+14])
        if self.on(G::SSIG1) {
            assert_word(
                builder,
                limbs::<AB>(&local.ssig1),
                pack_exprs(sigma_bits::<AB>(&local.w14b, 17, 19, 10, true)),
            );
        }
        // W[t+16] = sigma1(W[t+14]) + W[t+9] + sigma0(W[t+1]) + W[t]
        if self.on(G::ADD_STMP) {
            assert_add(
                builder,
                limbs::<AB>(&local.stmp),
                &[limbs::<AB>(&local.ssig1), limbs::<AB>(&local.win[9])],
            );
        }
        if self.on(G::ADD_NW) {
            assert_add(
                builder,
                limbs::<AB>(&local.nw),
                &[
                    limbs::<AB>(&local.stmp),
                    limbs::<AB>(&local.ssig0),
                    limbs::<AB>(&local.win[0]),
                ],
            );
        }
        if self.on(G::WIN_SHIFT) {
            let mut w = builder.when(not_last.clone());
            for i in 0..15 {
                assert_word(&mut w, limbs::<AB>(&next.win[i]), limbs::<AB>(&local.win[i + 1]));
            }
            assert_word(&mut w, limbs::<AB>(&next.win[15]), limbs::<AB>(&local.nw));
        }

        // ---------------------------------------------------------- C5 chaining input
        if self.on(G::HIN_FIRST) {
            let mut w = builder.when(first.clone());
            for j in 0..8 {
                assert_word(&mut w, limbs::<AB>(&local.hin[j]), pack::<AB>(&st[j]));
            }
        }
        if self.on(G::HIN_COPY) {
            let mut w = builder.when(not_last.clone());
            for j in 0..8 {
                assert_word(&mut w, limbs::<AB>(&next.hin[j]), limbs::<AB>(&local.hin[j]));
            }
        }
        if self.on(G::CARRY_R_COPY) {
            let mut w = builder.when(not_last.clone());
            for j in 0..2 {
                assert_word(&mut w, limbs::<AB>(&next.carry_r[j]), limbs::<AB>(&local.carry_r[j]));
            }
        }

        // ---------------------------------------------------------- C6 slot boundary
        // On the last row the state after round 63 is (na, a, b, c, ne, e, f, g); the
        // compression output H_in + final state lands in the next row's `dig`.
        if self.on(G::DIGEST) {
            let fin: [&[AB::Var; 32]; 8] = [&local.na, a, b, c, &local.ne, e, f, g];
            let mut w = builder.when(last.clone());
            for j in 0..8 {
                assert_add(
                    &mut w,
                    limbs::<AB>(&next.dig[j]),
                    &[limbs::<AB>(&local.hin[j]), pack::<AB>(fin[j])],
                );
            }
        }
        if self.on(G::XFER) {
            let mut w = builder.when(last.clone());
            for j in 0..2 {
                assert_word(&mut w, limbs::<AB>(&next.xfer[j]), limbs::<AB>(&local.carry_r[j]));
            }
        }

        // ---------------------------------------------------------- C7 the secret s
        // carry_s is one value for the whole trace (also across the wrap-around).
        if self.on(G::CARRY_S) {
            for j in 0..8 {
                assert_word(builder, limbs::<AB>(&next.carry_s[j]), limbs::<AB>(&local.carry_s[j]));
            }
        }

        // ---------------------------------------------------------- C8 starting states
        if self.on(G::IV_START) {
            let mut w = builder.when(s_iv);
            for j in 0..8 {
                assert_word(&mut w, pack::<AB>(&st[j]), konst(IV[j]));
            }
        }
        if self.on(G::CHAIN_START) {
            let mut w = builder.when(s_chain);
            for j in 0..8 {
                assert_word(&mut w, pack::<AB>(&st[j]), limbs::<AB>(&local.dig[j]));
            }
        }

        // ---------------------------------------------------------- C9 message blocks
        let win = |i: usize| limbs::<AB>(&local.win[i]);
        let carry_s = |j: usize| limbs::<AB>(&local.carry_s[j]);
        let dig = |j: usize| limbs::<AB>(&local.dig[j]);

        // NF: the block of the one-time code, all sixteen words of it. In a spend,
        // "zap/null" || s || padding; in a membership proof, s || t || padding.
        {
            let block = S::code_block::<AB::Expr>(&core::array::from_fn(carry_s), &pv);
            let mut w = builder.when(s_nf);
            for (i, (family, word)) in block.into_iter().enumerate() {
                if self.on(family) {
                    assert_word(&mut w, win(i), word);
                }
            }
        }
        // CM1: "zap/note" || d || s || rho[0..16]; also nf (or code) = output of slot 0.
        if self.on(G::MSG_CM1) {
            let mut w = builder.when(s_cm1.clone());
            assert_word(&mut w, win(0), konst(TAG_ZAP));
            assert_word(&mut w, win(1), konst(TAG_NOTE));
            for j in 0..8 {
                assert_word(&mut w, win(4 + j), carry_s(j));
            }
        }
        if self.on(G::PUB_D) {
            let [d_hi, d_lo] = S::denomination::<AB::Expr>(&pv);
            let mut w = builder.when(s_cm1.clone());
            assert_word(&mut w, win(2), d_hi);
            assert_word(&mut w, win(3), d_lo);
        }
        if self.on(G::PUB_NF) {
            let mut w = builder.when(s_cm1);
            for j in 0..8 {
                assert_word(&mut w, dig(j), pv_word(&pv, S::PV_CODE, j));
            }
        }
        // CM2: rho[16..32] || c || padding (112 bytes in total)
        if self.on(G::MSG_CM2) {
            let mut w = builder.when(s_cm2.clone());
            assert_word(&mut w, win(12), konst(PAD));
            assert_word(&mut w, win(13), konst(0));
            assert_word(&mut w, win(14), konst(0));
            assert_word(&mut w, win(15), konst(LEN_CM_BITS));
        }
        if self.on(G::PUB_C) {
            let mut w = builder.when(s_cm2);
            for (j, word) in S::condition::<AB::Expr>(&pv).into_iter().enumerate() {
                assert_word(&mut w, win(4 + j), word);
            }
        }
        // NODE1: "zap/node" || left || right[0..24]; the running node (output of the
        // previous slot, in `dig`) is `left` when dir = 0 and `right` when dir = 1.
        if self.on(G::NODE1_TAG) {
            let mut w = builder.when(s_node1.clone());
            assert_word(&mut w, win(0), konst(TAG_ZAP));
            assert_word(&mut w, win(1), konst(TAG_NODE));
        }
        if self.on(G::MUX) {
            let dir: AB::Expr = local.dir.into();
            let mut w = builder.when(s_node1);
            for j in 0..8 {
                let [l0, l1] = win(2 + j);
                let [d0, d1] = dig(j);
                w.assert_zeros([
                    (one.clone() - dir.clone()) * (l0 - d0.clone()),
                    (one.clone() - dir.clone()) * (l1 - d1.clone()),
                ]);
                let [r0, r1] = if j < 6 {
                    win(10 + j)
                } else {
                    limbs::<AB>(&local.carry_r[j - 6])
                };
                w.assert_zeros([dir.clone() * (r0 - d0), dir.clone() * (r1 - d1)]);
            }
        }
        // NODE2: right[24..32] || padding (72 bytes in total)
        if self.on(G::MSG_NODE2) {
            let mut w = builder.when(s_node2);
            assert_word(&mut w, win(0), limbs::<AB>(&local.xfer[0]));
            assert_word(&mut w, win(1), limbs::<AB>(&local.xfer[1]));
            assert_word(&mut w, win(2), konst(PAD));
            for i in 3..15 {
                assert_word(&mut w, win(i), konst(0));
            }
            assert_word(&mut w, win(15), konst(LEN_NODE_BITS));
        }
        // Root: output of the last real level.
        if self.on(G::PUB_ROOT) {
            let mut w = builder.when(s_root);
            for j in 0..8 {
                assert_word(&mut w, dig(j), pv_word(&pv, S::PV_ROOT, j));
            }
        }
    }
}
