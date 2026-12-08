//! Where the bytes of a proof go. `cargo run --release --example breakdown`
fn main() {
    let z = zap_spend::sha::zero_hashes();
    let w = zap_spend::Witness {
        s: [0x11; 32],
        rho: [0x22; 32],
        siblings: core::array::from_fn(|i| z[i]),
        index: 0,
    };
    let cm = zap_spend::sha::commitment(4, &w.s, &w.rho, &[0; 32]);
    let p = zap_spend::PublicInputs {
        root: zap_spend::sha::root_from_path(&cm, 0, &w.siblings),
        nf: zap_spend::sha::nullifier(&w.s),
        d: 4,
        c: [0; 32],
        m: [0; 32],
    };
    let bytes = zap_spend::prove(&w, &p).unwrap();
    let proof: p3_uni_stark::Proof<zap_spend::SpendConfig> = postcard::from_bytes(&bytes[1..]).unwrap();
    println!("total {} bytes", bytes.len());
    println!(
        "  commitments      {}",
        postcard::to_allocvec(&proof.commitments).unwrap().len()
    );
    println!(
        "  out-of-domain openings {}",
        postcard::to_allocvec(&proof.opened_values).unwrap().len()
    );
    println!(
        "  PCS opening proof (FRI + query openings) {}",
        postcard::to_allocvec(&proof.opening_proof).unwrap().len()
    );
}
