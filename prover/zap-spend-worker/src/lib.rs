//! Verifier-only build for a Cloudflare Worker (no prover, no randomness).
//!
//! ```js
//! import mod from "./zk/zk_bg.wasm";
//! import { initSync, verify } from "./zk/zk.js";
//! initSync({ module: mod });
//! const ok = verify(JSON.stringify({ root, nf, d, c, m }), proofBytes); // boolean
//! ```

use wasm_bindgen::prelude::*;

/// Verify a spend proof. `json` holds `root, nf, d, c, m` (32-byte values as 64
/// lowercase hex characters, `d` as an integer). Returns `false` for a proof that does
/// not verify; throws only if `json` is malformed.
#[wasm_bindgen]
pub fn verify(json: &str, proof: &[u8]) -> Result<bool, JsError> {
    let p = zap_spend::json::public_inputs(json).map_err(|e| JsError::new(&e))?;
    Ok(zap_spend::verify(&p, proof).is_ok())
}

/// Proof format and security parameters, as a JSON string.
#[wasm_bindgen]
pub fn info() -> String {
    zap_spend::info_json()
}
