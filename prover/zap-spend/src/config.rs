//! Proof-system configuration: BabyBear, an extension of it for challenges, hiding FRI
//! over salted SHA-256 Merkle trees, and a SHA-256 Fiat-Shamir transcript.
//!
//! The two statements differ in the challenge field, the number of queries and the number
//! of random codewords (`statement.rs`). Every other parameter is shared.

use p3_baby_bear::BabyBear;
use p3_challenger::{HashChallenger, SerializingChallenger32};
use p3_commit::ExtensionMmcs;
use p3_dft::Radix2DitParallel;
use p3_field::extension::BinomialExtensionField;
use p3_field::{ExtensionField, Field};
use p3_fri::{FriParameters, HidingFriPcs};
use p3_merkle_tree::MerkleTreeHidingMmcs;
use p3_sha256::{Sha256, Sha256Compress};
use p3_symmetric::SerializingHasher;
use p3_uni_stark::StarkConfig;
use rand::SeedableRng;
use rand::rngs::ChaCha20Rng;

use crate::statement::{Spend, Statement};

/// Base field: BabyBear, p = 2^31 - 2^27 + 1.
pub type Val = BabyBear;
/// Challenge field of a spend: BabyBear[X] / (X^4 - 11), about 2^123.6 elements.
pub type Challenge = BinomialExtensionField<Val, 4>;
/// Challenge field of a membership proof: BabyBear[X] / (X^5 - 2), about 2^154.5 elements.
pub type MemberChallenge = BinomialExtensionField<Val, 5>;
/// Merkle leaf hash: SHA-256 of the serialized row (and its salt).
pub type FieldHash = SerializingHasher<Sha256>;
/// Merkle node hash: the SHA-256 compression function on `left || right` from the standard IV.
pub type NodeCompress = Sha256Compress;
/// Randomness source for trace masks and Merkle salts (seeded from the OS).
pub type MaskRng = ChaCha20Rng;

/// Random field elements appended to every committed leaf (4 x 31 bits = 124 bits).
pub const SALT_ELEMS: usize = 4;
/// Random codewords the hiding PCS adds per committed matrix (must be >= extension degree).
pub const NUM_RANDOM_CODEWORDS: usize = 4;
/// The same for membership proofs, whose challenge field has degree 5.
pub const MEMBER_NUM_RANDOM_CODEWORDS: usize = 5;

pub type ValMmcs = MerkleTreeHidingMmcs<Val, u8, FieldHash, NodeCompress, MaskRng, 2, 32, SALT_ELEMS>;
pub type ChallengeMmcs<E> = ExtensionMmcs<Val, E, ValMmcs>;
pub type Dft = Radix2DitParallel<Val>;
pub type Pcs<E> = HidingFriPcs<Val, Dft, ValMmcs, ChallengeMmcs<E>, MaskRng>;
pub type Challenger = SerializingChallenger32<Val, HashChallenger<u8, Sha256, 32>>;
/// The configuration with challenge field `E`.
pub type ConfigOver<E> = StarkConfig<Pcs<E>, E, Challenger>;
pub type SpendConfig = ConfigOver<Challenge>;
pub type MemberConfig = ConfigOver<MemberChallenge>;

// ------------------------------------------------------------------ security parameters
/// log2 of the FRI blowup (rate 1/8).
pub const LOG_BLOWUP: usize = 3;
/// FRI query repetitions.
pub const NUM_QUERIES: usize = 30;
/// The same for membership proofs: the fewest that give 100 proven bits under the refereed
/// bound (`tests/security.rs`, `RESULTS.md`).
pub const MEMBER_NUM_QUERIES: usize = 64;
/// Proof of work before the FRI query indices are sampled.
pub const QUERY_POW_BITS: usize = 16;
/// Proof of work before each FRI folding challenge.
pub const COMMIT_POW_BITS: usize = 0;
/// Proof of work before the PCS batching challenge.
pub const BATCH_POW_BITS: usize = 8;
/// Proof of work before the out-of-domain point `zeta`.
pub const OOD_POW_BITS: usize = 0;
/// FRI stops folding at this many coefficients (log2).
pub const LOG_FINAL_POLY_LEN: usize = 5;
/// FRI folds by up to 2^MAX_LOG_ARITY per round.
pub const MAX_LOG_ARITY: usize = 4;

