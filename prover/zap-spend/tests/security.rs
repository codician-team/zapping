//! Security level of the configuration, computed with Plonky3's own calculator.
//!
//! Run with `--nocapture` to see every term.

use p3_air::AirLayout;
use p3_field::coset::TwoAdicMultiplicativeCoset;
use p3_field::{BasedVectorSpace, PrimeCharacteristicRing, PrimeField32};
use p3_security::grinding::GrindingSites;
use p3_security::shape::{InstanceShape, StarkAirParams};
use p3_security::stark::{conjectured_security_report, legacy_security_report, proven_security_report};
use p3_uni_stark::{OpeningShape, num_batched_openings};
use zap_spend::air::{LOG_N, ZapAir};
use zap_spend::cols::NUM_COLS;
use zap_spend::config::{self, OOD_POW_BITS, Val};
use zap_spend::member;
use zap_spend::statement::{Member, Spend, Statement};

/// Collision resistance of SHA-256.
const HASH_BITS: usize = 128;

/// Conjectured, legacy and proven bits of a statement, for a challenge field of
/// `ext_bits` bits. Prints every term.
fn figures<S: Statement>(name: &str, ext_bits: usize) -> [f64; 3] {
    let air = ZapAir::<Val, S>::new();
    let fri = config::fri_params_with(S::NUM_QUERIES, ());
    let regime = fri.security_regime();
    let layout = AirLayout::from_air::<Val>(&air);
    let trace_domain = TwoAdicMultiplicativeCoset::new(Val::ONE, LOG_N).unwrap();
    let shape = StarkAirParams::from_air::<Val, S::Challenge, _>(&air, layout, trace_domain, 2, true);
    let degree = <S::Challenge as BasedVectorSpace<Val>>::DIMENSION;
    let batched = num_batched_openings(
        NUM_COLS,
        true,
        0,
        false,
        shape.num_quotient_chunks,
        degree,
        OpeningShape::hiding(S::NUM_RANDOM_CODEWORDS),
    );
    let inst = InstanceShape {
        log_trace_length: LOG_N + 1,
        modulus_bits: ext_bits,
        collision_resistance: HASH_BITS,
        num_batched_functions: batched,
    };
    let grinding = GrindingSites {
        out_of_domain: OOD_POW_BITS,
        ..fri.grinding_sites()
    };

    eprintln!("== {name}, challenge field of {ext_bits} bits (degree {degree})");
    eprintln!(
        "AIR: {} constraints, degree {}, {} quotient chunks, {} columns, {} batched openings",
        shape.num_constraints, shape.max_constraint_degree, shape.num_quotient_chunks, NUM_COLS, batched
    );
    eprintln!("FRI: {regime:?}, {grinding:?}");

    let conj = conjectured_security_report(&regime, &shape, &inst, &[], &grinding);
    eprintln!(
        "conjectured (random words, ePrint 2025/2010): {:.2} bits",
        conj.security_bits()
    );
    for t in conj.terms() {
        eprintln!("    {:<40} {:.2}", t.label, t.bits.bits());
    }
    let legacy = legacy_security_report(&regime, &shape, &inst, &[], &grinding).unwrap();
    eprintln!(
        "legacy ethSTARK (queries*log_blowup + pow): {:.2} bits",
        legacy.security_bits()
    );
    for t in legacy.terms() {
        eprintln!("    {:<40} {:.2}", t.label, t.bits.bits());
    }
    let proven = proven_security_report(&regime, &shape, &inst, &[], &grinding);
    eprintln!("proven: {:.2} bits", proven.security_bits());
    eprintln!("  unique decoding: {:.2}", proven.udr.security_bits());
    for t in proven.udr.terms() {
        eprintln!("    {:<40} {:.2}", t.label, t.bits.bits());
    }
    if let Some(ldr) = &proven.ldr {
        eprintln!("  {:?}: {:.2}", ldr.regime, ldr.security_bits());
        for t in ldr.terms() {
            eprintln!("    {:<40} {:.2}", t.label, t.bits.bits());
        }
    }
    [conj.security_bits(), legacy.security_bits(), proven.security_bits()]
}

