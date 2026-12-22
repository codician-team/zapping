//! Zero-knowledge spend proof for the Zapping keyless mint.
//!
//! Statement (public: `root`, `nf`, `d`, `c`, `m`; secret: `s`, `rho`, the path):
//!
//! ```text
//!   cm = SHA256("zap/note" || u64be(d) || s || rho || c) is a leaf of the depth-20
//!        tree with root `root` at the secret position `index`, and
//!   nf = SHA256("zap/null" || s).
//! ```
//!
//! `m` (the transaction digest) is not part of the relation; it is absorbed into the
//! Fiat-Shamir transcript, so a proof made for one `m` does not verify for another.
//!
//! The proof system is Plonky3's univariate STARK over BabyBear with the hiding
//! (zero-knowledge) FRI PCS, salted SHA-256 Merkle trees and a SHA-256 transcript. No
//! elliptic curves, pairings or algebraic hashes are used anywhere.
//!
//! The same AIR proves a second statement, membership of a list with one code per scope:
//! see `member`, and `statement` for exactly what differs.

extern crate alloc;

pub mod air;
pub mod cols;
pub mod config;
#[cfg(feature = "json")]
pub mod json;
pub mod member;
pub mod sha;
pub mod statement;
#[cfg(feature = "prover")]
pub mod trace;

use alloc::string::{String, ToString};
use alloc::vec::Vec;

use p3_field::PrimeCharacteristicRing;
use p3_uni_stark::Proof;

use crate::air::ZapAir;
pub use crate::air::{LOG_N, N, NUM_PUBLIC, SpendAir};
use crate::config::ConfigOver;
pub use crate::config::{MemberConfig, SpendConfig, Val};
pub use crate::sha::DEPTH;
use crate::statement::{Spend, Statement};

/// First byte of every spend proof; bumped whenever the proof format or statement changes.
pub const PROOF_VERSION: u8 = Spend::PROOF_VERSION;

/// Conjectured security in bits (random-words regime, ePrint 2025/2010), as computed by
/// Plonky3's `p3-security` for this AIR and configuration. `tests/security.rs` checks it.
pub const CONJECTURED_SECURITY_BITS: f64 = 104.1;
/// Proven security in bits (best of unique- and list-decoding regimes), same source.
pub const PROVEN_SECURITY_BITS: f64 = 61.0;

/// Proof format and security parameters as a JSON object (for the bindings).
pub fn info_json() -> String {
    use crate::config::*;
    alloc::format!(
        concat!(
            "{{\"proofVersion\":{},\"statement\":\"zapping spend v1 (depth {})\",",
            "\"field\":\"BabyBear (p = 2^31 - 2^27 + 1)\",\"challengeField\":\"BabyBear^4\",",
            "\"hash\":\"SHA-256 (Merkle leaves and Fiat-Shamir), SHA-256 compression (Merkle nodes)\",",
            "\"zeroKnowledge\":\"HidingFriPcs, {} random codewords, {} salt elements per leaf\",",
            "\"traceRows\":{},\"traceColumns\":{},\"logBlowup\":{},\"queries\":{},",
            "\"queryPowBits\":{},\"batchPowBits\":{},\"commitPowBits\":{},\"oodPowBits\":{},",
            "\"logFinalPolyLen\":{},\"maxLogArity\":{},",
            "\"conjecturedSecurityBits\":{},\"provenSecurityBits\":{}}}"
        ),
        PROOF_VERSION,
        DEPTH,
        NUM_RANDOM_CODEWORDS,
        SALT_ELEMS,
        N,
        cols::NUM_COLS,
        LOG_BLOWUP,
        NUM_QUERIES,
        QUERY_POW_BITS,
        BATCH_POW_BITS,
        COMMIT_POW_BITS,
        OOD_POW_BITS,
        LOG_FINAL_POLY_LEN,
        MAX_LOG_ARITY,
        CONJECTURED_SECURITY_BITS,
        PROVEN_SECURITY_BITS,
    )
}

