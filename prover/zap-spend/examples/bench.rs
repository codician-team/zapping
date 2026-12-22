//! Proof size and timing over several runs.
//! `cargo run --release --example bench -- 20` (add `--features parallel` for threads);
//! `-- 20 member` measures membership proofs.
use std::time::{Duration, Instant};

use zap_spend::{member, sha};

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
    let scope = sha::scope_hash(b"bench");
    let t: [u8; 20] = scope[..20].try_into().unwrap();
    let list = member::PublicInputs {
        root: sha::root_from_path(&sha::entry(&w.s, &w.rho), 0, &w.siblings),
        code: sha::code(&w.s, &t),
        t,
        m: sha::message_hash(&scope, b"message"),
    };
    let of_member = std::env::args().nth(2).as_deref() == Some("member");
    let prove = || {
        if of_member {
            member::prove(&w, &list).unwrap()
        } else {
            zap_spend::prove(&w, &p).unwrap()
        }
    };
    let verify = |proof: &[u8]| {
        if of_member {
            member::verify(&list, proof).unwrap()
        } else {
            zap_spend::verify(&p, proof).unwrap()
        }
    };
    // Warm-up.
    verify(&prove());
    let (mut tp, mut tv, mut sz) = (Vec::new(), Vec::new(), Vec::new());
    for _ in 0..runs {
        let t = Instant::now();
        let proof = prove();
        tp.push(t.elapsed());
        let t = Instant::now();
        verify(&proof);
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
