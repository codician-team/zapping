//! Security level of the configuration, computed with Plonky3's own calculator.
//!
//! Run with `--nocapture` to see every term.

use p3_air::AirLayout;
use p3_field::PrimeCharacteristicRing;
use p3_field::coset::TwoAdicMultiplicativeCoset;
use p3_security::grinding::GrindingSites;
use p3_security::shape::{InstanceShape, StarkAirParams};
use p3_security::stark::{conjectured_security_report, legacy_security_report, proven_security_report};
use p3_uni_stark::{OpeningShape, num_batched_openings};
use zap_spend::air::{LOG_N, SpendAir};
use zap_spend::cols::NUM_COLS;
use zap_spend::config::{self, Challenge, OOD_POW_BITS, Val};

/// Bits of the challenge field (BabyBear^4, p ~ 2^30.9).
const EXT_BITS: usize = 124;
/// Collision resistance of SHA-256.
const HASH_BITS: usize = 128;

#[test]
fn security_report() {
    let air = SpendAir::<Val>::new();
    let fri = config::fri_params(());
    let regime = fri.security_regime();
    let layout = AirLayout::from_air::<Val>(&air);
    let trace_domain = TwoAdicMultiplicativeCoset::new(Val::ONE, LOG_N).unwrap();
    let shape = StarkAirParams::from_air::<Val, Challenge, _>(&air, layout, trace_domain, 2, true);
    let batched = num_batched_openings(
        NUM_COLS,
        true,
        0,
        false,
        shape.num_quotient_chunks,
        4,
        OpeningShape::hiding(config::NUM_RANDOM_CODEWORDS),
    );
    let inst = InstanceShape {
        log_trace_length: LOG_N + 1,
        modulus_bits: EXT_BITS,
        collision_resistance: HASH_BITS,
        num_batched_functions: batched,
    };
    let grinding = GrindingSites {
        out_of_domain: OOD_POW_BITS,
        ..fri.grinding_sites()
    };

    eprintln!(
        "AIR: {} constraints, degree {}, {} quotient chunks, {} columns, {} batched openings",
        shape.num_constraints, shape.max_constraint_degree, shape.num_quotient_chunks, NUM_COLS, batched
    );
    eprintln!("FRI: {regime:?}");

    let conj = conjectured_security_report(&regime, &shape, &inst, &[], &grinding);
    eprintln!(
        "conjectured (random words, ePrint 2025/2010): {:.1} bits",
        conj.security_bits()
    );
    for t in conj.terms() {
        eprintln!("    {:<40} {:.1}", t.label, t.bits.bits());
    }
    let legacy = legacy_security_report(&regime, &shape, &inst, &[], &grinding).unwrap();
    eprintln!(
        "legacy ethSTARK (queries*log_blowup + pow): {:.1} bits",
        legacy.security_bits()
    );
    for t in legacy.terms() {
        eprintln!("    {:<40} {:.1}", t.label, t.bits.bits());
    }
    let proven = proven_security_report(&regime, &shape, &inst, &[], &grinding);
    eprintln!("proven: {:.1} bits", proven.security_bits());
    eprintln!("  unique decoding: {:.1}", proven.udr.security_bits());
    for t in proven.udr.terms() {
        eprintln!("    {:<40} {:.1}", t.label, t.bits.bits());
    }
    if let Some(ldr) = &proven.ldr {
        eprintln!("  list decoding: {:.1}", ldr.security_bits());
        for t in ldr.terms() {
            eprintln!("    {:<40} {:.1}", t.label, t.bits.bits());
        }
    }

    assert!(conj.security_bits() >= 100.0, "conjectured security below 100 bits");
    assert!(
        legacy.security_bits() >= 100.0,
        "legacy conjectured security below 100 bits"
    );
    // The figures published by `info()` match the calculator.
    assert!((conj.security_bits() - zap_spend::CONJECTURED_SECURITY_BITS).abs() < 0.05);
    assert!((proven.security_bits() - zap_spend::PROVEN_SECURITY_BITS).abs() < 0.05);
    let info = zap_spend::info_json();
    assert!(info.starts_with('{') && info.ends_with('}'));
    eprintln!("{info}");
}
