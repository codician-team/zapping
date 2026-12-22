//! Semantic mutants: is every constraint family necessary, and does it do its job?
//!
//! An independent trace generator (written separately from `src/trace.rs`) computes the
//! trace for SHA-256 *with one deliberate deviation* (a wrong rotation, a skipped
//! feed-forward, a nullifier from another secret, ...), keeping every other column
//! consistent with that deviation, and sets the public values to whatever the deviant
//! computation produces. For each deviation we check two things:
//!
//! 1. the full AIR rejects the trace, and
//! 2. the AIR with exactly the named constraint family switched off accepts it.
//!
//! (2) shows the deviation is a complete forgery that only that family stops, so the
//! family is necessary and the rejection in (1) is not an accident of the generator.
//! `SOUNDNESS.md` lists the same families with the argument for why, together, they
//! are sufficient.
//!
//! Both statements go through the same mill: every deviation is tried on a spend and on a
//! membership proof, whose slot 0, denomination and condition differ.
//!
//! Run with `cargo test --release --features constraint-toggles --test mutants`.

mod common;

use core::borrow::BorrowMut;

use p3_air::check_all_constraints;
use p3_field::PrimeCharacteristicRing;
use p3_matrix::dense::RowMajorMatrix;
use zap_spend::air::{
    MemberAir, N, NUM_SLOTS, SLOT_CM1, SLOT_CM2, SLOT_NF, SLOT_ROOT_CHECK, SLOT_ROWS, SpendAir, group as G, slot_node1,
};
use zap_spend::cols::{NUM_COLS, SpendCols};
use zap_spend::sha::{
    DEPTH, IV, K, LEN_CM_BITS, LEN_CODE_BITS, LEN_NF_BITS, LEN_NODE_BITS, PAD, TAG_NODE, TAG_NOTE, TAG_NULL, TAG_ZAP,
};
use zap_spend::trace::{TraceInputs, code_block, generate_trace, plan_with, trace_from_plan};
use zap_spend::{PublicInputs, Val, Witness, member, public_values};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum M {
    None,
    // one round
    BigSigma1Rot,
    ChXor,
    BigSigma0Rot,
    MajXor,
    Tmp1NoH,
    T1NoK,
    T1NextW,
    NaPlusOne,
    NeFromC,
    ShiftDFromB,
    StateSplice,
    // message schedule
    W14FromW13,
    Sigma0ViaWb,
    Sigma0ViaSsig0,
    SmallSigma0Rot,
    SmallSigma1Rot,
    StmpW8,
    ScheduleXor,
    NwW1,
    WinSplice,
    // compression
    NoFeedForward,
    HinNotInit,
    HinDrift,
    OtherIv,
    Cm2FromIv,
    // messages and statement
    NfTag,
    NfLen,
    NfOtherS,
    /// Member only: the code of another scope.
    CodeOtherScope,
    CarrySDrift,
    Cm1Tag,
    Cm1OtherS,
    DOther,
    NfClaimOther,
    Cm2Len,
    COther,
    NodeTag,
    MuxIgnored,
    MuxTailFromSibling,
    CarryRDrift,
    XferOther,
    Node2Tail,
    Node2Len,
    SkipLevel,
    RootClaimOther,
}

