//! Proof-system configuration: BabyBear, its degree-4 extension, hiding FRI over
//! salted SHA-256 Merkle trees, and a SHA-256 Fiat-Shamir transcript.

use p3_baby_bear::BabyBear;
use p3_challenger::{HashChallenger, SerializingChallenger32};
use p3_commit::ExtensionMmcs;
use p3_dft::Radix2DitParallel;
use p3_field::extension::BinomialExtensionField;
use p3_fri::{FriParameters, HidingFriPcs};
use p3_merkle_tree::MerkleTreeHidingMmcs;
use p3_sha256::{Sha256, Sha256Compress};
use p3_symmetric::SerializingHasher;
use p3_uni_stark::StarkConfig;
use rand::SeedableRng;
use rand::rngs::ChaCha20Rng;

/// Base field: BabyBear, p = 2^31 - 2^27 + 1.
pub type Val = BabyBear;
/// Challenge field: degree-4 binomial extension of BabyBear (~2^124 elements).
pub type Challenge = BinomialExtensionField<Val, 4>;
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

pub type ValMmcs = MerkleTreeHidingMmcs<Val, u8, FieldHash, NodeCompress, MaskRng, 2, 32, SALT_ELEMS>;
pub type ChallengeMmcs = ExtensionMmcs<Val, Challenge, ValMmcs>;
pub type Dft = Radix2DitParallel<Val>;
pub type Pcs = HidingFriPcs<Val, Dft, ValMmcs, ChallengeMmcs, MaskRng>;
pub type Challenger = SerializingChallenger32<Val, HashChallenger<u8, Sha256, 32>>;
pub type SpendConfig = StarkConfig<Pcs, Challenge, Challenger>;

// ------------------------------------------------------------------ security parameters
/// log2 of the FRI blowup (rate 1/8).
pub const LOG_BLOWUP: usize = 3;
/// FRI query repetitions.
pub const NUM_QUERIES: usize = 30;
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

/// Domain separator absorbed before anything else in the transcript.
pub const TRANSCRIPT_DOMAIN: &[u8] = b"zapping/spend-proof/v1/plonky3-0.8.0/babybear4/sha256";

pub fn fri_params<M>(mmcs: M) -> FriParameters<M> {
    FriParameters {
        log_blowup: LOG_BLOWUP,
        log_final_poly_len: LOG_FINAL_POLY_LEN,
        max_log_arity: MAX_LOG_ARITY,
        num_queries: NUM_QUERIES,
        batch_proof_of_work_bits: BATCH_POW_BITS,
        commit_proof_of_work_bits: COMMIT_POW_BITS,
        query_proof_of_work_bits: QUERY_POW_BITS,
        mmcs,
    }
}

/// Build a configuration whose masks and salts come from the two given seeds.
///
/// The prover passes seeds read from OS entropy; the verifier never draws randomness,
/// so it passes fixed seeds.
pub fn make_config(mask_seed: [u8; 32], salt_seed: [u8; 32]) -> SpendConfig {
    let field_hash = FieldHash::new(Sha256);
    let val_mmcs = ValMmcs::new(field_hash, Sha256Compress, 0, MaskRng::from_seed(salt_seed));
    let challenge_mmcs = ChallengeMmcs::new(val_mmcs.clone());
    let pcs = Pcs::new(
        Dft::default(),
        val_mmcs,
        fri_params(challenge_mmcs),
        NUM_RANDOM_CODEWORDS,
        MaskRng::from_seed(mask_seed),
    );
    let challenger = Challenger::from_hasher(TRANSCRIPT_DOMAIN.to_vec(), Sha256);
    SpendConfig::new(pcs, challenger).with_ood_proof_of_work_bits(OOD_POW_BITS)
}

/// Configuration for verification (no randomness is drawn).
pub fn verifier_config() -> SpendConfig {
    make_config([0u8; 32], [1u8; 32])
}

/// Configuration for proving, seeded from operating-system entropy.
#[cfg(feature = "prover")]
pub fn prover_config() -> Result<SpendConfig, getrandom::Error> {
    let mut seeds = [0u8; 64];
    getrandom::fill(&mut seeds)?;
    let mut a = [0u8; 32];
    let mut b = [0u8; 32];
    a.copy_from_slice(&seeds[..32]);
    b.copy_from_slice(&seeds[32..]);
    Ok(make_config(a, b))
}
