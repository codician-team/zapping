// End-to-end check of a running mint. Run with a base URL:
//   node tests/mint.e2e.js http://localhost:8787
//
// Every spend here is a real zero-knowledge proof made with the browser
// prover (site/zk), exactly as the wallet makes it.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  commitment, nullifier, solveStamp, Tree, DENOMINATIONS, seal, ZERO32,
  merklePath, txDigest, toB64, conditionHash, satisfied, canonical, lockHash, ownerAddress,
} from "../site/js/core.js";
import * as zk from "../site/zk/zk.js";

zk.initSync({ module: readFileSync(new URL("../site/zk/zk_bg.wasm", import.meta.url)) });

const base = process.argv[2] || "http://localhost:8787";
const rand = () => randomBytes(32).toString("hex");
const note = (d) => { const s = rand(), rho = rand(); return { d, s, rho, cm: commitment(d, s, rho) }; };
const outOf = ({ d, cm }) => ({ d, cm });

async function get(path) { return (await fetch(base + path)).json(); }
async function post(path, body, bits, extra = {}, nonceOverride) {
  const text = JSON.stringify(body);
  const nonce = nonceOverride ?? solveStamp(text, bits);
  const res = await fetch(base + path, { method: "POST", body: JSON.stringify({ body: text, nonce, ...extra }) });
  return { status: res.status, ...(await res.json()) };
}
async function leavesOf(d) {
  const all = [];
  for (;;) {
    const r = await get("/api/leaves?d=" + d + "&from=" + all.length);
    all.push(...r.leaves);
    if (!r.leaves.length || all.length >= r.total) return all;
  }
}
// Prove a spend of `ins` ({ d, s, rho, index, cond?, wit? }) into `outs`.
async function proved(kind, ins, outs) {
  const pub = [];
  for (const n of ins) {
    const c = n.cond ? conditionHash(n.cond) : ZERO32;
    const { root, siblings } = merklePath(await leavesOf(n.d), n.index);
    pub.push({ d: n.d, nf: nullifier(n.s), root, c, siblings });
  }
  const m = txDigest(kind, pub, outs);
  const proofs = ins.map((n, k) => toB64(zk.prove(JSON.stringify({ s: n.s, rho: n.rho, c: pub[k].c, d: n.d, siblings: pub[k].siblings, index: n.index, root: pub[k].root, m }))));
  const inputs = pub.map((p, k) => ({ d: p.d, nf: p.nf, root: p.root, ...(ins[k].cond ? { cond: ins[k].cond, wit: ins[k].wit } : {}) }));
  return { body: { kind, inputs, outputs: outs }, proofs };
}

const state0 = await get("/api/state");
assert.ok(state0.ok);
assert.equal(state0.zeroKnowledge, true, "the mint takes proofs");
const bits = state0.rules.stampBits;
const tx = (body, b, extra, nonce) => post("/api/tx", body, b, extra, nonce);
console.log("start: supply", state0.supply, "leaves", state0.leaves);

// 1. A request without a valid stamp is refused before anything else.
let r = await tx({ kind: "faucet", outputs: [outOf(note(1))] }, bits.faucet, {}, 0);
if (r.ok) console.log("  (nonce 0 happened to be valid)"); else assert.equal(r.status, 400);


// A made-up spend from a tree whose notes are all spent is refused for its
// proof. It must not trip the turnstile, or anyone could freeze the mint.
{
  const now = await get("/api/state");
  const d = [64, 32, 16, 8, 2].find((x) => now.trees[x].leaves === now.trees[x].spent);
  if (!d) console.log("  (no tree is fully spent, so the junk spend was not tried)");
  else {
    const n = note(d);
    r = await tx({ kind: "faucet", outputs: [outOf(n)] }, bits.faucet);
    assert.ok(r.ok, r.error); n.index = r.outputs[0].index;
    const burn = await proved("burn", [n], []);
    r = await tx(burn.body, bits.burn, { proofs: burn.proofs });
    assert.ok(r.ok, r.error);
    const { root } = (await get("/api/state")).trees[d];
    r = await tx({ kind: "swap", inputs: [{ d, nf: rand(), root }], outputs: [outOf(note(d))] }, bits.swap, { proofs: burn.proofs });
    assert.equal(r.status, 403, r.error);
    assert.equal((await get("/api/state")).frozen, false, "junk must not freeze the mint");
    console.log("junk spend against a fully spent tree refused, mint not frozen");
  }
}

