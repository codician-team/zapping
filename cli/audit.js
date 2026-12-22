// The audit: download the mint's whole log and work everything out again.
//
// The checks are those of the audit page (site/js/audit.js) with the same
// rules file (site/js/core.js) and the same proof verifier (site/zk), and
// then every proof once more with a second verifier (verifier/verify.js).
// All of them ship with this package: nothing the mint sends is ever run.
//
// Exit codes: 0 everything adds up, 1 something does not, 2 not finished.
import { readFileSync } from "node:fs";
import { commitment, nullifier, Tree, DENOMINATIONS, seal, conditionHash, satisfied, canonical, ZERO32, is32, txDigest } from "../site/js/core.js";
import { initSync, verify as zkVerify } from "../site/zk/zk.js";
import { Mint, ahead } from "./mint.js";
import { out, err, fmt, plural, seconds, pad, padLeft, plain, wrap } from "./term.js";
import { sealLines, beside } from "./seal.js";
import { verifySpend } from "../verifier/verify.js";

let ready = false;
export function verifier() {
  if (!ready) { initSync({ module: readFileSync(new URL("../site/zk/zk_bg.wasm", import.meta.url)) }); ready = true; }
  return zkVerify;
}

// Two programs that share no code check every proof: Plonky3, written in Rust,
// and the second verifier, written in JavaScript. A proof counts if both accept
// it. If only one does, one of them has a mistake, whoever sent the proof: that
// is kept in `split` with the one-time code, to be reported as what it is and
// not as a proof that failed.
export function bothVerifiers({ first = verifier(), second = verifySpend } = {}) {
  const split = [], accepts = (run) => { try { return run() === true; } catch { return false; } };
  const verify = (json, proof) => {
    const claim = JSON.parse(json), a = accepts(() => first(json, proof)), b = accepts(() => second({ ...claim, proof }));
    if (a !== b) split.push({ code: claim.nf, first: a, second: b });
    return a && b;
  };
  return { verify, split };
}
export const TWICE = "by two programs that share no code";
export const disagreement = (split, what) => "THE TWO VERIFIERS DISAGREE about " + split.map((x) => what + " " + x.code + " (Plonky3 " + (x.first ? "accepts" : "refuses") + " its proof, the second verifier " + (x.second ? "accepts" : "refuses") + " it)").join(", ") +
  ". One of the two programs has a mistake. Please report it privately, as SECURITY.md says.";

const dash = "·";
const sum = (list) => list.reduce((n, x) => n + x.d, 0);

