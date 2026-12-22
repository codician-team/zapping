//! A proof has one form: every commitment is a single root, and every length is written in
//! as few bytes as it needs. Plonky3 0.8.0 and postcard accept more than that. Each test
//! here first shows that they do, which is what this crate did too until 22 December 2026,
//! and then that `verify` refuses the proof.

mod common;

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use p3_challenger::HashChallenger;
use p3_commit::{BatchOpening, BatchOpeningRef, ExtensionMmcs, Mmcs};
use p3_fri::HidingFriPcs;
use p3_matrix::dense::RowMajorMatrix;
use p3_matrix::{Dimensions, Matrix};
use p3_sha256::{Sha256, Sha256Compress};
use p3_symmetric::MerkleCap;
use p3_uni_stark::{Proof, StarkConfig};
use rand::SeedableRng;
use zap_spend::air::ZapAir;
use zap_spend::config::{
    Challenger, ConfigOver, Dft, FieldHash, MaskRng, ValMmcs, fri_params_with, make_config_for, verifier_config,
};
use zap_spend::statement::{Member, Spend, Statement};
use zap_spend::trace::{TraceInputs, generate_trace};
use zap_spend::{Error, PublicInputs, Val, Witness, member};

type Cap = <ValMmcs as Mmcs<Val>>::Commitment;

/// The Merkle trees of a proof, except that a commitment comes with roots no path leads to.
#[derive(Clone)]
struct ExtraRoots {
    trees: ValMmcs,
    /// How many roots a commitment gets.
    roots: usize,
    /// Which commitment gets them, counted in the order they are made; all if `None`.
    only: Option<usize>,
    made: Arc<AtomicUsize>,
}

impl Mmcs<Val> for ExtraRoots {
    type ProverData<M> = <ValMmcs as Mmcs<Val>>::ProverData<M>;
    type Commitment = Cap;
    type Proof = <ValMmcs as Mmcs<Val>>::Proof;
    type MultiProof = <ValMmcs as Mmcs<Val>>::MultiProof;
    type Error = <ValMmcs as Mmcs<Val>>::Error;

    fn commit<M: Matrix<Val>>(&self, inputs: Vec<M>) -> (Cap, Self::ProverData<M>) {
        let (cap, data) = self.trees.commit(inputs);
        let nth = self.made.fetch_add(1, Ordering::Relaxed);
        let mut roots = cap.into_roots();
        if self.only.is_none_or(|k| k == nth) {
            roots.extend((1..self.roots).map(|i| [i as u8; 32]));
        }
        (MerkleCap::new(roots), data)
    }

    fn open_batch<M: Matrix<Val>>(&self, index: usize, data: &Self::ProverData<M>) -> BatchOpening<Val, Self> {
        let (rows, path) = self.trees.open_batch(index, data).unpack();
        BatchOpening::new(rows, path)
    }

    fn get_matrices<'a, M: Matrix<Val>>(&self, data: &'a Self::ProverData<M>) -> Vec<&'a M> {
        self.trees.get_matrices(data)
    }

    fn verify_batch(
        &self,
        cap: &Cap,
        dims: &[Dimensions],
        index: usize,
        opening: BatchOpeningRef<'_, Val, Self>,
    ) -> Result<(), Self::Error> {
        let opening = BatchOpeningRef::new(opening.opened_values, opening.opening_proof);
        self.trees.verify_batch(cap, dims, index, opening)
    }

    fn open_multi_batch<M: Matrix<Val>>(
        &self,
        indices: &[usize],
        data: &Self::ProverData<M>,
    ) -> (Vec<Vec<Vec<Val>>>, Self::MultiProof) {
        self.trees.open_multi_batch(indices, data)
    }

    fn verify_multi_batch<R: AsRef<[Val]> + PartialEq>(
        &self,
        cap: &Cap,
        dims: &[Dimensions],
        indices: &[usize],
        rows: &[Vec<R>],
        proof: &Self::MultiProof,
    ) -> Result<(), Self::Error> {
        self.trees.verify_multi_batch(cap, dims, indices, rows, proof)
    }
}