// 2. Faucet: 21 = 16 + 4 + 1.
const mine = [note(16), note(4), note(1)];
r = await tx({ kind: "faucet", outputs: mine.map(outOf) }, bits.faucet);
assert.ok(r.ok, r.error);
r.outputs.forEach((o, i) => { mine[i].index = o.index; });
assert.equal(r.state.supply, state0.supply + 21);
console.log("faucet ok, tx", r.tx);

// 3. The faucet refuses more than its limit, and a repeated commitment.
r = await tx({ kind: "faucet", outputs: [note(64), note(1)].map(outOf) }, bits.faucet);
assert.equal(r.status, 400);
r = await tx({ kind: "faucet", outputs: [{ d: 16, cm: mine[0].cm }] }, bits.faucet);
assert.equal(r.status, 409);

// 4. Swap 16 + 4 into 8 + 8 + 4, privately.
const next = [note(8), note(8), note(4)];
let p = await proved("swap", [mine[0], mine[1]], next.map(outOf));
r = await tx(p.body, bits.swap, { proofs: p.proofs });
assert.ok(r.ok, r.error);
r.outputs.forEach((o, i) => { next[i].index = o.index; });
assert.equal(r.state.supply, state0.supply + 21);
console.log("private swap ok, tx", r.tx);

// 5. Refusals: double spend, unequal value, the old opening format, a proof
// moved to another transaction, a tampered nullifier, an unknown root, a
// missing proof, the same note twice.
p = await proved("swap", [mine[0]], [outOf(note(16))]);
r = await tx(p.body, bits.swap, { proofs: p.proofs });
assert.equal(r.status, 409, "double spend");
p = await proved("swap", [next[0]], [outOf(note(16))]);
r = await tx(p.body, bits.swap, { proofs: p.proofs });
assert.equal(r.status, 400, "unequal value");
r = await tx({ kind: "swap", inputs: [{ d: 8, index: next[0].index, s: next[0].s, rho: next[0].rho }], outputs: [outOf(note(8))] }, bits.swap);
assert.equal(r.status, 400, "openings are refused");
p = await proved("swap", [next[0]], [outOf(note(8))]);
r = await tx({ ...p.body, outputs: [outOf(note(8))] }, bits.swap, { proofs: p.proofs });
assert.equal(r.status, 403, "a proof made for other outputs fails");
r = await tx({ ...p.body, inputs: [{ ...p.body.inputs[0], nf: rand() }] }, bits.swap, { proofs: p.proofs });
assert.equal(r.status, 403, "a proof with another nullifier fails");
r = await tx({ ...p.body, inputs: [{ ...p.body.inputs[0], root: rand() }] }, bits.swap, { proofs: p.proofs });
assert.equal(r.status, 400, "an unknown root is refused");
r = await tx(p.body, bits.swap, { proofs: [] });
assert.equal(r.status, 400, "a spend without a proof is refused");
p = await proved("swap", [next[0], next[0]], [outOf(note(16))]);
r = await tx(p.body, bits.swap, { proofs: p.proofs });
assert.equal(r.status, 409, "same note twice in one transaction");

// 6. Burn the 1, privately.
p = await proved("burn", [mine[2]], []);
r = await tx(p.body, bits.burn, { proofs: p.proofs });
assert.ok(r.ok, r.error);
assert.equal(r.state.supply, state0.supply + 20);
console.log("private burn ok, tx", r.tx);

// 7. find locates a commitment.
r = await get("/api/find?cm=" + next[2].cm);
assert.ok(r.found && r.d === 4 && r.index === next[2].index);

