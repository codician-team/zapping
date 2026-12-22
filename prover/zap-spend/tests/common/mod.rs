#![allow(dead_code)]

use p3_air::{Air, BaseAir, DebugConstraintBuilder};
use p3_field::PrimeCharacteristicRing;
use p3_matrix::Matrix;
use p3_matrix::dense::{RowMajorMatrix, RowMajorMatrixView};
use p3_matrix::stack::ViewPair;
use rand::rngs::ChaCha20Rng;
use rand::{Rng, SeedableRng};
use zap_spend::air::{N, SLOT_CM1, SLOT_ROWS, ZapAir};
use zap_spend::cols::{NUM_COLS, index};
use zap_spend::statement::Statement;
use zap_spend::{DEPTH, PublicInputs, Val, Witness, member, sha};

pub fn unhex32(s: &str) -> [u8; 32] {
    assert_eq!(s.len(), 64);
    let mut out = [0u8; 32];
    for i in 0..32 {
        out[i] = u8::from_str_radix(&s[2 * i..2 * i + 2], 16).unwrap();
    }
    out
}

/// The core.js test vector: s = 0x11.., rho = 0x22.., c = 0, d = 4, sole leaf at index 0.
pub fn vector_case() -> (Witness, PublicInputs) {
    let z = sha::zero_hashes();
    let w = Witness {
        s: [0x11; 32],
        rho: [0x22; 32],
        siblings: core::array::from_fn(|i| z[i]),
        index: 0,
    };
    let p = PublicInputs {
        root: unhex32("62f7fd4e06a1a02da90e2356f5cab54d247fb4587f84e2402fd2003ea5d5ca7f"),
        nf: unhex32("18c26c0845b88f89916d15062aeb766514a3dff19ee7139fb4a23c865850c046"),
        d: 4,
        c: [0u8; 32],
        m: [0x5a; 32],
    };
    (w, p)
}

/// A random note at a random position under random siblings.
pub fn random_case(seed: u64) -> (Witness, PublicInputs) {
    let mut rng = ChaCha20Rng::seed_from_u64(seed);
    let mut b32 = || {
        let mut x = [0u8; 32];
        rng.fill_bytes(&mut x);
        x
    };
    let s = b32();
    let rho = b32();
    let c = b32();
    let m = b32();
    let siblings: [[u8; 32]; DEPTH] = core::array::from_fn(|_| b32());
    let mut rng2 = ChaCha20Rng::seed_from_u64(seed ^ 0x9e37_79b9);
    let index = rng2.next_u32() & ((1 << DEPTH) - 1);
    let d = 1u64 << (rng2.next_u32() % 7);
    let cm = sha::commitment(d, &s, &rho, &c);
    let root = sha::root_from_path(&cm, index, &siblings);
    let w = Witness {
        s,
        rho,
        siblings,
        index,
    };
    let p = PublicInputs {
        root,
        nf: sha::nullifier(&s),
        d,
        c,
        m,
    };
    (w, p)
}

/// Extreme values: d = 2^64 - 1, last leaf position, all-ones bytes everywhere.
pub fn extreme_case() -> (Witness, PublicInputs) {
    let s = [0xff; 32];
    let rho = [0xff; 32];
    let c = [0xff; 32];
    let siblings = [[0xff; 32]; DEPTH];
    let index = (1u32 << DEPTH) - 1;
    let d = u64::MAX;
    let cm = sha::commitment(d, &s, &rho, &c);
    let root = sha::root_from_path(&cm, index, &siblings);
    (
        Witness {
            s,
            rho,
            siblings,
            index,
        },
        PublicInputs {
            root,
            nf: sha::nullifier(&s),
            d,
            c,
            m: [0xff; 32],
        },
    )
}

/// All-zero values at position 0 (d = 0 is not a denomination, but the relation allows it).
pub fn zero_case() -> (Witness, PublicInputs) {
    let z = [0u8; 32];
    let siblings = [[0u8; 32]; DEPTH];
    let cm = sha::commitment(0, &z, &z, &z);
    let root = sha::root_from_path(&cm, 0, &siblings);
    (
        Witness {
            s: z,
            rho: z,
            siblings,
            index: 0,
        },
        PublicInputs {
            root,
            nf: sha::nullifier(&z),
            d: 0,
            c: z,
            m: z,
        },
    )
}

/// The same witness as a list entry: its public inputs for a scope and a message.
pub fn as_member(w: &Witness, scope: &str, message: &str) -> member::PublicInputs {
    let h = sha::scope_hash(scope.as_bytes());
    let t: [u8; 20] = h[..20].try_into().unwrap();
    member::PublicInputs {
        root: sha::root_from_path(&sha::entry(&w.s, &w.rho), w.index, &w.siblings),
        code: sha::code(&w.s, &t),
        t,
        m: sha::message_hash(&h, message.as_bytes()),
    }
}

