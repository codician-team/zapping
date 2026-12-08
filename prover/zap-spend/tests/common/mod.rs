#![allow(dead_code)]

use rand::rngs::ChaCha20Rng;
use rand::{Rng, SeedableRng};
use zap_spend::sha;
use zap_spend::{DEPTH, PublicInputs, Witness};

pub fn unhex32(s: &str) -> [u8; 32] {
    assert_eq!(s.len(), 64);
    let mut out = [0u8; 32];
    for i in 0..32 {
        out[i] = u8::from_str_radix(&s[2 * i..2 * i + 2], 16).unwrap();
    }
    out
}

/// The core.js test vector: s = 0x11.., rho = 0x22.., c = 0, d = 4, sole leaf at index 0.
pub fn vector_case() -> (Witness, PublicInputs) {
    let z = sha::zero_hashes();
    let w = Witness {
        s: [0x11; 32],
        rho: [0x22; 32],
        siblings: core::array::from_fn(|i| z[i]),
        index: 0,
    };
    let p = PublicInputs {
        root: unhex32("62f7fd4e06a1a02da90e2356f5cab54d247fb4587f84e2402fd2003ea5d5ca7f"),
        nf: unhex32("18c26c0845b88f89916d15062aeb766514a3dff19ee7139fb4a23c865850c046"),
        d: 4,
        c: [0u8; 32],
        m: [0x5a; 32],
    };
    (w, p)
}

/// A random note at a random position under random siblings.
pub fn random_case(seed: u64) -> (Witness, PublicInputs) {
    let mut rng = ChaCha20Rng::seed_from_u64(seed);
    let mut b32 = || {
        let mut x = [0u8; 32];
        rng.fill_bytes(&mut x);
        x
    };
    let s = b32();
    let rho = b32();
    let c = b32();
    let m = b32();
    let siblings: [[u8; 32]; DEPTH] = core::array::from_fn(|_| b32());
    let mut rng2 = ChaCha20Rng::seed_from_u64(seed ^ 0x9e37_79b9);
    let index = rng2.next_u32() & ((1 << DEPTH) - 1);
    let d = 1u64 << (rng2.next_u32() % 7);
    let cm = sha::commitment(d, &s, &rho, &c);
    let root = sha::root_from_path(&cm, index, &siblings);
    let w = Witness {
        s,
        rho,
        siblings,
        index,
    };
    let p = PublicInputs {
        root,
        nf: sha::nullifier(&s),
        d,
        c,
        m,
    };
    (w, p)
}

/// Extreme values: d = 2^64 - 1, last leaf position, all-ones bytes everywhere.
pub fn extreme_case() -> (Witness, PublicInputs) {
    let s = [0xff; 32];
    let rho = [0xff; 32];
    let c = [0xff; 32];
    let siblings = [[0xff; 32]; DEPTH];
    let index = (1u32 << DEPTH) - 1;
    let d = u64::MAX;
    let cm = sha::commitment(d, &s, &rho, &c);
    let root = sha::root_from_path(&cm, index, &siblings);
    (
        Witness {
            s,
            rho,
            siblings,
            index,
        },
        PublicInputs {
            root,
            nf: sha::nullifier(&s),
            d,
            c,
            m: [0xff; 32],
        },
    )
}

/// All-zero values at position 0 (d = 0 is not a denomination, but the relation allows it).
pub fn zero_case() -> (Witness, PublicInputs) {
    let z = [0u8; 32];
    let siblings = [[0u8; 32]; DEPTH];
    let cm = sha::commitment(0, &z, &z, &z);
    let root = sha::root_from_path(&cm, 0, &siblings);
    (
        Witness {
            s: z,
            rho: z,
            siblings,
            index: 0,
        },
        PublicInputs {
            root,
            nf: sha::nullifier(&z),
            d: 0,
            c: z,
            m: z,
        },
    )
}
