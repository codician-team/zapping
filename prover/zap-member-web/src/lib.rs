//! WebAssembly build for the package in `lib/`: prove and verify the member statement.
//!
//! Every value is passed as bytes, of exactly the length `docs/MEMBERSHIP.md` gives it.
//! `lib/index.js` is the interface for people; it does the hashing of scopes and messages.

use wasm_bindgen::prelude::*;
use zap_spend::member::{self, PublicInputs};
use zap_spend::{DEPTH, Witness};

fn fixed<const N: usize>(bytes: &[u8]) -> Option<[u8; N]> {
    bytes.try_into().ok()
}

fn public_inputs(root: &[u8], code: &[u8], t: &[u8], m: &[u8]) -> Option<PublicInputs> {
    Some(PublicInputs {
        root: fixed(root)?,
        code: fixed(code)?,
        t: fixed(t)?,
        m: fixed(m)?,
    })
}

fn witness(s: &[u8], rho: &[u8], siblings: &[u8], index: u32) -> Option<Witness> {
    let (path, rest) = siblings.as_chunks::<32>();
    if !rest.is_empty() || path.len() != DEPTH {
        return None;
    }
    Some(Witness {
        s: fixed(s)?,
        rho: fixed(rho)?,
        siblings: core::array::from_fn(|i| path[i]),
        index,
    })
}

/// Prove membership. `siblings` is the 20 siblings one after the other, leaf level first.
/// Throws if a length is wrong, if the entry of `s` and `rho` is not at `index` under
/// `root`, or if `code` is not theirs in the scope `t`.
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn prove(
    s: &[u8],
    rho: &[u8],
    siblings: &[u8],
    index: u32,
    root: &[u8],
    code: &[u8],
    t: &[u8],
    m: &[u8],
) -> Result<Vec<u8>, JsError> {
    let wrong = || JsError::new("an input has the wrong length");
    let w = witness(s, rho, siblings, index).ok_or_else(wrong)?;
    let p = public_inputs(root, code, t, m).ok_or_else(wrong)?;
    member::prove(&w, &p).map_err(|e| JsError::new(&e.to_string()))
}

/// Does `proof` show membership under `root` with this code, scope tag and digest?
/// `false` for anything else, inputs of the wrong length included.
#[wasm_bindgen]
pub fn verify(root: &[u8], code: &[u8], t: &[u8], m: &[u8], proof: &[u8]) -> bool {
    public_inputs(root, code, t, m).is_some_and(|p| member::verify(&p, proof).is_ok())
}
