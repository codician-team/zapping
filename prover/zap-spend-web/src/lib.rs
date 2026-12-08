//! Browser build: prove and verify Zapping spend proofs.
//!
//! ```js
//! import init, { prove, verify, info } from "./zk.js";
//! await init();
//! const proof = prove(JSON.stringify({ s, rho, c, d, siblings, index, root, m })); // Uint8Array
//! const ok = verify(JSON.stringify({ root, nf, d, c, m }), proof);                 // boolean
//! ```

use wasm_bindgen::prelude::*;

/// Prove a spend. `json` holds `s, rho, c, d, siblings[20], index, root, m`
/// (32-byte values as 64 lowercase hex characters; `d` and `index` as integers).
/// Throws if the input is malformed or the note is not under `root`.
#[wasm_bindgen]
pub fn prove(json: &str) -> Result<Vec<u8>, JsError> {
    let (w, p) = zap_spend::json::prove_inputs(json).map_err(|e| JsError::new(&e))?;
    zap_spend::prove(&w, &p).map_err(|e| JsError::new(&e.to_string()))
}

/// Verify a spend proof. `json` holds `root, nf, d, c, m`. Returns `false` for a proof
/// that does not verify; throws only if `json` is malformed.
#[wasm_bindgen]
pub fn verify(json: &str, proof: &[u8]) -> Result<bool, JsError> {
    let p = zap_spend::json::public_inputs(json).map_err(|e| JsError::new(&e))?;
    Ok(zap_spend::verify(&p, proof).is_ok())
}

/// The nullifier `SHA256("zap/null" || s)` as lowercase hex, for convenience.
#[wasm_bindgen]
pub fn nullifier(s_hex: &str) -> Result<String, JsError> {
    let mut s = [0u8; 32];
    if s_hex.len() != 64 || !s_hex.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)) {
        return Err(JsError::new("s must be 64 lowercase hex characters"));
    }
    for i in 0..32 {
        s[i] = u8::from_str_radix(&s_hex[2 * i..2 * i + 2], 16).unwrap();
    }
    Ok(zap_spend::sha::nullifier(&s)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect())
}

/// Proof format and security parameters, as a JSON string.
#[wasm_bindgen]
pub fn info() -> String {
    zap_spend::info_json()
}
