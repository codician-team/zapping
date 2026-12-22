//! The heist's key finder: parallel Pollard rho on a toy curve shaped like
//! secp256k1, compiled to WebAssembly for the browser.
//!
//! A toy mint publishes K = kG. This module searches for k by walking many
//! pseudo-random paths through the curve's points until two of them land on
//! the same point. Each step adds one of 64 fixed points M_j = c_j G + d_j K,
//! chosen by the current point's x-coordinate (an "r-adding walk"), so every
//! point on a walk is known as a G + b K for known a, b. When two walks meet,
//! a G + b K = a' G + b' K, and k = (a - a') / (b' - b) mod n.
//!
//! Walks never report every point. They report only "distinguished" points,
//! whose x-coordinate ends in a run of zero bits, and keep walking. Two walks
//! that meet share every later point, so they soon report the same
//! distinguished point; the page collects those and does the algebra. All
//! threads use the same 64 points (from a shared seed), so walks on different
//! threads can meet as well.
//!
//! One step is one affine point addition. A thread moves all of its walks one
//! step at a time and shares a single field inversion among them
//! (Montgomery's trick), so a step costs about six multiplications. Field
//! elements are kept in Montgomery form in one u64, which needs p < 2^64:
//! the toy curves are 32 to 64 bits. Real curves are 256 bits, where the
//! same search would take longer than the age of the universe; this module
//! shows the method, not a threat to secp256k1 today.
//!
//! The interface is plain memory and five exported functions, no bindings:
//! write the inputs at `params()`, call `setup()`, then call `run(rounds)`
//! repeatedly and read `found()` records of seven u64s at `out()`.
#![cfg_attr(not(test), no_std)]

use core::ptr::addr_of_mut;

/// Number of fixed points in the r-adding walk. Teske found 20 already walks
/// almost like a random mapping; 64 costs nothing and is closer still.
const R: usize = 64;
/// Most walks one thread can run.
pub const MAX_WALKS: usize = 2048;
/// Most distinguished points `run` returns at once.
const MAX_OUT: usize = 4096;
/// u64 fields per distinguished-point record.
pub const REC: usize = 7;
const M32: u64 = 0xffff_ffff;

// ------------------------------------------------------------------ F_p

/// The field F_p with elements in Montgomery form: a is stored as aR mod p,
/// with R = 2^64. Works for any odd p < 2^64.
#[derive(Clone, Copy)]
struct Fp {
    p: u64,
    pinv: u64, // p^-1 mod 2^64
    one: u64,  // R mod p
    r2: u64,   // R^2 mod p
    r3: u64,   // R^3 mod p
}

/// Full 64 x 64 -> 128-bit product as (low, high). WebAssembly has no
/// widening multiply, so it is built from four 32 x 32 -> 64 products.
#[inline(always)]
fn wide(a: u64, b: u64) -> (u64, u64) {
    let (a0, a1, b0, b1) = (a & M32, a >> 32, b & M32, b >> 32);
    let p00 = a0 * b0;
    let p01 = a0 * b1;
    let p10 = a1 * b0;
    let p11 = a1 * b1;
    let mid = (p00 >> 32) + (p01 & M32) + (p10 & M32);
    ((mid << 32) | (p00 & M32), p11 + (p01 >> 32) + (p10 >> 32) + (mid >> 32))
}

impl Fp {
    const ZERO: Fp = Fp { p: 0, pinv: 0, one: 0, r2: 0, r3: 0 };

    fn new(p: u64) -> Fp {
        // Newton's iteration doubles the correct low bits each time: 3, 6,
        // 12, 24, 48, 96.
        let mut inv = p;
        for _ in 0..5 {
            inv = inv.wrapping_mul(2u64.wrapping_sub(p.wrapping_mul(inv)));
        }
        let one = 0u64.wrapping_sub(p) % p; // 2^64 mod p
        let mut f = Fp { p, pinv: inv, one, r2: 0, r3: 0 };
        let mut r2 = one;
        for _ in 0..64 {
            r2 = f.add(r2, r2);
        }
        f.r2 = r2;
        f.r3 = f.mul(r2, r2);
        f
    }

    #[inline(always)]
    fn add(&self, a: u64, b: u64) -> u64 {
        let (s, carry) = a.overflowing_add(b);
        let (d, borrow) = s.overflowing_sub(self.p);
        if carry || !borrow { d } else { s }
    }

