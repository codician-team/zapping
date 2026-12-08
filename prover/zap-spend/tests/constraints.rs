//! Constraint-level tests: the honest trace satisfies the AIR, every cell that matters is
//! pinned by some constraint, and the cheating traces we can think of are rejected.

mod common;

use p3_air::{Air, AirLayout, BaseAir, DebugConstraintBuilder, check_all_constraints, get_max_constraint_degree};
use p3_field::{Field, PrimeCharacteristicRing};
use p3_matrix::Matrix;
use p3_matrix::dense::{RowMajorMatrix, RowMajorMatrixView};
use p3_matrix::stack::ViewPair;
use rand::rngs::ChaCha20Rng;
use rand::{Rng, SeedableRng};
use zap_spend::air::{N, SLOT_CM1, SLOT_ROOT_CHECK, SLOT_ROWS, SpendAir, slot_node1};
use zap_spend::cols::{NUM_COLS, index};
use zap_spend::sha;
use zap_spend::trace::{TraceInputs, generate_trace, plan, trace_from_plan};
use zap_spend::{PublicInputs, Val, Witness, public_values};

fn inputs(w: &Witness, p: &PublicInputs) -> TraceInputs {
    TraceInputs {
        s: w.s,
        rho: w.rho,
        c: p.c,
        d: p.d,
        siblings: w.siblings,
        index: w.index,
    }
}

