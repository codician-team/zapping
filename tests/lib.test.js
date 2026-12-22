// The package: one identity, any number of scopes. The hashing is checked
// against an implementation that shares no code with it, and against
// lib/vectors.json, which the Rust tests check from their side.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Worker as Thread } from "node:worker_threads";
import { identity, prove, verify, rootOf, codeFor } from "../lib/index.js";
import * as memberZk from "../lib/zk/zk.js";
import * as mintZk from "../site/zk/zk.js";
import * as core from "../site/js/core.js";
import { derive, rootOf as independentRoot, climb } from "../prover/member-vectors.mjs";

const read = (p) => readFileSync(new URL(p, import.meta.url));
const vectors = JSON.parse(read("../lib/vectors.json"));

// Three people; one of them proves twice. Shared by the tests below.
const me = identity(), list = [identity().commitment, me.commitment, identity().commitment];
const lunch = prove({ list, identity: me, scope: "öğle yemeği", message: "pizza 🍕" });
const dinner = prove({ list, identity: me, scope: "dinner", message: "pizza 🍕" });
const ok = { list, scope: "öğle yemeği", message: "pizza 🍕", ...lunch };

test("the vectors, from two sides", () => {
  assert.ok(vectors.cases.length >= 8);
  for (const c of vectors.cases) {
    const { name, secret, scope, message, list: l, ...derived } = c;
    assert.deepEqual(derive(c), derived, name + ": the independent implementation");
    const who = identity(secret);
    assert.deepEqual([who.commitment, codeFor(who, scope), rootOf(l), l.indexOf(who.commitment)], [c.commitment, c.code, c.root, c.index], name);
  }
  for (const p of vectors.paths) assert.equal(climb(p.commitment, p.index, p.siblings), p.root, p.name);
  assert.equal(rootOf([]), vectors.emptyRoot);
  assert.equal(independentRoot([]), vectors.emptyRoot);
  // the published proof, for its own case and for no other
  const proof = new Uint8Array(Buffer.from(vectors.proof.base64, "base64"));
  vectors.cases.forEach((c, i) => {
    const claim = { list: c.list, scope: c.scope, message: c.message, code: c.code, proof };
    assert.equal(verify(claim), i === vectors.proof.case, c.name);
  });
});

test("one identity, two scopes, two codes that nothing connects", () => {
  assert.equal(verify(ok), true);
  assert.equal(verify({ ...ok, scope: "dinner", ...dinner }), true);
  assert.notEqual(lunch.code, dinner.code);
  // each code is the scope's own, the same every time, and what codeFor says
  assert.equal(lunch.code, codeFor(me, "öğle yemeği"));
  assert.equal(dinner.code, codeFor({ secret: me.secret }, "dinner"));
  // neither code nor proof passes in the other scope
  assert.equal(verify({ ...ok, scope: "dinner" }), false);
  assert.equal(verify({ ...ok, code: dinner.code }), false);
  assert.equal(verify({ ...ok, scope: "dinner", code: dinner.code }), false);
  assert.equal(verify({ ...ok, proof: dinner.proof }), false);
  // the proof holds none of the values that would connect it to its maker
  const seen = Buffer.from(lunch.proof), { s, rho } = derive({ secret: me.secret, scope: "", message: "", list });
  for (const h of [me.secret, me.commitment, s, rho, dinner.code]) assert.equal(seen.includes(Buffer.from(h, "hex")), false);
});

test("a proof holds for its list, scope, message and code only", () => {
  const root = rootOf(list), { list: _, ...rest } = ok;
  assert.equal(verify({ ...rest, root }), true, "a root may stand in for the list");
  assert.equal(verify({ ...ok, root }), true, "or go with it");
  assert.equal(verify({ ...ok, root: rootOf([list[0]]) }), false, "but not contradict it");
  for (const wrong of [
    { message: "pizza" }, { scope: "öğle yemeği " }, { scope: "o\u0308g\u0306le yemeg\u0306i" }, { list: list.slice(0, 2) },
    { list: [list[1], list[0], list[2]] }, { list: [...list, list[0]] }, { list: [] }, { code: codeFor(identity(), "öğle yemeği") },
  ]) assert.equal(verify({ ...ok, ...wrong }), false, JSON.stringify(wrong));
  assert.equal(verify({ ...ok, proof: Buffer.from(ok.proof) }), true, "a Buffer is a Uint8Array");
  for (const i of [0, 1, 5, 100, 20_000, ok.proof.length >> 1, ok.proof.length - 1]) {
    const bad = ok.proof.slice(); bad[i] ^= 1;
    assert.equal(verify({ ...ok, proof: bad }), false, "byte " + i);
  }
});