    #[inline(always)]
    fn sub(&self, a: u64, b: u64) -> u64 {
        let (d, borrow) = a.overflowing_sub(b);
        if borrow { d.wrapping_add(self.p) } else { d }
    }

    /// Montgomery product: aR * bR -> abR. With m = lo * p^-1 mod 2^64, the
    /// low word of m p equals the low word of ab, so (ab - mp) / 2^64 is just
    /// the difference of the high words, in (-p, p).
    #[inline(always)]
    fn mul(&self, a: u64, b: u64) -> u64 {
        let (lo, hi) = wide(a, b);
        let m = lo.wrapping_mul(self.pinv);
        let (_, mh) = wide(m, self.p);
        let (r, borrow) = hi.overflowing_sub(mh);
        if borrow { r.wrapping_add(self.p) } else { r }
    }

    fn to_mont(&self, a: u64) -> u64 {
        self.mul(a % self.p, self.r2)
    }

    fn from_mont(&self, a: u64) -> u64 {
        self.mul(a, 1)
    }

    /// a^-1 for a != 0, by the binary GCD algorithm in the branch-free form
    /// of Pornin ("Optimized Binary GCD for Modular Inversion", 2020, alg. 1):
    /// invariants x = u * a and y = v * a (mod p); each round makes x even
    /// and halves it, and after 2 * 64 rounds y = gcd = 1, so v = 1 / a.
    /// It is plain arithmetic on the Montgomery form, so the result is
    /// (aR)^-1 and one product with R^3 turns it into a^-1 R. About four
    /// times faster here than Fermat's a^(p-2).
    #[inline(never)]
    fn inv(&self, a: u64) -> u64 {
        let p = self.p;
        let half = (p >> 1) + 1; // (p + 1) / 2, the inverse of 2
        let (mut x, mut y, mut u, mut v) = (a, p, 1u64, 0u64);
        for _ in 0..128 {
            let odd = x & 1 == 1;
            if odd && x < y {
                core::mem::swap(&mut x, &mut y);
                core::mem::swap(&mut u, &mut v);
            }
            if odd {
                x -= y;
                u = self.sub(u, v);
            }
            x >>= 1;
            u = (u >> 1) + if u & 1 == 1 { half } else { 0 };
        }
        self.mul(v, self.r3)
    }
}

/// a + b mod n for a, b < n < 2^64.
#[inline(always)]
fn add_mod(a: u64, b: u64, n: u64) -> u64 {
    let (s, carry) = a.overflowing_add(b);
    let (d, borrow) = s.overflowing_sub(n);
    if carry || !borrow { d } else { s }
}

// ------------------------------------------------------------------ points

/// Affine point in Montgomery form, or infinity.
#[derive(Clone, Copy)]
struct Aff {
    x: u64,
    y: u64,
    inf: bool,
}

const INF: Aff = Aff { x: 0, y: 0, inf: true };

impl Aff {
    const ZERO: Aff = Aff { x: 0, y: 0, inf: false };
}

/// Jacobian point (X / Z^2, Y / Z^3); Z = 0 is infinity. Used only to set up
/// the fixed points and the walks' starts, without an inversion per step.
#[derive(Clone, Copy)]
struct Jac {
    x: u64,
    y: u64,
    z: u64,
}

const JINF: Jac = Jac { x: 0, y: 0, z: 0 };

/// 2P on y^2 = x^3 + b (formula dbl-2009-l).
fn jdbl(f: &Fp, p: Jac) -> Jac {
    if p.z == 0 || p.y == 0 {
        return JINF;
    }
    let a = f.mul(p.x, p.x);
    let b = f.mul(p.y, p.y);
    let c = f.mul(b, b);
    let t = f.add(p.x, b);
    let d = f.sub(f.sub(f.mul(t, t), a), c);
    let d = f.add(d, d);
    let e = f.add(f.add(a, a), a);
    let x3 = f.sub(f.mul(e, e), f.add(d, d));
    let c2 = f.add(c, c);
    let c4 = f.add(c2, c2);
    let y3 = f.sub(f.mul(e, f.sub(d, x3)), f.add(c4, c4));
    let z3 = f.mul(p.y, p.z);
    Jac { x: x3, y: y3, z: f.add(z3, z3) }
}

