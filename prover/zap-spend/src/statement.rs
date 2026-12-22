//! The two statements the AIR can prove, and everything in which they differ.
//!
//! Both statements are about one commitment under a Merkle root and one one-time code
//! made from the same secret `s`. They share the slot plan, the columns, the periodic
//! columns and every constraint in `air.rs`; what differs is written down here and
//! nowhere else:
//!
//! | | `Spend` | `Member` |
//! |---|---|---|
//! | slot 0 hashes | `"zap/null" \|\| s` (40 bytes) | `s \|\| t` (52 bytes) |
//! | denomination `d` in the commitment | public value | the constant 0 |
//! | condition `c` in the commitment | public value | the constant `SHA256("zap/memb")` |
//! | public values | root, nf, d, c, m | root, code, t, m |
//! | first byte of a proof | 1 | 130 |
//! | Fiat-Shamir domain separator | `zapping/spend-proof/v1/...` | `zapping/member-proof/v2/...` |
//! | challenge field | BabyBear^4 | BabyBear^5 |
//! | FRI queries | 30 | 64 |
//! | random codewords | 4 | 5 |
//! | a proof with a length written in too many bytes | read as if it were short | refused |
//!
//! The statement is a type parameter, so the compiler keeps the two apart.

use core::fmt::Debug;

use p3_field::{ExtensionField, PrimeCharacteristicRing, TwoAdicField};

use crate::air::group as G;
use crate::config::{self, Val};
use crate::sha::{LEN_CODE_BITS, LEN_NF_BITS, MEMBER_CONDITION, PAD, TAG_NULL, TAG_ZAP};

/// A 32-bit word as two 16-bit limbs, `[lo, hi]`.
pub type Word<E> = [E; 2];

/// Two 16-bit limbs of a constant word.
pub(crate) fn konst<E: PrimeCharacteristicRing>(w: u32) -> Word<E> {
    [E::from_u32(w & 0xffff), E::from_u32(w >> 16)]
}

/// Word `j` of the public value that starts at limb `base`.
pub(crate) fn pv_word<E: Clone>(pv: &[E], base: usize, j: usize) -> Word<E> {
    [pv[base + 2 * j].clone(), pv[base + 2 * j + 1].clone()]
}

/// What a statement has to say for itself. Everything else is common to both.
pub trait Statement: Copy + Debug + Default + Send + Sync + 'static {
    /// Number of public field elements (16-bit limbs).
    const NUM_PUBLIC: usize;
    /// First limb of the Merkle root among the public values.
    const PV_ROOT: usize;
    /// First limb of the one-time code (the output of slot 0) among the public values.
    const PV_CODE: usize;
    /// First byte of every proof of this statement.
    const PROOF_VERSION: u8;
    /// Absorbed before anything else in the transcript, so that no proof of one
    /// statement can be read as a proof of the other.
    const TRANSCRIPT_DOMAIN: &'static [u8];
    /// The field every challenge after the trace commitment is drawn from.
    type Challenge: ExtensionField<Val> + TwoAdicField;
    /// FRI query repetitions.
    const NUM_QUERIES: usize;
    /// Random codewords per committed matrix, at least the degree of `Challenge`.
    const NUM_RANDOM_CODEWORDS: usize;
    /// Whether a proof must be the one encoding of what it says. The decoder also reads
    /// lengths written with needless extra bytes.
    const ONE_ENCODING: bool;

    /// The sixteen message words of slot 0, in order, each with the constraint family
    /// that pins it. `s` is the secret carried through the whole trace.
    fn code_block<E: PrimeCharacteristicRing>(s: &[Word<E>; 8], pv: &[E]) -> [(u32, Word<E>); 16];

    /// The two words of the denomination hashed into the commitment.
    fn denomination<E: PrimeCharacteristicRing>(pv: &[E]) -> [Word<E>; 2];

    /// The eight words of the condition hashed into the commitment.
    fn condition<E: PrimeCharacteristicRing>(pv: &[E]) -> [Word<E>; 8];
}

/// Spending a note of the mint (`crate::prove`, `crate::verify`).
#[derive(Clone, Copy, Debug, Default)]
pub struct Spend;

// Public values of a spend. Every 32-bit word is two 16-bit limbs [lo, hi]; words are the
// big-endian words of the byte strings, in order.
pub const PV_ROOT: usize = 0; // 16 limbs
pub const PV_NF: usize = 16; // 16 limbs
pub const PV_D: usize = 32; // 4 limbs: word (d >> 32), then word (d & 0xffffffff)
pub const PV_C: usize = 36; // 16 limbs
pub const PV_M: usize = 52; // 16 limbs, bound through the Fiat-Shamir transcript only
pub const NUM_PUBLIC: usize = 68;