test("malformed input is false, never an exception", () => {
  for (const x of [undefined, null, 0, "", [], {}, "claim"]) assert.equal(verify(x), false);
  const odd = [undefined, null, 1, true, "", "zz", {}, [], NaN, 10n, Symbol("x"), () => 1, new Uint8Array(0), new Uint16Array(32)];
  for (const key of ["list", "scope", "message", "code", "proof"]) for (const x of odd) {
    if ((key === "scope" || key === "message") && typeof x === "string") continue; // other texts, tested above
    assert.equal(verify({ ...ok, [key]: x }), false, key + " " + String(typeof x));
  }
  for (const root of [null, 1, "", "zz", {}, rootOf(list) + "\n"]) assert.equal(verify({ ...ok, list: undefined, root }), false);
  for (const entry of ["0".repeat(64), list[0].toUpperCase(), undefined, 5]) assert.equal(verify({ ...ok, list: [...list, entry] }), false);
  assert.equal(verify({ ...ok, proof: new Uint8Array([...ok.proof, 0]) }), false);
  assert.equal(verify({ ...ok, proof: ok.proof.slice(0, -1) }), false);
  assert.equal(verify({ ...ok, proof: new Uint8Array(2 ** 20 + 1) }), false);
  assert.equal(verify({ get list() { throw new Error("no"); } }), false);
  assert.equal(verify(ok), true, "and an honest claim still passes");
});

test("every input has one accepted form", () => {
  // a second form of a code would look unused to whoever remembers codes
  const forms = (h) => [h.toUpperCase(), h.replace(/[a-f]/, (x) => x.toUpperCase()), h + "\n", h + "\0", " " + h, "0x" + h, h + "00", [h], new String(h), Buffer.from(h, "hex"), BigInt("0x" + h)];
  for (const code of forms(ok.code)) assert.equal(verify({ ...ok, code }), false);
  const { list: _, ...rest } = ok, root = rootOf(list);
  for (const r of forms(root)) assert.equal(verify({ ...rest, root: r }), false);
  for (const cm of forms(list[2])) assert.equal(verify({ ...ok, list: [list[0], list[1], cm] }), false);
  // text: a string only, never its bytes, never trimmed or normalised
  for (const key of ["scope", "message"]) {
    const x = ok[key];
    for (const other of [new TextEncoder().encode(x), Buffer.from(x), new String(x), [x], x + "\0", x + " ", "\ufeff" + x, x.normalize("NFD") + (x === x.normalize("NFD") ? "\u200b" : ""), x + "\ud800", "\udfff" + x])
      assert.equal(verify({ ...ok, [key]: other }), false, key);
  }
  // half of a surrogate pair would be written as U+FFFD, and so would every other half
  const odd = prove({ list, identity: me, scope: "\ufffd", message: "\ufffd" }), claim = { list, scope: "\ufffd", message: "\ufffd", ...odd };
  assert.equal(verify(claim), true);
  for (const half of ["\ud800", "\udc00"]) for (const key of ["scope", "message"]) assert.equal(verify({ ...claim, [key]: half }), false);
  // the proof: the length of the first root, 1, written as 81 00; and every other form that is not the bytes themselves
  const p = ok.proof;
  assert.equal(p[1], 1);
  for (const proof of [new Uint8Array([p[0], 0x81, 0x00, ...p.subarray(2)]), p.buffer, [...p], Buffer.from(p).toString("base64"), new Uint8ClampedArray(p), new DataView(p.buffer)])
    assert.equal(verify({ ...ok, proof }), false);
  assert.equal(verify(ok), true);
});