/// The constraint families that, switched off together, admit the mutant.
fn guards(m: M) -> &'static [u32] {
    use M::*;
    match m {
        None => &[],
        BigSigma1Rot => &[G::SIG1],
        ChXor => &[G::CH],
        BigSigma0Rot => &[G::SIG0],
        MajXor => &[G::MAJ],
        Tmp1NoH => &[G::ADD_TMP1],
        T1NoK | T1NextW => &[G::ADD_T1],
        NaPlusOne => &[G::ADD_NA],
        NeFromC => &[G::ADD_NE],
        ShiftDFromB | StateSplice => &[G::SHIFT],
        W14FromW13 => &[G::W14_BRIDGE],
        Sigma0ViaWb => &[G::W0_BRIDGE],
        Sigma0ViaSsig0 | SmallSigma0Rot => &[G::SSIG0],
        SmallSigma1Rot => &[G::SSIG1],
        StmpW8 | ScheduleXor => &[G::ADD_STMP],
        NwW1 => &[G::ADD_NW],
        WinSplice => &[G::WIN_SHIFT],
        NoFeedForward => &[G::DIGEST],
        HinNotInit => &[G::HIN_FIRST],
        HinDrift => &[G::HIN_COPY],
        OtherIv => &[G::IV_START],
        Cm2FromIv => &[G::CHAIN_START],
        NfTag | NfLen | NfOtherS => &[G::MSG_NF],
        CodeOtherScope => &[G::PUB_T],
        CarrySDrift => &[G::CARRY_S],
        Cm1Tag | Cm1OtherS => &[G::MSG_CM1],
        DOther => &[G::PUB_D],
        NfClaimOther => &[G::PUB_NF],
        Cm2Len => &[G::MSG_CM2],
        COther => &[G::PUB_C],
        NodeTag => &[G::NODE1_TAG],
        MuxIgnored | MuxTailFromSibling => &[G::MUX],
        CarryRDrift => &[G::CARRY_R_COPY],
        XferOther => &[G::XFER],
        Node2Tail | Node2Len => &[G::MSG_NODE2],
        SkipLevel => &[G::DIGEST],
        RootClaimOther => &[G::PUB_ROOT],
    }
}

const ALL: &[M] = &[
    M::BigSigma1Rot,
    M::ChXor,
    M::BigSigma0Rot,
    M::MajXor,
    M::Tmp1NoH,
    M::T1NoK,
    M::T1NextW,
    M::NaPlusOne,
    M::NeFromC,
    M::ShiftDFromB,
    M::StateSplice,
    M::W14FromW13,
    M::Sigma0ViaWb,
    M::Sigma0ViaSsig0,
    M::SmallSigma0Rot,
    M::SmallSigma1Rot,
    M::StmpW8,
    M::ScheduleXor,
    M::NwW1,
    M::WinSplice,
    M::NoFeedForward,
    M::HinNotInit,
    M::HinDrift,
    M::OtherIv,
    M::Cm2FromIv,
    M::NfTag,
    M::NfLen,
    M::NfOtherS,
    M::CodeOtherScope,
    M::CarrySDrift,
    M::Cm1Tag,
    M::Cm1OtherS,
    M::DOther,
    M::NfClaimOther,
    M::Cm2Len,
    M::COther,
    M::NodeTag,
    M::MuxIgnored,
    M::MuxTailFromSibling,
    M::CarryRDrift,
    M::XferOther,
    M::Node2Tail,
    M::Node2Len,
    M::SkipLevel,
    M::RootClaimOther,
];

// ------------------------------------------------------------------ independent SHA-256 pieces
fn rotr(x: u32, n: u32) -> u32 {
    (x >> n) | (x << (32 - n))
}
fn s_big0(x: u32) -> u32 {
    rotr(x, 2) ^ rotr(x, 13) ^ rotr(x, 22)
}
fn s_big1(x: u32) -> u32 {
    rotr(x, 6) ^ rotr(x, 11) ^ rotr(x, 25)
}
fn s_small0(x: u32) -> u32 {
    rotr(x, 7) ^ rotr(x, 18) ^ (x >> 3)
}
fn s_small1(x: u32) -> u32 {
    rotr(x, 17) ^ rotr(x, 19) ^ (x >> 10)
}
fn be_words(b: &[u8; 32]) -> [u32; 8] {
    core::array::from_fn(|i| u32::from_be_bytes([b[4 * i], b[4 * i + 1], b[4 * i + 2], b[4 * i + 3]]))
}
fn be_bytes(w: &[u32; 8]) -> [u8; 32] {
    let mut o = [0u8; 32];
    for i in 0..8 {
        o[4 * i..4 * i + 4].copy_from_slice(&w[i].to_be_bytes());
    }
    o
}

/// Values of one row, as u32 words.
#[derive(Clone, Copy, Default)]
struct Row {
    st: [u32; 8],
    na: u32,
    ne: u32,
    sig1: u32,
    ch: u32,
    tmp1: u32,
    t1: u32,
    sig0: u32,
    maj: u32,
    win: [u32; 16],
    wb: u32,
    w14: u32,
    ssig0: u32,
    ssig1: u32,
    stmp: u32,
    nw: u32,
    hin: [u32; 8],
    carry_r: [u32; 2],
}

