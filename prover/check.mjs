// Confirms the WebAssembly builds work: proves the core.js test vector with the
// browser build (site/zk), verifies it with both the browser build and the
// verifier-only Worker build (worker/zk), and checks that tampering is rejected.
//
//   node prover/check.mjs            (from the repository root)
//   node prover/check.mjs --bench 5  (also time 5 more proofs)

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as core from "../site/js/core.js";
import * as web from "../site/zk/zk.js";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const ms = (t) => `${t.toFixed(1)} ms`;
let failures = 0;
const check = (cond, what) => {
  console.log(`${cond ? "ok  " : "FAIL"} ${what}`);
  if (!cond) failures++;
};

// ---------------------------------------------------------------- tree helpers (core.js rules)
const node = (l, r) => core.sha256(core.concat(core.utf8("zap/node"), l, r));
const ZEROS = [new Uint8Array(32)];
for (let i = 0; i < core.DEPTH; i++) ZEROS.push(node(ZEROS[i], ZEROS[i]));

// Siblings of leaf `index` in a tree whose leaves are `leaves` (hex), empty slots zero.
function path(leaves, index) {
  let level = leaves.map(core.unhex);
  const siblings = [];
  let idx = index;
  for (let d = 0; d < core.DEPTH; d++) {
    const sib = idx ^ 1;
    siblings.push(core.hex(sib < level.length ? level[sib] : ZEROS[d]));
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      next.push(node(level[i], i + 1 < level.length ? level[i + 1] : ZEROS[d]));
    }
    level = next;
    idx >>= 1;
  }
  return siblings;
}

// ---------------------------------------------------------------- load the builds
const t0 = performance.now();
const wasmExports = web.initSync({ module: readFileSync(here("../site/zk/zk_bg.wasm")) });
const wasmMB = () => (wasmExports.memory.buffer.byteLength / 1048576).toFixed(0);
console.log(`browser build loaded in ${ms(performance.now() - t0)}`);
console.log(web.info());

// ---------------------------------------------------------------- test vector from core.js
const s = "11".repeat(32), rho = "22".repeat(32), c = core.ZERO32, d = 4;
const cm = core.commitment(d, s, rho, c);
const nf = core.nullifier(s);
check(cm === "18da8507d2050d748b747a8c46cfc535a06278e5638f0c0c352387d49ff3b904", "commitment test vector");
check(nf === "18c26c0845b88f89916d15062aeb766514a3dff19ee7139fb4a23c865850c046", "nullifier test vector");
check(web.nullifier(s) === nf, "wasm nullifier matches core.js");

const tree = new core.Tree();
const index = tree.append(cm);
const root = tree.root();
check(root === "62f7fd4e06a1a02da90e2356f5cab54d247fb4587f84e2402fd2003ea5d5ca7f", "root test vector");
const m = core.hex(core.sha256(core.utf8("example transaction")));

const witness = { s, rho, c, d, siblings: path([cm], index), index, root, m };
let t = performance.now();
const proof = web.prove(JSON.stringify(witness));
const tProve = performance.now() - t;
console.log(`proof: ${proof.length} bytes, proved in ${ms(tProve)}, wasm memory ${wasmMB()} MB`);

const pub = { root, nf, d, c, m };
t = performance.now();
const ok = web.verify(JSON.stringify(pub), proof);
const tVerify = performance.now() - t;
check(ok === true, `browser build verifies (${ms(tVerify)})`);

// ---------------------------------------------------------------- tampering
const flip = (h, i = 0) => h.slice(0, 2 * i) + ((parseInt(h.substr(2 * i, 2), 16) ^ 1).toString(16).padStart(2, "0")) + h.slice(2 * i + 2);
check(!web.verify(JSON.stringify({ ...pub, root: flip(root) }), proof), "other root rejected");
check(!web.verify(JSON.stringify({ ...pub, nf: flip(nf, 31) }), proof), "other nf rejected");
check(!web.verify(JSON.stringify({ ...pub, d: 8 }), proof), "other d rejected");
check(!web.verify(JSON.stringify({ ...pub, c: flip(c, 5) }), proof), "other c rejected");
check(!web.verify(JSON.stringify({ ...pub, m: flip(m, 9) }), proof), "other m rejected");
const bad = proof.slice();
bad[bad.length >> 1] ^= 4;
check(!web.verify(JSON.stringify(pub), bad), "flipped proof byte rejected");
let threw = false;
try { web.prove(JSON.stringify({ ...witness, root: flip(root) })); } catch { threw = true; }
check(threw, "prove refuses a note that is not under the root");

// ---------------------------------------------------------------- a note deeper in a busier tree
const notes = [];
for (let i = 0; i < 5; i++) {
  const si = core.hex(core.sha256(core.utf8(`s${i}`))), ri = core.hex(core.sha256(core.utf8(`r${i}`)));
  notes.push({ s: si, rho: ri, c: i === 3 ? core.hex(core.sha256(core.utf8("cond"))) : core.ZERO32, d: 16 });
}
const t2 = new core.Tree();
const leaves = notes.map((n) => core.commitment(n.d, n.s, n.rho, n.c));
leaves.forEach((l) => t2.append(l));
const pick = 3;
const w2 = { ...notes[pick], siblings: path(leaves, pick), index: pick, root: t2.root(), m };
const p2 = web.prove(JSON.stringify(w2));
const pub2 = { root: t2.root(), nf: core.nullifier(notes[pick].s), d: 16, c: notes[pick].c, m };
check(web.verify(JSON.stringify(pub2), p2), "note 3 of 5 (with a condition hash) verifies");
check(!web.verify(JSON.stringify(pub), p2), "that proof does not verify for the first statement");

// ---------------------------------------------------------------- Worker build
const workerWasm = here("../worker/zk/zk_bg.wasm");
if (existsSync(workerWasm)) {
  const wk = await import("../worker/zk/zk.js");
  // In a Worker, `import mod from "./zk_bg.wasm"` gives a WebAssembly.Module.
  const mod = new WebAssembly.Module(readFileSync(workerWasm));
  wk.initSync({ module: mod });
  t = performance.now();
  const okw = wk.verify(JSON.stringify(pub), proof);
  check(okw === true, `worker build verifies (${ms(performance.now() - t)})`);
  check(!wk.verify(JSON.stringify({ ...pub, m: flip(m) }), proof), "worker build rejects other m");
  check(!wk.verify(JSON.stringify(pub), bad), "worker build rejects flipped byte");
}

// ---------------------------------------------------------------- optional timing
const bi = process.argv.indexOf("--bench");
if (bi > 0) {
  const n = Number(process.argv[bi + 1] || 5);
  const tp = [], tv = [];
  for (let i = 0; i < n; i++) {
    let a = performance.now();
    const pr = web.prove(JSON.stringify(witness));
    tp.push(performance.now() - a);
    a = performance.now();
    web.verify(JSON.stringify(pub), pr);
    tv.push(performance.now() - a);
  }
  const med = (x) => x.slice().sort((p, q) => p - q)[x.length >> 1];
  console.log(`bench over ${n}: prove median ${ms(med(tp))}, verify median ${ms(med(tv))}, wasm memory ${wasmMB()} MB`);
  console.log(`process peak RSS: ${(process.resourceUsage().maxRSS / 1024).toFixed(0)} MB`);
}

if (failures) {
  console.log(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("all checks passed");