/// Domain separator of the spend statement, absorbed before anything else in the transcript.
pub const TRANSCRIPT_DOMAIN: &[u8] = Spend::TRANSCRIPT_DOMAIN;

/// FRI parameters of a spend.
pub fn fri_params<M>(mmcs: M) -> FriParameters<M> {
    fri_params_with(NUM_QUERIES, mmcs)
}

/// FRI parameters with this many queries.
pub fn fri_params_with<M>(num_queries: usize, mmcs: M) -> FriParameters<M> {
    FriParameters {
        log_blowup: LOG_BLOWUP,
        log_final_poly_len: LOG_FINAL_POLY_LEN,
        max_log_arity: MAX_LOG_ARITY,
        num_queries,
        batch_proof_of_work_bits: BATCH_POW_BITS,
        commit_proof_of_work_bits: COMMIT_POW_BITS,
        query_proof_of_work_bits: QUERY_POW_BITS,
        mmcs,
    }
}

/// Build a configuration for proofs of `S` whose masks and salts come from the two given
/// seeds.
///
/// The prover passes seeds read from OS entropy; the verifier never draws randomness,
/// so it passes fixed seeds.
pub fn make_config_for<S: Statement>(mask_seed: [u8; 32], salt_seed: [u8; 32]) -> ConfigOver<S::Challenge> {
    make_config_with(
        S::TRANSCRIPT_DOMAIN,
        S::NUM_QUERIES,
        S::NUM_RANDOM_CODEWORDS,
        mask_seed,
        salt_seed,
    )
}

/// The same from single values, for tests that change one of them.
#[doc(hidden)]
pub fn make_config_with<E: Field + ExtensionField<Val>>(
    transcript_domain: &[u8],
    num_queries: usize,
    num_random_codewords: usize,
    mask_seed: [u8; 32],
    salt_seed: [u8; 32],
) -> ConfigOver<E> {
    let field_hash = FieldHash::new(Sha256);
    let val_mmcs = ValMmcs::new(field_hash, Sha256Compress, 0, MaskRng::from_seed(salt_seed));
    let challenge_mmcs = ChallengeMmcs::<E>::new(val_mmcs.clone());
    let pcs = Pcs::<E>::new(
        Dft::default(),
        val_mmcs,
        fri_params_with(num_queries, challenge_mmcs),
        num_random_codewords,
        MaskRng::from_seed(mask_seed),
    );
    let challenger = Challenger::from_hasher(transcript_domain.to_vec(), Sha256);
    ConfigOver::<E>::new(pcs, challenger).with_ood_proof_of_work_bits(OOD_POW_BITS)
}

/// `make_config_for` the spend statement.
pub fn make_config(mask_seed: [u8; 32], salt_seed: [u8; 32]) -> SpendConfig {
    make_config_for::<Spend>(mask_seed, salt_seed)
}

/// Configuration for verification (no randomness is drawn).
pub fn verifier_config<S: Statement>() -> ConfigOver<S::Challenge> {
    make_config_for::<S>([0u8; 32], [1u8; 32])
}

/// Configuration for proving, seeded from operating-system entropy.
#[cfg(feature = "prover")]
pub fn prover_config<S: Statement>() -> Result<ConfigOver<S::Challenge>, getrandom::Error> {
    let mut seeds = [0u8; 64];
    getrandom::fill(&mut seeds)?;
    let mut a = [0u8; 32];
    let mut b = [0u8; 32];
    a.copy_from_slice(&seeds[..32]);
    b.copy_from_slice(&seeds[32..]);
    Ok(make_config_for::<S>(a, b))
}