/// P + Q with Q affine (formula madd-2007-bl), with every special case.
fn jmadd(f: &Fp, p: Jac, q: Aff) -> Jac {
    if q.inf {
        return p;
    }
    if p.z == 0 {
        return Jac { x: q.x, y: q.y, z: f.one };
    }
    let z1z1 = f.mul(p.z, p.z);
    let u2 = f.mul(q.x, z1z1);
    let s2 = f.mul(q.y, f.mul(p.z, z1z1));
    let h = f.sub(u2, p.x);
    let s = f.sub(s2, p.y);
    if h == 0 {
        return if s == 0 { jdbl(f, p) } else { JINF };
    }
    let hh = f.mul(h, h);
    let i = f.add(f.add(hh, hh), f.add(hh, hh));
    let j = f.mul(h, i);
    let r = f.add(s, s);
    let v = f.mul(p.x, i);
    let x3 = f.sub(f.sub(f.mul(r, r), j), f.add(v, v));
    let yj = f.mul(p.y, j);
    let y3 = f.sub(f.mul(r, f.sub(v, x3)), f.add(yj, yj));
    let zh = f.add(p.z, h);
    let z3 = f.sub(f.sub(f.mul(zh, zh), z1z1), hh);
    Jac { x: x3, y: y3, z: z3 }
}

fn to_affine(f: &Fp, p: Jac) -> Aff {
    if p.z == 0 {
        return INF;
    }
    let zi = f.inv(p.z);
    let zi2 = f.mul(zi, zi);
    Aff { x: f.mul(p.x, zi2), y: f.mul(p.y, f.mul(zi2, zi)), inf: false }
}

// ------------------------------------------------------------------ state

struct State {
    input: [u64; 16],
    f: Fp,
    n: u64,
    nbits: u32,
    g: Aff,
    k: Aff,
    gk: Aff, // G + K, for Shamir's trick
    // The fixed points M_j = c_j G + d_j K of the r-adding walk.
    tx: [u64; R],
    ty: [u64; R],
    tc: [u64; R],
    td: [u64; R],
    walks: usize,
    mask: u64,    // a point is distinguished when x & mask == 0 (Montgomery form)
    max_len: u64, // a walk this long without a distinguished point starts afresh
    // Each walk: its point, its coefficients (point = a G + b K), the x of its
    // previous distinguished point or start, and the step count there.
    x: [u64; MAX_WALKS],
    y: [u64; MAX_WALKS],
    a: [u64; MAX_WALKS],
    b: [u64; MAX_WALKS],
    from: [u64; MAX_WALKS],
    last: [u64; MAX_WALKS],
    pre: [u64; MAX_WALKS], // running products for the shared inversion
    idx: [u8; MAX_WALKS],
    t: u64, // rounds done: every walk has taken t steps
    rng: u64,
    restarts: u32,
    out: [u64; MAX_OUT * REC],
    found: usize,
}

// All zeros, so it costs nothing in the .wasm file (setup fills it in).
static mut S: State = State {
    input: [0; 16],
    f: Fp::ZERO,
    n: 0,
    nbits: 0,
    g: Aff::ZERO,
    k: Aff::ZERO,
    gk: Aff::ZERO,
    tx: [0; R],
    ty: [0; R],
    tc: [0; R],
    td: [0; R],
    walks: 0,
    mask: 0,
    max_len: 0,
    x: [0; MAX_WALKS],
    y: [0; MAX_WALKS],
    a: [0; MAX_WALKS],
    b: [0; MAX_WALKS],
    from: [0; MAX_WALKS],
    last: [0; MAX_WALKS],
    pre: [0; MAX_WALKS],
    idx: [0; MAX_WALKS],
    t: 0,
    rng: 0,
    restarts: 0,
    out: [0; MAX_OUT * REC],
    found: 0,
};

/// The module's one state. WebAssembly here is single-threaded: each thread
/// of the search is its own worker with its own instance.
fn state() -> &'static mut State {
    unsafe { &mut *addr_of_mut!(S) }
}

/// splitmix64: a small, well-mixed generator. The randomness of the walks
/// only affects speed, never correctness, so it need not be cryptographic.
fn next(rng: &mut u64) -> u64 {
    *rng = rng.wrapping_add(0x9e37_79b9_7f4a_7c15);
    let mut z = *rng;
    z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    z ^ (z >> 31)
}

