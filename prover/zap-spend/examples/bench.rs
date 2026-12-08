//! Proof size and timing over several runs.
//! `cargo run --release --example bench -- 20` (add `--features parallel` for threads).
use std::time::{Duration, Instant};

fn main() {
    let runs: usize = std::env::args().nth(1).and_then(|s| s.parse().ok()).unwrap_or(10);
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
        m: [0x5a; 32],
    };
    // Warm-up.
    let proof = zap_spend::prove(&w, &p).unwrap();
    zap_spend::verify(&p, &proof).unwrap();
    let (mut tp, mut tv, mut sz) = (Vec::new(), Vec::new(), Vec::new());
    for _ in 0..runs {
        let t = Instant::now();
        let proof = zap_spend::prove(&w, &p).unwrap();
        tp.push(t.elapsed());
        let t = Instant::now();
        zap_spend::verify(&p, &proof).unwrap();
        tv.push(t.elapsed());
        sz.push(proof.len());
    }
    let med = |v: &mut Vec<Duration>| {
        v.sort();
        v[v.len() / 2]
    };
    sz.sort();
    println!(
        "runs {runs}: prove median {:?} (min {:?}), verify median {:?}, proof bytes min {} median {} max {}",
        med(&mut tp),
        tp[0],
        med(&mut tv),
        sz[0],
        sz[sz.len() / 2],
        sz[sz.len() - 1]
    );
}
