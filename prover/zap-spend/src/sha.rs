//! Native SHA-256 and the Zapping hashing rules (mirrors `site/js/core.js`).
//!
//! The commitment, nullifier and node hashes here use the `sha2` crate, which is
//! independent of the hand-written compression function below. The trace generator
//! uses the hand-written one because it needs every intermediate value; tests check
//! that the two agree.

use sha2::{Digest, Sha256};

/// Tree depth used by the mint (`DEPTH` in core.js).
pub const DEPTH: usize = 20;

/// Round constants, FIPS 180-4 section 4.2.2.
pub const K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
    0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
    0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
    0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
    0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
    0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
    0xc67178f2,
];

/// Initial hash value, FIPS 180-4 section 5.3.3.
pub const IV: [u32; 8] = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
];

/// The 8-byte tags, as big-endian words.
pub const TAG_ZAP: u32 = u32::from_be_bytes(*b"zap/");
pub const TAG_NOTE: u32 = u32::from_be_bytes(*b"note");
pub const TAG_NULL: u32 = u32::from_be_bytes(*b"null");
pub const TAG_NODE: u32 = u32::from_be_bytes(*b"node");
/// First padding word after a message that ends on a word boundary.
pub const PAD: u32 = 0x8000_0000;
/// Message lengths in bits, the last padding word of each hash.
pub const LEN_NF_BITS: u32 = 40 * 8; // "zap/null" || s
pub const LEN_CM_BITS: u32 = 112 * 8; // "zap/note" || d || s || rho || c
pub const LEN_NODE_BITS: u32 = 72 * 8; // "zap/node" || left || right
pub const LEN_CODE_BITS: u32 = 52 * 8; // s || t

/// `SHA256("zap/memb")` as big-endian words: the condition field of every list entry.
pub const MEMBER_CONDITION: [u32; 8] = [
    0x06d1c037, 0xa442a4be, 0x38c1d8e9, 0x50afd025, 0x0eb204ba, 0x3dd7df65, 0x908f0f9d, 0x129fcac1,
];

#[inline]
pub const fn big_sigma0(x: u32) -> u32 {
    x.rotate_right(2) ^ x.rotate_right(13) ^ x.rotate_right(22)
}
#[inline]
pub const fn big_sigma1(x: u32) -> u32 {
    x.rotate_right(6) ^ x.rotate_right(11) ^ x.rotate_right(25)
}
#[inline]
pub const fn small_sigma0(x: u32) -> u32 {
    x.rotate_right(7) ^ x.rotate_right(18) ^ (x >> 3)
}
#[inline]
pub const fn small_sigma1(x: u32) -> u32 {
    x.rotate_right(17) ^ x.rotate_right(19) ^ (x >> 10)
}
#[inline]
pub const fn ch(e: u32, f: u32, g: u32) -> u32 {
    (e & f) ^ (!e & g)
}
#[inline]
pub const fn maj(a: u32, b: u32, c: u32) -> u32 {
    (a & b) ^ (a & c) ^ (b & c)
}

/// Message schedule extended to 80 words with the same recurrence.
///
/// Words 64..80 are not part of SHA-256; the trace computes them anyway because the
/// schedule constraint is applied on every row of a compression (see `air.rs`).
pub fn schedule80(block: &[u32; 16]) -> [u32; 80] {
    let mut w = [0u32; 80];
    w[..16].copy_from_slice(block);
    for t in 16..80 {
        w[t] = small_sigma1(w[t - 2])
            .wrapping_add(w[t - 7])
            .wrapping_add(small_sigma0(w[t - 15]))
            .wrapping_add(w[t - 16]);
    }
    w
}

/// The SHA-256 compression function (one 64-byte block).
pub fn compress(state: [u32; 8], block: &[u32; 16]) -> [u32; 8] {
    let w = schedule80(block);
    let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = state;
    for t in 0..64 {
        let t1 = h
            .wrapping_add(big_sigma1(e))
            .wrapping_add(ch(e, f, g))
            .wrapping_add(K[t])
            .wrapping_add(w[t]);
        let t2 = big_sigma0(a).wrapping_add(maj(a, b, c));
        h = g;
        g = f;
        f = e;
        e = d.wrapping_add(t1);
        d = c;
        c = b;
        b = a;
        a = t1.wrapping_add(t2);
    }
    [
        state[0].wrapping_add(a),
        state[1].wrapping_add(b),
        state[2].wrapping_add(c),
        state[3].wrapping_add(d),
        state[4].wrapping_add(e),
        state[5].wrapping_add(f),
        state[6].wrapping_add(g),
        state[7].wrapping_add(h),
    ]
}

