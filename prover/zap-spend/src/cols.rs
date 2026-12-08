//! Column layout of the spend AIR: one SHA-256 round per row.
//!
//! A 32-bit word appears either as 32 boolean columns (little-endian bit order, bit 0 is
//! the least significant) or as two 16-bit limbs `[lo, hi]`. See `air.rs` for which
//! constraint pins each column.

use core::borrow::{Borrow, BorrowMut};
use core::mem::size_of;

#[repr(C)]
pub struct SpendCols<T> {
    /// Working variables `a..h` before the round of this row, as bits.
    pub st: [[T; 32]; 8],
    /// New `a` produced by this row's round, as bits.
    pub na: [T; 32],
    /// New `e` produced by this row's round, as bits.
    pub ne: [T; 32],
    /// Bits of `W[t]`, the schedule word this row's round consumes (`== win[0]`).
    pub wb: [T; 32],
    /// Bits of `win[14]`, the input of `sigma1` in the schedule recurrence.
    pub w14b: [T; 32],

    /// `Sigma1(e)`.
    pub sig1: [T; 2],
    /// `Ch(e, f, g)`.
    pub ch: [T; 2],
    /// `h + Sigma1(e) + Ch(e, f, g)`.
    pub tmp1: [T; 2],
    /// `T1 = tmp1 + K[t] + W[t]`.
    pub t1: [T; 2],
    /// `Sigma0(a)`.
    pub sig0: [T; 2],
    /// `Maj(a, b, c)`.
    pub maj: [T; 2],

    /// Message schedule window `W[t .. t+16]`.
    pub win: [[T; 2]; 16],
    /// `sigma0(W[t+1])`, computed from the next row's `wb`.
    pub ssig0: [T; 2],
    /// `sigma1(W[t+14])`, computed from `w14b`.
    pub ssig1: [T; 2],
    /// `ssig1 + W[t+9]`.
    pub stmp: [T; 2],
    /// `W[t+16] = stmp + ssig0 + W[t]`.
    pub nw: [T; 2],

    /// Chaining input of this row's compression (constant within a compression).
    pub hin: [[T; 2]; 8],
    /// On the first row of a compression: the output of the previous compression.
    pub dig: [[T; 2]; 8],
    /// On the first row of a compression: `carry_r` of the previous compression.
    pub xfer: [[T; 2]; 2],
    /// Words 6 and 7 of the right child, carried from a node's first block to its second.
    pub carry_r: [[T; 2]; 2],
    /// The note secret `s`, constant over the whole trace.
    pub carry_s: [[T; 2]; 8],
    /// Merkle direction bit (1 = running node is the right child).
    pub dir: T,
}

pub const NUM_COLS: usize = size_of::<SpendCols<u8>>();

impl<T> Borrow<SpendCols<T>> for [T] {
    fn borrow(&self) -> &SpendCols<T> {
        assert_eq!(self.len(), NUM_COLS);
        let (prefix, rows, suffix) = unsafe { self.align_to::<SpendCols<T>>() };
        debug_assert!(prefix.is_empty() && suffix.is_empty());
        &rows[0]
    }
}

impl<T> BorrowMut<SpendCols<T>> for [T] {
    fn borrow_mut(&mut self) -> &mut SpendCols<T> {
        assert_eq!(self.len(), NUM_COLS);
        let (prefix, rows, suffix) = unsafe { self.align_to_mut::<SpendCols<T>>() };
        debug_assert!(prefix.is_empty() && suffix.is_empty());
        &mut rows[0]
    }
}

/// Column index of a field, for tests and diagnostics.
pub mod index {
    use super::*;

    macro_rules! off {
        ($field:ident) => {{
            let base = core::mem::MaybeUninit::<SpendCols<u8>>::uninit();
            let ptr = base.as_ptr();
            // SAFETY: only computes an address inside the allocation; nothing is read.
            unsafe { (core::ptr::addr_of!((*ptr).$field) as usize) - (ptr as usize) }
        }};
    }

    pub fn st() -> usize {
        off!(st)
    }
    pub fn na() -> usize {
        off!(na)
    }
    pub fn ne() -> usize {
        off!(ne)
    }
    pub fn wb() -> usize {
        off!(wb)
    }
    pub fn w14b() -> usize {
        off!(w14b)
    }
    pub fn sig1() -> usize {
        off!(sig1)
    }
    pub fn ch() -> usize {
        off!(ch)
    }
    pub fn tmp1() -> usize {
        off!(tmp1)
    }
    pub fn t1() -> usize {
        off!(t1)
    }
    pub fn sig0() -> usize {
        off!(sig0)
    }
    pub fn maj() -> usize {
        off!(maj)
    }
    pub fn win() -> usize {
        off!(win)
    }
    pub fn ssig0() -> usize {
        off!(ssig0)
    }
    pub fn ssig1() -> usize {
        off!(ssig1)
    }
    pub fn stmp() -> usize {
        off!(stmp)
    }
    pub fn nw() -> usize {
        off!(nw)
    }
    pub fn hin() -> usize {
        off!(hin)
    }
    pub fn dig() -> usize {
        off!(dig)
    }
    pub fn xfer() -> usize {
        off!(xfer)
    }
    pub fn carry_r() -> usize {
        off!(carry_r)
    }
    pub fn carry_s() -> usize {
        off!(carry_s)
    }
    pub fn dir() -> usize {
        off!(dir)
    }
}
