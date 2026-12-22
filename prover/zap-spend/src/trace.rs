//! Trace generation: runs the 64 compressions natively and writes every column.

use alloc::vec::Vec;
use core::borrow::BorrowMut;

use p3_field::PrimeField32;
use p3_matrix::dense::RowMajorMatrix;

use crate::air::{N, NUM_SLOTS, SLOT_CM1, SLOT_CM2, SLOT_NF, SLOT_ROWS, slot_node1};
use crate::cols::{NUM_COLS, SpendCols};
use crate::sha::{
    self, DEPTH, IV, K, LEN_CM_BITS, LEN_CODE_BITS, LEN_NF_BITS, LEN_NODE_BITS, PAD, TAG_NODE, TAG_NOTE, TAG_NULL,
    TAG_ZAP,
};

/// Everything the trace is built from. `c` and `d` are public; the rest is secret.
#[derive(Clone, Debug)]
pub struct TraceInputs {
    pub s: [u8; 32],
    pub rho: [u8; 32],
    pub c: [u8; 32],
    pub d: u64,
    pub siblings: [[u8; 32]; DEPTH],
    pub index: u32,
}

/// One compression: its starting state, its message block, and the per-slot carries.
#[derive(Clone, Copy, Debug, Default)]
pub struct Job {
    pub init: [u32; 8],
    pub block: [u32; 16],
    pub carry_r: [u32; 2],
    pub dir: bool,
}

/// Slot 0 of a spend: `"zap/null" || s`, padded.
pub fn nullifier_block(s: &[u8; 32]) -> [u32; 16] {
    let mut b = [0u32; 16];
    b[0] = TAG_ZAP;
    b[1] = TAG_NULL;
    b[2..10].copy_from_slice(&sha::words(s));
    b[10] = PAD;
    b[15] = LEN_NF_BITS;
    b
}

/// Slot 0 of a membership proof: `s || t`, padded.
pub fn code_block(s: &[u8; 32], t: &[u8; 20]) -> [u32; 16] {
    let mut b = [0u32; 16];
    b[0..8].copy_from_slice(&sha::words(s));
    for (word, chunk) in b[8..13].iter_mut().zip(t.as_chunks::<4>().0) {
        *word = u32::from_be_bytes(*chunk);
    }
    b[13] = PAD;
    b[15] = LEN_CODE_BITS;
    b
}

/// The 64 compressions of a spend and their outputs, in slot order.
pub fn plan(inp: &TraceInputs) -> ([Job; NUM_SLOTS], [[u32; 8]; NUM_SLOTS]) {
    plan_with(nullifier_block(&inp.s), inp)
}

/// The same with any message block in slot 0, the only slot whose shape depends on the
/// statement.
pub fn plan_with(slot0: [u32; 16], inp: &TraceInputs) -> ([Job; NUM_SLOTS], [[u32; 8]; NUM_SLOTS]) {
    let mut jobs = [Job::default(); NUM_SLOTS];
    let mut out = [[0u32; 8]; NUM_SLOTS];
    let s = sha::words(&inp.s);
    let rho = sha::words(&inp.rho);
    let c = sha::words(&inp.c);

    // NF: the one-time code
    jobs[SLOT_NF] = Job {
        init: IV,
        block: slot0,
        ..Default::default()
    };
    out[SLOT_NF] = sha::compress(IV, &slot0);

    // CM1: "zap/note" || d || s || rho[0..16]
    let mut b = [0u32; 16];
    b[0] = TAG_ZAP;
    b[1] = TAG_NOTE;
    b[2] = (inp.d >> 32) as u32;
    b[3] = inp.d as u32;
    b[4..12].copy_from_slice(&s);
    b[12..16].copy_from_slice(&rho[..4]);
    jobs[SLOT_CM1] = Job {
        init: IV,
        block: b,
        ..Default::default()
    };
    out[SLOT_CM1] = sha::compress(IV, &b);

    // CM2: rho[16..32] || c || padding
    let mut b = [0u32; 16];
    b[0..4].copy_from_slice(&rho[4..]);
    b[4..12].copy_from_slice(&c);
    b[12] = PAD;
    b[15] = LEN_CM_BITS;
    jobs[SLOT_CM2] = Job {
        init: out[SLOT_CM1],
        block: b,
        ..Default::default()
    };
    out[SLOT_CM2] = sha::compress(out[SLOT_CM1], &b);

    // Merkle levels. Levels >= DEPTH are phantom: sibling 0, direction 0.
    let mut level = 0;
    while slot_node1(level) < NUM_SLOTS {
        let k1 = slot_node1(level);
        let cur = out[k1 - 1];
        let (sib, dir) = if level < DEPTH {
            (sha::words(&inp.siblings[level]), (inp.index >> level) & 1 == 1)
        } else {
            ([0u32; 8], false)
        };
        let (left, right) = if dir { (sib, cur) } else { (cur, sib) };
        let mut b = [0u32; 16];
        b[0] = TAG_ZAP;
        b[1] = TAG_NODE;
        b[2..10].copy_from_slice(&left);
        b[10..16].copy_from_slice(&right[..6]);
        let carry_r = [right[6], right[7]];
        jobs[k1] = Job {
            init: IV,
            block: b,
            carry_r,
            dir,
        };
        out[k1] = sha::compress(IV, &b);

        let k2 = k1 + 1;
        if k2 < NUM_SLOTS {
            let mut b = [0u32; 16];
            b[0] = right[6];
            b[1] = right[7];
            b[2] = PAD;
            b[15] = LEN_NODE_BITS;
            jobs[k2] = Job {
                init: out[k1],
                block: b,
                ..Default::default()
            };
            out[k2] = sha::compress(out[k1], &b);
        }
        level += 1;
    }
    (jobs, out)
}