/// 32 bytes as eight big-endian words.
pub fn words(bytes: &[u8; 32]) -> [u32; 8] {
    core::array::from_fn(|i| u32::from_be_bytes(bytes[4 * i..4 * i + 4].try_into().unwrap()))
}

/// Eight words as 32 big-endian bytes.
pub fn bytes(words: &[u32; 8]) -> [u8; 32] {
    let mut out = [0u8; 32];
    for (i, w) in words.iter().enumerate() {
        out[4 * i..4 * i + 4].copy_from_slice(&w.to_be_bytes());
    }
    out
}

fn sha256(parts: &[&[u8]]) -> [u8; 32] {
    let mut h = Sha256::new();
    for p in parts {
        h.update(p);
    }
    h.finalize().into()
}

/// `cm = SHA256("zap/note" || u64be(d) || s || rho || c)`.
pub fn commitment(d: u64, s: &[u8; 32], rho: &[u8; 32], c: &[u8; 32]) -> [u8; 32] {
    sha256(&[b"zap/note", &d.to_be_bytes(), s, rho, c])
}

/// `nf = SHA256("zap/null" || s)`.
pub fn nullifier(s: &[u8; 32]) -> [u8; 32] {
    sha256(&[b"zap/null", s])
}

/// The commitment on a membership list: a note of denomination 0, which the mint does not
/// have, whose condition is the constant `SHA256("zap/memb")`.
pub fn entry(s: &[u8; 32], rho: &[u8; 32]) -> [u8; 32] {
    commitment(0, s, rho, &bytes(&MEMBER_CONDITION))
}

/// The one-time code of a list entry in one scope, `code = SHA256(s || t)`.
///
/// 52 bytes, always: `s` and `t` have fixed lengths and no tag. `SOUNDNESS.md`, section 12
/// says why nothing else in the system can be mistaken for it.
pub fn code(s: &[u8; 32], t: &[u8; 20]) -> [u8; 32] {
    sha256(&[s, t])
}

/// `SHA256("zap/scop" || u64be(len) || scope)`. The scope tag `t` is its first 20 bytes.
pub fn scope_hash(scope: &[u8]) -> [u8; 32] {
    sha256(&[b"zap/scop", &(scope.len() as u64).to_be_bytes(), scope])
}

/// What a membership proof signs:
/// `m = SHA256("zap/sign" || scope hash (all 32 bytes) || u64be(len) || message)`.
pub fn message_hash(scope_hash: &[u8; 32], message: &[u8]) -> [u8; 32] {
    sha256(&[b"zap/sign", scope_hash, &(message.len() as u64).to_be_bytes(), message])
}

/// The two values behind an entry, from the one secret its owner keeps:
/// `s = SHA256("zap/iden" || u64be(0) || secret)` and `rho` the same with `u64be(1)`.
pub fn identity_values(secret: &[u8; 32]) -> ([u8; 32], [u8; 32]) {
    let part = |n: u64| sha256(&[b"zap/iden", &n.to_be_bytes(), secret]);
    (part(0), part(1))
}

/// `node = SHA256("zap/node" || left || right)`.
pub fn node(left: &[u8; 32], right: &[u8; 32]) -> [u8; 32] {
    sha256(&[b"zap/node", left, right])
}

/// Zero-subtree hashes: `Z[0]` = 32 zero bytes, `Z[i+1] = node(Z[i], Z[i])`.
pub fn zero_hashes() -> [[u8; 32]; DEPTH + 1] {
    let mut z = [[0u8; 32]; DEPTH + 1];
    for i in 0..DEPTH {
        z[i + 1] = node(&z[i], &z[i]);
    }
    z
}

