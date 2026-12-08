// Zapping core: the hashing rules of the keyless mint.
// This one file is used by the browser wallet, the browser auditor and the
// Cloudflare Worker that runs the mint, so all three agree byte
// for byte. It has no dependencies.

// ---------------------------------------------------------------- SHA-256
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const W = new Uint32Array(64);

export function sha256(msg) {
  const len = msg.length;
  const total = ((len + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(total);
  buf.set(msg);
  buf[len] = 0x80;
  const bits = len * 8;
  buf[total - 4] = (bits >>> 24) & 0xff;
  buf[total - 3] = (bits >>> 16) & 0xff;
  buf[total - 2] = (bits >>> 8) & 0xff;
  buf[total - 1] = bits & 0xff;
  const hi = Math.floor(len / 0x20000000);
  buf[total - 8] = (hi >>> 24) & 0xff;
  buf[total - 7] = (hi >>> 16) & 0xff;
  buf[total - 6] = (hi >>> 8) & 0xff;
  buf[total - 5] = hi & 0xff;

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;

  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) {
      const j = off + i * 4;
      W[i] = (buf[j] << 24) | (buf[j + 1] << 16) | (buf[j + 2] << 8) | buf[j + 3];
    }
    for (let i = 16; i < 64; i++) {
      const a = W[i - 15], b = W[i - 2];
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) | 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + W[i]) | 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0;
      d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0; h5 = (h5 + f) | 0; h6 = (h6 + g) | 0; h7 = (h7 + h) | 0;
  }
  const out = new Uint8Array(32);
  const hs = [h0, h1, h2, h3, h4, h5, h6, h7];
  for (let i = 0; i < 8; i++) {
    out[i * 4] = (hs[i] >>> 24) & 0xff;
    out[i * 4 + 1] = (hs[i] >>> 16) & 0xff;
    out[i * 4 + 2] = (hs[i] >>> 8) & 0xff;
    out[i * 4 + 3] = hs[i] & 0xff;
  }
  return out;
}