test("the list is read once: a second look cannot show another", () => {
  // place 2 answers with my entry the first time and with a stranger's after that, and the other way round
  const shifty = (first, then) => { const l = list.slice(); let n = 0; Object.defineProperty(l, 1, { get: () => (n++ ? then : first), enumerable: true }); return l; };
  const stranger = identity().commitment, other = [list[0], stranger, list[2]];
  assert.equal(rootOf(shifty(me.commitment, stranger)), rootOf(list));
  assert.equal(rootOf(shifty(me.commitment, "not hex")), rootOf(list));
  assert.equal(verify({ ...ok, list: shifty(me.commitment, stranger) }), true);
  assert.equal(verify({ ...ok, list: shifty(stranger, me.commitment) }), false);
  assert.equal(rootOf(shifty(stranger, me.commitment)), rootOf(other));
  // the list that is given stays as it was
  const frozen = Object.freeze(list.slice());
  assert.equal(verify({ ...ok, list: frozen }), true);
});

test("somebody on the list twice still has one code", () => {
  const twice = [...list, me.commitment], r = prove({ list: twice, identity: me, scope: ok.scope, message: ok.message });
  assert.equal(r.code, ok.code);
  assert.equal(verify({ ...ok, list: twice, ...r }), true);
  assert.notEqual(rootOf(twice), rootOf(list));
});

test("proving refuses what it cannot prove", () => {
  const args = { list, identity: me, scope: "s", message: "m" };
  assert.throws(() => prove({ ...args, identity: identity() }), /not on the list/);
  assert.throws(() => prove({ ...args, list: [] }), /not on the list/);
  assert.throws(() => prove({ ...args, identity: { commitment: me.commitment } }), /not an identity/);
  for (const key of ["scope", "message"]) for (const x of [undefined, null, 7, 7n, {}, new Uint8Array(3), "\udfff!"]) assert.throws(() => prove({ ...args, [key]: x }), TypeError);
  for (const bad of [null, "abc", {}, ["0".repeat(64)], [...list, me.commitment.toUpperCase()]]) assert.throws(() => prove({ ...args, list: bad }), TypeError);
  assert.throws(() => rootOf({ length: 0 }), TypeError);
  assert.throws(() => rootOf(new Array(2 ** 20 + 1).fill(me.commitment)), RangeError);
});

test("an identity comes back from its secret, and only from a proper one", () => {
  assert.deepEqual(identity(me.secret), me);
  assert.deepEqual(identity(Buffer.from(me.secret, "hex")), me);
  assert.notEqual(identity().secret, identity().secret);
  // what a secret that was never stored reads as must not become a new identity
  assert.throws(() => identity(undefined), TypeError);
  assert.throws(() => identity(new Map().get("secret")), TypeError);
  for (const bad of [null, "", "password", me.secret.toUpperCase(), me.secret.slice(2), 1, new Uint8Array(31), new Uint8Array(33)])
    assert.throws(() => identity(bad), (e) => e instanceof TypeError && !e.message.includes(String(bad) || "\0"));
});

test("a mint spend proof is not a membership proof, nor the other way round", () => {
  mintZk.initSync({ module: read("../site/zk/zk_bg.wasm") });
  // the closest a spend can come: the very entry, spent as a note of denomination 0
  const v = derive({ secret: me.secret, scope: "s", message: "m", list }), c = vectors.condition;
  const { root, siblings } = core.merklePath(list, v.index), nf = core.nullifier(v.s);
  const spend = mintZk.prove(JSON.stringify({ s: v.s, rho: v.rho, c, d: 0, siblings, index: v.index, root, m: v.m }));
  assert.equal(mintZk.verify(JSON.stringify({ root, nf, d: 0, c, m: v.m }), spend), true);
  const dressed = spend.slice(); dressed[0] = lunch.proof[0];
  for (const proof of [spend, dressed]) for (const code of [nf, v.code]) assert.equal(verify({ list, scope: "s", message: "m", code, proof }), false);
  const { t: _t, ...o } = derive({ secret: me.secret, scope: ok.scope, message: ok.message, list });
  const undressed = lunch.proof.slice(); undressed[0] = spend[0];
  for (const proof of [lunch.proof, undressed]) for (const as of [o.code, nf])
    assert.equal(mintZk.verify(JSON.stringify({ root, nf: as, d: 0, c, m: o.m }), proof), false);
});

