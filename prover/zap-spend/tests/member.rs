//! End-to-end tests of membership proofs: real proofs, and proofs of the wrong statement.

mod common;

use std::panic::{AssertUnwindSafe, catch_unwind};

use p3_field::{BasedVectorSpace, PrimeCharacteristicRing, PrimeField32};
use p3_uni_stark::Proof;
use zap_spend::air::{MemberAir, SpendAir};
use zap_spend::config::make_config_with;
use zap_spend::member::{self, PublicInputs, generate_trace, prove, prove_unchecked, public_values, verify};
use zap_spend::statement::{Member, Spend, Statement};
use zap_spend::{Error, MemberConfig, SpendConfig, Val, Witness, sha};

fn rejected(p: &PublicInputs, proof: &[u8]) -> bool {
    matches!(verify(p, proof), Err(Error::Rejected(_)))
}

#[test]
fn honest_proof_verifies_and_public_inputs_are_bound() {
    let (w, p) = common::random_member(1);
    let proof = prove(&w, &p).unwrap();
    verify(&p, &proof).unwrap();

    // One bit of each public input, at both ends.
    for bit in [0usize, 255] {
        let flip = |b: &mut [u8]| b[(bit / 8) % b.len()] ^= 1 << (bit % 8);
        let (mut root, mut code, mut t, mut m) = (p.clone(), p.clone(), p.clone(), p.clone());
        flip(&mut root.root);
        flip(&mut code.code);
        t.t[if bit == 0 { 0 } else { 19 }] ^= 1;
        flip(&mut m.m);
        for (what, bad) in [("root", root), ("code", code), ("t", t), ("m", m)] {
            assert!(rejected(&bad, &proof), "{what} bit {bit}");
        }
    }

    // Truncated, extended, empty.
    assert!(verify(&p, &proof[..proof.len() - 1]).is_err());
    assert!(verify(&p, &[&proof[..], &[0]].concat()).is_err());
    assert!(verify(&p, &[]).is_err());

    // Two proofs of the same statement differ.
    let again = prove(&w, &p).unwrap();
    assert_ne!(proof, again);
    verify(&p, &again).unwrap();
}

/// First and last position of the list, all-zero and all-one bytes.
#[test]
fn extreme_statements_prove_and_verify() {
    for (w, p) in common::extreme_members() {
        verify(&p, &prove(&w, &p).unwrap()).unwrap();
    }
}

/// One identity, two scopes: both proofs verify, each only with its own scope.
#[test]
fn one_identity_works_in_many_scopes() {
    let (w, _) = common::random_member(2);
    let (a, b) = (
        common::as_member(&w, "lunch", "pizza"),
        common::as_member(&w, "dinner", "pizza"),
    );
    assert_eq!(a.root, b.root);
    assert_ne!(a.code, b.code);
    let (pa, pb) = (prove(&w, &a).unwrap(), prove(&w, &b).unwrap());
    verify(&a, &pa).unwrap();
    verify(&b, &pb).unwrap();
    assert!(rejected(&a, &pb) && rejected(&b, &pa));
    // The code of one scope does not pass in the other, whatever else is claimed.
    let mixed = PublicInputs {
        code: a.code,
        ..b.clone()
    };
    assert!(rejected(&mixed, &pa) && rejected(&mixed, &pb));
}

/// A proof of one statement is not a proof of the other: not as it is, and not with its
/// version byte changed. (Challenges of another degree no longer even decode; the next
/// test gives both statements the same field and lets the domain separator decide.)
#[test]
fn statements_do_not_pass_for_each_other() {
    // One secret, one position, one m. The list entry and the note differ, as they must.
    let (w, note) = common::random_case(3);
    let list = PublicInputs {
        m: note.m,
        ..common::as_member(&w, "scope", "")
    };
    let spend = zap_spend::prove(&w, &note).unwrap();
    let member = prove(&w, &list).unwrap();
    zap_spend::verify(&note, &spend).unwrap();
    verify(&list, &member).unwrap();

    assert!(matches!(verify(&list, &spend), Err(Error::Malformed(_))));
    assert!(matches!(zap_spend::verify(&note, &member), Err(Error::Malformed(_))));

    // A spend proof about the entry itself: d = 0 and the list's condition. The relation
    // allows it (the mint does not), and it proves the same root from the same secret.
    let entry_as_note = zap_spend::PublicInputs {
        root: list.root,
        nf: sha::nullifier(&w.s),
        d: 0,
        c: sha::bytes(&sha::MEMBER_CONDITION),
        m: note.m,
    };
    let spend_of_entry = zap_spend::prove(&w, &entry_as_note).unwrap();
    zap_spend::verify(&entry_as_note, &spend_of_entry).unwrap();

    let with_version = |proof: &[u8], v: u8| [&[v], &proof[1..]].concat();
    let with_nf = PublicInputs {
        code: entry_as_note.nf,
        ..list.clone()
    };
    for proof in [&spend, &spend_of_entry] {
        let dressed = with_version(proof, member::PROOF_VERSION);
        assert!(verify(&list, &dressed).is_err() && verify(&with_nf, &dressed).is_err());
    }
    let dressed = with_version(&member, zap_spend::PROOF_VERSION);
    let with_code = zap_spend::PublicInputs {
        nf: list.code,
        ..entry_as_note.clone()
    };
    for claim in [&note, &entry_as_note, &with_code] {
        assert!(zap_spend::verify(claim, &dressed).is_err());
    }
}

