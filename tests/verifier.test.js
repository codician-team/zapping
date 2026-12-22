// The second verifier (verifier/verify.js) against the first one (Plonky3, as the
// WebAssembly in site/zk and lib/zk). They must give the same answer to honest
// proofs, to proofs about something else, and to thousands of damaged ones.
//
// Some tests load an edited copy of the verifier: with its inner functions
// exported, or with one rule or one check changed, to show that it matters.
// The file itself has no switches.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomInt } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import * as zk from "../site/zk/zk.js";
import * as lib from "../lib/index.js";
import { entry, witness, rootOf } from "../site/js/member.js";
import { commitment, nullifier, merklePath, Tree } from "../site/js/core.js";
import { verifySpend, verifyMember } from "../verifier/verify.js";

const here = (p) => new URL(p, import.meta.url), vectors = JSON.parse(readFileSync(here("../lib/vectors.json")));
zk.initSync({ module: readFileSync(here("../site/zk/zk_bg.wasm")) });
const source = readFileSync(here("../verifier/verify.js"), "utf8");
const hex32 = () => randomBytes(32).toString("hex");

// ---------------------------------------------------------------- edited copies
const INSIDE = "\nexport { sha256, times, P, extension, Reader, readProof, listRoot, framed, text, concat, checkLeaves, node, SPEND, MEMBER };";
const seen = new Set(); // every reason for which some copy has refused something
globalThis.__refused = (why) => seen.add(why);
async function copy(...edits) {
  let s = source;
  for (const [from, to] of [["const refuse = (why) => {", "const refuse = (why) => { globalThis.__refused(why); globalThis.__why ??= why;"], ...edits]) {
    assert.equal(s.split(from).length, 2, "must be there exactly once: " + from);
    s = s.replace(from, () => to);
  }
  return import("data:text/javascript;base64," + Buffer.from(s + INSIDE).toString("base64"));
}
const V = await copy();
const why = (run) => { globalThis.__why = undefined; const ok = run(); return ok ? "accepted" : globalThis.__why ?? "a mistake in the program"; };

// ---------------------------------------------------------------- honest proofs
// A vote as the polls make it, and a note with numbers that use every bit of every field.
const mine = entry("lunch"), ballots = [entry("lunch").commitment, mine.commitment, entry("lunch").commitment];
const vote = (() => {
  const json = witness({ list: ballots, entry: mine, scope: "lunch", message: "pizza" }), { root, d, c, m } = JSON.parse(json);
  return { root, nf: mine.code, d, c, m, proof: zk.prove(json) };
})();
const note = (() => {
  const s = hex32(), rho = hex32(), c = hex32(), m = hex32(), d = 0x9123456789abcdefn, index = 5;
  const leaves = Array.from({ length: 11 }, (_, i) => (i === index ? commitment(d, s, rho, c) : hex32())), { root, siblings } = merklePath(leaves, index);
  return { root, nf: nullifier(s), d, c, m, proof: zk.prove(JSON.stringify({ s, rho, c, d: d.toString(16), siblings, index, root, m })) };
})();
const me = lib.identity(), list = [lib.identity().commitment, me.commitment, lib.identity().commitment];
const member = (scope, message) => ({ list, scope, message, ...lib.prove({ list, identity: me, scope, message }) });
const lunch = member("öğle yemeği", "pizza 🍕"), empty = member("", "");

const firstSpend = (x) => { try { return zk.verify(JSON.stringify({ ...x, d: typeof x.d === "bigint" ? x.d.toString(16) : x.d, proof: undefined }), x.proof) === true; } catch { return false; } };
const kinds = {
  spend: { S: V.SPEND, input: vote, first: firstSpend, second: verifySpend, inside: V.verifySpend },
  member: { S: V.MEMBER, input: lunch, first: lib.verify, second: verifyMember, inside: V.verifyMember },
};
// Both verifiers, which have to agree.
function both(kind, input, note) {
  const a = kinds[kind].first(input), b = kinds[kind].second(input);
  assert.equal(b, a, `the first verifier says ${a}, the second ${b}: ${note}`);
  return a;
}
const changed = (bytes, at, xor = 1) => { const out = bytes.slice(); out[at] ^= xor; return out; };

test("honest proofs pass, in both", () => {
  assert.equal(both("spend", vote, "a vote"), true);
  assert.equal(both("spend", note, "a note"), true);
  assert.equal(both("member", lunch, "a member"), true);
  assert.equal(both("member", empty, "empty texts"), true);
  const root = lib.rootOf(list);
  assert.equal(both("member", { ...lunch, list: undefined, root }, "a root for the list"), true);
  assert.equal(both("member", { ...lunch, root }, "a root and the list"), true);
});