/// An honest proof in every other way: the configuration of `config.rs` with these trees.
fn prove_with_roots<S: Statement>(
    trace: RowMajorMatrix<Val>,
    pv: &[Val],
    roots: usize,
    only: Option<usize>,
) -> Vec<u8> {
    let trees = ExtraRoots {
        trees: ValMmcs::new(FieldHash::new(Sha256), Sha256Compress, 0, MaskRng::from_seed([9; 32])),
        roots,
        only,
        made: Arc::default(),
    };
    let fri = fri_params_with(
        S::NUM_QUERIES,
        ExtensionMmcs::<Val, S::Challenge, _>::new(trees.clone()),
    );
    let rng = MaskRng::from_seed([7; 32]);
    let pcs = HidingFriPcs::new(Dft::default(), trees, fri, S::NUM_RANDOM_CODEWORDS, rng);
    let transcript = Challenger::new(HashChallenger::new(S::TRANSCRIPT_DOMAIN.to_vec(), Sha256));
    let config = StarkConfig::<_, S::Challenge, _>::new(pcs, transcript);
    let proof = p3_uni_stark::prove(&config, &ZapAir::<Val, S>::new(), trace, pv).unwrap();
    [vec![S::PROOF_VERSION], postcard::to_allocvec(&proof).unwrap()].concat()
}

/// What `verify` did before: decode, and ask Plonky3.
fn plonky3_accepts<S: Statement>(pv: &[Val], bytes: &[u8]) -> bool {
    let (proof, rest) = postcard::take_from_bytes::<Proof<ConfigOver<S::Challenge>>>(&bytes[1..]).unwrap();
    rest.is_empty() && p3_uni_stark::verify(&verifier_config::<S>(), &ZapAir::<Val, S>::new(), &proof, pv).is_ok()
}

/// The number of roots of each commitment: trace, quotient, masking polynomial, two folds.
fn roots_in<S: Statement>(bytes: &[u8]) -> Vec<usize> {
    let proof: Proof<ConfigOver<S::Challenge>> = postcard::from_bytes(&bytes[1..]).unwrap();
    let c = &proof.commitments;
    let caps = [&c.trace, &c.quotient_chunks].into_iter().chain(&c.random);
    caps.chain(&proof.opening_proof.1.commit_phase_commits)
        .map(|cap| cap.num_roots())
        .collect()
}

fn note_trace(w: &Witness, p: &PublicInputs) -> RowMajorMatrix<Val> {
    generate_trace(&TraceInputs {
        s: w.s,
        rho: w.rho,
        c: p.c,
        d: p.d,
        siblings: w.siblings,
        index: w.index,
    })
}

fn more_than_one_root_is_refused<S: Statement>(
    trace: RowMajorMatrix<Val>,
    pv: &[Val],
    verify: impl Fn(&[u8]) -> Result<(), Error>,
) {
    let refused = Err(Error::Malformed("a commitment with more than one root".into()));
    // The same prover with one root each makes an ordinary proof.
    let honest = prove_with_roots::<S>(trace.clone(), pv, 1, None);
    assert_eq!(roots_in::<S>(&honest), [1; 5]);
    assert_eq!(verify(&honest), Ok(()));
    for n in [2, 4, 8] {
        let proof = prove_with_roots::<S>(trace.clone(), pv, n, None);
        assert_eq!(roots_in::<S>(&proof), [n; 5]);
        assert!(plonky3_accepts::<S>(pv, &proof), "{n} roots: Plonky3 has changed");
        assert_eq!(verify(&proof), refused, "{n} roots");
    }
    // Each of the five commitments on its own.
    for k in 0..5 {
        let proof = prove_with_roots::<S>(trace.clone(), pv, 2, Some(k));
        let mut expected = [1; 5];
        expected[k] = 2;
        assert_eq!(roots_in::<S>(&proof), expected);
        assert!(plonky3_accepts::<S>(pv, &proof));
        assert_eq!(verify(&proof), refused, "commitment {k}");
    }
}