#[inline]
fn bits<F: PrimeField32>(x: u32) -> [F; 32] {
    core::array::from_fn(|i| F::from_bool((x >> i) & 1 == 1))
}

#[inline]
fn limbs<F: PrimeField32>(x: u32) -> [F; 2] {
    [F::from_u32(x & 0xffff), F::from_u32(x >> 16)]
}

/// Build the trace for the planned compressions.
pub fn trace_from_plan<F: PrimeField32>(
    jobs: &[Job; NUM_SLOTS],
    out: &[[u32; 8]; NUM_SLOTS],
    s: &[u8; 32],
) -> RowMajorMatrix<F> {
    let s_words = sha::words(s);
    let mut values: Vec<F> = F::zero_vec(N * NUM_COLS);
    for k in 0..NUM_SLOTS {
        let job = &jobs[k];
        let prev = (k + NUM_SLOTS - 1) % NUM_SLOTS;
        let next_w0 = jobs[(k + 1) % NUM_SLOTS].block[0];
        let w = sha::schedule80(&job.block);
        let mut v = job.init;
        for t in 0..SLOT_ROWS {
            let r = k * SLOT_ROWS + t;
            let row: &mut SpendCols<F> = values[r * NUM_COLS..(r + 1) * NUM_COLS].borrow_mut();
            let [a, b, c, d, e, f, g, h] = v;
            for j in 0..8 {
                row.st[j] = bits(v[j]);
            }
            let sig1 = sha::big_sigma1(e);
            let chv = sha::ch(e, f, g);
            let tmp1 = h.wrapping_add(sig1).wrapping_add(chv);
            let t1 = tmp1.wrapping_add(K[t]).wrapping_add(w[t]);
            let sig0 = sha::big_sigma0(a);
            let majv = sha::maj(a, b, c);
            let na = t1.wrapping_add(sig0).wrapping_add(majv);
            let ne = d.wrapping_add(t1);
            row.na = bits(na);
            row.ne = bits(ne);
            row.sig1 = limbs(sig1);
            row.ch = limbs(chv);
            row.tmp1 = limbs(tmp1);
            row.t1 = limbs(t1);
            row.sig0 = limbs(sig0);
            row.maj = limbs(majv);

            row.wb = bits(w[t]);
            row.w14b = bits(w[t + 14]);
            for i in 0..16 {
                row.win[i] = limbs(w[t + i]);
            }
            // On the last row the next row belongs to the next compression.
            let w_next = if t + 1 < SLOT_ROWS { w[t + 1] } else { next_w0 };
            let ssig0 = sha::small_sigma0(w_next);
            let ssig1 = sha::small_sigma1(w[t + 14]);
            let stmp = ssig1.wrapping_add(w[t + 9]);
            let nw = stmp.wrapping_add(ssig0).wrapping_add(w[t]);
            debug_assert!(t + 1 == SLOT_ROWS || nw == w[t + 16]);
            row.ssig0 = limbs(ssig0);
            row.ssig1 = limbs(ssig1);
            row.stmp = limbs(stmp);
            row.nw = limbs(nw);

            for j in 0..8 {
                row.hin[j] = limbs(job.init[j]);
                row.carry_s[j] = limbs(s_words[j]);
            }
            for j in 0..2 {
                row.carry_r[j] = limbs(job.carry_r[j]);
            }
            row.dir = F::from_bool(job.dir);
            if t == 0 {
                for j in 0..8 {
                    row.dig[j] = limbs(out[prev][j]);
                }
                for j in 0..2 {
                    row.xfer[j] = limbs(jobs[prev].carry_r[j]);
                }
            }
            v = [na, a, b, c, ne, e, f, g];
        }
        // The rounds reproduce the compression output.
        debug_assert_eq!(
            core::array::from_fn::<u32, 8, _>(|j| job.init[j].wrapping_add(v[j])),
            out[k]
        );
    }
    RowMajorMatrix::new(values, NUM_COLS)
}

/// Build the full trace for a spend.
pub fn generate_trace<F: PrimeField32>(inp: &TraceInputs) -> RowMajorMatrix<F> {
    let (jobs, out) = plan(inp);
    trace_from_plan(&jobs, &out, &inp.s)
}