test("the vectors", () => {
  assert.equal(vectors.statement, V.MEMBER.label);
  const digest = (...parts) => Buffer.from(V.sha256(...parts)).toString("hex");
  assert.equal(digest(V.text("zap/memb")), vectors.condition);
  assert.equal(Buffer.from(V.listRoot([])).toString("hex"), vectors.emptyRoot);
  const proof = new Uint8Array(Buffer.from(vectors.proof.base64, "base64"));
  vectors.cases.forEach((c, i) => {
    assert.equal(Buffer.from(V.listRoot(c.list)).toString("hex"), c.root, c.name);
    assert.equal(digest(V.text("zap/scop"), V.framed(c.scope)), c.scopeHash, c.name);
    assert.equal(digest(V.text("zap/sign"), Buffer.from(c.scopeHash, "hex"), V.framed(c.message)), c.m, c.name);
    const claim = { list: c.list, scope: c.scope, message: c.message, code: c.code, proof };
    assert.equal(both("member", claim, c.name), i === vectors.proof.case, c.name);
  });
});

test("a proof is about its own list, scope, message, code and amount only", () => {
  for (const x of [vote, note]) for (const wrong of [
    { root: hex32() }, { root: rootOf(ballots.slice(1)) }, { nf: hex32() }, { nf: entry("lunch").code }, { c: hex32() }, { m: hex32() },
    { d: 0 }, { d: 2 }, { d: x.d === 1 ? 2 ** 32 : x.d ^ 1n }, { d: x.d === 1 ? 2 ** 32 + 1 : x.d ^ (1n << 63n) },
    { m: x.m.replace(/.$/, (n) => (parseInt(n, 16) ^ 1).toString(16)) }, { root: x.nf, nf: x.root },
  ]) assert.equal(both("spend", { ...x, ...wrong }, JSON.stringify(wrong, (_, v) => String(v))), false);
  for (const wrong of [
    { scope: "dinner" }, { scope: "öğle yemeği " }, { scope: "öğle yemeği".normalize("NFD") }, { message: "soup" }, { message: "" },
    { code: hex32() }, { code: lib.codeFor(me, "dinner") }, { code: lib.codeFor(lib.identity(), "öğle yemeği") }, { proof: empty.proof },
    { list: list.slice(0, 2) }, { list: [list[1], list[0], list[2]] }, { list: [...list, list[0]] }, { list: [] }, { root: lib.rootOf(list.slice(1)) },
    { list: undefined, root: hex32() },
  ]) assert.equal(both("member", { ...lunch, ...wrong }, JSON.stringify(wrong)), false);
});

test("a proof of one statement is not one of the other", () => {
  // the same entry in both, and with the first byte changed too
  for (const proof of [vote.proof, note.proof, changed(vote.proof, 0, 1 ^ 130)]) {
    assert.equal(both("member", { ...lunch, proof }, "a spend as a member"), false);
    assert.equal(both("member", { list: undefined, root: vote.root, scope: "lunch", message: "pizza", code: vote.nf, proof }, "its own values"), false);
  }
  for (const proof of [lunch.proof, changed(lunch.proof, 0, 1 ^ 130)]) assert.equal(both("spend", { ...vote, proof }, "a member as a spend"), false);
});

test("shorter and longer proofs", () => {
  for (const [kind, { input }] of Object.entries(kinds)) {
    const { proof } = input, n = proof.length;
    const cut = [0, 1, 2, 33, 100, 5000, n >> 1, n - 40, n - 9, n - 5, n - 4, n - 1, ...Array.from({ length: 20 }, () => randomInt(n))];
    for (const k of cut) assert.equal(both(kind, { ...input, proof: proof.slice(0, k) }, "cut to " + k), false);
    for (const tail of [[0], [1], [0, 0, 0, 0], [...randomBytes(32)], [...proof]]) assert.equal(both(kind, { ...input, proof: Uint8Array.from([...proof, ...tail]) }, "longer by " + tail.length), false);
    for (const k of [1, 2, 40, n >> 1, n - 1]) {
      assert.equal(both(kind, { ...input, proof: Uint8Array.from([...proof.subarray(0, k), 0, ...proof.subarray(k)]) }, "a byte more at " + k), false);
      assert.equal(both(kind, { ...input, proof: Uint8Array.from([...proof.subarray(0, k), ...proof.subarray(k + 1)]) }, "a byte less at " + k), false);
    }
  }
});