/// Uniform in [0, n), by rejection.
fn below(rng: &mut u64, n: u64, nbits: u32) -> u64 {
    let mask = if nbits >= 64 { u64::MAX } else { (1u64 << nbits) - 1 };
    loop {
        let r = next(rng) & mask;
        if r < n {
            return r;
        }
    }
}

/// aG + bK by Shamir's trick: one shared run of doublings.
fn lincomb(s: &State, a: u64, b: u64) -> Aff {
    let f = &s.f;
    let mut r = JINF;
    let top = 64 - (a | b).leading_zeros();
    let mut i = top;
    while i > 0 {
        i -= 1;
        r = jdbl(f, r);
        match ((a >> i) & 1, (b >> i) & 1) {
            (1, 1) => r = jmadd(f, r, s.gk),
            (1, 0) => r = jmadd(f, r, s.g),
            (0, 1) => r = jmadd(f, r, s.k),
            _ => {}
        }
    }
    to_affine(f, r)
}

/// Put walk w on a fresh random point a G + b K.
fn start_walk(s: &mut State, w: usize) {
    loop {
        let a = below(&mut s.rng, s.n, s.nbits);
        let b = below(&mut s.rng, s.n, s.nbits);
        let p = lincomb(s, a, b);
        if !p.inf {
            s.x[w] = p.x;
            s.y[w] = p.y;
            s.a[w] = a;
            s.b[w] = b;
            s.from[w] = s.f.from_mont(p.x);
            s.last[w] = s.t;
            return;
        }
    }
}

#[inline(always)]
fn pick(x: u64) -> usize {
    (x.wrapping_mul(0x9e37_79b9_7f4a_7c15) >> 58) as usize & (R - 1)
}

// ------------------------------------------------------------------ exports

/// Where to write the inputs before `setup`: p, n, Gx, Gy, Kx, Ky,
/// table seed, walk seed, walks, distinguishing bits (ten u64s).
#[no_mangle]
pub extern "C" fn params() -> *mut u64 {
    state().input.as_mut_ptr()
}

/// Read the inputs, build the fixed points from the table seed (the same on
/// every thread) and start the walks from the walk seed (different on each).
/// Returns 0, or 1 for unusable sizes, 2 for a point not on the curve.
#[no_mangle]
pub extern "C" fn setup() -> u32 {
    let s = state();
    let [p, n, gx, gy, kx, ky, table_seed, walk_seed, walks, dbits, ..] = s.input;
    if p < 5 || p & 1 == 0 || n < 3 || walks == 0 || walks > MAX_WALKS as u64 || dbits > 40 {
        return 1;
    }
    if gx >= p || gy >= p || kx >= p || ky >= p {
        return 2;
    }
    let f = Fp::new(p);
    s.f = f;
    s.n = n;
    s.nbits = 64 - n.leading_zeros();
    let seven = f.to_mont(7);
    let on_curve = |x: u64, y: u64| f.mul(y, y) == f.add(f.mul(f.mul(x, x), x), seven);
    s.g = Aff { x: f.to_mont(gx), y: f.to_mont(gy), inf: false };
    s.k = Aff { x: f.to_mont(kx), y: f.to_mont(ky), inf: false };
    if !on_curve(s.g.x, s.g.y) || !on_curve(s.k.x, s.k.y) {
        return 2;
    }
    s.gk = to_affine(&f, jmadd(&f, Jac { x: s.g.x, y: s.g.y, z: f.one }, s.k));

    // The fixed points. None may be infinity: adding it would stall a walk.
    s.rng = table_seed;
    for j in 0..R {
        loop {
            let c = below(&mut s.rng, n, s.nbits);
            let d = below(&mut s.rng, n, s.nbits);
            let m = lincomb(s, c, d);
            if !m.inf {
                s.tx[j] = m.x;
                s.ty[j] = m.y;
                s.tc[j] = c;
                s.td[j] = d;
                break;
            }
        }
    }

    s.walks = walks as usize;
    s.mask = (1u64 << dbits) - 1;
    s.max_len = 40u64 << dbits;
    s.t = 0;
    s.restarts = 0;
    s.found = 0;
    s.rng = walk_seed ^ 0x6865_6973_7400_0000; // "heist", so it differs from the table seed
    for w in 0..s.walks {
        start_walk(s, w);
    }
    0
}

