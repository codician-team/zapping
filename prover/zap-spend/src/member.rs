//! Membership of a list, with one unlinkable code per scope.
//!
//! Statement (public: `root`, `code`, `t`, `m`; secret: `s`, `rho`, the path):
//!
//! ```text
//!   cm = SHA256("zap/note" || u64be(0) || s || rho || SHA256("zap/memb")) is a leaf of
//!        the depth-20 tree with root `root` at the secret position `index`, and
//!   code = SHA256(s || t).
//! ```
//!
//! `t` stands for the scope and is 20 bytes, `m` for the scope and the message. As in a
//! spend, `m` is not part of the relation: it is absorbed into the Fiat-Shamir transcript.
//! The 0 and `SHA256("zap/memb")` are constants of the statement, not inputs: a verifier
//! has no way to pass others. `docs/MEMBERSHIP.md` is the specification and
//! `prover/SOUNDNESS.md`, section 12, the argument.

use alloc::vec::Vec;

use crate::statement::{MEMBER_NUM_PUBLIC, Member, Statement};
use crate::{DEPTH, Error, Val, Witness, push_words, sha, verify_statement};

/// First byte of every membership proof.
pub const PROOF_VERSION: u8 = Member::PROOF_VERSION;

/// Proven security in bits, from the refereed proximity bound of Ben-Sasson, Carmon, Ishai,
/// Kopparty and Saraf (J. ACM 70(5), 2023; ePrint 2020/654). Counts the proof of work.
/// `tests/security.rs` computes this and the next three.
pub const PROVEN_SECURITY_BITS: f64 = 100.52;
/// The same without any proof of work.
pub const PROVEN_WITHOUT_POW_BITS: f64 = 89.19;
/// Proven security with the bound of a 2026 preprint (Dao, Kominers, Thaler, ePrint
/// 2026/2056), as Plonky3's `p3-security` computes it. Counts the proof of work.
pub const PREPRINT_SECURITY_BITS: f64 = 111.32;
/// Conjectured security, same calculator as for a spend; the collision resistance of
/// SHA-256 is the smallest term.
pub const CONJECTURED_SECURITY_BITS: f64 = 128.0;

/// The public part of a membership proof.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PublicInputs {
    /// Root of the list.
    pub root: [u8; 32],
    /// The one-time code of the entry in this scope.
    pub code: [u8; 32],
    /// Scope tag: the first 20 bytes of `sha::scope_hash`.
    pub t: [u8; 20],
    /// Digest of scope and message, `sha::message_hash`, that the proof is bound to.
    pub m: [u8; 32],
}

/// The public values of the AIR, in the order `statement.rs` expects (58 limbs of 16 bits).
pub fn public_values(p: &PublicInputs) -> Vec<Val> {
    let mut v = Vec::with_capacity(MEMBER_NUM_PUBLIC);
    push_words(&mut v, &p.root);
    push_words(&mut v, &p.code);
    push_words(&mut v, &p.t);
    push_words(&mut v, &p.m);
    debug_assert_eq!(v.len(), MEMBER_NUM_PUBLIC);
    v
}

/// Check the witness against the public inputs natively (no proof involved).
pub fn check_witness(w: &Witness, p: &PublicInputs) -> Result<(), Error> {
    if w.index >= 1 << DEPTH {
        return Err(Error::InvalidWitness("index is not below 2^20"));
    }
    if sha::code(&w.s, &p.t) != p.code {
        return Err(Error::InvalidWitness("code is not SHA256(s || t)"));
    }
    if sha::root_from_path(&sha::entry(&w.s, &w.rho), w.index, &w.siblings) != p.root {
        return Err(Error::InvalidWitness("the entry is not under this root at this index"));
    }
    Ok(())
}

/// Build the full trace for a membership proof.
#[cfg(feature = "prover")]
pub fn generate_trace(w: &Witness, t: &[u8; 20]) -> p3_matrix::dense::RowMajorMatrix<Val> {
    use crate::trace::{TraceInputs, code_block, plan_with, trace_from_plan};
    let inp = TraceInputs {
        s: w.s,
        rho: w.rho,
        c: sha::bytes(&sha::MEMBER_CONDITION),
        d: 0,
        siblings: w.siblings,
        index: w.index,
    };
    let (jobs, out) = plan_with(code_block(&w.s, t), &inp);
    trace_from_plan(&jobs, &out, &w.s)
}

/// Prove membership. Fails without proving if the witness does not satisfy the statement.
#[cfg(feature = "prover")]
pub fn prove(w: &Witness, p: &PublicInputs) -> Result<Vec<u8>, Error> {
    check_witness(w, p)?;
    prove_unchecked(w, p)
}

/// Prove without the native pre-check. For tests of what a cheating prover gets.
#[cfg(feature = "prover")]
#[doc(hidden)]
pub fn prove_unchecked(w: &Witness, p: &PublicInputs) -> Result<Vec<u8>, Error> {
    prove_trace(generate_trace(w, &p.t), p)
}

/// Prove an arbitrary trace against the given public inputs. For tests.
#[cfg(feature = "prover")]
#[doc(hidden)]
pub fn prove_trace(trace: p3_matrix::dense::RowMajorMatrix<Val>, p: &PublicInputs) -> Result<Vec<u8>, Error> {
    crate::prove_statement::<Member>(trace, &public_values(p))
}

/// Verify a membership proof against its public inputs. Never panics on native targets;
/// see `crate::verify`.
pub fn verify(p: &PublicInputs, proof: &[u8]) -> Result<(), Error> {
    verify_statement::<Member>(&public_values(p), proof)
}