// ---------------------------------------------------------------- bytes
const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));
export const hex = (b) => { let s = ""; for (let i = 0; i < b.length; i++) s += HEX[b[i]]; return s; };
export function unhex(s) {
  if (typeof s !== "string" || s.length % 2 || /[^0-9a-f]/.test(s)) throw new Error("not lowercase hex");
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16);
  return out;
}
const enc = new TextEncoder();
export const utf8 = (s) => enc.encode(s);
export function concat(...parts) {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
export function u64be(n) {
  const out = new Uint8Array(8);
  let v = BigInt(n);
  for (let i = 7; i >= 0; i--) { out[i] = Number(v & 0xffn); v >>= 8n; }
  return out;
}
export const is32 = (h) => typeof h === "string" && /^[0-9a-f]{64}$/.test(h);

// ---------------------------------------------------------------- rules
// Note sizes in sats: every power of two up to 65,536, so any amount up to
// 131,071 is at most seventeen notes.
export const DENOMINATIONS = Array.from({ length: 17 }, (_, i) => 2 ** i);
export const DEPTH = 20; // 1,048,576 leaves per tree
export const ZERO32 = "0".repeat(64);

// Tags that enter the spend proof are exactly 8 bytes, so every hashed
// field starts on a 32-bit word boundary inside SHA-256.
const TAG_CM = utf8("zap/note");
const TAG_NF = utf8("zap/null");
const TAG_NODE = utf8("zap/node");
const TAG_STAMP = utf8("zap/stamp");
const TAG_SEAL = utf8("zap/seal");

// commitment  cm = H("zap/note" || d || s || rho || c)
export const commitment = (d, s, rho, c = ZERO32) =>
  hex(sha256(concat(TAG_CM, u64be(d), unhex(s), unhex(rho), unhex(c))));
// nullifier   nf = H("zap/null" || s)
export const nullifier = (s) => hex(sha256(concat(TAG_NF, unhex(s))));

const node = (l, r) => sha256(concat(TAG_NODE, l, r));
const ZEROS = (() => {
  const z = [new Uint8Array(32)];
  for (let i = 0; i < DEPTH; i++) z.push(node(z[i], z[i]));
  return z;
})();
export const EMPTY_ROOT = hex(ZEROS[DEPTH]);

// Append-only Merkle tree that keeps only one node per level.
export class Tree {
  constructor(count = 0, filled = []) {
    this.count = count;
    this.filled = filled.map((h) => (typeof h === "string" ? unhex(h) : h));
    this._root = null;
  }
  append(leafHex) {
    if (this.count >= 2 ** DEPTH) throw new Error("tree is full");
    let idx = this.count;
    let cur = unhex(leafHex);
    for (let level = 0; level < DEPTH; level++) {
      if ((idx & 1) === 0) {
        this.filled[level] = cur;
        cur = node(cur, ZEROS[level]);
      } else {
        cur = node(this.filled[level], cur);
      }
      idx >>= 1;
    }
    this.count += 1;
    this._root = hex(cur);
    return this.count - 1;
  }
  root() {
    if (this.count === 0) return EMPTY_ROOT;
    if (this._root) return this._root;
    // Rebuild the root from the stored frontier.
    let idx = this.count;
    let cur = null;
    for (let level = 0; level < DEPTH; level++) {
      if (idx & 1) cur = node(this.filled[level], cur || ZEROS[level]);
      else if (cur) cur = node(cur, ZEROS[level]);
      idx >>= 1;
    }
    this._root = hex(cur || ZEROS[DEPTH]);
    return this._root;
  }
  frontier() { return this.filled.map((b) => (b ? hex(b) : ZERO32)); }
}

// The path from leaf `index` to the root of the tree holding `leaves`:
// twenty siblings, leaf level first. Used to prove a note is in the tree
// without saying which leaf it is.
export function merklePath(leaves, index) {
  if (!Number.isInteger(index) || index < 0 || index >= leaves.length) throw new Error("that leaf is not in the tree");
  let level = leaves.map(unhex);
  const siblings = [];
  let idx = index;
  for (let l = 0; l < DEPTH; l++) {
    const sib = idx ^ 1;
    siblings.push(hex(sib < level.length ? level[sib] : ZEROS[l]));
    const next = [];
    for (let i = 0; i < level.length; i += 2) next.push(node(level[i], i + 1 < level.length ? level[i + 1] : ZEROS[l]));
    level = next;
    idx >>= 1;
  }
  return { root: hex(level[0]), siblings };
}

// What a spend proof is bound to: the whole transaction. Every input's
// public part (denomination, nullifier, the root it proves against, its
// condition hash) and every output, in order. A proof made for one
// transaction fails for any other, so nobody who sees it can redirect it.
const TAG_TXDG = utf8("zap/txdg");
// `extra` binds anything else the transaction does: for a Lightning
// payout, the invoice's payment hash and amount.
export function txDigest(kind, inputs, outputs, extra = "") {
  const parts = {
    k: kind,
    i: inputs.map((x) => [x.d, x.nf, x.root, x.c || ZERO32]),
    o: outputs.map((x) => [x.d, x.cm]),
  };
  if (extra) parts.x = extra;
  const text = JSON.stringify(parts);
  return hex(sha256(concat(TAG_TXDG, utf8(text))));
}

// Proofs travel as base64 next to the stamped body.
export function toB64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export function fromB64(text) {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

// One fingerprint for the whole mint: a hash over every tree's root and size.
export function seal(trees) {
  const parts = [TAG_SEAL];
  for (const d of DENOMINATIONS) {
    const t = trees[d];
    parts.push(u64be(d), u64be(t.leaves), u64be(t.spent), unhex(t.root));
  }
  return hex(sha256(concat(...parts)));
}

// ---------------------------------------------------------------- stamps
// A stamp is a small proof of work over the exact request body.
export function leadingZeroBits(b) {
  let n = 0;
  for (let i = 0; i < b.length; i++) {
    if (b[i] === 0) { n += 8; continue; }
    n += Math.clz32(b[i]) - 24;
    break;
  }
  return n;
}
export const stampDigest = (bodyHash, nonce) => sha256(concat(TAG_STAMP, bodyHash, u64be(nonce)));
export const checkStamp = (bodyText, nonce, bits) =>
  Number.isSafeInteger(nonce) && nonce >= 0 && leadingZeroBits(stampDigest(sha256(utf8(bodyText)), nonce)) >= bits;
export function solveStamp(bodyText, bits, start = 0, budget = Infinity) {
  const bodyHash = sha256(utf8(bodyText));
  const buf = concat(TAG_STAMP, bodyHash, new Uint8Array(8));
  const off = buf.length - 8;
  for (let nonce = start, tries = 0; tries < budget; nonce++, tries++) {
    let v = nonce;
    for (let i = 7; i >= 4; i--) { buf[off + i] = v & 0xff; v = Math.floor(v / 256); }
    for (let i = 3; i >= 0; i--) { buf[off + i] = v & 0xff; v = Math.floor(v / 256); }
    if (leadingZeroBits(sha256(buf)) >= bits) return nonce;
  }
  return -1;
}

// ---------------------------------------------------------------- conditions
// A note may carry a spending condition. Its hash c goes into the commitment,
// so the condition is fixed when the note is sealed. The grammar is small:
//
//   { "hash": h }        reveal p with SHA256(p) = h   (the Lightning lock)
//   { "owner": a }       reveal w with H("zap/ownr" || w) = a
//   { "after": t }       the mint's clock is at or past t (unix seconds)
//   { "all": [ ... ] }   every part holds
//   { "any": [ ... ] }   at least one part holds
//
// Owner secrets are revealed when spent, so each owner lock is used once.
const TAG_COND = utf8("zap/cond");
const TAG_OWNR = utf8("zap/ownr");
export const lockHash = (p) => hex(sha256(unhex(p)));
export const ownerAddress = (w) => hex(sha256(concat(TAG_OWNR, unhex(w))));
const MAX_PARTS = 16, MAX_DEPTH = 4, MAX_BRANCH = 8;

function normalise(node, depth, count) {
  if (!node || typeof node !== "object" || Array.isArray(node)) throw new Error("a condition part must be an object");
  const keys = Object.keys(node);
  if (keys.length !== 1) throw new Error("a condition part has exactly one key");
  if (++count.n > MAX_PARTS) throw new Error("a condition has at most " + MAX_PARTS + " parts");
  if (depth > MAX_DEPTH) throw new Error("a condition nests at most " + MAX_DEPTH + " deep");
  const k = keys[0], v = node[k];
  if (k === "hash" || k === "owner") {
    if (!is32(v)) throw new Error(k + " needs 64 lowercase hex characters");
    return { [k]: v };
  }
  if (k === "after") {
    if (!Number.isSafeInteger(v) || v < 0) throw new Error("after needs a whole number of seconds");
    return { after: v };
  }
  if (k === "all" || k === "any") {
    if (!Array.isArray(v) || v.length < 1 || v.length > MAX_BRANCH) throw new Error(k + " needs 1 to " + MAX_BRANCH + " parts");
    return { [k]: v.map((x) => normalise(x, depth + 1, count)) };
  }
  throw new Error("unknown condition part: " + k);
}
// The canonical text of a condition: the only form the mint accepts.
export const canonical = (cond) => JSON.stringify(normalise(cond, 1, { n: 0 }));
export const conditionHash = (text) => hex(sha256(concat(TAG_COND, utf8(text))));

// Does a witness { pre: [p...], own: [w...] } satisfy the condition at time now?
export function satisfied(cond, wit, now) {
  const pre = new Set((wit && Array.isArray(wit.pre) ? wit.pre : []).filter(is32).map(lockHash));
  const own = new Set((wit && Array.isArray(wit.own) ? wit.own : []).filter(is32).map(ownerAddress));
  const test = (n) => {
    if (n.hash) return pre.has(n.hash);
    if (n.owner) return own.has(n.owner);
    if (n.after !== undefined) return now >= n.after;
    if (n.all) return n.all.every(test);
    if (n.any) return n.any.some(test);
    return false;
  };
  return test(cond);
}

// ---------------------------------------------------------------- amounts
// Split an amount into the fewest notes: its binary digits.
export function split(amount) {
  const out = [];
  let rest = amount;
  for (let i = DENOMINATIONS.length - 1; i >= 0; i--) {
    const d = DENOMINATIONS[i];
    while (rest >= d) { out.push(d); rest -= d; }
  }
  return out;
}