test("after a crash inside the module, the next call works", () => {
  const { memory } = memberZk.initSync(); // already running: this only hands out its insides
  new Uint8Array(memory.buffer).fill(0xff);
  assert.equal(verify(ok), false);
  assert.equal(verify(ok), true);
});

// A browser's Worker, from Node's. Everything else is the real thing: the page
// side (lib/browser.js) and the worker (lib/prove-worker.js) run unchanged.
// What this cannot show is how browsers treat messages to a script that is
// still loading; prover/check-browser.mjs looks at that in Chrome.
const threads = [];
globalThis.Worker = class {
  constructor(url, options) {
    assert.equal(options.type, "module");
    const inside = `
      const { parentPort, workerData } = require("node:worker_threads");
      globalThis.postMessage = (m, transfer) => parentPort.postMessage(m, transfer);
      import(workerData).then(() => parentPort.on("message", (data) => globalThis.onmessage({ data })));`;
    this.thread = new Thread(inside, { eval: true, workerData: globalThis.workerUrl ?? url.href });
    this.thread.on("message", (data) => this.onmessage({ data }));
    this.thread.on("error", (e) => this.onerror(e));
    threads.push(this);
  }
  postMessage(m) { this.thread.postMessage(m); }
  terminate() { this.ended = this.thread.terminate(); }
};
const { proveInWorker, closeWorker } = await import("../lib/browser.js");

test("proving in a worker: calls made before it is ready are answered, in order, by one worker", async () => {
  const growing = list.slice(), done = [];
  const calls = ["a", "b"].map((scope) => proveInWorker({ list: growing, identity: me, scope, message: "m" }).then((r) => { done.push(scope); return r; }));
  growing.push(identity().commitment); // after the call: not part of it
  const bad = [{ list, identity: identity(), scope: "a", message: "m" }, { list, identity: me, scope: 5, message: "m" }, { list, identity: me, scope: "a", message: () => 1 }, undefined];
  const failures = bad.map((input) => assert.rejects(proveInWorker(input), (e) => e instanceof Error));
  const [a, b] = await Promise.all(calls);
  await Promise.all(failures);
  assert.deepEqual(done, ["a", "b"]);
  for (const [scope, r] of [["a", a], ["b", b]]) {
    assert.equal(r.code, codeFor(me, scope));
    assert.ok(r.proof instanceof Uint8Array && r.proof.buffer.byteLength === r.proof.length);
    assert.equal(verify({ list, scope, message: "m", ...r }), true);
  }
  await assert.rejects(proveInWorker({ list, identity: identity(), scope: "a", message: "m" }), /not on the list/);
  await assert.rejects(proveInWorker({ list, identity: me, scope: 5, message: "m" }), TypeError);
  assert.equal(threads.length, 1);
});

test("closing the worker ends it, fails what is under way, and the next proof starts another", async () => {
  const cut = proveInWorker({ list, identity: me, scope: "a", message: "m" });
  closeWorker();
  await assert.rejects(cut, /closed/);
  await threads[0].ended;
  closeWorker(); // nothing to do
  const early = proveInWorker({ list, identity: me, scope: "a", message: "m" }); // closed before it was ready
  closeWorker();
  await assert.rejects(early, /closed/);
  const r = await proveInWorker({ list, identity: me, scope: "a", message: "m" });
  assert.equal(verify({ list, scope: "a", message: "m", ...r }), true);
  assert.equal(threads.length, 3);
  closeWorker();
  await threads[2].ended;
});

test("a worker that cannot start is a rejection, and is tried again", async () => {
  globalThis.workerUrl = "data:text/javascript,throw new Error('blocked')";
  await assert.rejects(proveInWorker({ list, identity: me, scope: "a", message: "m" }), /worker failed.*blocked/);
  const { Worker } = globalThis;
  globalThis.Worker = class { constructor() { throw new Error("no workers here"); } };
  await assert.rejects(proveInWorker({ list, identity: me, scope: "a", message: "m" }), /no workers here/);
  globalThis.Worker = Worker; delete globalThis.workerUrl;
  const r = await proveInWorker({ list, identity: me, scope: "a", message: "m" });
  assert.equal(verify({ list, scope: "a", message: "m", ...r }), true);
  closeWorker();
});