// 8. Conditions: a refundable deposit, slash path = host preimage AND
// beneficiary key; refund path = sender key after a time.
{
  const st = await get("/api/state");
  const pre = rand(), wb = rand(), ws = rand();
  const cond = canonical({ any: [{ all: [{ hash: lockHash(pre) }, { owner: ownerAddress(wb) }] }, { all: [{ owner: ownerAddress(ws) }, { after: st.now + 3600 }] }] });
  const c = conditionHash(cond);
  const fund = note(4);
  r = await tx({ kind: "faucet", outputs: [outOf(fund)] }, bits.faucet);
  assert.ok(r.ok, r.error); fund.index = r.outputs[0].index;
  const s = rand(), rho = rand();
  const locked = { d: 4, s, rho, cm: commitment(4, s, rho, c), cond };
  p = await proved("swap", [fund], [outOf(locked)]);
  r = await tx(p.body, bits.swap, { proofs: p.proofs });
  assert.ok(r.ok, r.error); locked.index = r.outputs[0].index;
  const spendLocked = async (wit) => { const q = await proved("swap", [{ ...locked, wit }], [outOf(note(4))]); return tx(q.body, bits.swap, { proofs: q.proofs }); };
  r = await spendLocked({ pre: [pre] }); assert.equal(r.status, 403, "host alone cannot collect");
  r = await spendLocked({ own: [wb] }); assert.equal(r.status, 403, "beneficiary alone cannot slash");
  r = await spendLocked({ own: [ws] }); assert.equal(r.status, 403, "sender cannot refund before the time");
  r = await spendLocked({ pre: [pre], own: [wb] }); assert.ok(r.ok, "slash path works: " + r.error);
  console.log("conditions ok: three refusals, then the slash path");
}

// 9. A payment code holds envelopes; paying fills them.
{
  const want = [note(2), note(1)];
  r = await post("/api/board", { kind: "request", outs: want.map(outOf), memo: "coffee" }, bits.request);
  assert.ok(r.ok && r.amount === 3, r.error);
  const code = r.id;
  let q = await get("/api/request?id=" + code);
  assert.ok(q.memo === "coffee" && q.paid === 0 && !q.complete);
  const payer = note(4);
  r = await tx({ kind: "faucet", outputs: [outOf(payer)] }, bits.faucet); payer.index = r.outputs[0].index;
  p = await proved("swap", [payer], [...q.outs, outOf(note(1))]);
  r = await tx(p.body, bits.swap, { proofs: p.proofs });
  assert.ok(r.ok, r.error);
  q = await get("/api/request?id=" + code);
  assert.ok(q.complete, "payment code is complete");
  console.log("payment code ok:", code);
}

// 10. A tip jar: the owner adds envelopes; a tipper fills some.
{
  const key = rand(), envs = [note(1), note(2), note(4)];
  r = await post("/api/board", { kind: "jar", key, title: "Stream", outs: envs.map(outOf) }, bits.jar);
  assert.ok(r.ok, r.error);
  const jarId = r.id;
  r = await post("/api/board", { kind: "jar", key: rand(), outs: [] }, bits.jar);
  assert.ok(r.ok && r.id !== jarId, "another key makes another jar");
  let j = await get("/api/jar?id=" + jarId);
  assert.equal(j.free.length, 3);
  const tipper = note(4);
  r = await tx({ kind: "faucet", outputs: [outOf(tipper)] }, bits.faucet); tipper.index = r.outputs[0].index;
  const pick = j.free.filter((e) => e.d === 2 || e.d === 1);
  p = await proved("swap", [tipper], [...pick, outOf(note(1))]);
  r = await tx(p.body, bits.swap, { proofs: p.proofs });
  assert.ok(r.ok, r.error);
  j = await get("/api/jar?id=" + jarId);
  assert.ok(j.received.amount === 3 && j.free.length === 1, "jar shows 3 received");
  const f = await get("/api/found?cm=" + envs.map((e) => e.cm).join(","));
  assert.equal(Object.keys(f.found).length, 2);
  console.log("tip jar ok:", jarId);
}

