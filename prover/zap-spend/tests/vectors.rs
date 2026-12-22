//! The shared test vectors of the member statement, `lib/vectors.json`. They were written
//! by `prover/member-vectors.mjs`, which uses Node's SHA-256 and shares no code with this
//! crate or with the package; `tests/lib.test.js` checks the same file from JavaScript.

mod common;

use serde_json::Value;
use zap_spend::member::{PublicInputs, check_witness, verify};
use zap_spend::statement::{Member, Statement};
use zap_spend::{DEPTH, Error, Witness, member, sha};

fn vectors() -> Value {
    serde_json::from_str(include_str!("../../../lib/vectors.json")).unwrap()
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn b32(v: &Value) -> [u8; 32] {
    common::unhex32(v.as_str().unwrap())
}

/// A text of the case, as UTF-8.
fn text<'a>(c: &'a Value, name: &str) -> &'a [u8] {
    c[name].as_str().unwrap().as_bytes()
}

/// Root of the list and the siblings of place `index`, built level by level.
fn tree(list: &[[u8; 32]], mut index: usize) -> ([u8; 32], [[u8; 32]; DEPTH]) {
    let empty = sha::zero_hashes();
    let mut level = list.to_vec();
    let siblings = core::array::from_fn(|i| {
        let at = |k: usize| level.get(k).copied().unwrap_or(empty[i]);
        let sibling = at(index ^ 1);
        let next = (0..level.len().div_ceil(2))
            .map(|k| sha::node(&at(2 * k), &at(2 * k + 1)))
            .collect();
        level = next;
        index >>= 1;
        sibling
    });
    (level[0], siblings)
}

/// Everything about one case, computed here.
fn derive(c: &Value) -> (Witness, PublicInputs) {
    let (s, rho) = sha::identity_values(&b32(&c["secret"]));
    let scope_hash = sha::scope_hash(text(c, "scope"));
    let t: [u8; 20] = scope_hash[..20].try_into().unwrap();
    let list: Vec<[u8; 32]> = c["list"].as_array().unwrap().iter().map(b32).collect();
    let entry = sha::entry(&s, &rho);
    let index = list.iter().position(|x| *x == entry).unwrap();
    let (root, siblings) = tree(&list, index);
    let w = Witness {
        s,
        rho,
        siblings,
        index: index as u32,
    };
    let p = PublicInputs {
        root,
        code: sha::code(&s, &t),
        t,
        m: sha::message_hash(&scope_hash, text(c, "message")),
    };
    for (name, value) in [
        ("s", &s[..]),
        ("rho", &rho),
        ("commitment", &entry),
        ("scopeHash", &scope_hash),
        ("t", &t),
        ("m", &p.m),
        ("code", &p.code),
        ("root", &root),
    ] {
        assert_eq!(c[name].as_str().unwrap(), hex(value), "{}: {name}", c["name"]);
    }
    assert_eq!(c["index"], index);
    (w, p)
}

#[test]
fn native_hashing_matches_the_vectors() {
    let v = vectors();
    assert_eq!(v["statement"].as_str().unwrap().as_bytes(), Member::TRANSCRIPT_DOMAIN);
    assert_eq!(b32(&v["condition"]), sha::bytes(&sha::MEMBER_CONDITION));
    assert_eq!(b32(&v["emptyRoot"]), sha::zero_hashes()[DEPTH]);
    let cases = v["cases"].as_array().unwrap();
    assert!(cases.len() >= 8);
    for c in cases {
        let (w, p) = derive(c);
        check_witness(&w, &p).unwrap();
    }
}

#[test]
fn paths_match_the_vectors() {
    let v = vectors();
    for p in v["paths"].as_array().unwrap() {
        let list: Vec<[u8; 32]> = p["siblings"].as_array().unwrap().iter().map(b32).collect();
        let index = p["index"].as_u64().unwrap() as u32;
        let root = sha::root_from_path(&b32(&p["commitment"]), index, &list.try_into().unwrap());
        assert_eq!(root, b32(&p["root"]), "{}", p["name"]);
    }
}

/// The proof in the file was made by the WebAssembly build; this crate, compiled for this
/// machine, accepts it, and accepts nothing else about it.
#[test]
fn the_proof_in_the_vectors_verifies() {
    let v = vectors();
    let proven = v["proof"]["case"].as_u64().unwrap() as usize;
    let proof = from_base64(v["proof"]["base64"].as_str().unwrap());
    assert_eq!(proof[0], member::PROOF_VERSION);
    for (i, c) in v["cases"].as_array().unwrap().iter().enumerate() {
        let (_, p) = derive(c);
        let r = verify(&p, &proof);
        if i == proven {
            r.unwrap();
        } else {
            assert!(matches!(r, Err(Error::Rejected(_))), "{}", c["name"]);
        }
    }
}

fn from_base64(s: &str) -> Vec<u8> {
    let alphabet = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let (mut out, mut acc, mut bits) = (Vec::new(), 0u32, 0);
    for c in s.bytes().filter(|&c| c != b'=') {
        acc = (acc << 6) | alphabet.iter().position(|&a| a == c).unwrap() as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
        }
    }
    out
}
