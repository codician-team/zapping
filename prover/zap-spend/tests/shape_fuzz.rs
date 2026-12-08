//! Structural fuzzing of the verifier: proofs whose vectors are shortened, lengthened
//! or emptied must be rejected with an error, never accepted and never by a panic
//! (a panic traps in WebAssembly).

mod common;

use std::sync::atomic::{AtomicUsize, Ordering};

use serde_json::Value;
use zap_spend::{PROOF_VERSION, SpendConfig, prove, verify};

static PANICS: AtomicUsize = AtomicUsize::new(0);

fn arrays(v: &Value, path: &mut Vec<usize>, out: &mut Vec<Vec<usize>>) {
    match v {
        Value::Array(a) => {
            out.push(path.clone());
            for (i, x) in a.iter().enumerate() {
                path.push(i);
                arrays(x, path, out);
                path.pop();
            }
        }
        Value::Object(o) => {
            for (i, (_, x)) in o.iter().enumerate() {
                path.push(i);
                arrays(x, path, out);
                path.pop();
            }
        }
        _ => {}
    }
}

fn at<'a>(v: &'a mut Value, path: &[usize]) -> &'a mut Value {
    let mut cur = v;
    for &i in path {
        cur = match cur {
            Value::Array(a) => &mut a[i],
            Value::Object(o) => o.iter_mut().nth(i).unwrap().1,
            _ => unreachable!(),
        };
    }
    cur
}

#[test]
fn reshaped_proofs_are_rejected_without_panics() {
    let (w, p) = common::random_case(77);
    let bytes = prove(&w, &p).unwrap();
    let proof: p3_uni_stark::Proof<SpendConfig> = postcard::from_bytes(&bytes[1..]).unwrap();
    let json = serde_json::to_value(&proof).unwrap();
    let mut paths = Vec::new();
    arrays(&json, &mut Vec::new(), &mut paths);
    eprintln!("{} arrays in the proof", paths.len());

    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(|_| {
        PANICS.fetch_add(1, Ordering::Relaxed);
    }));
    let mut tried = 0;
    let mut accepted = 0;
    // Every array: drop the last element, repeat it, empty it. Sample big trees.
    let step = (paths.len() / 3000).max(1);
    for path in paths.iter().step_by(step) {
        for op in 0..3 {
            let mut j = json.clone();
            let Value::Array(a) = at(&mut j, path) else {
                unreachable!()
            };
            match op {
                0 if !a.is_empty() => {
                    a.pop();
                }
                1 if !a.is_empty() => {
                    let x = a.last().unwrap().clone();
                    a.push(x);
                }
                2 if !a.is_empty() => a.clear(),
                _ => continue,
            }
            // Mutations that no longer fit the types (e.g. fixed-size digests) cannot be
            // encoded as a proof; skip them.
            let Ok(mutated) = serde_json::from_value::<p3_uni_stark::Proof<SpendConfig>>(j) else {
                continue;
            };
            let mut enc = vec![PROOF_VERSION];
            enc.extend(postcard::to_allocvec(&mutated).unwrap());
            tried += 1;
            if verify(&p, &enc).is_ok() {
                accepted += 1;
            }
        }
    }
    std::panic::set_hook(prev);
    let panics = PANICS.load(Ordering::Relaxed);
    eprintln!("{tried} reshaped proofs, {accepted} accepted, {panics} verifier panics");
    assert!(tried > 100);
    assert_eq!(accepted, 0);
    assert_eq!(panics, 0, "the verifier panicked on a reshaped proof");
}