impl Statement for Spend {
    const NUM_PUBLIC: usize = NUM_PUBLIC;
    const PV_ROOT: usize = PV_ROOT;
    const PV_CODE: usize = PV_NF;
    const PROOF_VERSION: u8 = 1;
    const TRANSCRIPT_DOMAIN: &'static [u8] = b"zapping/spend-proof/v1/plonky3-0.8.0/babybear4/sha256";
    type Challenge = config::Challenge;
    const NUM_QUERIES: usize = config::NUM_QUERIES;
    const NUM_RANDOM_CODEWORDS: usize = config::NUM_RANDOM_CODEWORDS;
    // The mint's verifier was built without this check. Nullifiers, not proofs, are what it
    // remembers, so a second encoding of a proof gains nobody anything.
    const ONE_ENCODING: bool = false;

    /// `"zap/null" || s`, padded: 40 bytes.
    fn code_block<E: PrimeCharacteristicRing>(s: &[Word<E>; 8], _pv: &[E]) -> [(u32, Word<E>); 16] {
        core::array::from_fn(|i| {
            let word = match i {
                0 => konst(TAG_ZAP),
                1 => konst(TAG_NULL),
                2..=9 => s[i - 2].clone(),
                10 => konst(PAD),
                15 => konst(LEN_NF_BITS),
                _ => konst(0),
            };
            (G::MSG_NF, word)
        })
    }

    fn denomination<E: PrimeCharacteristicRing>(pv: &[E]) -> [Word<E>; 2] {
        core::array::from_fn(|j| pv_word(pv, PV_D, j))
    }

    fn condition<E: PrimeCharacteristicRing>(pv: &[E]) -> [Word<E>; 8] {
        core::array::from_fn(|j| pv_word(pv, PV_C, j))
    }
}

/// Being on a list, with one code per scope (`crate::member`).
#[derive(Clone, Copy, Debug, Default)]
pub struct Member;

// Public values of a membership proof, in the same limb format.
pub const MEMBER_PV_ROOT: usize = 0; // 16 limbs
pub const MEMBER_PV_CODE: usize = 16; // 16 limbs
pub const MEMBER_PV_T: usize = 32; // 10 limbs: the five words of the scope tag
pub const MEMBER_PV_M: usize = 42; // 16 limbs, bound through the Fiat-Shamir transcript only
pub const MEMBER_NUM_PUBLIC: usize = 58;

impl Statement for Member {
    const NUM_PUBLIC: usize = MEMBER_NUM_PUBLIC;
    const PV_ROOT: usize = MEMBER_PV_ROOT;
    const PV_CODE: usize = MEMBER_PV_CODE;
    /// 128 + 2: the high bit marks the member statement, the rest is its version. Version 1
    /// had the parameters of a spend and was never published.
    const PROOF_VERSION: u8 = 130;
    const TRANSCRIPT_DOMAIN: &'static [u8] = b"zapping/member-proof/v2/plonky3-0.8.0/babybear5/sha256";
    type Challenge = config::MemberChallenge;
    const NUM_QUERIES: usize = config::MEMBER_NUM_QUERIES;
    const NUM_RANDOM_CODEWORDS: usize = config::MEMBER_NUM_RANDOM_CODEWORDS;
    const ONE_ENCODING: bool = true;

    /// `s || t`, padded: 52 bytes.
    fn code_block<E: PrimeCharacteristicRing>(s: &[Word<E>; 8], pv: &[E]) -> [(u32, Word<E>); 16] {
        core::array::from_fn(|i| match i {
            0..=7 => (G::MSG_NF, s[i].clone()),
            8..=12 => (G::PUB_T, pv_word(pv, MEMBER_PV_T, i - 8)),
            13 => (G::MSG_NF, konst(PAD)),
            14 => (G::MSG_NF, konst(0)),
            _ => (G::MSG_NF, konst(LEN_CODE_BITS)),
        })
    }

    /// Zero, which is not a denomination of the mint: an entry is never a note.
    fn denomination<E: PrimeCharacteristicRing>(_pv: &[E]) -> [Word<E>; 2] {
        [konst(0), konst(0)]
    }

    fn condition<E: PrimeCharacteristicRing>(_pv: &[E]) -> [Word<E>; 8] {
        core::array::from_fn(|j| konst(MEMBER_CONDITION[j]))
    }
}