/// A compression to run: start state, block, and the block of the slot after it.
#[derive(Clone, Copy, Default)]
struct Job {
    init: [u32; 8],
    block: [u32; 16],
    carry_r: [u32; 2],
    dir: bool,
}

/// Run one compression under the mutant semantics; returns its rows and output.
fn run(m: M, slot: usize, job: &Job, next_block: &[u32; 16]) -> ([Row; SLOT_ROWS], [u32; 8]) {
    // A different, honest schedule to splice in for WinSplice / StateSplice.
    let other_block: [u32; 16] = core::array::from_fn(|i| 0x1234_5678u32.wrapping_mul(i as u32 + 3));

    // Message schedule (80 words) under the mutant recurrence, plus per-row values.
    let schedule = |block: &[u32; 16], mm: M, next_block: &[u32; 16]| {
        let wb_of = |w: &[u32; 80], r: usize| if mm == M::Sigma0ViaWb { w[r + 1] } else { w[r] };
        let next_wb0 = if mm == M::Sigma0ViaWb {
            next_block[1]
        } else {
            next_block[0]
        };
        let mut w = [0u32; 80];
        w[..16].copy_from_slice(block);
        let mut rows = [(0u32, 0u32, 0u32, 0u32, 0u32, 0u32); SLOT_ROWS]; // wb, w14, ssig0, ssig1, stmp, nw
        for t in 0..SLOT_ROWS {
            let w14 = if mm == M::W14FromW13 { w[t + 13] } else { w[t + 14] };
            let ssig1 = if mm == M::SmallSigma1Rot {
                rotr(w14, 17) ^ rotr(w14, 19) ^ (w14 >> 11)
            } else {
                s_small1(w14)
            };
            let s0_src = if mm == M::Sigma0ViaSsig0 {
                w[t + 2]
            } else if t + 1 < SLOT_ROWS {
                wb_of(&w, t + 1)
            } else {
                next_wb0
            };
            let ssig0 = if mm == M::SmallSigma0Rot {
                rotr(s0_src, 7) ^ rotr(s0_src, 18) ^ (s0_src >> 4)
            } else {
                s_small0(s0_src)
            };
            let w9 = if mm == M::StmpW8 { w[t + 8] } else { w[t + 9] };
            let stmp = if mm == M::ScheduleXor {
                ssig1 ^ w9
            } else {
                ssig1.wrapping_add(w9)
            };
            let w0 = if mm == M::NwW1 { w[t + 1] } else { w[t] };
            let nw = stmp.wrapping_add(ssig0).wrapping_add(w0);
            if t + 1 < SLOT_ROWS {
                w[t + 16] = nw;
            }
            rows[t] = (wb_of(&w, t), w14, ssig0, ssig1, stmp, nw);
        }
        (w, rows)
    };

    let (w, mut srows) = schedule(&job.block, m, next_block);
    // WinSplice: from row 20 on, the window (and everything computed from it) belongs
    // to a different block's schedule.
    let (w_other, srows_other) = schedule(&other_block, M::None, next_block);
    let splice_at = 20;
    let mut wins = [[0u32; 16]; SLOT_ROWS];
    for t in 0..SLOT_ROWS {
        wins[t] = core::array::from_fn(|i| w[t + i]);
    }
    if m == M::WinSplice {
        for t in splice_at..SLOT_ROWS {
            wins[t] = core::array::from_fn(|i| w_other[t + i]);
            srows[t] = srows_other[t];
        }
        // Row splice_at-1 reads the next row's wb for sigma0; recompute its schedule tail.
        let t = splice_at - 1;
        let ssig0 = s_small0(wins[t + 1][0]);
        let (wb, w14, _, ssig1, stmp, _) = srows[t];
        let nw = stmp.wrapping_add(ssig0).wrapping_add(wins[t][0]);
        srows[t] = (wb, w14, ssig0, ssig1, stmp, nw);
    }

    // Rounds.
    let mut rows = [Row::default(); SLOT_ROWS];
    let mut v = job.init;
    for t in 0..SLOT_ROWS {
        if m == M::StateSplice && t == 30 {
            v = core::array::from_fn(|i| v[i] ^ (0x0101_0101u32 << (i % 4)));
        }
        let [a, b, c, d, e, f, g, h] = v;
        let sig1 = if m == M::BigSigma1Rot {
            rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 24)
        } else {
            s_big1(e)
        };
        let ch = if m == M::ChXor { e ^ f ^ g } else { (e & f) ^ (!e & g) };
        let tmp1 = if m == M::Tmp1NoH {
            sig1.wrapping_add(ch)
        } else {
            h.wrapping_add(sig1).wrapping_add(ch)
        };
        let kt = if m == M::T1NoK { 0 } else { K[t] };
        let wt = if m == M::T1NextW { wins[t][1] } else { wins[t][0] };
        let t1 = tmp1.wrapping_add(kt).wrapping_add(wt);
        let sig0 = if m == M::BigSigma0Rot {
            rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 21)
        } else {
            s_big0(a)
        };
        let maj = if m == M::MajXor {
            a ^ b ^ c
        } else {
            (a & b) ^ (a & c) ^ (b & c)
        };
        let mut na = t1.wrapping_add(sig0).wrapping_add(maj);
        if m == M::NaPlusOne {
            na = na.wrapping_add(1);
        }
        let ne = if m == M::NeFromC { c } else { d }.wrapping_add(t1);
        let (wb, w14, ssig0, ssig1, stmp, nw) = srows[t];
        let mut hin = job.init;
        if m == M::HinNotInit || (m == M::HinDrift && t >= 32) {
            hin[3] ^= 0x8000_0001;
        }
        let mut carry_r = job.carry_r;
        if m == M::CarryRDrift && t >= 32 && slot >= 3 && slot % 2 == 1 {
            carry_r[1] ^= 0x10;
        }
        rows[t] = Row {
            st: v,
            na,
            ne,
            sig1,
            ch,
            tmp1,
            t1,
            sig0,
            maj,
            win: wins[t],
            wb,
            w14,
            ssig0,
            ssig1,
            stmp,
            nw,
            hin,
            carry_r,
        };
        v = if m == M::ShiftDFromB {
            [na, a, b, b, ne, e, f, g]
        } else {
            [na, a, b, c, ne, e, f, g]
        };
    }
    // Output as the AIR defines it: hin + (na, a, b, c, ne, e, f, g) of the last row.
    let r = &rows[SLOT_ROWS - 1];
    let fin = [r.na, r.st[0], r.st[1], r.st[2], r.ne, r.st[4], r.st[5], r.st[6]];
    let out: [u32; 8] = core::array::from_fn(|j| {
        if m == M::NoFeedForward {
            fin[j]
        } else {
            r.hin[j].wrapping_add(fin[j])
        }
    });
    (rows, out)
}