// Replay `txs` and hold the result against `claim`, the mint's own /api/state.
// `proofOf(tx, i)` gives the bytes of a proof, or null when there is none.
// `onTx` is told about each transaction as it is replayed.
export async function replay({ claim, txs, proofOf, both = bothVerifiers(), onTx = () => {} }) {
  const trees = {}, spent = {}, leaves = {}, roots = {};
  for (const d of DENOMINATIONS) { trees[d] = new Tree(); spent[d] = new Set(); leaves[d] = []; roots[d] = new Set(); }
  const bad = { proof: 0, place: 0, condition: 0, double: 0, value: 0 };
  const paid = new Set(); // Lightning payments that already became notes
  let outputs = 0, inputs = 0, proofs = 0, work = 0, given = 0, paidIn = 0;

  for (const t of txs) {
    const faults = new Set();
    let started = performance.now(), vin = 0, vout = 0, checked = 0;
    const lap = () => { const now = performance.now(); work += now - started; started = now; };
    const fault = (kind) => { bad[kind]++; faults.add(kind); };
    const m = t.inputs.some((i) => i.zk) ? txDigest(t.kind, t.inputs, t.outputs, t.kind === "withdraw" && t.ln ? "ln:" + t.ln.hash + ":" + t.ln.msat : "") : null;
    const t0 = work;

    for (const [k, i] of t.inputs.entries()) {
      inputs++;
      if (!trees[i.d]) { fault("proof"); continue; } // no such denomination
      let c = ZERO32;
      if (i.cond !== undefined) {
        try {
          c = conditionHash(i.cond);
          if (canonical(JSON.parse(i.cond)) !== i.cond || !satisfied(JSON.parse(i.cond), i.wit, Math.floor(t.ts / 1000))) fault("condition");
        } catch { fault("condition"); }
      }
      if (i.zk) {
        // A private spend: the root must be one this tree really had before
        // this transaction, and the proof must hold for exactly this
        // transaction.
        proofs++; checked++;
        lap();
        const bytes = await proofOf(t.id, k);
        started = performance.now();
        let good = !!bytes && roots[i.d].has(i.root) && i.c === c;
        const before = both.split.length;
        if (good) good = both.verify(JSON.stringify({ root: i.root, nf: i.nf, d: i.d, c, m }), bytes);
        if (both.split.length > before) faults.add("split"); else if (!good) fault("proof");
      } else if (!is32(i.s) || !is32(i.rho) || commitment(i.d, i.s, i.rho, c) !== leaves[i.d][i.index] || nullifier(i.s) !== i.nf) fault("proof");
      if (spent[i.d].has(i.nf)) fault("double");
      spent[i.d].add(i.nf); vin += i.d;
    }

    for (const o of t.outputs) {
      outputs++;
      if (!trees[o.d] || !is32(o.cm)) { fault("place"); continue; }
      if (trees[o.d].append(o.cm) !== o.index) fault("place");
      roots[o.d].add(trees[o.d].root());
      leaves[o.d].push(o.cm); vout += o.d;
    }

    // Value enters only as a small gift or for a Lightning payment, once per
    // payment, and leaves only by burning or by a Lightning payout.
    let balanced = false;
    if (t.kind === "swap") balanced = vin === vout;
    if (t.kind === "faucet") { balanced = vin === 0 && vout <= claim.rules.faucetMax; given += vout; }
    if (t.kind === "burn") balanced = vout === 0;
    if (t.kind === "deposit") { balanced = vin === 0 && !!t.ln && vout === t.ln.sat && !paid.has(t.ln.hash); paidIn += vout; if (t.ln) paid.add(t.ln.hash); }
    if (t.kind === "withdraw") balanced = !!t.ln && vin === t.ln.msat / 1000 + t.ln.reserve + vout;
    if (!balanced) fault("value");
    lap();
    onTx({ t, vin, vout, proofs: checked, ms: work - t0, faults: [...faults] });
  }

  const started = performance.now();
  const mine = {};
  let supply = 0, over = 0, differ = 0;
  for (const d of DENOMINATIONS) {
    mine[d] = { leaves: trees[d].count, spent: spent[d].size, root: trees[d].root() };
    supply += d * (mine[d].leaves - mine[d].spent);
    if (mine[d].spent > mine[d].leaves) over++;
    const c = (claim.trees || {})[d] || {};
    if (mine[d].root !== c.root || mine[d].leaves !== c.leaves || mine[d].spent !== c.spent) differ++;
  }
  const mySeal = seal(mine);
  work += performance.now() - started;

  const missing = claim.transactions - txs.length;
  const n = DENOMINATIONS.length;
  const checks = [
    ["log", "Log complete", !missing, missing ? "the mint claims " + fmt(claim.transactions) + " transactions and shows " + fmt(txs.length) : plural(txs.length, "transaction")],
    ["spends", "Every spend proved", !(bad.proof || bad.place || bad.condition),
      bad.proof || bad.place || bad.condition
        ? [bad.proof && plural(bad.proof, "spend") + " not proved", bad.place && plural(bad.place, "note") + " out of place", bad.condition && plural(bad.condition, "condition") + " not met"].filter(Boolean).join(", ")
        : plural(inputs, "spend") + ", " + fmt(proofs) + " by zero-knowledge proof"],
    ["verifiers", "Each proof checked", !both.split.length, both.split.length ? disagreement(both.split, "the spend with the code") : proofs ? TWICE : "there was none to check"],
    ["double", "Nothing spent twice", !bad.double, bad.double ? plural(bad.double, "double spend") : plural(inputs, "one-time code") + ", all different"],
    ["value", "No value created", !bad.value, bad.value ? plural(bad.value, "transaction") + " broke the rule" : fmt(paidIn) + " paid in, " + fmt(given) + " in gifts, no more"],
    ["roots", "Every tree rebuilt", !differ, differ ? differ + " of " + n + " differ from the mint's" : n + " of " + n + " roots match"],
    ["turnstile", "Turnstile holds", !over, over ? plural(over, "tree") + " with more spends than notes" : "no tree has more spends than notes"],
    ["supply", "Supply", supply === claim.supply, "counted " + fmt(supply) + ", the mint says " + fmt(claim.supply)],
    ["seal", "Seal", mySeal === claim.seal, mySeal === claim.seal ? mySeal.slice(0, 16) + "… is the mint's too" : mySeal.slice(0, 10) + "… here, " + plain(claim.seal).slice(0, 10) + "… at the mint"],
  ].map(([id, label, ok, note]) => ({ id, label, ok, note }));

  return {
    ok: checks.every((c) => c.ok), checks, work,
    transactions: txs.length, notes: outputs, spends: inputs, proofs, disagreements: both.split, supply, seal: mySeal, trees: mine,
  };
}

// The proof of every private spend, fetched a little ahead of the replay.
function proofsAhead(mint, txs) {
  const keys = txs.flatMap((t) => t.inputs.flatMap((i, k) => (i.zk ? [t.id + "&i=" + k] : [])));
  const next = ahead(keys, (key) => mint.bytes("/api/proof?tx=" + key));
  return (tx, i) => next(tx + "&i=" + i);
}