test("malformed input is false, never an exception", () => {
  const odd = [undefined, null, 0, -1, 1.5, NaN, Infinity, 2 ** 53, 2n ** 64n, -1n, true, "", "zz", "0x4", {}, [], [1], Symbol("x"), () => 1, new Uint8Array(0), new Uint8Array(500), new Uint16Array(32), "\ud800"];
  for (const verify of [verifySpend, verifyMember]) {
    for (const x of odd) assert.equal(verify(x), false);
    assert.equal(verify(), false);
    assert.equal(verify({ get root() { throw new Error("no"); }, get list() { throw new Error("no"); } }), false);
  }
  for (const [key, input, verify] of [...["root", "nf", "d", "c", "m", "proof"].map((k) => [k, vote, verifySpend]), ...["list", "scope", "message", "code", "proof"].map((k) => [k, lunch, verifyMember])])
    for (const x of odd) if (!(typeof x === "string" && x !== "\ud800" && (key === "scope" || key === "message"))) assert.equal(verify({ ...input, [key]: x }), false, key + " " + typeof x);
  // one spelling of every value
  for (const spell of [(h) => h.toUpperCase(), (h) => h + "\n", (h) => " " + h, (h) => "0x" + h, (h) => h + "00", (h) => h.slice(2), (h) => new String(h), (h) => [h], (h) => Buffer.from(h, "hex")]) {
    for (const key of ["root", "nf", "c", "m"]) assert.equal(verifySpend({ ...note, [key]: spell(note[key]) }), false);
    assert.equal(verifyMember({ ...lunch, code: spell(lunch.code) }), false);
    assert.equal(verifyMember({ ...lunch, list: [list[0], list[1], spell(list[2])] }), false);
    assert.equal(verifyMember({ ...lunch, list: undefined, root: spell(lib.rootOf(list)) }), false);
  }
  for (const bad of ["0".repeat(64), undefined]) assert.equal(verifyMember({ ...lunch, list: [...list, bad] }), false);
  for (const { input, second } of Object.values(kinds)) {
    const { proof } = input;
    for (const p of [proof.buffer, [...proof], Buffer.from(proof).toString("base64"), new Uint8ClampedArray(proof), new DataView(proof.buffer)]) assert.equal(second({ ...input, proof: p }), false);
    assert.equal(second({ ...input, proof: Buffer.from(proof) }), true, "a Buffer is a Uint8Array");
  }
});

// ---------------------------------------------------------------- damaged proofs
// Where everything stands in a proof: a copy that reads positions instead of values.
const map = await copy(
  ["return x < P ? times(x, FROM_TWO32) : refuse(\"a number that is not below P\");", "return this.at - 4;"],
  ["const zero = () => (element() === 0 ? 0 : refuse(\"an unused field that is not zero\"));", "const zero = element;"],
  ["  r.list(ROUNDS, zero);", "  p.unused = r.list(ROUNDS, zero);"],
  ["  zero();  ", "  p.unused.push(zero());  "],
);
function layout(kind, proof) {
  const lengths = [], number = map.Reader.prototype.number;
  map.Reader.prototype.number = function () { const from = this.at, value = number.call(this); lengths.push({ from, to: this.at, value }); return value; };
  try { return { ...map.readProof(new Uint8Array(proof), kinds[kind].S), lengths }; } finally { map.Reader.prototype.number = number; }
}
const inBytes = (value, n) => Array.from({ length: n }, (_, i) => (i < 5 ? Math.floor(value / 2 ** (7 * i)) % 128 : 0) | (i < n - 1 ? 128 : 0));
const splice = (proof, from, to, bytes) => Uint8Array.from([...proof.subarray(0, from), ...bytes, ...proof.subarray(to)]);

test("a length has one spelling", () => {
  // The decoder in the first verifier reads up to 5 bytes for a length and 10 for the height.
  for (const [kind, { input }] of Object.entries(kinds)) {
    const { lengths } = layout(kind, input.proof), last = lengths.length - 1;
    for (const k of [0, 1, 2, 3, 7, 20, last >> 1, last - 1, last, ...Array.from({ length: 6 }, () => randomInt(last))]) {
      const { from, to, value } = lengths[k];
      for (const n of [to - from + 1, 5, 6, 10, 11]) assert.equal(both(kind, { ...input, proof: splice(input.proof, from, to, inBytes(value, n)) }, `length ${k} in ${n} bytes`), false);
      for (const other of [value + 1, value - 1, 0, 2 ** 31]) assert.equal(both(kind, { ...input, proof: splice(input.proof, from, to, inBytes(other, other < 128 ? 1 : 5)) }, `length ${k} changed`), false);
    }
  }
});