/// A random entry at a random position under random siblings.
pub fn random_member(seed: u64) -> (Witness, member::PublicInputs) {
    let (w, _) = random_case(seed);
    let p = as_member(&w, &format!("scope {seed}"), &format!("message {seed}"));
    (w, p)
}

/// First and last position, all-zero and all-one bytes, in secrets, siblings, t and m.
pub fn extreme_members() -> Vec<(Witness, member::PublicInputs)> {
    [(0u8, 0u32), (0xff, (1 << DEPTH) - 1), (0, (1 << DEPTH) - 1), (0xff, 0)]
        .map(|(b, index)| {
            let w = Witness {
                s: [b; 32],
                rho: [b; 32],
                siblings: [[b; 32]; DEPTH],
                index,
            };
            let mut p = as_member(&w, "", "");
            p.t = [b; 20];
            p.code = sha::code(&w.s, &p.t);
            p.m = [b; 32];
            (w, p)
        })
        .to_vec()
}

// ------------------------------------------------------------------ single rows and cells

/// Failed constraint indices on one row (pairing it with the next, cyclically).
fn row_failures<S: Statement>(air: &ZapAir<Val, S>, trace: &RowMajorMatrix<Val>, pv: &[Val], row: usize) -> usize {
    let next = (row + 1) % trace.height();
    let w = trace.width();
    let local = &trace.values[row * w..(row + 1) * w];
    let nxt = &trace.values[next * w..(next + 1) * w];
    let periodic = air.periodic_values(row);
    let mut b = DebugConstraintBuilder::new(
        row,
        ViewPair::new(RowMajorMatrixView::new_row(local), RowMajorMatrixView::new_row(nxt)),
        ViewPair::new(RowMajorMatrixView::new(&[], 0), RowMajorMatrixView::new(&[], 0)),
        pv,
        Val::from_bool(row == 0),
        Val::from_bool(row == trace.height() - 1),
        Val::from_bool(row != trace.height() - 1),
        &periodic,
    );
    air.eval(&mut b);
    b.failures().len()
}

/// Does any constraint touching `row` fail? (Rows `row-1` and `row` read it.)
fn touched_rows_fail<S: Statement>(air: &ZapAir<Val, S>, trace: &RowMajorMatrix<Val>, pv: &[Val], row: usize) -> bool {
    let prev = (row + N - 1) % N;
    row_failures(air, trace, pv, prev) > 0 || row_failures(air, trace, pv, row) > 0
}

/// Cells that no constraint reads, by design (see SOUNDNESS.md, "Free cells").
fn is_free(row: usize, col: usize) -> bool {
    let t = row % SLOT_ROWS;
    let slot = row / SLOT_ROWS;
    let in_range = |base: usize, len: usize| col >= base && col < base + len;
    // `dig` and `xfer` are only read on the first row of a slot.
    if t != 0 && (in_range(index::dig(), 16) || in_range(index::xfer(), 4)) {
        return true;
    }
    // `dir` is only read on the first row of NODE1 slots (odd slots other than slot 1);
    // elsewhere it is only required to be a bit.
    if col == index::dir() && !(t == 0 && slot % 2 == 1 && slot != SLOT_CM1) {
        return true;
    }
    false
}

/// Change the cells of about a hundred rows of an honest trace one at a time; each change
/// must break a constraint unless the cell is free by design.
pub fn assert_every_non_free_cell_is_pinned<S: Statement>(
    air: &ZapAir<Val, S>,
    trace: &mut RowMajorMatrix<Val>,
    pv: &[Val],
) {
    let mut rng = ChaCha20Rng::seed_from_u64(99);
    // Rows: every row of a few interesting slots' boundaries plus random rows.
    let mut rows: Vec<usize> = Vec::new();
    for slot in [0usize, 1, 2, 3, 4, 41, 42, 43, 63] {
        for t in [0usize, 1, 15, 16, 47, 48, 62, 63] {
            rows.push(slot * SLOT_ROWS + t);
        }
    }
    for _ in 0..24 {
        rows.push((rng.next_u32() as usize) % N);
    }
    let mut checked = 0usize;
    for &row in &rows {
        for col in 0..NUM_COLS {
            let i = row * NUM_COLS + col;
            let orig = trace.values[i];
            // Bits flip; limbs move by one (and wrap to stay a field element).
            let changed = if orig == Val::ZERO || orig == Val::ONE {
                Val::ONE - orig
            } else {
                orig + Val::ONE
            };
            trace.values[i] = changed;
            let fails = touched_rows_fail(air, trace, pv, row);
            trace.values[i] = orig;
            if is_free(row, col) {
                // Not required, but document it: free cells never matter.
                continue;
            }
            assert!(
                fails,
                "cell row {row} col {col} can change without breaking a constraint"
            );
            checked += 1;
        }
    }
    assert!(checked > 30_000);
}