// 11. Four proofs in one transaction fit the mint's CPU budget.
{
  const four = [note(1), note(1), note(1), note(1)];
  r = await tx({ kind: "faucet", outputs: four.map(outOf) }, bits.faucet);
  assert.ok(r.ok, r.error); r.outputs.forEach((o, i) => { four[i].index = o.index; });
  p = await proved("swap", four, [outOf(note(4))]);
  r = await tx(p.body, bits.swap, { proofs: p.proofs });
  assert.ok(r.ok, "four proofs in one transaction: " + r.error);
  console.log("four proofs in one transaction ok, tx", r.tx);
}

// 12. Replay the whole public log, verify every proof, and compare.
{
  const state = await get("/api/state");
  const trees = {}, spent = {}, leaves = {}, roots = {};
  for (const d of DENOMINATIONS) { trees[d] = new Tree(); spent[d] = new Set(); leaves[d] = []; roots[d] = new Set(); }
  let from = 1, seen = 0, proofs = 0;
  for (;;) {
    const page = await get("/api/log?from=" + from);
    for (const t of page.txs) {
      let vin = 0, vout = 0;
      const m = txDigest(t.kind, t.inputs, t.outputs, t.kind === "withdraw" ? "ln:" + t.ln.hash + ":" + t.ln.msat : "");
      for (const [k, i] of t.inputs.entries()) {
        const c = i.cond !== undefined ? conditionHash(i.cond) : ZERO32;
        if (i.cond !== undefined) {
          assert.equal(canonical(JSON.parse(i.cond)), i.cond, "condition is canonical, tx " + t.id);
          assert.ok(satisfied(JSON.parse(i.cond), i.wit, Math.floor(t.ts / 1000)), "condition was met, tx " + t.id);
        }
        if (i.zk) {
          assert.ok(roots[i.d].has(i.root), "root existed, tx " + t.id);
          assert.equal(i.c, c);
          const bytes = new Uint8Array(await (await fetch(base + "/api/proof?tx=" + t.id + "&i=" + k)).arrayBuffer());
          assert.ok(zk.verify(JSON.stringify({ root: i.root, nf: i.nf, d: i.d, c, m }), bytes), "proof verifies, tx " + t.id);
          proofs++;
        } else {
          assert.equal(commitment(i.d, i.s, i.rho, c), leaves[i.d][i.index], "input opens its leaf, tx " + t.id);
          assert.equal(nullifier(i.s), i.nf);
        }
        assert.ok(!spent[i.d].has(i.nf), "no double spend, tx " + t.id);
        spent[i.d].add(i.nf); vin += i.d;
      }
      for (const o of t.outputs) {
        assert.equal(trees[o.d].append(o.cm), o.index);
        roots[o.d].add(trees[o.d].root());
        leaves[o.d].push(o.cm); vout += o.d;
      }
      if (t.kind === "swap") assert.equal(vin, vout);
      if (t.kind === "faucet") assert.ok(vin === 0 && vout <= state.rules.faucetMax);
      if (t.kind === "burn") assert.equal(vout, 0);
      if (t.kind === "deposit") assert.ok(vin === 0 && vout === t.ln.sat, "deposit issues what was paid, tx " + t.id);
      if (t.kind === "withdraw") assert.equal(vin, t.ln.msat / 1000 + t.ln.reserve + vout, "payout balances, tx " + t.id);
      seen++; from = t.id + 1;
    }
    if (seen >= page.total || !page.txs.length) break;
  }
  const mineTrees = {}; let supply = 0;
  for (const d of DENOMINATIONS) {
    mineTrees[d] = { leaves: trees[d].count, spent: spent[d].size, root: trees[d].root() };
    assert.equal(mineTrees[d].root, state.trees[d].root, "root of tree " + d);
    assert.ok(spent[d].size <= trees[d].count, "turnstile " + d);
    supply += d * (trees[d].count - spent[d].size);
  }
  assert.equal(supply, state.supply);
  assert.equal(seal(mineTrees), state.seal);
  console.log("replayed", seen, "transactions and verified", proofs, "proofs; roots, supply and seal all match. supply =", supply);
}
console.log("ALL CHECKS PASSED");
