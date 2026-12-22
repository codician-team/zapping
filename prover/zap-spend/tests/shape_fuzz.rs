//! Structural fuzzing of the verifier: proofs whose vectors are shortened, lengthened
//! or emptied must be rejected with an error, never accepted and never by a panic
//! (a panic traps in WebAssembly).

mod common;

use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

use serde_json::Value;
use zap_spend::{MemberConfig, SpendConfig, member};

static PANICS: AtomicUsize = AtomicUsize::new(0);
/// The panic hook and the count above belong to one test at a time.
static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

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
    let proof = zap_spend::prove(&w, &p).unwrap();
    fuzz::<SpendConfig>(&proof, |bad| zap_spend::verify(&p, bad).is_ok());
}

#[test]
fn reshaped_membership_proofs_are_rejected_without_panics() {
    let (w, p) = common::random_member(77);
    let proof = member::prove(&w, &p).unwrap();
    fuzz::<MemberConfig>(&proof, |bad| member::verify(&p, bad).is_ok());
}

fn fuzz<C: p3_uni_stark::StarkGenericConfig>(bytes: &[u8], verifies: impl Fn(&[u8]) -> bool)
where
    p3_uni_stark::Proof<C>: serde::Serialize + serde::de::DeserializeOwned,
{
    let _alone = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    assert!(verifies(bytes));
    PANICS.store(0, Ordering::Relaxed);
    let proof: p3_uni_stark::Proof<C> = postcard::from_bytes(&bytes[1..]).unwrap();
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
            let Ok(mutated) = serde_json::from_value::<p3_uni_stark::Proof<C>>(j) else {
                continue;
            };
            let mut enc = vec![bytes[0]];
            enc.extend(postcard::to_allocvec(&mutated).unwrap());
            tried += 1;
            if verifies(&enc) {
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