/// What is proven: a spend, or membership in the scope with this tag.
#[derive(Clone, Copy, Debug)]
enum Stmt {
    Spend,
    Member([u8; 20]),
}

/// Does this deviation exist for this statement?
fn applies(m: M, stmt: Stmt) -> bool {
    match stmt {
        Stmt::Spend => m != M::CodeOtherScope,
        Stmt::Member(_) => m != M::NfTag, // the code has no tag
    }
}

/// Build the mutant trace and the root and code a cheater would claim with it.
fn build(m: M, stmt: Stmt, inp: &TraceInputs) -> (RowMajorMatrix<Val>, [u8; 32], [u8; 32]) {
    let s = be_words(&inp.s);
    let mut s_other = s;
    s_other[7] ^= 1;
    let rho = be_words(&inp.rho);
    let c = be_words(&inp.c);
    let iv_start = if m == M::OtherIv {
        core::array::from_fn(|i| IV[i] ^ (i as u32 + 1))
    } else {
        IV
    };

    let mut jobs = [Job::default(); NUM_SLOTS];
    // Blocks are assembled slot by slot; a compression is run once the next block is
    // known (it reads the next slot's first word), so plan blocks first, then run.
    // Pass 1: everything except blocks that depend on outputs.
    let mut nf_block = [0u32; 16];
    let nf_s = if m == M::NfOtherS || m == M::CarrySDrift {
        s_other
    } else {
        s
    };
    match stmt {
        Stmt::Spend => {
            nf_block[0] = TAG_ZAP;
            nf_block[1] = if m == M::NfTag { TAG_NULL ^ 0x100 } else { TAG_NULL };
            nf_block[2..10].copy_from_slice(&nf_s);
            nf_block[10] = PAD;
            nf_block[15] = if m == M::NfLen { LEN_NF_BITS + 8 } else { LEN_NF_BITS };
        }
        Stmt::Member(t) => {
            nf_block[0..8].copy_from_slice(&nf_s);
            for j in 0..5 {
                nf_block[8 + j] = u32::from_be_bytes([t[4 * j], t[4 * j + 1], t[4 * j + 2], t[4 * j + 3]]);
            }
            if m == M::CodeOtherScope {
                nf_block[12] ^= 1;
            }
            nf_block[13] = PAD;
            nf_block[15] = if m == M::NfLen {
                LEN_CODE_BITS + 8
            } else {
                LEN_CODE_BITS
            };
        }
    }
    jobs[SLOT_NF] = Job {
        init: iv_start,
        block: nf_block,
        ..Default::default()
    };

    let d_hashed = if m == M::DOther { inp.d + 1 } else { inp.d };
    let mut b1 = [0u32; 16];
    b1[0] = TAG_ZAP;
    b1[1] = if m == M::Cm1Tag { TAG_NOTE ^ 1 } else { TAG_NOTE };
    b1[2] = (d_hashed >> 32) as u32;
    b1[3] = d_hashed as u32;
    b1[4..12].copy_from_slice(if m == M::Cm1OtherS { &s_other } else { &s });
    b1[12..16].copy_from_slice(&rho[..4]);
    jobs[SLOT_CM1] = Job {
        init: iv_start,
        block: b1,
        ..Default::default()
    };

    let mut b2 = [0u32; 16];
    b2[0..4].copy_from_slice(&rho[4..]);
    let mut c_hashed = c;
    if m == M::COther {
        c_hashed[2] ^= 0x4000;
    }
    b2[4..12].copy_from_slice(&c_hashed);
    b2[12] = PAD;
    b2[15] = if m == M::Cm2Len { LEN_CM_BITS - 8 } else { LEN_CM_BITS };
    jobs[SLOT_CM2] = Job {
        block: b2,
        ..Default::default()
    };

    // The node blocks need outputs, so run slots in order, filling node blocks as we go.
    // A slot's run needs the next slot's block word 0 (and 1 for Sigma0ViaWb): node
    // blocks put the tag there (NODE1) or right[6..8] (NODE2), both known before the run
    // of the previous slot completes because they only depend on earlier outputs.
    let mut rows: Vec<[Row; SLOT_ROWS]> = Vec::with_capacity(NUM_SLOTS);
    let mut out = [[0u32; 8]; NUM_SLOTS];
    let mut dig_at = [[0u32; 8]; NUM_SLOTS]; // what each slot's first row holds in `dig`
    let mut xfer_at = [[0u32; 2]; NUM_SLOTS];

    // Pre-plan which slot each node level uses and its direction bit.
    let level_of = |k: usize| -> Option<(usize, bool)> {
        if k >= 3 {
            let lvl = (k - 3) / 2;
            Some((lvl, (k - 3) % 2 == 0))
        } else {
            None
        }
    };
    let node_tag_word = if m == M::NodeTag { TAG_NODE ^ 0x10000 } else { TAG_NODE };

    for k in 0..NUM_SLOTS {
        // Fill this slot's block if it depends on earlier outputs.
        let prev = (k + NUM_SLOTS - 1) % NUM_SLOTS;
        if k == SLOT_CM2 {
            jobs[k].init = if m == M::Cm2FromIv { IV } else { out[SLOT_CM1] };
        }
        if let Some((lvl, is_node1)) = level_of(k) {
            if is_node1 {
                let mut cur = out[prev];
                if m == M::SkipLevel && lvl == 5 {
                    cur = out[slot_node1(3) + 1];
                }
                let (sib, dir) = if lvl < DEPTH {
                    (be_words(&inp.siblings[lvl]), (inp.index >> lvl) & 1 == 1)
                } else {
                    ([0u32; 8], false)
                };
                let (left, right) = if dir && m != M::MuxIgnored {
                    (sib, cur)
                } else {
                    (cur, sib)
                };
                let mut b = [0u32; 16];
                b[0] = TAG_ZAP;
                b[1] = node_tag_word;
                b[2..10].copy_from_slice(&left);
                b[10..16].copy_from_slice(&right[..6]);
                let mut carry_r = [right[6], right[7]];
                if m == M::MuxTailFromSibling && dir {
                    carry_r = [sib[6], sib[7]];
                }
                jobs[k] = Job {
                    init: iv_start,
                    block: b,
                    carry_r,
                    dir,
                };
            } else {
                // NODE2: the tail of `right` arrives through xfer.
                let xfer = xfer_at[k];
                let mut b = [0u32; 16];
                b[0] = xfer[0];
                b[1] = xfer[1];
                if m == M::Node2Tail {
                    b[1] ^= 0x2;
                }
                b[2] = PAD;
                b[15] = if m == M::Node2Len {
                    LEN_NODE_BITS + 8
                } else {
                    LEN_NODE_BITS
                };
                jobs[k] = Job {
                    init: out[prev],
                    block: b,
                    ..Default::default()
                };
            }
        }

        // The next slot's first block words, needed by this slot's last row.
        let next_block = {
            let nk = (k + 1) % NUM_SLOTS;
            match level_of(nk) {
                Some((_, true)) => {
                    let mut b = [0u32; 16];
                    b[0] = TAG_ZAP;
                    b[1] = node_tag_word;
                    b
                }
                Some((_, false)) => {
                    // xfer of the next slot = carry_r of this slot's last row
                    let mut cr = jobs[k].carry_r;
                    if m == M::CarryRDrift && k % 2 == 1 {
                        cr[1] ^= 0x10;
                    }
                    if m == M::XferOther {
                        cr[0] ^= 0x8;
                    }
                    let mut b = [0u32; 16];
                    b[0] = cr[0];
                    b[1] = if m == M::Node2Tail { cr[1] ^ 0x2 } else { cr[1] };
                    b
                }
                None => jobs[nk].block,
            }
        };
        let (r, o) = run(m, k, &jobs[k], &next_block);
        out[k] = o;
        // xfer of the next slot: carry_r on this slot's last row (XferOther lies).
        let mut x = r[SLOT_ROWS - 1].carry_r;
        if m == M::XferOther {
            x[0] ^= 0x8;
        }
        xfer_at[(k + 1) % NUM_SLOTS] = x;
        rows.push(r);
    }
    // The first row of every slot holds the previous slot's output (SkipLevel lies at level 5).
    for k in 0..NUM_SLOTS {
        dig_at[k] = out[(k + NUM_SLOTS - 1) % NUM_SLOTS];
    }
    if m == M::SkipLevel {
        dig_at[slot_node1(5)] = out[slot_node1(3) + 1];
    }

    // Write the trace.
    let carry_s_at = |row: usize| {
        if m == M::CarrySDrift && row < SLOT_ROWS {
            s_other
        } else {
            s
        }
    };
    let mut values = Val::zero_vec(N * NUM_COLS);
    let bits = |x: u32| -> [Val; 32] { core::array::from_fn(|i| Val::from_bool((x >> i) & 1 == 1)) };
    let limbs = |x: u32| -> [Val; 2] { [Val::from_u32(x & 0xffff), Val::from_u32(x >> 16)] };
    for k in 0..NUM_SLOTS {
        for t in 0..SLOT_ROWS {
            let r = k * SLOT_ROWS + t;
            let x = &rows[k][t];
            let row: &mut SpendCols<Val> = values[r * NUM_COLS..(r + 1) * NUM_COLS].borrow_mut();
            for j in 0..8 {
                row.st[j] = bits(x.st[j]);
                row.hin[j] = limbs(x.hin[j]);
                row.carry_s[j] = limbs(carry_s_at(r)[j]);
            }
            row.na = bits(x.na);
            row.ne = bits(x.ne);
            row.wb = bits(x.wb);
            row.w14b = bits(x.w14);
            row.sig1 = limbs(x.sig1);
            row.ch = limbs(x.ch);
            row.tmp1 = limbs(x.tmp1);
            row.t1 = limbs(x.t1);
            row.sig0 = limbs(x.sig0);
            row.maj = limbs(x.maj);
            for i in 0..16 {
                row.win[i] = limbs(x.win[i]);
            }
            row.ssig0 = limbs(x.ssig0);
            row.ssig1 = limbs(x.ssig1);
            row.stmp = limbs(x.stmp);
            row.nw = limbs(x.nw);
            row.carry_r = [limbs(x.carry_r[0]), limbs(x.carry_r[1])];
            row.dir = Val::from_bool(jobs[k].dir);
            if t == 0 {
                for j in 0..8 {
                    row.dig[j] = limbs(dig_at[k][j]);
                }
                row.xfer = [limbs(xfer_at[k][0]), limbs(xfer_at[k][1])];
            }
        }
    }

    let mut nf = be_bytes(&out[SLOT_NF]);
    if m == M::NfClaimOther {
        nf[0] ^= 1;
    }
    let mut root = be_bytes(&out[SLOT_ROOT_CHECK - 1]);
    if m == M::RootClaimOther {
        root[31] ^= 1;
    }
    (RowMajorMatrix::new(values, NUM_COLS), root, nf)
}