/// The secret part of a spend, and of a membership proof.
#[derive(Clone, Debug)]
pub struct Witness {
    pub s: [u8; 32],
    pub rho: [u8; 32],
    /// Sibling at each level, leaf level first.
    pub siblings: [[u8; 32]; DEPTH],
    /// Leaf position; bit `i` (LSB first) set means the running node is a right child at level `i`.
    pub index: u32,
}

/// The public part of a spend.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PublicInputs {
    pub root: [u8; 32],
    pub nf: [u8; 32],
    pub d: u64,
    pub c: [u8; 32],
    /// Transaction digest the proof is bound to.
    pub m: [u8; 32],
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Error {
    /// The witness does not satisfy the statement for these public inputs.
    InvalidWitness(&'static str),
    /// The operating system did not provide randomness.
    Entropy,
    /// The prover failed (should not happen for a valid witness).
    Proving(String),
    /// The proof bytes could not be decoded.
    Malformed(String),
    /// The proof was decoded but does not verify.
    Rejected(String),
}

impl core::fmt::Display for Error {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            Error::InvalidWitness(m) => write!(f, "invalid witness: {m}"),
            Error::Entropy => write!(f, "no operating-system randomness available"),
            Error::Proving(m) => write!(f, "proving failed: {m}"),
            Error::Malformed(m) => write!(f, "malformed proof: {m}"),
            Error::Rejected(m) => write!(f, "proof rejected: {m}"),
        }
    }
}

impl std::error::Error for Error {}

pub(crate) fn push_words(out: &mut Vec<Val>, bytes: &[u8]) {
    for chunk in bytes.as_chunks::<4>().0 {
        let w = u32::from_be_bytes(*chunk);
        out.push(Val::from_u32(w & 0xffff));
        out.push(Val::from_u32(w >> 16));
    }
}

/// The public values of the AIR, in the order `air.rs` expects (68 limbs of 16 bits).
pub fn public_values(p: &PublicInputs) -> Vec<Val> {
    let mut v = Vec::with_capacity(NUM_PUBLIC);
    push_words(&mut v, &p.root);
    push_words(&mut v, &p.nf);
    push_words(&mut v, &p.d.to_be_bytes());
    push_words(&mut v, &p.c);
    push_words(&mut v, &p.m);
    debug_assert_eq!(v.len(), NUM_PUBLIC);
    v
}

/// Check the witness against the public inputs natively (no proof involved).
pub fn check_witness(w: &Witness, p: &PublicInputs) -> Result<(), Error> {
    if w.index >= 1 << DEPTH {
        return Err(Error::InvalidWitness("index is not below 2^20"));
    }
    if sha::nullifier(&w.s) != p.nf {
        return Err(Error::InvalidWitness("nf is not SHA256(\"zap/null\" || s)"));
    }
    let cm = sha::commitment(p.d, &w.s, &w.rho, &p.c);
    if sha::root_from_path(&cm, w.index, &w.siblings) != p.root {
        return Err(Error::InvalidWitness(
            "the commitment is not under this root at this index",
        ));
    }
    Ok(())
}

/// Prove a spend. Fails without proving if the witness does not satisfy the statement.
#[cfg(feature = "prover")]
pub fn prove(w: &Witness, p: &PublicInputs) -> Result<Vec<u8>, Error> {
    check_witness(w, p)?;
    prove_unchecked(w, p)
}

/// Prove without the native pre-check. For tests of what a cheating prover gets.
///
/// In builds with debug assertions Plonky3 checks the constraints first and panics if
/// they do not hold.
#[cfg(feature = "prover")]
#[doc(hidden)]
pub fn prove_unchecked(w: &Witness, p: &PublicInputs) -> Result<Vec<u8>, Error> {
    let inputs = trace::TraceInputs {
        s: w.s,
        rho: w.rho,
        c: p.c,
        d: p.d,
        siblings: w.siblings,
        index: w.index,
    };
    let trace = trace::generate_trace::<Val>(&inputs);
    prove_trace(trace, p)
}

/// Prove an arbitrary trace against the given public inputs. For tests.
#[cfg(feature = "prover")]
#[doc(hidden)]
pub fn prove_trace(trace: p3_matrix::dense::RowMajorMatrix<Val>, p: &PublicInputs) -> Result<Vec<u8>, Error> {
    prove_statement::<Spend>(trace, &public_values(p))
}