const NOT_IN_TREE = "a row that is not in the Merkle tree";
test("every reason to refuse is reached, and the first verifier refuses the same proof", () => {
  for (const [kind, { input, inside }] of Object.entries(kinds)) {
    const { proof } = input, at = layout(kind, proof);
    const expect = (reason, bytes) => {
      const said = why(() => inside({ ...input, proof: bytes }));
      // Now and then two queries end in the same leaf, and then the two contradict each other first.
      if (reason !== NOT_IN_TREE || said !== "two answers for one leaf") assert.equal(said, reason, kind);
      assert.equal(both(kind, { ...input, proof: bytes }, reason), false);
    };
    const flip = (where) => changed(proof, where), end = (p) => p.path.at(-1).byteOffset + 32;
    expect("an unexpected byte", flip(0));
    expect("the proof is too short", proof.slice(0, -1));
    expect("bytes after the end of the proof", Uint8Array.from([...proof, 0]));
    expect("a list of the wrong length", flip(at.lengths[0].from));
    expect("a number without an end", splice(proof, 1, 2, [129, 128, 128, 128, 128, 0]));
    expect("a number written in more bytes than it needs", splice(proof, 1, 2, [129, 0]));
    expect("a number that is not below P", splice(proof, at.trace[3][1], at.trace[3][1] + 4, [1, 0, 0, 0x78]));
    for (const where of at.unused) for (const byte of [0, 1, 2]) expect("an unused field that is not zero", flip(where + byte));
    expect("a table of another height", flip(at.lengths.at(-1).from));
    // the claimed values and the final polynomial change every random choice after them
    expect("the rules do not hold", flip(at.trace[40][0]));
    expect("the rules do not hold", flip(at.quotient[7][1][2]));
    expect("the rules do not hold", flip(at.traceRoot.byteOffset));
    for (const field of ["batchWork", "queryWork"]) {
      let n = 1; while (why(() => inside({ ...input, proof: changed(proof, at[field], n) })) !== "not enough proof of work") n++;
      expect("not enough proof of work", changed(proof, at[field], n));
    }
    // what is opened at the end changes nothing before it, so only its own check can notice
    for (const tree of Object.values(at.opened)) {
      expect(NOT_IN_TREE, flip(tree.rows[4][0][3]));
      expect(NOT_IN_TREE, flip(tree.salts.at(-1).at(-1)[3]));
      expect(NOT_IN_TREE, flip(tree.path[9].byteOffset + 31));
      expect(NOT_IN_TREE, flip(end(tree) - 1));
    }
    for (const round of at.folds) {
      expect("the folds do not lead to the final polynomial", flip(round.siblings[7][14][0]));
      expect(NOT_IN_TREE, flip(round.path[0].byteOffset));
      expect(NOT_IN_TREE, flip(round.salts[0][0][0]));
    }
    // a path with one hash more or less, and its length to match
    const { path } = at.opened.trace, start = path[0].byteOffset, stop = end(at.opened.trace), length = at.lengths.find((l) => l.to === start);
    const inShort = (n) => inBytes(n, n < 128 ? 1 : 2);
    expect("a Merkle path that is too short", splice(proof, length.from, stop, [...inShort(path.length - 1), ...proof.subarray(start, stop - 32)]));
    expect("a Merkle path that is too long", splice(proof, length.from, stop, [...inShort(path.length + 1), ...proof.subarray(start, stop), ...randomBytes(32)]));
  }
  // In the last round 64 queries share 256 leaves. In the published proof some meet, and must say the same.
  const { list, scope, message, code } = vectors.cases[vectors.proof.case], proof = new Uint8Array(Buffer.from(vectors.proof.base64, "base64"));
  const at = layout("member", proof).folds[1].salts, said = at.map(([[x]]) => Buffer.from(proof.subarray(x, x + 16)).toString("hex"));
  const again = said.findIndex((x, i) => said.indexOf(x) !== i);
  assert.ok(again > 0);
  const claim = { list, scope, message, code, proof: changed(proof, at[again][0][0]) };
  assert.equal(why(() => V.verifyMember(claim)), "two answers for one leaf");
  assert.equal(both("member", claim, "two answers"), false);
  // reasons that have nothing to do with the bytes of the proof
  const E = V.extension(4, 11);
  assert.throws(() => E.inverse([0, 0, 0, 0]), /division by zero/);
  for (const x of [{ d: 1.5 }, { d: -1 }, { m: "" }, { proof: "" }]) assert.equal(V.verifySpend({ ...vote, ...x }), false);
  for (const x of [{ root: hex32() }, { scope: 1 }, { list: 1 }, { list: ["0".repeat(64)] }]) assert.equal(V.verifyMember({ ...lunch, ...x }), false);
  const reasons = [...source.matchAll(/refuse\("([^"]+)"\)/g)].map((m) => m[1]);
  assert.ok(reasons.length > 20);
  assert.deepEqual(reasons.filter((r) => !seen.has(r)), [], "never reached");
});

// A proof that is honest except that each of its commitments has a second root, which no
// path leads to. Plonky3 0.8.0 ignores such roots, and until 22 December 2026 so did the
// first verifier. prover/zap-spend/tests/one_form.rs makes this file.
test("a commitment is one root: a proof with two is refused by every build", async () => {
  const s = "11".repeat(32), rho = "22".repeat(32), tree = new Tree(), proof = new Uint8Array(readFileSync(here("fixtures/spend-two-roots.bin")));
  tree.append(commitment(4, s, rho));
  const input = { root: tree.root(), nf: nullifier(s), d: 4, c: "00".repeat(32), m: "5a".repeat(32), proof };
  assert.equal(proof[1], 2, "two roots, to begin with");
  assert.equal(both("spend", input, "two roots"), false);
  assert.equal(why(() => V.verifySpend(input)), "a list of the wrong length");
  const mint = await import("../worker/zk/zk.js");
  mint.initSync({ module: readFileSync(here("../worker/zk/zk_bg.wasm")) });
  assert.equal(mint.verify(JSON.stringify({ ...input, proof: undefined }), proof), false);
  assert.equal(mint.verify(JSON.stringify({ ...vote, proof: undefined }), vote.proof), true);
  // The second roots are all that is wrong: a copy that hears every root and looks at the first accepts it.
  const loose = await copy(["root = () => this.list(1, this.digest)[0];", "root = () => { const all = this.list(null, this.digest), root = all[0].slice(); root.all = concat(...all); return root; };"],
    ...["p.traceRoot", "p.quotientRoot", "p.maskRoot", "root"].map((x) => [`transcript.absorb(${x});`, `transcript.absorb(${x}.all);`]));
  assert.equal(loose.verifySpend(input), true);
  assert.equal(loose.verifySpend(vote), true);
  assert.equal(loose.verifySpend({ ...input, m: hex32() }), false);
});

test("random single-byte changes: 400 for each statement, and both verifiers agree on every one", async () => {
  // Three workers. A quarter of the changes goes to bytes that say how to read the rest.
  const work = `
    const { workerData: { base, kind, input, changes }, parentPort } = require("node:worker_threads"), { readFileSync } = require("node:fs");
    (async () => {
      const lib = await import(base + "lib/index.js"), zk = await import(base + "site/zk/zk.js"), V = await import(base + "verifier/verify.js");
      zk.initSync({ module: readFileSync(new URL(base + "site/zk/zk_bg.wasm")) });
      const { proof, ...json } = input;
      const first = kind === "spend" ? (p) => zk.verify(JSON.stringify(json), p) : (p) => lib.verify({ ...input, proof: p });
      const second = kind === "spend" ? (p) => V.verifySpend({ ...input, proof: p }) : (p) => V.verifyMember({ ...input, proof: p });
      parentPort.postMessage(changes.map(([at, xor]) => { const p = proof.slice(); p[at] ^= xor; return [first(p), second(p)]; }));
    })();`;
  for (const [kind, { input }] of Object.entries(kinds)) {
    const { proof } = input, { lengths } = layout(kind, proof);
    const changes = Array.from({ length: 400 }, (_, i) => [i % 4 ? randomInt(proof.length) : lengths[randomInt(lengths.length)].from, randomInt(1, 256)]);
    const parts = [0, 1, 2].map((k) => changes.filter((_, i) => i % 3 === k));
    const answers = await Promise.all(parts.map((part) => new Promise((done, fail) => {
      new Worker(work, { eval: true, workerData: { base: here("../").href, kind, input, changes: part } }).once("message", done).once("error", fail);
    })));
    parts.forEach((part, k) => part.forEach(([at, xor], i) => {
      const [first, second] = answers[k][i];
      if (first === second && !first) return;
      const file = join(tmpdir(), `verifier-${kind}-${Date.now()}.json`);
      writeFileSync(file, JSON.stringify({ ...input, proof: Buffer.from(changed(proof, at, xor)).toString("base64") }));
      assert.fail(`${kind}, byte ${at} changed by ${xor}: the first verifier says ${first}, the second ${second}. Kept in ${file}`);
    }));
  }
});

// ---------------------------------------------------------------- the rules
// Both verifiers combine the rules with random numbers and compare the result with the
// prover's. An honest proof passes only if all 745 are the same polynomials in both.
test("all 745 rules count: none is zero, so none could be left out unnoticed", async () => {
  const listed = [];
  globalThis.__rules = (values) => { listed.push(values); return values; };
  const spy = await copy(["  return out;\n}\n\n// ---------------------------------------------------------------- 7.", "  return globalThis.__rules(out);\n}\n\n// ---------------------------------------------------------------- 7."]);
  for (const run of [() => spy.verifySpend(vote), () => spy.verifySpend(note), () => spy.verifyMember(lunch)]) assert.equal(run(), true);
  for (const values of listed) {
    assert.equal(values.length, 745);
    assert.ok(values.every((v) => v.some((x) => x !== 0)));
  }
  // and leaving one out is noticed, wherever it is
  for (const k of [0, 384, 385, 744, ...Array.from({ length: 30 }, () => randomInt(745))]) {
    globalThis.__rules = (values) => values.map((v, i) => (i === k ? v.map(() => 0) : v));
    assert.equal(why(() => spy.verifySpend(note)), "the rules do not hold", "rule " + k);
    assert.equal(why(() => spy.verifyMember(lunch)), "the rules do not hold", "rule " + k);
  }
});

test("a rule that is slightly wrong refuses honest proofs", async () => {
  const wrong = [ // [family in SOUNDNESS.md, what it says, what it says now]
    ["BOOL", "rule(mul(bit, sub(bit, ONE)))", "rule(mul(bit, sub(bit, lift(2))))"],
    ["BOOL dir", "[now.isRight]].flat()", "[now.newA[0]]].flat()"],
    ["SIG1", "mix(e, 6, 11, 25)", "mix(e, 6, 11, 26)"],
    ["CH", "add(mul(e[i], f[i])", "add(mul(e[i], g[i])"],
    ["SIG0", "mix(a, 2, 13, 22)", "mix(a, 3, 13, 22)"],
    ["MAJ", "mul(c[i], xor(a[i], b[i]))", "mul(c[i], add(a[i], b[i]))"],
    ["ADD_TMP1", "[pack(h), now.Sigma1, now.ch]", "[pack(g), now.Sigma1, now.ch]"],
    ["ADD_T1", "[now.sum1, fixed.k, now.w[0]]", "[now.sum1, fixed.k, now.w[1]]"],
    ["ADD_NA", "[now.t1, now.Sigma0, now.maj]", "[now.t1, now.Sigma0, now.ch]"],
    ["ADD_NE", "[pack(d), now.t1]", "[pack(c), now.t1]"],
    ["SHIFT", "allEqual(next.state.map(pack), after, notLast)", "allEqual(next.state.map(pack), after)"],
    ["W0_BRIDGE", "equal(now.w[0], pack(now.w0Bits))", "equal(now.w[0], pack(now.w14Bits))"],
    ["W14_BRIDGE", "equal(now.w[14], pack(now.w14Bits))", "equal(now.w[13], pack(now.w14Bits))"],
    ["SSIG0", "mix(next.w0Bits, 7, 18, 3, true)", "mix(next.w0Bits, 7, 18, 3)"],
    ["SSIG1", "mix(now.w14Bits, 17, 19, 10, true)", "mix(now.w14Bits, 17, 19, 11, true)"],
    ["ADD_STMP", "[now.sigma1, now.w[9]]", "[now.sigma1, now.w[8]]"],
    ["ADD_NW", "[now.sum2, now.sigma0, now.w[0]]", "[now.sum2, now.sigma0, now.w[1]]"],
    ["WIN_SHIFT", "[...now.w.slice(1), now.w16]", "[...now.w.slice(1), now.sum2]"],
    ["HIN_FIRST", "allEqual(now.start, now.state.map(pack), first)", "allEqual(now.start, now.state.map(pack), fixed.odd)"],
    ["HIN_COPY", "allEqual(next.start, now.start, notLast)", "allEqual(next.start, now.start)"],
    ["CARRY_R_COPY", "allEqual(next.tail, now.tail, notLast)", "allEqual(next.tail, now.tail)"],
    ["DIGEST", "[now.start[j], after[j]], lastRound)", "[now.start[j], after[7 - j]], lastRound)"],
    ["XFER", "allEqual(next.tailBefore, now.tail, lastRound)", "allEqual(next.tailBefore, now.tailBefore, lastRound)"],
    ["CARRY_S", "allEqual(next.secret, now.secret)", "allEqual(next.secret, now.result)"],
    ["IV_START", "IV, add(slot0, fixed.odd))", "IV, add(slot0, fixed.even))"],
    ["CHAIN_START", "now.result, sub(fixed.even, slot0))", "now.result, sub(fixed.even, slot2))"],
    ["MSG_NF", "allEqual(now.w, claim.codeBlock(now.secret), slot0)", "allEqual(now.w, claim.codeBlock(now.start), slot0)"],
    ["MSG_CM1", "[ZAP, NOTE, ...now.secret]", "[ZAP, NODE, ...now.secret]"],
    ["PUB_D", "allEqual(now.w.slice(2, 4), claim.denomination", "allEqual(now.w.slice(2, 4), [3, 3]"],
    ["PUB_NF", "allEqual(now.result, claim.code, slot1)", "allEqual(now.result, claim.root, slot1)"],
    ["MSG_CM2", "[PAD, 0, 0, 8 * 112]", "[PAD, 0, 0, 8 * 111]"],
    ["PUB_C", "allEqual(now.w.slice(4, 12), claim.condition, slot2)", "allEqual(now.w.slice(4, 12), claim.condition, slot1)"],
    ["NODE1_TAG", "[ZAP, NODE], level)", "[ZAP, NOTE], level)"],
    ["MUX left", "mul(sub(ONE, now.isRight), sub(left[j][half]", "mul(now.isRight, sub(left[j][half]"],
    ["MUX right", "[...now.w.slice(10), ...now.tail]", "[...now.w.slice(10), ...now.tailBefore]"],
    ["MSG_NODE2", "[...now.tailBefore, PAD, ...count(12, () => 0), 8 * 72]", "[...now.tailBefore, PAD, ...count(12, () => 0), 8 * 73]"],
    ["PUB_ROOT", "allEqual(now.result, claim.root, fixed.slot43)", "allEqual(now.result, claim.root, fixed.slot2)"],
    ["PUB_T", "[...s, ...tag, PAD, 0, 8 * 52]", "[...s, ...tag.toReversed(), PAD, 0, 8 * 52]"],
    ["the block of a spend", "[ZAP, NULL, ...s, PAD, 0, 0, 0, 0, 8 * 40]", "[ZAP, NOTE, ...s, PAD, 0, 0, 0, 0, 8 * 40]"],
    ["the fixed columns", "slot43: oneAt(12, 43 * 64)", "slot43: oneAt(12, 42 * 64)"],
    ["the round constants", "round.map((is, t) => E.scale(is, part(K[t])))", "round.map((is, t) => E.scale(is, part(K[63 - t])))"],
  ];
  for (const [family, from, to] of wrong) {
    const M = await copy([from, to]);
    if (family !== "PUB_T") assert.equal(why(() => M.verifySpend(note)), "the rules do not hold", family);
    if (family !== "the block of a spend") assert.equal(why(() => M.verifyMember(lunch)), "the rules do not hold", family);
  }
});

test("the opening test stands on two checks, and each works without the other", async () => {
  const noTrees = await copy(['if (!sameBytes(level.get(0), root)) refuse("a row that is not in the Merkle tree");', ""]);
  const noFolds = await copy(['if (!E.same(value, expected)) refuse("the folds do not lead to the final polynomial");', ""]);
  for (const [kind, { input }] of Object.entries(kinds)) {
    const verify = kind === "spend" ? "verifySpend" : "verifyMember", at = layout(kind, input.proof);
    for (const M of [noTrees, noFolds]) assert.equal(M[verify](input), true);
    for (const where of [at.opened.mask.rows[0][0][0], at.opened.trace.rows[3][0].at(-1), at.opened.quotient.rows[9][7][0], at.folds[0].siblings[1][0][0], at.folds[1].siblings.at(-1)[14][3]]) {
      const proof = changed(input.proof, where);
      assert.match(why(() => noTrees[verify]({ ...input, proof })), /do not lead to the final polynomial|two answers/, kind);
      assert.match(why(() => noFolds[verify]({ ...input, proof })), /Merkle tree|two answers/, kind);
    }
  }
});

// ---------------------------------------------------------------- the parts
test("the arithmetic and SHA-256, against BigInt and Node", () => {
  const P = BigInt(V.P), edge = [0, 1, 2, 65535, 65536, 65537, 2 ** 27, 2 ** 30, V.P - 65536, V.P - 2, V.P - 1];
  const pairs = [...edge.flatMap((a) => edge.map((b) => [a, b])), ...Array.from({ length: 20000 }, () => [randomInt(V.P), randomInt(V.P)])];
  for (const [a, b] of pairs) assert.equal(V.times(a, b), Number((BigInt(a) * BigInt(b)) % P));
  for (const [degree, w] of [[4, 11], [5, 2]]) {
    const E = V.extension(degree, w), any = () => Array.from({ length: degree }, () => randomInt(V.P)), [a, b, c] = [any(), any(), any()];
    assert.deepEqual(E.mul(a, E.inverse(a)), E.lift(1));
    assert.deepEqual(E.mul(E.mul(a, b), c), E.mul(a, E.mul(b, c)));
    assert.deepEqual(E.mul(a, E.add(b, c)), E.add(E.mul(a, b), E.mul(a, c)));
    assert.deepEqual(E.pow(E.powerOfX(1), BigInt(degree)), E.lift(w), "X^degree = w");
  }
  for (let n = 0; n < 200; n++) { const b = randomBytes(n); assert.equal(Buffer.from(V.sha256(b)).toString("hex"), createHash("sha256").update(b).digest("hex")); }
});

// Plonky3 describes each layer of the transcript as a listing of steps and absorbs the
// Keccak-256 of that text. The verifier has the six results as constants.
test("the fingerprints are those of the listings", () => {
  assert.equal(keccak256(""), "c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470");
  assert.equal(keccak256("abc"), "4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45");
  for (const [S, publics] of [[V.SPEND, 68], [V.MEMBER, 58]]) {
    const numbers = `Algebra(${V.P}^1;${keccak256("p3-scalar-basis-v1")})`, elements = `Algebra(${V.P}^${S.degree};${keccak256(`p3-power-basis-v1:X^${S.degree}-${S.w}`)})`;
    const step = (kind, label, length, type, where = "Atomic") => `${where} ${kind} ${label.length} ${label} ${length} ${type}`;
    const inner = (label) => ["Begin", "End"].map((where) => step("Protocol", label, "None", "Marker", where));
    const print = (steps) => keccak256(`Plonky3 Fiat-Shamir Transcript (${steps.length} interactions)\n` + steps.map((s, i) => `${String(i).padStart(String(steps.length - 1).length, "0")} ${s}\n`).join(""));
    const root = (label) => step("Message", label, "Scalar", "Opaque"), challenge = (label) => step("Challenge", label, "Scalar", elements);
    const round = [root("commit_phase_commitment"), challenge("fold_challenge")], extra = S.degree;
    assert.deepEqual(S.fingerprints, {
      stark: print([root("trace_commitment"), step("Public", "public_values", `Fixed(${publics})`, numbers), challenge("alpha"), root("quotient_commitment"), root("random_commitment"), challenge("zeta"), ...inner("opening_argument")]),
      openings: print([S.degree, 493, 493, ...Array(8).fill(S.degree)].map((n) => step("Message", "claimed_evaluations", `Fixed(${n + extra})`, elements))
        .concat(step("Pow", "batch_pow", "Fixed(8)", numbers), challenge("alpha"), inner("low_degree_test"))),
      folding: print([...round, ...round, step("Message", "final_poly", "Fixed(32)", elements), step("Pow", "query_pow", "Fixed(16)", numbers), step("Challenge", "query_indices", `Fixed(${S.queries})`, "Bits(16)")]),
    });
  }
});
function keccak256(string) {
  const mask = (1n << 64n) - 1n, turn = (x, n) => ((x << BigInt(n)) | (x >> BigInt(64 - n))) & mask, message = Buffer.from(string), block = 136;
  const bytes = Buffer.alloc((Math.floor(message.length / block) + 1) * block), s = Array(25).fill(0n);
  message.copy(bytes); bytes[message.length] ^= 1; bytes[bytes.length - 1] ^= 128;
  for (let at = 0; at < bytes.length; at += block) {
    for (let i = 0; i < 17; i++) s[i] ^= bytes.readBigUInt64LE(at + 8 * i);
    for (let round = 0, bit = 1; round < 24; round++) {
      const c = [0, 1, 2, 3, 4].map((x) => s[x] ^ s[x + 5] ^ s[x + 10] ^ s[x + 15] ^ s[x + 20]);
      for (let i = 0; i < 25; i++) s[i] ^= c[(i + 4) % 5] ^ turn(c[(i + 1) % 5], 1);
      for (let t = 1, x = 1, y = 0, now = s[1]; t <= 24; t++) { [x, y] = [y, (2 * x + 3 * y) % 5]; [now, s[x + 5 * y]] = [s[x + 5 * y], turn(now, ((t * (t + 1)) / 2) % 64)]; }
      for (let y = 0; y < 25; y += 5) { const row = s.slice(y, y + 5); for (let x = 0; x < 5; x++) s[y + x] = row[x] ^ (~row[(x + 1) % 5] & mask & row[(x + 2) % 5]); }
      for (let j = 0; j < 7; j++) { if (bit & 1) s[0] ^= 1n << BigInt(2 ** j - 1); bit = bit & 128 ? (bit << 1) ^ 0x171 : bit << 1; }
    }
  }
  const out = Buffer.alloc(32);
  for (let i = 0; i < 4; i++) out.writeBigUInt64LE(s[i], 8 * i);
  return out.toString("hex");
}

test("one file that runs anywhere, and quickly enough", (t) => {
  assert.doesNotMatch(source, /^\s*import\b|\bimport\(|\brequire\(|\bprocess\b|\bBuffer\b|\bWebAssembly\b.*\(|\bwindow\b|\bdocument\b/m);
  for (const [kind, { input, second }] of Object.entries(kinds)) {
    const times = Array.from({ length: 7 }, () => { const from = performance.now(); assert.equal(second(input), true); return performance.now() - from; }).sort((a, b) => a - b);
    t.diagnostic(`${kind}: ${times[3].toFixed(0)} ms (median of 7)`);
    assert.ok(times[3] < 2000, "far slower than expected");
  }
});