/// Failed constraint indices on one row (pairing it with the next, cyclically).
fn row_failures(air: &SpendAir<Val>, trace: &RowMajorMatrix<Val>, pv: &[Val], row: usize) -> usize {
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
fn touched_rows_fail(air: &SpendAir<Val>, trace: &RowMajorMatrix<Val>, pv: &[Val], row: usize) -> bool {
    let prev = (row + N - 1) % N;
    row_failures(air, trace, pv, prev) > 0 || row_failures(air, trace, pv, row) > 0
}

fn all_ok(air: &SpendAir<Val>, trace: &RowMajorMatrix<Val>, pv: &[Val]) -> bool {
    check_all_constraints(air, trace, pv, Some(1)).is_ok()
}

#[test]
fn degree_is_three() {
    let air = SpendAir::<Val>::new();
    let layout = AirLayout::from_air::<Val>(&air);
    let deg = get_max_constraint_degree::<Val, _>(&air, layout, N);
    assert_eq!(deg, 3);
    assert_eq!(BaseAir::<Val>::max_constraint_degree(&air), Some(3));
}

#[test]
fn honest_traces_satisfy_all_constraints() {
    let air = SpendAir::<Val>::new();
    let mut cases = vec![common::vector_case(), common::extreme_case(), common::zero_case()];
    for seed in 0..4 {
        cases.push(common::random_case(seed));
    }
    for (w, p) in cases {
        let trace = generate_trace::<Val>(&inputs(&w, &p));
        let report = check_all_constraints(&air, &trace, &public_values(&p), Some(10));
        assert!(report.is_ok(), "{:?}", &report.failures[..report.failures.len().min(5)]);
    }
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

/// Every single-cell change to the honest trace breaks a constraint, except in the
/// cells that are free by design. This catches a forgotten bridge, copy or bound.
#[test]
fn every_non_free_cell_is_pinned() {
    let air = SpendAir::<Val>::new();
    let (w, p) = common::random_case(7);
    let pv = public_values(&p);
    let mut trace = generate_trace::<Val>(&inputs(&w, &p));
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
            let fails = touched_rows_fail(&air, &trace, &pv, row);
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

/// Changing any public input of an honest trace breaks a constraint (m excepted: it is
/// bound by the transcript, not the AIR).
#[test]
fn public_inputs_are_constrained() {
    let air = SpendAir::<Val>::new();
    let (w, p) = common::random_case(3);
    let trace = generate_trace::<Val>(&inputs(&w, &p));
    let pv = public_values(&p);
    assert!(all_ok(&air, &trace, &pv));
    for i in 0..zap_spend::air::PV_M {
        let mut bad = pv.clone();
        bad[i] += Val::ONE;
        assert!(!all_ok(&air, &trace, &bad), "public value {i} is not constrained");
    }
    for i in zap_spend::air::PV_M..zap_spend::NUM_PUBLIC {
        let mut other = pv.clone();
        other[i] += Val::ONE;
        assert!(all_ok(&air, &trace, &other), "m must not be part of the relation");
    }
}

/// A leaf that is not in the tree: the honest computation from a wrong path reaches a
/// different root, which the root check rejects.
#[test]
fn leaf_not_in_tree_is_rejected() {
    let air = SpendAir::<Val>::new();
    let (mut w, p) = common::random_case(11);
    w.siblings[13][5] ^= 1;
    let trace = generate_trace::<Val>(&inputs(&w, &p));
    let report = check_all_constraints(&air, &trace, &public_values(&p), None);
    assert!(!report.is_ok());
    // The only failures are at the root check.
    assert!(report.failures.iter().all(|f| f.row == SLOT_ROOT_CHECK * SLOT_ROWS));

    // Wrong index (direction bits) for the right siblings.
    let (mut w, p) = common::random_case(12);
    w.index ^= 1 << 9;
    let trace = generate_trace::<Val>(&inputs(&w, &p));
    assert!(!all_ok(&air, &trace, &public_values(&p)));

    // A commitment to a different note (other rho) under the same path.
    let (mut w, p) = common::random_case(13);
    w.rho[0] ^= 0x80;
    let trace = generate_trace::<Val>(&inputs(&w, &p));
    assert!(!all_ok(&air, &trace, &public_values(&p)));
}

/// A cheating trace that hashes the nullifier from s' but the commitment from s.
#[test]
fn nullifier_from_other_secret_is_rejected() {
    let air = SpendAir::<Val>::new();
    let (w, p) = common::random_case(21);
    let mut s2 = w.s;
    s2[31] ^= 1;
    let (mut jobs, mut out) = plan(&inputs(&w, &p));
    jobs[0].block[2..10].copy_from_slice(&sha::words(&s2));
    out[0] = sha::compress(jobs[0].init, &jobs[0].block);
    let p2 = PublicInputs {
        nf: sha::nullifier(&s2),
        ..p.clone()
    };
    assert_eq!(sha::bytes(&out[0]), p2.nf);
    // carry_s = s (consistent with the commitment): the NF block disagrees with it.
    let trace = trace_from_plan::<Val>(&jobs, &out, &w.s);
    assert!(!all_ok(&air, &trace, &public_values(&p2)));
    // carry_s = s' (consistent with the nullifier): the commitment block disagrees.
    let trace = trace_from_plan::<Val>(&jobs, &out, &s2);
    assert!(!all_ok(&air, &trace, &public_values(&p2)));
    // And the honest trace for s does not match nf(s').
    let trace = generate_trace::<Val>(&inputs(&w, &p));
    assert!(!all_ok(&air, &trace, &public_values(&p2)));
}

/// A cheating prover who skips the commitment and starts the path from an arbitrary
/// leaf: put the leaf into level 0 directly (dig on the first row of slot 3).
#[test]
fn arbitrary_leaf_injection_is_rejected() {
    let air = SpendAir::<Val>::new();
    let (w, p) = common::random_case(31);
    // Build an honest tree path for some other leaf and claim it.
    let fake_leaf = [0xabu8; 32];
    let root = sha::root_from_path(&fake_leaf, w.index, &w.siblings);
    let p2 = PublicInputs { root, ..p.clone() };
    let (mut jobs, out) = plan(&inputs(&w, &p));
    // Rebuild the node slots from the fake leaf.
    let mut out2 = out;
    let mut cur = sha::words(&fake_leaf);
    for level in 0..20 {
        let k1 = slot_node1(level);
        let sib = sha::words(&w.siblings[level]);
        let dir = (w.index >> level) & 1 == 1;
        let (l, r) = if dir { (sib, cur) } else { (cur, sib) };
        jobs[k1].block[2..10].copy_from_slice(&l);
        jobs[k1].block[10..16].copy_from_slice(&r[..6]);
        jobs[k1].carry_r = [r[6], r[7]];
        out2[k1] = sha::compress(jobs[k1].init, &jobs[k1].block);
        jobs[k1 + 1].init = out2[k1];
        jobs[k1 + 1].block[0] = r[6];
        jobs[k1 + 1].block[1] = r[7];
        out2[k1 + 1] = sha::compress(jobs[k1 + 1].init, &jobs[k1 + 1].block);
        cur = out2[k1 + 1];
    }
    assert_eq!(sha::bytes(&cur), root);
    // Phantom levels follow on from the fake root.
    for level in 20..31 {
        let k1 = slot_node1(level);
        let l = out2[k1 - 1];
        jobs[k1].block[2..10].copy_from_slice(&l);
        out2[k1] = sha::compress(jobs[k1].init, &jobs[k1].block);
        if k1 + 1 < 64 {
            jobs[k1 + 1].init = out2[k1];
            out2[k1 + 1] = sha::compress(jobs[k1 + 1].init, &jobs[k1 + 1].block);
        }
    }
    let trace = trace_from_plan::<Val>(&jobs, &out2, &w.s);
    let report = check_all_constraints(&air, &trace, &public_values(&p2), None);
    assert!(!report.is_ok());
    // It fails exactly where the commitment output should enter level 0.
    assert!(report.failures.iter().all(|f| f.row == slot_node1(0) * SLOT_ROWS));
}

/// The periodic selectors are what the slot plan says they are.
#[test]
fn selectors_match_the_slot_plan() {
    let air = SpendAir::<Val>::new();
    use zap_spend::air::*;
    let mut node1 = 0;
    let mut node2 = 0;
    for row in 0..N {
        let p = air.periodic_values(row);
        let t = row % SLOT_ROWS;
        let slot = row / SLOT_ROWS;
        let first = p[PER_ODD] + p[PER_EVEN];
        assert_eq!(first, Val::from_bool(t == 0));
        assert_eq!(p[PER_LAST], Val::from_bool(t == 63));
        assert_eq!(
            p[PER_K_LO] + p[PER_K_HI] * Val::from_u32(1 << 16),
            Val::from_u32(sha::K[t])
        );
        let n1 = p[PER_ODD] - p[PER_CM1];
        let n2 = p[PER_EVEN] - p[PER_NF] - p[PER_CM2];
        assert!(n1 == Val::ZERO || n1 == Val::ONE);
        assert!(n2 == Val::ZERO || n2 == Val::ONE);
        if n1 == Val::ONE {
            assert_eq!(t, 0);
            assert!(slot >= 3 && slot % 2 == 1);
            node1 += 1;
        }
        if n2 == Val::ONE {
            assert_eq!(t, 0);
            assert!(slot >= 4 && slot % 2 == 0);
            node2 += 1;
        }
        assert_eq!(p[PER_NF], Val::from_bool(row == 0));
        assert_eq!(p[PER_CM1], Val::from_bool(row == 64));
        assert_eq!(p[PER_CM2], Val::from_bool(row == 128));
        assert_eq!(p[PER_ROOT], Val::from_bool(row == 43 * 64));
    }
    assert_eq!(node1, 31);
    assert_eq!(node2, 30);
    // Real levels 0..19 are slots 3..42; the root arrives at slot 43.
    assert_eq!(slot_node1(0), 3);
    assert_eq!(slot_node2(19), 42);
    assert_eq!(SLOT_ROOT_CHECK, 43);
    let _ = Val::ONE.inverse();
}
