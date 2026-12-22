// Host-side checks of the arithmetic against slow, obviously-correct u128
// versions, and of the walks against the algebra they claim.
use super::*;
use std::collections::HashMap;
use std::sync::Mutex;

// The module has one global state, and tests run on several threads.
static LOCK: Mutex<()> = Mutex::new(());

// The toy curves of site/js/heist/curves.js: (p, n, Gx, Gy).
const CURVES: [(u64, u64, u64, u64); 5] = [
    (0xfffbedcb, 0xfffba5d7, 0x3, 0x27f77a20),
    (0xffffbff84b, 0xffffa1b393, 0x4, 0x655297514a),
    (0xfffffbfff29f, 0xfffffd2f3811, 0x1, 0xb7a1af133c1e),
    (0xffffffbffff74f, 0xffffffa6f0052b, 0x1, 0xa5c19e386fea14),
    (0xfffffffbffffd4db, 0xfffffffc05ef53e5, 0x2, 0x3be625a2b12609ba),
];

fn mulm(a: u64, b: u64, m: u64) -> u64 {
    ((a as u128 * b as u128) % m as u128) as u64
}

fn powm(mut a: u64, mut e: u64, m: u64) -> u64 {
    let mut r = 1;
    while e > 0 {
        if e & 1 == 1 {
            r = mulm(r, a, m);
        }
        a = mulm(a, a, m);
        e >>= 1;
    }
    r
}

type Pt = Option<(u64, u64)>;

fn subm(a: u64, b: u64, m: u64) -> u64 {
    ((a as u128 + m as u128 - b as u128) % m as u128) as u64
}

fn nadd(p: u64, a: Pt, b: Pt) -> Pt {
    let (Some((x1, y1)), Some((x2, y2))) = (a, b) else { return a.or(b) };
    let lam = if x1 == x2 {
        if subm(0, y1, p) == y2 {
            return None;
        }
        mulm(mulm(3, mulm(x1, x1, p), p), powm(mulm(2, y1, p), p - 2, p), p)
    } else {
        mulm(subm(y2, y1, p), powm(subm(x2, x1, p), p - 2, p), p)
    };
    let x3 = subm(subm(mulm(lam, lam, p), x1, p), x2, p);
    Some((x3, subm(mulm(lam, subm(x1, x3, p), p), y1, p)))
}

fn nmul(p: u64, mut k: u64, mut q: Pt) -> Pt {
    let mut r = None;
    while k > 0 {
        if k & 1 == 1 {
            r = nadd(p, r, q);
        }
        q = nadd(p, q, q);
        k >>= 1;
    }
    r
}

#[test]
fn field_matches_u128() {
    let mut rng = 1u64;
    for &(p, ..) in &CURVES {
        let f = Fp::new(p);
        assert_eq!(f.from_mont(f.one), 1);
        for _ in 0..2000 {
            let (a, b) = (next(&mut rng) % p, next(&mut rng) % p);
            let (am, bm) = (f.to_mont(a), f.to_mont(b));
            assert_eq!(f.from_mont(f.mul(am, bm)), mulm(a, b, p));
            assert_eq!(f.from_mont(f.add(am, bm)), ((a as u128 + b as u128) % p as u128) as u64);
            assert_eq!(f.from_mont(f.sub(am, bm)), ((a as u128 + p as u128 - b as u128) % p as u128) as u64);
            if a != 0 {
                assert_eq!(f.from_mont(f.mul(am, f.inv(am))), 1);
            }
        }
        // the extremes
        let top = f.to_mont(p - 1);
        assert_eq!(f.from_mont(f.mul(top, top)), 1);
        assert_eq!(f.from_mont(f.add(top, top)), p - 2);
    }
}

fn setup_curve(c: (u64, u64, u64, u64), k: u64, walks: u64, dbits: u64) -> Pt {
    let (p, n, gx, gy) = c;
    let kp = nmul(p, k, Some((gx, gy)));
    let (kx, ky) = kp.unwrap();
    state().input[..10].copy_from_slice(&[p, n, gx, gy, kx, ky, 42, 7, walks, dbits]);
    assert_eq!(setup(), 0);
    kp
}

#[test]
fn walks_report_true_points() {
    let _guard = LOCK.lock().unwrap();
    for &c in &CURVES {
        let (p, n, gx, gy) = c;
        let g = Some((gx, gy));
        let k = n / 3 + 12345;
        let kp = setup_curve(c, k, 32, 4);
        let s = state();
        // the fixed points and the starts are what their coefficients say
        for j in 0..R {
            let want = nadd(p, nmul(p, s.tc[j], g), nmul(p, s.td[j], kp)).unwrap();
            assert_eq!((s.f.from_mont(s.tx[j]), s.f.from_mont(s.ty[j])), want);
        }
        let mut prev: HashMap<u64, u64> = (0..32).map(|w| (w as u64, s.from[w])).collect();
        let mut seen = 0;
        for _ in 0..20 {
            run(10);
            let s = state();
            for r in s.out[..s.found * REC].chunks(REC) {
                let want = nadd(p, nmul(p, r[2], g), nmul(p, r[3], kp)).unwrap();
                assert_eq!((r[0], r[1]), want, "the point is a G + b K");
                assert_eq!(s.f.to_mont(r[0]) & 15, 0, "distinguished");
                assert_eq!(prev.insert(r[6], r[0]), Some(r[4]), "trails of one walk join up");
                seen += 1;
            }
        }
        assert!(seen > 100);
        assert_eq!(restarts(), 0);
    }
}

#[test]
fn finds_a_key_on_the_32_bit_curve() {
    let _guard = LOCK.lock().unwrap();
    let c = CURVES[0];
    let n = c.1;
    let k = 0x1234_5678 % n;
    setup_curve(c, k, 256, 6);
    let mut seen: HashMap<u64, (u64, u64, u64)> = HashMap::new();
    for _ in 0..10_000 {
        run(64);
        let s = state();
        for r in s.out[..s.found * REC].chunks(REC) {
            if let Some(&(y, a, b)) = seen.get(&r[0]) {
                // a + b k = ±(a' + b' k)
                let (num, den) = if y == r[1] {
                    ((a as u128 + n as u128 - r[2] as u128) % n as u128, (r[3] as u128 + n as u128 - b as u128) % n as u128)
                } else {
                    ((2 * n as u128 - a as u128 - r[2] as u128) % n as u128, (b as u128 + r[3] as u128) % n as u128)
                };
                if den != 0 {
                    let got = mulm(num as u64, powm(den as u64, n - 2, n), n);
                    assert_eq!(got, k);
                    return;
                }
            }
            seen.insert(r[0], (r[1], r[2], r[3]));
        }
    }
    panic!("no collision");
}