/// The figures published by `info()` match the calculator.
#[test]
fn spend_security() {
    let [conjectured, legacy, proven] = figures::<Spend>("spend", 124);
    assert!(conjectured >= 100.0, "conjectured security below 100 bits");
    assert!(legacy >= 100.0, "legacy conjectured security below 100 bits");
    assert!((conjectured - zap_spend::CONJECTURED_SECURITY_BITS).abs() < 0.05);
    assert!((proven - zap_spend::PROVEN_SECURITY_BITS).abs() < 0.05);
    let info = zap_spend::info_json();
    assert!(info.starts_with('{') && info.ends_with('}'));
    eprintln!("{info}");
}

/// Conjectured, and proven with the 2026 preprint. The smaller of the figures for the 154.5
/// bits of the challenge field rounded up, as for a spend, and down.
#[test]
fn member_security_as_plonky3_computes_it() {
    let [up, down] = [155, 154].map(|bits| figures::<Member>("member", bits));
    assert!((up[0].min(down[0]) - member::CONJECTURED_SECURITY_BITS).abs() < 0.005);
    let proven = up[2].min(down[2]);
    assert!((proven - member::PREPRINT_SECURITY_BITS).abs() < 0.005, "{proven}");
}

// ------------------------------------------------------------------ the refereed bound

/// Where a folding round is charged for exceptional challenges.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Folding {
    /// On the domain it folds to, as in the proof of Lemma 8.2 of the paper.
    AsInThePaper,
    /// On the first and largest domain, every round, as Plonky3's calculator does.
    Strict,
}

/// Every term of the proven security of a statement, in bits, for the proximity
/// parameter `m >= 3`, from E. Ben-Sasson, D. Carmon, Y. Ishai, S. Kopparty, S. Saraf,
/// "Proximity Gaps for Reed-Solomon Codes", J. ACM 70(5), 2023 (ePrint 2020/654):
///
/// * queries: `(sqrt(rho) (1 + 1/2m))^queries` (Theorem 8.3);
/// * batching by powers of one challenge: `l (m + 1/2)^7 n^2 / (3 rho^1.5 |F|)` for `l + 1`
///   functions (Theorem 6.2);
/// * a folding round by 16: 15 times the same without `l`, plus
///   `(2m + 1) (n + 1) / (sqrt(rho) |F|)` (Theorem 7.2 and the proof of Lemma 8.2).
///
/// The out-of-domain point and the constraint batching are charged for a list of
/// `(m + 1/2) / sqrt(rho)` codewords (ePrint 2021/582), squared for the former (2024/1553).
fn refereed<S: Statement>(queries: usize, m: usize, folding: Folding, pow: bool) -> Vec<(&'static str, f64)> {
    let degree = <S::Challenge as BasedVectorSpace<Val>>::DIMENSION;
    let field = degree as f64 * f64::from(Val::ORDER_U32).log2();
    let (log_k, log_n) = ((LOG_N + 1) as f64, (LOG_N + 1 + config::LOG_BLOWUP) as f64);
    let (k, n) = (log_k.exp2(), log_n.exp2());
    let rho = k / n;
    let m = m as f64;
    let (pow_queries, pow_batching) = if pow {
        (config::QUERY_POW_BITS as f64, config::BATCH_POW_BITS as f64)
    } else {
        (0.0, 0.0)
    };
    let air = ZapAir::<Val, S>::new();
    let layout = AirLayout::from_air::<Val>(&air);
    let trace_domain = TwoAdicMultiplicativeCoset::new(Val::ONE, LOG_N).unwrap();
    let shape = StarkAirParams::from_air::<Val, S::Challenge, _>(&air, layout, trace_domain, 2, true);
    let functions = num_batched_openings(
        NUM_COLS,
        true,
        0,
        false,
        shape.num_quotient_chunks,
        degree,
        OpeningShape::hiding(S::NUM_RANDOM_CODEWORDS),
    ) as f64;

    // log2 of the exceptional challenges of one line on a domain of 2^log_size points.
    let line = |log_size: f64| 7.0 * (m + 0.5).log2() - 3f64.log2() - 1.5 * rho.log2() + 2.0 * log_size;
    let weights = ((2.0 * m + 1.0) / rho.sqrt() * (n + 1.0)).log2();
    let arity = config::MAX_LOG_ARITY as f64;
    let fold = |round: f64| {
        let log_size = match folding {
            Folding::AsInThePaper => log_n - round * arity,
            Folding::Strict => log_n,
        };
        field - (arity.exp2() - 1.0).log2() - (line(log_size).exp2() + weights.exp2()).log2()
    };
    let list = ((m + 0.5) / rho.sqrt()).log2();
    vec![
        (
            "queries",
            pow_queries - queries as f64 * (rho.sqrt() * (1.0 + 0.5 / m)).log2(),
        ),
        (
            "batching",
            field - (functions - 1.0).log2() - line(log_n) + pow_batching,
        ),
        ("folding, round 1", fold(1.0)),
        ("folding, round 2", fold(2.0)),
        (
            "out-of-domain point",
            field - 2.0 * list - ((shape.num_quotient_chunks as f64 + 1.0) * k + 1.0).log2(),
        ),
        (
            "constraints",
            field - list - (shape.num_constraints as f64 - 1.0).log2(),
        ),
        ("hash collisions", HASH_BITS as f64),
    ]
}

