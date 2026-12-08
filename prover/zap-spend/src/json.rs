//! JSON inputs for the WebAssembly bindings.
//!
//! 32-byte values are 64 lowercase hex characters (as `unhex` in core.js accepts).
//! `d` and `index` are JSON integers, or lowercase hex strings of at most 16 characters.

use alloc::string::String;
use alloc::vec::Vec;

use serde_json::Value;

use crate::{DEPTH, PublicInputs, Witness};

fn field<'a>(v: &'a Value, name: &str) -> Result<&'a Value, String> {
    v.get(name).ok_or_else(|| alloc::format!("missing field \"{name}\""))
}

fn hex32(v: &Value, name: &str) -> Result<[u8; 32], String> {
    let s = v
        .as_str()
        .ok_or_else(|| alloc::format!("\"{name}\" must be a hex string"))?;
    let b = s.as_bytes();
    if b.len() != 64 {
        return Err(alloc::format!("\"{name}\" must be 64 lowercase hex characters"));
    }
    let nib = |c: u8| match c {
        b'0'..=b'9' => Ok(c - b'0'),
        b'a'..=b'f' => Ok(c - b'a' + 10),
        _ => Err(alloc::format!("\"{name}\" must be lowercase hex")),
    };
    let mut out = [0u8; 32];
    for i in 0..32 {
        out[i] = (nib(b[2 * i])? << 4) | nib(b[2 * i + 1])?;
    }
    Ok(out)
}

fn uint(v: &Value, name: &str) -> Result<u64, String> {
    if let Some(n) = v.as_u64() {
        return Ok(n);
    }
    if let Some(s) = v.as_str()
        && !s.is_empty()
        && s.len() <= 16
        && s.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
    {
        return u64::from_str_radix(s, 16).map_err(|_| alloc::format!("bad \"{name}\""));
    }
    Err(alloc::format!(
        "\"{name}\" must be a non-negative integer or a lowercase hex string"
    ))
}

fn parse(json: &str) -> Result<Value, String> {
    serde_json::from_str(json).map_err(|e| alloc::format!("invalid JSON: {e}"))
}

/// `{ s, rho, c, d, siblings[20], index, root, m }` -> witness and public inputs.
/// `nf` is computed from `s`.
pub fn prove_inputs(json: &str) -> Result<(Witness, PublicInputs), String> {
    let v = parse(json)?;
    let s = hex32(field(&v, "s")?, "s")?;
    let rho = hex32(field(&v, "rho")?, "rho")?;
    let c = hex32(field(&v, "c")?, "c")?;
    let d = uint(field(&v, "d")?, "d")?;
    let root = hex32(field(&v, "root")?, "root")?;
    let m = hex32(field(&v, "m")?, "m")?;
    let index = uint(field(&v, "index")?, "index")?;
    if index >= 1 << DEPTH {
        return Err(String::from("\"index\" must be below 2^20"));
    }
    let sibs = field(&v, "siblings")?
        .as_array()
        .ok_or_else(|| String::from("\"siblings\" must be an array"))?;
    if sibs.len() != DEPTH {
        return Err(alloc::format!("\"siblings\" must have {DEPTH} entries"));
    }
    let list: Vec<[u8; 32]> = sibs.iter().map(|x| hex32(x, "siblings[]")).collect::<Result<_, _>>()?;
    let siblings: [[u8; 32]; DEPTH] = core::array::from_fn(|i| list[i]);
    let nf = crate::sha::nullifier(&s);
    Ok((
        Witness {
            s,
            rho,
            siblings,
            index: index as u32,
        },
        PublicInputs { root, nf, d, c, m },
    ))
}

/// `{ root, nf, d, c, m }` -> public inputs.
pub fn public_inputs(json: &str) -> Result<PublicInputs, String> {
    let v = parse(json)?;
    Ok(PublicInputs {
        root: hex32(field(&v, "root")?, "root")?,
        nf: hex32(field(&v, "nf")?, "nf")?,
        d: uint(field(&v, "d")?, "d")?,
        c: hex32(field(&v, "c")?, "c")?,
        m: hex32(field(&v, "m")?, "m")?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn h(b: u8) -> String {
        alloc::format!("{b:02x}").repeat(32)
    }

    fn prove_json(d: &str, index: &str, sib_count: usize) -> String {
        let sibs: Vec<String> = (0..sib_count).map(|i| alloc::format!("\"{}\"", h(i as u8))).collect();
        alloc::format!(
            "{{\"s\":\"{}\",\"rho\":\"{}\",\"c\":\"{}\",\"d\":{d},\"siblings\":[{}],\"index\":{index},\"root\":\"{}\",\"m\":\"{}\"}}",
            h(0x11),
            h(0x22),
            h(0),
            sibs.join(","),
            h(0xab),
            h(0xcd)
        )
    }

    #[test]
    fn parses_numbers_and_hex() {
        let (w, p) = prove_inputs(&prove_json("4", "5", 20)).unwrap();
        assert_eq!(p.d, 4);
        assert_eq!(w.index, 5);
        assert_eq!(w.s, [0x11; 32]);
        assert_eq!(w.siblings[3], [3; 32]);
        assert_eq!(p.nf, crate::sha::nullifier(&[0x11; 32]));
        let (w, p) = prove_inputs(&prove_json("\"0000000000000040\"", "\"ff\"", 20)).unwrap();
        assert_eq!(p.d, 64);
        assert_eq!(w.index, 255);
        let (_, p) = prove_inputs(&prove_json("18446744073709551615", "0", 20)).unwrap();
        assert_eq!(p.d, u64::MAX);
    }

    #[test]
    fn rejects_bad_input() {
        assert!(prove_inputs(&prove_json("4", "5", 19)).is_err());
        assert!(prove_inputs(&prove_json("4", "1048576", 20)).is_err());
        assert!(prove_inputs(&prove_json("-1", "0", 20)).is_err());
        assert!(prove_inputs(&prove_json("4.5", "0", 20)).is_err());
        assert!(prove_inputs(&prove_json("\"0x4\"", "0", 20)).is_err());
        assert!(prove_inputs(&prove_json("\"4A\"", "0", 20)).is_err());
        assert!(prove_inputs("{").is_err());
        let upper = prove_json("4", "0", 20).replace(&h(0xab), &h(0xab).to_uppercase());
        assert!(prove_inputs(&upper).is_err());
        let short = prove_json("4", "0", 20).replace(&h(0xab), &h(0xab)[..62]);
        assert!(prove_inputs(&short).is_err());
        let z = h(0);
        let ok = alloc::format!("{{\"root\":\"{z}\",\"nf\":\"{z}\",\"d\":1,\"c\":\"{z}\",\"m\":\"{z}\"}}");
        assert!(public_inputs(&ok).is_ok());
        assert!(public_inputs(&ok.replace("\"nf\"", "\"nF\"")).is_err());
    }
}
