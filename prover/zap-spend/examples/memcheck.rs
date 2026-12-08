//! Live-heap accounting across proofs (is memory freed between proofs?).
use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicIsize, AtomicUsize, Ordering};

struct Counting;
static LIVE: AtomicIsize = AtomicIsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        let p = unsafe { System.alloc(l) };
        let now = LIVE.fetch_add(l.size() as isize, Ordering::Relaxed) + l.size() as isize;
        PEAK.fetch_max(now as usize, Ordering::Relaxed);
        p
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        unsafe { System.dealloc(p, l) };
        LIVE.fetch_sub(l.size() as isize, Ordering::Relaxed);
    }
    unsafe fn realloc(&self, p: *mut u8, l: Layout, n: usize) -> *mut u8 {
        let q = unsafe { System.realloc(p, l, n) };
        let now = LIVE.fetch_add(n as isize - l.size() as isize, Ordering::Relaxed) + n as isize - l.size() as isize;
        PEAK.fetch_max(now as usize, Ordering::Relaxed);
        q
    }
}
#[global_allocator]
static A: Counting = Counting;

fn main() {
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
    for i in 0..4 {
        PEAK.store(LIVE.load(Ordering::Relaxed) as usize, Ordering::Relaxed);
        let proof = zap_spend::prove(&w, &p).unwrap();
        let peak_prove = PEAK.load(Ordering::Relaxed);
        zap_spend::verify(&p, &proof).unwrap();
        drop(proof);
        println!(
            "proof {i}: live after = {:.1} MB, peak heap during prove = {:.1} MB",
            LIVE.load(Ordering::Relaxed) as f64 / 1e6,
            peak_prove as f64 / 1e6
        );
    }
}