/// Root reached from `leaf` at `index` with the given siblings.
///
/// Bit `i` of `index` (LSB first) set means the running node is the right child at level `i`.
pub fn root_from_path(leaf: &[u8; 32], index: u32, siblings: &[[u8; 32]; DEPTH]) -> [u8; 32] {
    let mut cur = *leaf;
    for (i, sib) in siblings.iter().enumerate() {
        cur = if (index >> i) & 1 == 1 {
            node(sib, &cur)
        } else {
            node(&cur, sib)
        };
    }
    cur
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unhex(s: &str) -> [u8; 32] {
        let mut out = [0u8; 32];
        for i in 0..32 {
            out[i] = u8::from_str_radix(&s[2 * i..2 * i + 2], 16).unwrap();
        }
        out
    }

    /// Hand-written compression against `sha2` on the message shapes we prove.
    #[test]
    fn compress_matches_sha2() {
        let s = [0x11u8; 32];
        let rho = [0x22u8; 32];
        let c = [0x33u8; 32];
        // nullifier: one block
        let mut blk = [0u32; 16];
        blk[0] = TAG_ZAP;
        blk[1] = TAG_NULL;
        blk[2..10].copy_from_slice(&words(&s));
        blk[10] = PAD;
        blk[15] = LEN_NF_BITS;
        assert_eq!(bytes(&compress(IV, &blk)), nullifier(&s));
        // commitment: two blocks
        let d: u64 = 0x0102_0304_0506_0708;
        let mut b1 = [0u32; 16];
        b1[0] = TAG_ZAP;
        b1[1] = TAG_NOTE;
        b1[2] = (d >> 32) as u32;
        b1[3] = d as u32;
        b1[4..12].copy_from_slice(&words(&s));
        b1[12..16].copy_from_slice(&words(&rho)[..4]);
        let mut b2 = [0u32; 16];
        b2[0..4].copy_from_slice(&words(&rho)[4..]);
        b2[4..12].copy_from_slice(&words(&c));
        b2[12] = PAD;
        b2[15] = LEN_CM_BITS;
        let st = compress(compress(IV, &b1), &b2);
        assert_eq!(bytes(&st), commitment(d, &s, &rho, &c));
        // one-time code of a list entry: one block, no tag
        let t: [u8; 20] = core::array::from_fn(|i| 0x40 + i as u8);
        let mut blk = [0u32; 16];
        blk[0..8].copy_from_slice(&words(&s));
        for j in 0..5 {
            blk[8 + j] = u32::from_be_bytes(t[4 * j..4 * j + 4].try_into().unwrap());
        }
        blk[13] = PAD;
        blk[15] = LEN_CODE_BITS;
        assert_eq!(bytes(&compress(IV, &blk)), code(&s, &t));
    }

    /// The constant in the statement is the hash it claims to be.
    #[test]
    fn member_condition_is_its_hash() {
        assert_eq!(bytes(&MEMBER_CONDITION), sha256(&[b"zap/memb"]));
        let (s, rho) = ([1u8; 32], [2u8; 32]);
        assert_eq!(entry(&s, &rho), commitment(0, &s, &rho, &sha256(&[b"zap/memb"])));
    }

    /// The test vectors from `site/js/core.js`.
    #[test]
    fn core_js_vectors() {
        let s = [0x11u8; 32];
        let rho = [0x22u8; 32];
        let c = [0u8; 32];
        let cm = commitment(4, &s, &rho, &c);
        assert_eq!(
            cm,
            unhex("18da8507d2050d748b747a8c46cfc535a06278e5638f0c0c352387d49ff3b904")
        );
        assert_eq!(
            nullifier(&s),
            unhex("18c26c0845b88f89916d15062aeb766514a3dff19ee7139fb4a23c865850c046")
        );
        let z = zero_hashes();
        assert_eq!(
            z[DEPTH],
            unhex("7516103550e547ba611618348ddcf1ef64de43a36bfe33c26a314c7c84cc6065")
        );
        let sib: [[u8; 32]; DEPTH] = core::array::from_fn(|i| z[i]);
        assert_eq!(
            root_from_path(&cm, 0, &sib),
            unhex("62f7fd4e06a1a02da90e2356f5cab54d247fb4587f84e2402fd2003ea5d5ca7f")
        );
    }
}