/// A proof of the member statement under this domain separator and with this many queries,
/// everything else as published.
fn prove_with(domain: &[u8], queries: usize, w: &Witness, p: &PublicInputs) -> Proof<MemberConfig> {
    let config = make_config_with(domain, queries, Member::NUM_RANDOM_CODEWORDS, [3; 32], [4; 32]);
    p3_uni_stark::prove(
        &config,
        &MemberAir::<Val>::new(),
        generate_trace(w, &p.t),
        &public_values(p),
    )
    .unwrap()
}

fn verifies_with(domain: &[u8], queries: usize, p: &PublicInputs, proof: &Proof<MemberConfig>) -> bool {
    let config = make_config_with(domain, queries, Member::NUM_RANDOM_CODEWORDS, [0; 32], [1; 32]);
    p3_uni_stark::verify(&config, &MemberAir::<Val>::new(), proof, &public_values(p)).is_ok()
}

fn encode(proof: &Proof<MemberConfig>) -> Vec<u8> {
    [vec![member::PROOF_VERSION], postcard::to_allocvec(proof).unwrap()].concat()
}

/// The domain separator is enough on its own: the same constraints, public values, field
/// and parameters under the spend's separator do not verify, nor the other way round.
#[test]
fn the_domain_separator_alone_keeps_them_apart() {
    let (w, p) = common::random_member(4);
    let (member, spend, n) = (Member::TRANSCRIPT_DOMAIN, Spend::TRANSCRIPT_DOMAIN, Member::NUM_QUERIES);
    let (as_member, as_spend) = (prove_with(member, n, &w, &p), prove_with(spend, n, &w, &p));
    assert!(verifies_with(member, n, &p, &as_member) && verifies_with(spend, n, &p, &as_spend));
    assert!(!verifies_with(spend, n, &p, &as_member) && !verifies_with(member, n, &p, &as_spend));
    assert!(verify(&p, &encode(&as_member)).is_ok() && rejected(&p, &encode(&as_spend)));

    // And with the constraints of a spend.
    let (w, note) = common::random_case(5);
    let inp = zap_spend::trace::TraceInputs {
        s: w.s,
        rho: w.rho,
        c: note.c,
        d: note.d,
        siblings: w.siblings,
        index: w.index,
    };
    let config = |domain: &[u8]| -> SpendConfig {
        make_config_with(
            domain,
            Spend::NUM_QUERIES,
            Spend::NUM_RANDOM_CODEWORDS,
            [3; 32],
            [4; 32],
        )
    };
    let pv = zap_spend::public_values(&note);
    let trace = zap_spend::trace::generate_trace::<Val>(&inp);
    let air = SpendAir::<Val>::new();
    let proof = p3_uni_stark::prove(&config(member), &air, trace, &pv).unwrap();
    assert!(p3_uni_stark::verify(&config(member), &air, &proof, &pv).is_ok());
    assert!(p3_uni_stark::verify(&config(spend), &air, &proof, &pv).is_err());
}

/// The verifier asks for its own number of queries, whatever a prover would like.
#[test]
fn a_proof_with_other_parameters_fails() {
    let (w, p) = common::random_member(9);
    let domain = Member::TRANSCRIPT_DOMAIN;
    for queries in [1, 30, 63, 65] {
        let proof = prove_with(domain, queries, &w, &p);
        assert!(verifies_with(domain, queries, &p, &proof));
        assert!(verify(&p, &encode(&proof)).is_err(), "{queries} queries");
    }
}