const FAULTS = { split: "THE TWO VERIFIERS DISAGREE", proof: "not proved", place: "out of place", condition: "condition not met", double: "SPENT TWICE", value: "value created" };
function txLine(s, { t, vin, vout, proofs, ms, faults }) {
  const amount = (n) => padLeft(n ? fmt(n) : dash, 9);
  const how = proofs ? plural(proofs, "proof") + ", " + seconds(ms) : t.kind === "deposit" ? "paid over Lightning" : t.inputs.length ? "opened" : "";
  return "  " + s.dim(padLeft(fmt(t.id), 6)) + "  " + pad(plain(t.kind).slice(0, 8), 9) + amount(vin) + amount(vout) + "   " + (s.width < 72 ? "" : s.dim(pad(how, 20)) + "  ") +
    (faults.length ? s.rose("REFUSED: " + faults.map((f) => FAULTS[f]).join(", ")) : s.teal("ok"));
}

export async function audit({ origin, json = false }) {
  const mint = new Mint(origin), s = out;
  const say = json ? () => {} : (text) => s.line(text);
  try {
    say("");
    say("  " + s.foil("ZAPPING AUDIT") + "  " + s.dim(origin));
    say("  Do not trust the mint. Replay it.");
    say("");
    const claim = await mint.json("/api/state");
    say("  The mint claims " + s.bold(plural(claim.transactions, "transaction")) + " and " + s.bold(fmt(claim.supply) + " test sats") + " in circulation.");
    say("");
    // The log only grows, so its first `transactions` entries are what the
    // claim is about, even if someone pays while the audit runs.
    const txs = await mint.log(claim.transactions, (n) => json || err.progress("  Downloading the log: " + fmt(n) + " of " + fmt(claim.transactions)));
    err.settle();
    say(s.dim("  " + padLeft("tx", 6) + "  " + pad("kind", 9) + padLeft("sats in", 9) + padLeft("sats out", 9)));
    const result = await replay({ claim, txs, proofOf: proofsAhead(mint, txs), onTx: (line) => say(txLine(s, line)) });

    if (json) {
      const { checks, work, trees, ...rest } = result;
      process.stdout.write(JSON.stringify({
        finished: true, mint: origin, epoch: claim.epoch, at: new Date().toISOString(), ...rest,
        claimed: { transactions: claim.transactions, supply: claim.supply, seal: claim.seal },
        checks, trees, checkingMs: Math.round(work),
      }, null, 2) + "\n");
      return result.ok ? 0 : 1;
    }
    say("");
    for (const c of result.checks) {
      const room = s.width - 34;
      const [first, ...rest] = wrap(c.note, Math.max(16, room));
      say("  " + pad(c.ok ? s.teal("checked") : s.rose("FAILED"), 9) + pad(s.bold(c.label), 22) + first);
      for (const l of rest) say(" ".repeat(33) + l);
    }
    say("");
    verdict(s, claim, result);
    return result.ok ? 0 : 1;
  } catch (e) {
    err.settle();
    if (json) process.stdout.write(JSON.stringify({ finished: false, ok: false, mint: origin, at: new Date().toISOString(), error: e.message }, null, 2) + "\n");
    else { err.line(""); err.line("  " + err.rose("The audit could not finish.")); err.para(plain(e.message)); err.para("This says nothing about the mint's numbers, good or bad."); err.line(""); }
    return 2;
  }
}

function verdict(s, claim, r) {
  const wrong = r.checks.filter((c) => !c.ok), ours = wrong.length === 1 && wrong[0].id === "verifiers";
  const words = r.ok
    ? "This computer replayed " + plural(r.transactions, "transaction") + ", checked " + plural(r.proofs, "zero-knowledge proof") + " and rebuilt " + DENOMINATIONS.length +
      " trees in " + seconds(r.work) + " of checking, and reached the same seal as the mint."
    : ours ? wrong[0].note + " Everything else adds up."
    : "Wrong: " + wrong.map((c) => c.label.toLowerCase() + " (" + c.note + ")").join("; ") + ".";
  const limits = r.ok ? "One thing a log cannot show: that each Lightning payment in really arrived." : "";
  const head = r.ok ? s.bold(s.teal("Everything adds up.")) : s.bold(s.rose(ours ? "This audit cannot vouch for every proof." : "The mint's numbers are wrong."));
  const cols = 34;
  if (s.tty && s.width >= 78) {
    // the seal this computer worked out, not the one it was told
    const room = s.width - cols - 5;
    const text = [head, "", ...wrap(words, room), "", ...wrap(limits, room).map((l) => s.dim(l)), "", ...r.seal.match(/.{32}/g).map((l) => s.dim(l))];
    for (const l of beside(sealLines(s, { ...claim, ...r }, cols, { ink: r.ok ? null : "rose" }), cols, text)) s.line(" " + l);
  } else {
    s.line("  " + head);
    s.para(words);
    if (limits) s.para(limits, { ink: (t) => s.dim(t) });
    s.line("  " + s.dim(s.width < 72 ? "seal " + r.seal.slice(0, 32) + "\n       " + r.seal.slice(32) : "seal " + r.seal));
  }
  s.line("");
}