fn inputs(seed: u64, stmt: Stmt) -> TraceInputs {
    let (w, p) = common::random_case(seed);
    // Make sure both directions occur at the levels the mutants touch.
    let index = w.index | 1 | (1 << 5);
    let (d, c) = match stmt {
        Stmt::Spend => (p.d, p.c),
        Stmt::Member(_) => {
            // Written out here, not taken from the crate: SHA256("zap/memb").
            let c = common::unhex32("06d1c037a442a4be38c1d8e950afd0250eb204ba3dd7df65908f0f9d129fcac1");
            (0, c)
        }
    };
    TraceInputs {
        s: w.s,
        rho: w.rho,
        c,
        d,
        siblings: w.siblings,
        index,
    }
}

const STATEMENTS: [Stmt; 2] = [Stmt::Spend, Stmt::Member(*b"twenty bytes of tag!")];
const MSG: [u8; 32] = [0x77; 32];

/// Does the AIR of the statement, less the switched-off families, accept this trace for
/// the claimed root and code?
fn accepts(
    stmt: Stmt,
    disabled: u64,
    trace: &RowMajorMatrix<Val>,
    inp: &TraceInputs,
    root: [u8; 32],
    nf: [u8; 32],
) -> bool {
    match stmt {
        Stmt::Spend => {
            let mut air = SpendAir::<Val>::new();
            air.disabled = disabled;
            let p = PublicInputs {
                root,
                nf,
                d: inp.d,
                c: inp.c,
                m: MSG,
            };
            check_all_constraints(&air, trace, &public_values(&p), Some(1)).is_ok()
        }
        Stmt::Member(t) => {
            let mut air = MemberAir::<Val>::new();
            air.disabled = disabled;
            let p = member::PublicInputs {
                root,
                code: nf,
                t,
                m: MSG,
            };
            check_all_constraints(&air, trace, &member::public_values(&p), Some(1)).is_ok()
        }
    }
}