#[test]
fn a_spend_has_single_roots() {
    let (w, p) = common::random_case(61);
    let pv = zap_spend::public_values(&p);
    more_than_one_root_is_refused::<Spend>(note_trace(&w, &p), &pv, |b| zap_spend::verify(&p, b));
}

#[test]
fn a_membership_proof_has_single_roots() {
    let (w, p) = common::random_member(62);
    let pv = member::public_values(&p);
    more_than_one_root_is_refused::<Member>(member::generate_trace(&w, &p.t), &pv, |b| member::verify(&p, b));
}

/// `value` as a varint of exactly `n` bytes.
fn padded(value: usize, n: usize) -> Vec<u8> {
    (0..n)
        .map(|i| (value.checked_shr(7 * i as u32).unwrap_or(0) & 0x7f) as u8 | if i + 1 < n { 0x80 } else { 0 })
        .collect()
}

/// Lengths written in too many bytes. The decoder takes up to 5 in WebAssembly and up to 10
/// here, so before this check the two builds of one source disagreed about a spend.
#[test]
fn a_spend_has_one_encoding() {
    let (w, p) = common::random_case(63);
    let pv = zap_spend::public_values(&p);
    let proof = zap_spend::prove(&w, &p).unwrap();
    assert_eq!(zap_spend::verify(&p, &proof), Ok(()));
    // The length of the first root list, and the height, which is followed by four bytes.
    let height = proof.len() - 5;
    assert_eq!((proof[1], proof[height]), (1, 13));
    for at in [1, height] {
        for n in 2..=10 {
            let longer = [&proof[..at], &padded(proof[at] as usize, n), &proof[at + 1..]].concat();
            if cfg!(target_pointer_width = "64") {
                assert!(plonky3_accepts::<Spend>(&pv, &longer), "byte {at} in {n}");
            }
            let refused = Err(Error::Malformed("not the canonical encoding".into()));
            assert_eq!(zap_spend::verify(&p, &longer), refused, "byte {at} in {n}");
        }
    }
}

/// `tests/fixtures/spend-two-roots.bin` is the proof with two roots that the JavaScript tests
/// use. It is about the note of `common::vector_case`, with fixed seeds, so it can be made
/// again: `WRITE_FIXTURE=1 cargo test --release --test one_form`.
#[test]
#[cfg(not(feature = "parallel"))] // with threads, the proof-of-work search may find another nonce
fn the_fixture_is_what_it_says() {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../tests/fixtures/spend-two-roots.bin");
    let (w, p) = common::vector_case();
    let pv = zap_spend::public_values(&p);
    let proof = prove_with_roots::<Spend>(note_trace(&w, &p), &pv, 2, None);
    if std::env::var_os("WRITE_FIXTURE").is_some() {
        std::fs::write(path, &proof).unwrap();
    }
    assert!(std::fs::read(path).unwrap() == proof, "{path} is another proof");
    assert!(plonky3_accepts::<Spend>(&pv, &proof) && zap_spend::verify(&p, &proof).is_err());
}

/// The prover above differs from the real one in nothing but the roots: with the same seeds
/// and one root it gives the same bytes.
#[test]
#[cfg(not(feature = "parallel"))]
fn the_prover_of_these_tests_is_the_real_one() {
    let (w, p) = common::vector_case();
    let (trace, pv) = (note_trace(&w, &p), zap_spend::public_values(&p));
    let config = make_config_for::<Spend>([7; 32], [9; 32]);
    let real = p3_uni_stark::prove(&config, &ZapAir::<Val, Spend>::new(), trace.clone(), &pv).unwrap();
    assert!(prove_with_roots::<Spend>(trace, &pv, 1, None)[1..] == postcard::to_allocvec(&real).unwrap());
}