/// Move every walk `rounds` steps, or fewer if the output fills up. Returns
/// the rounds done; each round is `walks` steps.
#[no_mangle]
pub extern "C" fn run(rounds: u32) -> u32 {
    let s = state();
    s.found = 0;
    let m = s.walks;
    let mut done = 0;
    while done < rounds && s.found + m <= MAX_OUT {
        if step_all(s) {
            // A walk sat on one of the fixed points, so its step was skipped.
            // That is about as likely as guessing the key; start it afresh.
            for w in 0..m {
                if s.tx[s.idx[w] as usize & (R - 1)] == s.x[w] {
                    s.restarts += 1;
                    start_walk(s, w);
                }
            }
        }
        done += 1;
    }
    // A walk with no distinguished point for 40 times the expected distance
    // may be going round a short cycle. Start it afresh too.
    for w in 0..m {
        if s.t - s.last[w] > s.max_len {
            s.restarts += 1;
            start_walk(s, w);
        }
    }
    done
}

/// Distinguished points found by the last `run`.
#[no_mangle]
pub extern "C" fn found() -> u32 {
    state().found as u32
}

/// The records: x, y, a, b (so that (x, y) = a G + b K), the x of the walk's
/// previous distinguished point or start, the steps since then, the walk.
/// Coordinates are plain numbers, not Montgomery form.
#[no_mangle]
pub extern "C" fn out() -> *const u64 {
    state().out.as_ptr()
}

/// Walks started afresh since `setup` (a health check; normally 0).
#[no_mangle]
pub extern "C" fn restarts() -> u32 {
    state().restarts
}

/// One round: every walk takes one step, P -> P + M_j. The slopes need
/// 1 / (x_j - x) for every walk; one inversion of their product serves all
/// (Montgomery's trick). Returns true if a walk sat on a fixed point.
#[inline(always)]
fn step_all(s: &mut State) -> bool {
    let f = s.f;
    let n = s.n;
    let mask = s.mask;
    let m = s.walks;
    let t1 = s.t + 1;
    let State { tx, ty, tc, td, x, y, a, b, from, last, pre, idx, out, found, .. } = s;
    let (xs, ys, pre, idx) = (&mut x[..m], &mut y[..m], &mut pre[..m], &mut idx[..m]);
    let (as_, bs, from, last) = (&mut a[..m], &mut b[..m], &mut from[..m], &mut last[..m]);

    let mut acc = f.one;
    let mut stuck = false;
    for i in 0..m {
        let j = pick(xs[i]);
        idx[i] = j as u8;
        let mut dx = f.sub(tx[j], xs[i]);
        if dx == 0 {
            dx = f.one;
            stuck = true;
        }
        pre[i] = acc;
        acc = f.mul(acc, dx);
    }
    let mut inv = f.inv(acc);
    for i in (0..m).rev() {
        let j = idx[i] as usize & (R - 1);
        let (x0, y0) = (xs[i], ys[i]);
        let dx = f.sub(tx[j], x0);
        if dx == 0 {
            continue;
        }
        let inv_i = f.mul(inv, pre[i]);
        inv = f.mul(inv, dx);
        let lam = f.mul(f.sub(ty[j], y0), inv_i);
        let x3 = f.sub(f.sub(f.mul(lam, lam), x0), tx[j]);
        let y3 = f.sub(f.mul(lam, f.sub(x0, x3)), y0);
        xs[i] = x3;
        ys[i] = y3;
        as_[i] = add_mod(as_[i], tc[j], n);
        bs[i] = add_mod(bs[i], td[j], n);
        if x3 & mask == 0 {
            let xn = f.from_mont(x3);
            let r = &mut out[*found * REC..*found * REC + REC];
            r[0] = xn;
            r[1] = f.from_mont(y3);
            r[2] = as_[i];
            r[3] = bs[i];
            r[4] = from[i];
            r[5] = t1 - last[i];
            r[6] = i as u64;
            *found += 1;
            from[i] = xn;
            last[i] = t1;
        }
    }
    s.t = t1;
    stuck
}

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

#[cfg(test)]
mod tests;