/// The best `m` and the smallest term at it.
fn refereed_bits<S: Statement>(queries: usize, folding: Folding, pow: bool) -> (usize, f64) {
    (3..200)
        .map(|m| {
            let terms = refereed::<S>(queries, m, folding, pow);
            (m, terms.iter().map(|t| t.1).fold(f64::INFINITY, f64::min))
        })
        .max_by(|a, b| a.1.total_cmp(&b.1))
        .unwrap()
}

/// 100 proven bits under the refereed bound, with the fewest queries that give them.
#[test]
fn member_security_under_the_refereed_bound() {
    let n = Member::NUM_QUERIES;
    for (folding, pow) in [
        (Folding::Strict, true),
        (Folding::AsInThePaper, true),
        (Folding::Strict, false),
        (Folding::AsInThePaper, false),
    ] {
        let (m, bits) = refereed_bits::<Member>(n, folding, pow);
        eprintln!("{n} queries, folding {folding:?}, proof of work counted: {pow}: m = {m}, {bits:.2} bits");
        for (name, bits) in refereed::<Member>(n, m, folding, pow) {
            eprintln!("    {name:<20} {bits:.2}");
        }
    }
    let published = refereed_bits::<Member>(n, Folding::Strict, true);
    assert!(published.1 >= 100.0 && refereed_bits::<Member>(n - 1, Folding::Strict, true).1 < 100.0);
    assert!((published.1 - member::PROVEN_SECURITY_BITS).abs() < 0.005);
    let bare = refereed_bits::<Member>(n, Folding::Strict, false);
    assert!((bare.1 - member::PROVEN_WITHOUT_POW_BITS).abs() < 0.005);
    // Charged as the paper does, two queries fewer would do.
    assert!(refereed_bits::<Member>(62, Folding::AsInThePaper, true).1 >= 100.0);
    assert!(refereed_bits::<Member>(61, Folding::AsInThePaper, true).1 < 100.0);
    // And there even the sum of all errors, not only the largest, stays below 2^-100.
    let sum: f64 = refereed::<Member>(n, 4, Folding::AsInThePaper, true)
        .iter()
        .map(|t| (-t.1).exp2())
        .sum();
    assert!(-sum.log2() >= 100.0);
}

/// The spend's published figure of 61 bits uses the preprint, too. Under the refereed bound
/// it is a little lower.
#[test]
fn spend_security_under_the_refereed_bound() {
    let bits = |folding, pow| refereed_bits::<Spend>(Spend::NUM_QUERIES, folding, pow);
    for (folding, pow) in [
        (Folding::Strict, true),
        (Folding::AsInThePaper, true),
        (Folding::Strict, false),
    ] {
        eprintln!(
            "spend, folding {folding:?}, proof of work counted: {pow}: {:?}",
            bits(folding, pow)
        );
    }
    assert!((bits(Folding::Strict, true).1 - 59.23).abs() < 0.005);
}