#[test]
fn independent_generator_matches_trace_rs() {
    for stmt in STATEMENTS {
        let inp = inputs(1, stmt);
        let (trace, root, nf) = build(M::None, stmt, &inp);
        let cm = zap_spend::sha::commitment(inp.d, &inp.s, &inp.rho, &inp.c);
        let (honest, code) = match stmt {
            Stmt::Spend => (generate_trace::<Val>(&inp), zap_spend::sha::nullifier(&inp.s)),
            Stmt::Member(t) => {
                let w = Witness {
                    s: inp.s,
                    rho: inp.rho,
                    siblings: inp.siblings,
                    index: inp.index,
                };
                assert_eq!(cm, zap_spend::sha::entry(&inp.s, &inp.rho));
                (member::generate_trace(&w, &t), zap_spend::sha::code(&inp.s, &t))
            }
        };
        assert!(trace.values == honest.values, "the two generators disagree on {stmt:?}");
        assert!(accepts(stmt, 0, &trace, &inp, root, nf));
        // The public inputs it derives are the real ones.
        assert_eq!(root, zap_spend::sha::root_from_path(&cm, inp.index, &inp.siblings));
        assert_eq!(nf, code);
    }
}

#[test]
fn every_mutant_is_rejected_and_needs_its_guard() {
    let mut problems = Vec::new();
    for stmt in STATEMENTS {
        let inp = inputs(2, stmt);
        for &m in ALL.iter().filter(|&&m| applies(m, stmt)) {
            let (trace, root, nf) = build(m, stmt, &inp);
            let guard_mask = guards(m).iter().fold(0u64, |acc, g| acc | (1 << g));
            let rejected = !accepts(stmt, 0, &trace, &inp, root, nf);
            let admitted_without_guard = accepts(stmt, guard_mask, &trace, &inp, root, nf);
            eprintln!("{stmt:?} {m:?}: rejected={rejected} admitted-without-guard={admitted_without_guard}");
            if !rejected || !admitted_without_guard {
                problems.push((stmt, m));
            }
        }
    }
    assert!(problems.is_empty(), "mutants not handled as expected: {problems:?}");
}

