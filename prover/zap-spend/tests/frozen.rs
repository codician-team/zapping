//! The spend statement must not move: the live mint checks its proofs with a build made
//! earlier. With fixed seeds a proof is a function of the trace, the constraints and
//! their order, every parameter and the transcript, so one hash pins all of them.

#![cfg(not(feature = "parallel"))] // with threads, the proof-of-work search may find another nonce

use sha2::{Digest, Sha256};
use zap_spend::trace::{TraceInputs, generate_trace};
use zap_spend::{PROOF_VERSION, PublicInputs, SpendAir, Val, config, public_values, sha, verify};

/// Recorded on 22 December 2026 from the sources as they were before the member statement.
const SHA256_OF_PROOF: &str = "01a38ba13d7d621d4b851ee3fba6a6097cf97ea8612b3f397467ca94b9e5e53b";

#[test]
fn spend_proofs_are_byte_for_byte_what_they_were() {
    let mut siblings = sha::zero_hashes();
    for (i, s) in siblings.iter_mut().enumerate() {
        s[0] ^= i as u8;
    }
    let inp = TraceInputs {
        s: [0x11; 32],
        rho: [0x22; 32],
        c: [0x33; 32],
        d: 4,
        siblings: core::array::from_fn(|i| siblings[i]),
        index: 0x5a5a5,
    };
    let cm = sha::commitment(inp.d, &inp.s, &inp.rho, &inp.c);
    let p = PublicInputs {
        root: sha::root_from_path(&cm, inp.index, &inp.siblings),
        nf: sha::nullifier(&inp.s),
        d: inp.d,
        c: inp.c,
        m: [0x5a; 32],
    };
    let config = config::make_config([7; 32], [9; 32]);
    let trace = generate_trace::<Val>(&inp);
    let proof = p3_uni_stark::prove(&config, &SpendAir::<Val>::new(), trace, &public_values(&p)).unwrap();
    let mut bytes = vec![PROOF_VERSION];
    bytes.extend(postcard::to_allocvec(&proof).unwrap());
    verify(&p, &bytes).unwrap();
    let hash: String = Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect();
    assert_eq!((bytes.len(), hash.as_str()), (144_277, SHA256_OF_PROOF));
}
