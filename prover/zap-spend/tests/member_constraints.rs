//! Constraint-level tests of the member statement. What it shares with a spend is tested
//! in `constraints.rs`; `mutants.rs` runs every deviation on both.

mod common;

use p3_air::{AirLayout, BaseAir, check_all_constraints, get_max_constraint_degree, get_symbolic_constraints};
use p3_field::PrimeCharacteristicRing;
use p3_matrix::dense::RowMajorMatrix;
use zap_spend::air::{MemberAir, N, SLOT_CM1, SLOT_CM2, SLOT_ROOT_CHECK, SLOT_ROWS, SpendAir, slot_node1};
use zap_spend::cols::NUM_COLS;
use zap_spend::member::{PublicInputs, generate_trace, public_values};
use zap_spend::statement::{MEMBER_NUM_PUBLIC, MEMBER_PV_M};
use zap_spend::trace::{TraceInputs, code_block, nullifier_block, plan_with, trace_from_plan};
use zap_spend::{Val, Witness, sha};

/// Rows on which the trace breaks a constraint.
fn failing_rows(trace: &RowMajorMatrix<Val>, p: &PublicInputs) -> Vec<usize> {
    let report = check_all_constraints(&MemberAir::<Val>::new(), trace, &public_values(p), None);
    let mut rows: Vec<usize> = report.failures.iter().map(|f| f.row).collect();
    rows.sort();
    rows.dedup();
    rows
}

/// The trace of a commitment with any `d` and `c`, and any block in slot 0.
fn trace_of(w: &Witness, d: u64, c: [u8; 32], slot0: [u32; 16]) -> RowMajorMatrix<Val> {
    let (jobs, out) = plan_with(
        slot0,
        &TraceInputs {
            s: w.s,
            rho: w.rho,
            c,
            d,
            siblings: w.siblings,
            index: w.index,
        },
    );
    trace_from_plan(&jobs, &out, &w.s)
}

fn list_condition() -> [u8; 32] {
    sha::bytes(&sha::MEMBER_CONDITION)
}

#[test]
fn same_shape_as_a_spend() {
    let (member, spend) = (MemberAir::<Val>::new(), SpendAir::<Val>::new());
    let layout = AirLayout::from_air::<Val>(&member);
    assert_eq!(get_max_constraint_degree::<Val, _>(&member, layout, N), 3);
    assert_eq!(BaseAir::<Val>::num_public_values(&member), MEMBER_NUM_PUBLIC);
    assert_eq!(BaseAir::<Val>::width(&member), NUM_COLS);
    let count = get_symbolic_constraints::<Val, _>(&member, layout).len();
    let of_spend = get_symbolic_constraints::<Val, _>(&spend, AirLayout::from_air::<Val>(&spend)).len();
    assert_eq!((count, of_spend), (745, 745));
}

#[test]
fn honest_traces_satisfy_all_constraints() {
    let mut cases = common::extreme_members();
    cases.extend((0..4).map(common::random_member));
    for (w, p) in cases {
        assert_eq!(failing_rows(&generate_trace(&w, &p.t), &p), [0usize; 0]);
    }
}

#[test]
fn every_non_free_cell_is_pinned() {
    let (w, p) = common::random_member(7);
    let mut trace = generate_trace(&w, &p.t);
    common::assert_every_non_free_cell_is_pinned(&MemberAir::new(), &mut trace, &public_values(&p));
}

/// Changing any public limb of root, code or t breaks a constraint; m is bound by the
/// transcript only.
#[test]
fn public_inputs_are_constrained() {
    let air = MemberAir::<Val>::new();
    let (w, p) = common::random_member(3);
    let trace = generate_trace(&w, &p.t);
    let pv = public_values(&p);
    for i in 0..MEMBER_NUM_PUBLIC {
        let mut other = pv.clone();
        other[i] += Val::ONE;
        let ok = check_all_constraints(&air, &trace, &other, Some(1)).is_ok();
        assert_eq!(ok, i >= MEMBER_PV_M, "public value {i}");
    }
}

/// An entry that is not on the list reaches another root, and only the root check stops it.
#[test]
fn entry_not_on_the_list_is_rejected() {
    let (w, p) = common::random_member(11);
    let mut stranger = w.clone();
    stranger.rho[31] ^= 1;
    let mut moved = w.clone();
    moved.index ^= 1 << 19;
    let mut elsewhere = w.clone();
    elsewhere.siblings[0][0] ^= 1;
    for bad in [stranger, moved, elsewhere] {
        assert_eq!(
            failing_rows(&generate_trace(&bad, &p.t), &p),
            [SLOT_ROOT_CHECK * SLOT_ROWS]
        );
    }
}