/// Prove a trace against the public values of statement `S`.
#[cfg(feature = "prover")]
pub(crate) fn prove_statement<S: Statement>(
    trace: p3_matrix::dense::RowMajorMatrix<Val>,
    pv: &[Val],
) -> Result<Vec<u8>, Error> {
    let config = config::prover_config::<S>().map_err(|_| Error::Entropy)?;
    let air = ZapAir::<Val, S>::new();
    let proof = p3_uni_stark::prove(&config, &air, trace, pv).map_err(|e| Error::Proving(alloc::format!("{e:?}")))?;
    let mut out = Vec::with_capacity(160 * 1024);
    out.push(S::PROOF_VERSION);
    let body = postcard::to_allocvec(&proof).map_err(|e| Error::Proving(e.to_string()))?;
    out.extend_from_slice(&body);
    Ok(out)
}

/// Whether every commitment in the proof is one root.
///
/// Our trees have a cap of height 0. Plonky3 0.8.0 decodes a cap of any power of two and
/// compares only the entry a path ends at, which here is always the first, so a prover
/// could add roots that nothing checks. They would prove nothing false, but the proof would
/// not be in the published format, and a verifier that holds to it would disagree with us.
fn has_single_roots<S: Statement>(proof: &Proof<ConfigOver<S::Challenge>>) -> bool {
    let c = &proof.commitments;
    let (_, fri) = &proof.opening_proof;
    [&c.trace, &c.quotient_chunks]
        .into_iter()
        .chain(&c.random)
        .chain(&fri.commit_phase_commits)
        .all(|cap| cap.num_roots() == 1)
}

fn verify_inner<S: Statement>(pv: &[Val], proof: &[u8]) -> Result<(), Error> {
    let (&version, body) = proof.split_first().ok_or_else(|| Error::Malformed("empty".into()))?;
    if version != S::PROOF_VERSION {
        return Err(Error::Malformed("unknown proof version".into()));
    }
    let (proof, rest): (Proof<ConfigOver<S::Challenge>>, &[u8]) =
        postcard::take_from_bytes(body).map_err(|e| Error::Malformed(e.to_string()))?;
    if !rest.is_empty() {
        return Err(Error::Malformed("trailing bytes".into()));
    }
    // The decoder also reads lengths written with needless extra bytes, up to 5 on a 32-bit
    // target and 10 on a 64-bit one. One proof has one encoding, the same everywhere.
    if postcard::to_allocvec(&proof).as_deref() != Ok(body) {
        return Err(Error::Malformed("not the canonical encoding".into()));
    }
    if !has_single_roots::<S>(&proof) {
        return Err(Error::Malformed("a commitment with more than one root".into()));
    }
    // The trace height is fixed; the hiding PCS doubles it once.
    if proof.degree_bits != LOG_N + 1 {
        return Err(Error::Malformed("unexpected trace height".into()));
    }
    let config = config::verifier_config::<S>();
    let air = ZapAir::<Val, S>::new();
    p3_uni_stark::verify(&config, &air, &proof, pv).map_err(|e| Error::Rejected(alloc::format!("{e:?}")))
}

/// `verify_inner`, with a panic inside the verifier reported as a rejection (native only).
pub(crate) fn verify_statement<S: Statement>(pv: &[Val], proof: &[u8]) -> Result<(), Error> {
    #[cfg(not(target_arch = "wasm32"))]
    {
        match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| verify_inner::<S>(pv, proof))) {
            Ok(r) => r,
            Err(_) => Err(Error::Rejected("verifier panicked".into())),
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        verify_inner::<S>(pv, proof)
    }
}

/// Verify a spend proof against its public inputs.
///
/// Never panics on native targets: a panic inside the verifier (possible on adversarial
/// input per Plonky3's README) is caught and reported as a rejection. On WebAssembly a
/// panic traps instead; the JavaScript caller sees an exception.
pub fn verify(p: &PublicInputs, proof: &[u8]) -> Result<(), Error> {
    verify_statement::<Spend>(&public_values(p), proof)
}
