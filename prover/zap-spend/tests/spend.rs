//! End-to-end tests: prove and verify real proofs.

mod common;

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::time::Instant;

use zap_spend::{Error, PublicInputs, prove, prove_unchecked, sha, verify};

#[test]
fn reproduces_core_js_vectors() {
    let (w, p) = common::vector_case();
    let cm = sha::commitment(p.d, &w.s, &w.rho, &p.c);
    assert_eq!(
        cm,
        common::unhex32("18da8507d2050d748b747a8c46cfc535a06278e5638f0c0c352387d49ff3b904")
    );
    assert_eq!(sha::nullifier(&w.s), p.nf);
    assert_eq!(sha::root_from_path(&cm, 0, &w.siblings), p.root);
    assert_eq!(
        sha::zero_hashes()[20],
        common::unhex32("7516103550e547ba611618348ddcf1ef64de43a36bfe33c26a314c7c84cc6065")
    );
}

#[test]
fn honest_proof_verifies_and_public_inputs_are_bound() {
    let (w, p) = common::vector_case();
    let t0 = Instant::now();
    let proof = prove(&w, &p).expect("prove");
    let t_prove = t0.elapsed();
    let t1 = Instant::now();
    verify(&p, &proof).expect("honest proof must verify");
    let t_verify = t1.elapsed();
    eprintln!(
        "proof bytes: {}  prove: {:?}  verify: {:?}",
        proof.len(),
        t_prove,
        t_verify
    );

    // Each public input altered.
    let mut bad = p.clone();
    bad.root[0] ^= 1;
    assert!(matches!(verify(&bad, &proof), Err(Error::Rejected(_))), "root");
    let mut bad = p.clone();
    bad.nf[31] ^= 0x80;
    assert!(matches!(verify(&bad, &proof), Err(Error::Rejected(_))), "nf");
    let mut bad = p.clone();
    bad.d = 8;
    assert!(matches!(verify(&bad, &proof), Err(Error::Rejected(_))), "d");
    let mut bad = p.clone();
    bad.d = 4 | (1 << 40);
    assert!(matches!(verify(&bad, &proof), Err(Error::Rejected(_))), "d high word");
    let mut bad = p.clone();
    bad.c[17] ^= 4;
    assert!(matches!(verify(&bad, &proof), Err(Error::Rejected(_))), "c");
    let mut bad = p.clone();
    bad.m[0] ^= 1;
    assert!(matches!(verify(&bad, &proof), Err(Error::Rejected(_))), "m");
    let mut bad = p.clone();
    bad.m[31] ^= 0x40;
    assert!(matches!(verify(&bad, &proof), Err(Error::Rejected(_))), "m last byte");

    // Truncated and extended proofs.
    assert!(verify(&p, &proof[..proof.len() - 1]).is_err());
    let mut longer = proof.clone();
    longer.push(0);
    assert!(verify(&p, &longer).is_err());
    assert!(verify(&p, &[]).is_err());

    // Proofs are randomised: two proofs of the same statement differ.
    let proof2 = prove(&w, &p).unwrap();
    assert_ne!(proof, proof2);
    verify(&p, &proof2).unwrap();
}

#[test]
fn extreme_statements_prove_and_verify() {
    for (w, p) in [common::extreme_case(), common::zero_case()] {
        let proof = prove(&w, &p).unwrap();
        verify(&p, &proof).unwrap();
        let mut bad = p.clone();
        bad.d ^= 1 << 63;
        assert!(verify(&bad, &proof).is_err());
    }
}

#[test]
fn random_statements_prove_and_verify() {
    for seed in [1u64, 2] {
        let (w, p) = common::random_case(seed);
        let proof = prove(&w, &p).unwrap();
        verify(&p, &proof).unwrap();
        // A proof for one statement does not verify another.
        let (_, p_other) = common::random_case(seed + 100);
        assert!(verify(&p_other, &proof).is_err());
    }
}

/// Flip one bit at many positions spread over the whole proof.
#[test]
fn flipped_proof_bytes_fail() {
    let (w, p) = common::random_case(5);
    let proof = prove(&w, &p).unwrap();
    let n = proof.len();
    let mut positions: Vec<usize> = (0..64).collect();
    positions.extend((0..400).map(|i| i * n / 400));
    positions.extend(n - 64..n);
    for (k, &i) in positions.iter().enumerate() {
        let mut bad = proof.clone();
        bad[i] ^= 1 << (k % 8);
        assert!(verify(&p, &bad).is_err(), "flip at byte {i} of {n} verified");
    }
}

/// Every byte position, one bit flip each. Slow; run with `--ignored --release`.
#[test]
#[ignore]
fn flipped_proof_bytes_fail_exhaustive() {
    let (w, p) = common::random_case(6);
    let proof = prove(&w, &p).unwrap();
    let n = proof.len();
    use std::sync::atomic::{AtomicUsize, Ordering};
    let bad_count = AtomicUsize::new(0);
    let threads = std::thread::available_parallelism().map(|x| x.get()).unwrap_or(4);
    std::thread::scope(|sc| {
        for th in 0..threads {
            let proof = &proof;
            let p = &p;
            let bad_count = &bad_count;
            sc.spawn(move || {
                let mut i = th;
                while i < n {
                    let mut bad = proof.clone();
                    bad[i] ^= 1 << (i % 8);
                    if verify(p, &bad).is_ok() {
                        eprintln!("flip at {i} verified");
                        bad_count.fetch_add(1, Ordering::Relaxed);
                    }
                    i += threads;
                }
            });
        }
    });
    assert_eq!(bad_count.load(Ordering::Relaxed), 0);
}

/// The checked `prove` refuses invalid witnesses outright.
#[test]
fn prove_rejects_invalid_witness() {
    let (mut w, p) = common::random_case(8);
    w.siblings[0][0] ^= 1;
    assert!(matches!(prove(&w, &p), Err(Error::InvalidWitness(_))));
    let (w, mut p) = common::random_case(9);
    p.nf = sha::nullifier(&[7u8; 32]);
    assert!(matches!(prove(&w, &p), Err(Error::InvalidWitness(_))));
    let (mut w, p) = common::random_case(10);
    w.index |= 1 << 20;
    assert!(matches!(prove(&w, &p), Err(Error::InvalidWitness(_))));
}

/// A cheating prover that skips the pre-check gets no verifying proof: with debug
/// assertions Plonky3 refuses to prove (panics); without them the proof is rejected.
fn cheating_proof_fails(w: &zap_spend::Witness, p: &PublicInputs) {
    let r = catch_unwind(AssertUnwindSafe(|| prove_unchecked(w, p)));
    match r {
        Err(_) => {} // refused in debug builds
        Ok(Err(_)) => {}
        Ok(Ok(proof)) => assert!(verify(p, &proof).is_err(), "cheating proof verified"),
    }
}

#[test]
fn leaf_not_in_tree_cannot_prove() {
    let (mut w, p) = common::random_case(41);
    w.siblings[19][0] ^= 1;
    cheating_proof_fails(&w, &p);
    let (mut w, p) = common::random_case(42);
    w.index ^= 1;
    cheating_proof_fails(&w, &p);
}

#[test]
fn nullifier_of_other_secret_cannot_prove() {
    let (w, mut p) = common::random_case(43);
    let mut s2 = w.s;
    s2[0] ^= 1;
    p.nf = sha::nullifier(&s2);
    cheating_proof_fails(&w, &p);
}