/// Every family named in `air::group` is exercised by at least one mutant (booleans
/// excepted; see SOUNDNESS.md).
#[test]
fn every_family_has_a_mutant() {
    for stmt in STATEMENTS {
        let families = match stmt {
            Stmt::Spend => 1..G::COUNT,
            Stmt::Member(_) => 1..G::PUB_T + 1,
        };
        for g in families {
            assert!(
                ALL.iter().any(|&m| applies(m, stmt) && guards(m).contains(&g)),
                "constraint family {g} has no mutant for {stmt:?}"
            );
        }
    }
}

/// Every word the member statement fixes, one at a time: the sixteen of slot 0, the two
/// of the denomination and the eight of the condition. Only the family named with a word
/// stops a trace that is honest but for that word.
#[test]
fn every_fixed_word_of_the_member_statement_is_needed() {
    let stmt = STATEMENTS[1];
    let Stmt::Member(t) = stmt else { unreachable!() };
    let inp = inputs(3, stmt);
    let honest = code_block(&inp.s, &t);
    let slot0 = (0..16).map(|i| {
        let mut block = honest;
        block[i] ^= 1 << (i + 7);
        let family = if (8..13).contains(&i) { G::PUB_T } else { G::MSG_NF };
        (format!("slot 0 word {i}"), family, block, inp.clone())
    });
    let d = [1u64 << 32, 1].map(|d| {
        let other = TraceInputs { d, ..inp.clone() };
        (format!("d = {d}"), G::PUB_D, honest, other)
    });
    let c = (0..8).map(|i| {
        let mut other = inp.clone();
        other.c[4 * i + 1] ^= 0x10;
        (format!("c word {i}"), G::PUB_C, honest, other)
    });
    for (what, family, block, cheat) in slot0.chain(d).chain(c) {
        let (jobs, out) = plan_with(block, &cheat);
        let trace = trace_from_plan::<Val>(&jobs, &out, &cheat.s);
        let (code, root) = (be_bytes(&out[SLOT_NF]), be_bytes(&out[SLOT_ROOT_CHECK - 1]));
        assert!(!accepts(stmt, 0, &trace, &inp, root, code), "{what} is not checked");
        assert!(
            accepts(stmt, 1 << family, &trace, &inp, root, code),
            "{what} has another guard"
        );
        for g in (0..=G::PUB_T).filter(|&g| g != family) {
            assert!(
                !accepts(stmt, 1 << g, &trace, &inp, root, code),
                "{what} passes without {g}"
            );
        }
    }
}