#[test]
fn published_parameters() {
    assert_eq!(
        Member::TRANSCRIPT_DOMAIN,
        b"zapping/member-proof/v2/plonky3-0.8.0/babybear5/sha256"
    );
    assert_eq!(
        Spend::TRANSCRIPT_DOMAIN,
        b"zapping/spend-proof/v1/plonky3-0.8.0/babybear4/sha256"
    );
    assert_eq!((zap_spend::PROOF_VERSION, member::PROOF_VERSION), (1, 130));
    let degrees = (
        <<Spend as Statement>::Challenge as BasedVectorSpace<Val>>::DIMENSION,
        <<Member as Statement>::Challenge as BasedVectorSpace<Val>>::DIMENSION,
    );
    assert_eq!(degrees, (4, 5));
    assert_eq!((Spend::NUM_QUERIES, Member::NUM_QUERIES), (30, 64));
    assert_eq!((Spend::NUM_RANDOM_CODEWORDS, Member::NUM_RANDOM_CODEWORDS), (4, 5));
    // X^5 - 2 is irreducible: 5 divides p - 1, and 2 is not a fifth power.
    let p = u64::from(Val::ORDER_U32);
    assert_eq!((p - 1) % 5, 0);
    assert_ne!(Val::TWO.exp_u64((p - 1) / 5), Val::ONE);
    // Plonky3's hiding budget, at the two points the trace is opened at.
    assert!(zap_spend::N >= 2 * (Member::NUM_QUERIES + 5 * 2));
}

/// A proof has one encoding. The decoder would also read a length written with a needless
/// extra byte (01 as 81 00), which would give everybody a second form of any proof.
#[test]
fn a_proof_has_one_encoding() {
    let (w, p) = common::random_member(10);
    let proof = prove(&w, &p).unwrap();
    let n = proof.len();
    let mut read_the_same = 0;
    for i in (1..400).chain((400..n - 400).step_by(997)).chain(n - 400..n) {
        if proof[i] >= 0x80 {
            continue;
        }
        let longer = [&proof[..i], &[proof[i] | 0x80, 0], &proof[i + 1..]].concat();
        assert!(verify(&p, &longer).is_err(), "a second form, at byte {i}");
        // Would it have passed? Count the forms that decode to a proof that verifies.
        if let Ok((other, [])) = postcard::take_from_bytes::<Proof<MemberConfig>>(&longer[1..]) {
            read_the_same += verifies_with(Member::TRANSCRIPT_DOMAIN, Member::NUM_QUERIES, &p, &other) as usize;
        }
    }
    assert!(read_the_same >= 5, "only {read_the_same} second forms tried");
}

/// Flip one bit at many positions spread over the whole proof.
#[test]
fn flipped_proof_bytes_fail() {
    let (w, p) = common::random_member(6);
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
    let (w, p) = common::random_member(7);
    let proof = prove(&w, &p).unwrap();
    let threads = std::thread::available_parallelism().map(|x| x.get()).unwrap_or(4);
    std::thread::scope(|sc| {
        for th in 0..threads {
            let (proof, p) = (&proof, &p);
            sc.spawn(move || {
                for i in (th..proof.len()).step_by(threads) {
                    let mut bad = proof.clone();
                    bad[i] ^= 1 << (i % 8);
                    assert!(verify(p, &bad).is_err(), "flip at {i} verified");
                }
            });
        }
    });
}

/// The checked `prove` refuses invalid witnesses outright.
#[test]
fn prove_rejects_invalid_witness() {
    let (w, p) = common::random_member(8);
    let refused = |w: &Witness, p: &PublicInputs| matches!(prove(w, p), Err(Error::InvalidWitness(_)));
    let mut bad = w.clone();
    bad.siblings[0][0] ^= 1;
    assert!(refused(&bad, &p));
    let mut bad = w.clone();
    bad.rho[0] ^= 1;
    assert!(refused(&bad, &p));
    let mut bad = w.clone();
    bad.index |= 1 << 20;
    assert!(refused(&bad, &p));
    let mut bad = p.clone();
    bad.t[19] ^= 1;
    assert!(refused(&w, &bad));
    let mut bad = p.clone();
    bad.code = sha::nullifier(&w.s);
    assert!(refused(&w, &bad));
}

/// A cheating prover that skips the pre-check gets no verifying proof: with debug
/// assertions Plonky3 refuses to prove (panics); without them the proof is rejected.
#[test]
fn cheating_provers_get_nothing() {
    let (w, p) = common::random_member(41);
    let (victim, _) = common::random_member(42);
    let mut stranger = w.clone();
    stranger.s[0] ^= 1;
    let of_stranger = PublicInputs {
        code: sha::code(&stranger.s, &p.t),
        ..p.clone()
    };
    let of_victim = PublicInputs {
        code: sha::code(&victim.s, &p.t),
        ..p.clone()
    };
    let of_other_scope = PublicInputs {
        code: common::as_member(&w, "another", "").code,
        ..p.clone()
    };
    for (what, w, p) in [
        ("an entry that is not on the list", &stranger, &of_stranger),
        ("someone else's code", &w, &of_victim),
        ("a code for another scope", &w, &of_other_scope),
    ] {
        match catch_unwind(AssertUnwindSafe(|| prove_unchecked(w, p))) {
            Err(_) | Ok(Err(_)) => {}
            Ok(Ok(proof)) => assert!(rejected(p, &proof), "{what} verified"),
        }
    }
}
