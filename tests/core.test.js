import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import {
  sha256, hex, unhex, utf8, concat, commitment, nullifier, Tree, EMPTY_ROOT, DEPTH,
  solveStamp, checkStamp, split, seal, DENOMINATIONS,
} from "../site/js/core.js";

const ref = (b) => createHash("sha256").update(b).digest("hex");

test("sha256 matches Node's implementation on many lengths", () => {
  assert.equal(hex(sha256(new Uint8Array(0))), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.equal(hex(sha256(utf8("abc"))), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  for (let n = 0; n < 300; n++) {
    const m = randomBytes(n);
    assert.equal(hex(sha256(m)), ref(m), "length " + n);
  }
  const big = randomBytes(100000);
  assert.equal(hex(sha256(big)), ref(big));
});

test("commitment and nullifier follow the written rule", () => {
  const s = "11".repeat(32), rho = "22".repeat(32), c = "00".repeat(32);
  const d8 = Buffer.from([0, 0, 0, 0, 0, 0, 0, 4]);
  assert.equal(commitment(4, s, rho), ref(Buffer.concat([Buffer.from("zap/note"), d8, unhex(s), unhex(rho), unhex(c)])));
  assert.equal(nullifier(s), ref(Buffer.concat([Buffer.from("zap/null"), unhex(s)])));
  assert.notEqual(commitment(4, s, rho), commitment(8, s, rho));
});

// Slow, obviously-correct Merkle root for comparison.
function naiveRoot(leaves) {
  const node = (l, r) => createHash("sha256").update(Buffer.concat([Buffer.from("zap/node"), l, r])).digest();
  let zero = Buffer.alloc(32);
  let level = leaves.map((h) => Buffer.from(h, "hex"));
  for (let i = 0; i < DEPTH; i++) {
    const next = [];
    for (let j = 0; j < level.length; j += 2) next.push(node(level[j], j + 1 < level.length ? level[j + 1] : zero));
    if (level.length === 0) next.length = 0;
    zero = node(zero, zero);
    level = next;
  }
  return (level[0] || zero).toString("hex");
}

test("incremental tree equals the naive tree, and survives a reload", () => {
  assert.equal(new Tree().root(), EMPTY_ROOT);
  assert.equal(naiveRoot([]), EMPTY_ROOT);
  const leaves = [];
  const tree = new Tree();
  for (let i = 0; i < 70; i++) {
    const leaf = randomBytes(32).toString("hex");
    leaves.push(leaf);
    assert.equal(tree.append(leaf), i);
    assert.equal(tree.root(), naiveRoot(leaves), "after " + (i + 1) + " leaves");
    const reloaded = new Tree(tree.count, tree.frontier());
    assert.equal(reloaded.root(), tree.root(), "reload at " + (i + 1));
  }
});

test("stamps verify, and fail for a different body", () => {
  const body = JSON.stringify({ kind: "swap", n: 1 });
  const nonce = solveStamp(body, 12);
  assert.ok(nonce >= 0);
  assert.ok(checkStamp(body, nonce, 12));
  assert.ok(!checkStamp(body, -1, 12));
  assert.ok(!checkStamp(body, 1.5, 12));
});

test("split uses the fewest notes", () => {
  assert.deepEqual(split(21), [16, 4, 1]);
  assert.deepEqual(split(64), [64]);
  assert.deepEqual(split(200), [128, 64, 8]);
  assert.deepEqual(split(100000), [65536, 32768, 1024, 512, 128, 32]);
  assert.deepEqual(split(131072), [65536, 65536]);
  assert.deepEqual(split(0), []);
});

test("seal changes when any tree changes", () => {
  const trees = {};
  for (const d of DENOMINATIONS) trees[d] = { leaves: 0, spent: 0, root: EMPTY_ROOT };
  const a = seal(trees);
  trees[4].spent = 1;
  assert.notEqual(seal(trees), a);
  assert.equal(a.length, 64);
  assert.ok(concat(new Uint8Array(1), new Uint8Array(2)).length === 3);
});

import { canonical, conditionHash, satisfied, lockHash, ownerAddress } from "../site/js/core.js";

test("conditions: canonical form, hash and evaluation", () => {
  const p = "aa".repeat(32), wb = "bb".repeat(32), ws = "cc".repeat(32);
  const cond = { any: [{ all: [{ hash: lockHash(p) }, { owner: ownerAddress(wb) }] }, { all: [{ owner: ownerAddress(ws) }, { after: 1000 }] }] };
  const text = canonical(cond);
  assert.equal(text, JSON.stringify(cond));
  assert.equal(conditionHash(text), ref(Buffer.concat([Buffer.from("zap/cond"), Buffer.from(text)])));
  assert.equal(lockHash(p), ref(Buffer.from(p, "hex")));
  // slash path needs both the preimage and the beneficiary's secret
  assert.ok(satisfied(JSON.parse(text), { pre: [p], own: [wb] }, 0));
  assert.ok(!satisfied(JSON.parse(text), { pre: [p] }, 0));
  assert.ok(!satisfied(JSON.parse(text), { own: [wb] }, 0));
  // refund path needs the sender's secret and the time
  assert.ok(!satisfied(JSON.parse(text), { own: [ws] }, 999));
  assert.ok(satisfied(JSON.parse(text), { own: [ws] }, 1000));
  // malformed conditions are refused
  assert.throws(() => canonical({ hash: "zz" }));
  assert.throws(() => canonical({ hash: lockHash(p), owner: ownerAddress(wb) }));
  assert.throws(() => canonical({ any: [] }));
  assert.throws(() => canonical({ after: -1 }));
  let deep = { hash: lockHash(p) };
  for (let i = 0; i < 5; i++) deep = { all: [deep] };
  assert.throws(() => canonical(deep));
});

test("merklePath gives the tree's root and a path that climbs to it", async () => {
  const { merklePath, txDigest } = await import("../site/js/core.js");
  const node = (l, r) => createHash("sha256").update(Buffer.concat([Buffer.from("zap/node"), l, r])).digest();
  for (const n of [1, 2, 3, 7, 8, 33]) {
    const leaves = Array.from({ length: n }, () => randomBytes(32).toString("hex"));
    const t = new Tree();
    leaves.forEach((l) => t.append(l));
    for (const index of [0, n - 1, Math.floor(n / 2)]) {
      const { root, siblings } = merklePath(leaves, index);
      assert.equal(root, t.root(), "root, n = " + n);
      assert.equal(siblings.length, DEPTH);
      let cur = Buffer.from(leaves[index], "hex"), idx = index;
      for (const s of siblings) { const sb = Buffer.from(s, "hex"); cur = idx & 1 ? node(sb, cur) : node(cur, sb); idx >>= 1; }
      assert.equal(cur.toString("hex"), root, "path climbs to the root, n = " + n + ", index = " + index);
    }
  }
  const a = txDigest("swap", [{ d: 4, nf: "11".repeat(32), root: "22".repeat(32) }], [{ d: 4, cm: "33".repeat(32) }]);
  assert.notEqual(a, txDigest("swap", [{ d: 4, nf: "11".repeat(32), root: "22".repeat(32) }], [{ d: 4, cm: "44".repeat(32) }]));
  assert.notEqual(a, txDigest("burn", [{ d: 4, nf: "11".repeat(32), root: "22".repeat(32) }], [{ d: 4, cm: "33".repeat(32) }]));
});