/// A code made from another secret: whichever of the two the trace carries as `s`, the
/// other hash disagrees with it.
#[test]
fn code_of_another_secret_is_rejected() {
    let (w, p) = common::random_member(21);
    let mut s2 = w.s;
    s2[31] ^= 1;
    let claim = PublicInputs {
        code: sha::code(&s2, &p.t),
        ..p.clone()
    };
    let inp = TraceInputs {
        s: w.s,
        rho: w.rho,
        c: list_condition(),
        d: 0,
        siblings: w.siblings,
        index: w.index,
    };
    let (jobs, out) = plan_with(code_block(&s2, &p.t), &inp);
    assert_eq!(failing_rows(&trace_from_plan(&jobs, &out, &w.s), &claim), [0]);
    assert_eq!(
        failing_rows(&trace_from_plan(&jobs, &out, &s2), &claim),
        [SLOT_CM1 * SLOT_ROWS]
    );
    // The honest trace does not produce the claimed code.
    assert_eq!(failing_rows(&generate_trace(&w, &p.t), &claim), [SLOT_CM1 * SLOT_ROWS]);
}

/// A code made for another scope fails, whether the claim names this scope or the other.
#[test]
fn code_for_another_scope_is_rejected() {
    let (w, p) = common::random_member(22);
    let other = common::as_member(&w, "another scope", "message");
    let trace = generate_trace(&w, &other.t);
    let claim = PublicInputs {
        code: other.code,
        ..p.clone()
    };
    assert_eq!(failing_rows(&trace, &claim), [0]);
    let claim = PublicInputs {
        t: other.t,
        ..p.clone()
    };
    assert_eq!(failing_rows(&trace, &claim), [SLOT_CM1 * SLOT_ROWS]);
}

/// Wrong padding in slot 0, and the block a spend would put there: SHA-256 is computed
/// correctly, over the wrong 64 bytes.
#[test]
fn wrong_padding_or_block_is_rejected() {
    let (w, p) = common::random_member(23);
    let good = code_block(&w.s, &p.t);
    let mut blocks = vec![nullifier_block(&w.s)];
    for (i, value) in [
        (13, 0),
        (13, 0x8000_0001),
        (13, 0x0080_0000),
        (14, 1),
        (15, 0),
        (15, 408),
        (15, 424),
    ] {
        let mut b = good;
        b[i] = value;
        blocks.push(b);
    }
    for block in blocks {
        let claim = PublicInputs {
            code: sha::bytes(&sha::compress(sha::IV, &block)),
            ..p.clone()
        };
        assert_eq!(failing_rows(&trace_of(&w, 0, list_condition(), block), &claim), [0]);
    }
}

/// A note of the mint is not an entry: its denomination or its condition is another.
#[test]
fn a_note_is_not_an_entry() {
    let (w, p) = common::random_member(24);
    for (d, c, row) in [
        (1, list_condition(), SLOT_CM1),
        (1 << 32, list_condition(), SLOT_CM1),
        (65_536, list_condition(), SLOT_CM1),
        (0, [0; 32], SLOT_CM2),
        (0, sha::scope_hash(b"a poll"), SLOT_CM2),
    ] {
        let claim = PublicInputs {
            root: sha::root_from_path(&sha::commitment(d, &w.s, &w.rho, &c), w.index, &w.siblings),
            ..p.clone()
        };
        let trace = trace_of(&w, d, c, code_block(&w.s, &p.t));
        assert_eq!(failing_rows(&trace, &claim), [row * SLOT_ROWS]);
    }
}

/// Skipping the commitment and starting the path from somebody else's leaf fails where the
/// commitment's output should enter level 0.
#[test]
fn someone_elses_leaf_is_rejected() {
    let (w, p) = common::random_member(31);
    let (victim, _) = common::random_member(32);
    let leaf = sha::entry(&victim.s, &victim.rho);
    let claim = PublicInputs {
        root: sha::root_from_path(&leaf, w.index, &w.siblings),
        ..p.clone()
    };
    let inp = TraceInputs {
        s: w.s,
        rho: w.rho,
        c: list_condition(),
        d: 0,
        siblings: w.siblings,
        index: w.index,
    };
    let (mut jobs, mut out) = plan_with(code_block(&w.s, &p.t), &inp);
    let mut cur = sha::words(&leaf);
    for level in 0..31 {
        let k = slot_node1(level);
        let real = level < 20;
        let sib = if real { sha::words(&w.siblings[level]) } else { [0; 8] };
        let (l, r) = if real && (w.index >> level) & 1 == 1 {
            (sib, cur)
        } else {
            (cur, sib)
        };
        jobs[k].block[2..10].copy_from_slice(&l);
        jobs[k].block[10..16].copy_from_slice(&r[..6]);
        jobs[k].carry_r = [r[6], r[7]];
        out[k] = sha::compress(jobs[k].init, &jobs[k].block);
        if k + 1 < jobs.len() {
            jobs[k + 1].init = out[k];
            jobs[k + 1].block[..2].copy_from_slice(&r[6..]);
            out[k + 1] = sha::compress(out[k], &jobs[k + 1].block);
            cur = out[k + 1];
        }
    }
    assert_eq!(
        failing_rows(&trace_from_plan(&jobs, &out, &w.s), &claim),
        [slot_node1(0) * SLOT_ROWS]
    );
}
