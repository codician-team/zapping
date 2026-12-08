//! Prints Plonky3's tracing spans with their durations for one proof.
//! `cargo run --release --example profile [--features parallel]`
use tracing_subscriber::fmt::format::FmtSpan;

fn main() {
    tracing_subscriber::fmt()
        .with_span_events(FmtSpan::CLOSE)
        .with_max_level(tracing::Level::DEBUG)
        .with_target(false)
        .init();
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
    for _ in 0..2 {
        let t = std::time::Instant::now();
        let proof = zap_spend::prove(&w, &p).unwrap();
        eprintln!("prove: {:?}, {} bytes", t.elapsed(), proof.len());
        let t = std::time::Instant::now();
        zap_spend::verify(&p, &proof).unwrap();
        eprintln!("verify: {:?}", t.elapsed());
    }
}
