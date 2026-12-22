// One thread of the heist's key search. It runs crack.wasm, which moves a
// batch of Pollard rho walks one step at a time, and sends every
// distinguished point they reach to cracker.js, which looks for two that
// match. It never stops by itself: cracker.js terminates it.
// It runs as a browser module Worker and as a Node worker thread (the tests).

const inNode = typeof process === "object" && typeof process.versions?.node === "string";
const FIELDS = 7; // u64s per distinguished point; see heist/src/lib.rs

async function load() {
  const url = new URL("./crack.wasm", import.meta.url);
  let bytes;
  if (inNode) {
    const { readFile } = await import("node:fs/promises");
    bytes = await readFile(url);
  } else {
    const res = await fetch(url);
    if (!res.ok) throw new Error("could not load crack.wasm (HTTP " + res.status + ")");
    bytes = await res.arrayBuffer();
  }
  return (await WebAssembly.instantiate(bytes, {})).instance.exports;
}

const ready = load();

// job: the curve (p, n, gx, gy), the public key (kx, ky), the shared table
// seed, this thread's walk seed, walks and dbits; with measureMs set, time
// the walks for that long and report the rate instead.
async function start(job, post) {
  const w = await ready;
  new BigUint64Array(w.memory.buffer, w.params(), 10).set([
    job.p, job.n, job.gx, job.gy, job.kx, job.ky, job.tableSeed, job.walkSeed, BigInt(job.walks), BigInt(job.dbits),
  ]);
  const err = w.setup();
  if (err) throw new Error(err === 2 ? "the key is not a point on the curve" : "unusable curve or settings");

  // Calls start short and double until one takes about 10 to 40 ms: the
  // browser compiles a faster version of the module while the first ones
  // run, and short calls let it switch over early.
  let rounds = 1, steps = 0, busy = 0;
  const t0 = performance.now();
  for (;;) {
    const t = performance.now();
    const done = w.run(rounds);
    const ms = performance.now() - t;
    if (job.measureMs) {
      if (t - t0 > job.measureMs / 3) { steps += done * job.walks; busy += ms; } // after a warm-up
      if (t - t0 > job.measureMs) return post({ rate: (steps / busy) * 1000 });
    } else {
      const found = w.found();
      const recs = found ? new BigUint64Array(w.memory.buffer, w.out(), found * FIELDS).slice() : null;
      post({ steps: done * job.walks, ms, recs }, recs ? [recs.buffer] : []);
    }
    if (ms < 10 && rounds < 1 << 20) rounds *= 2;
    else if (ms > 40 && rounds > 1) rounds = Math.ceil(rounds / 2);
  }
}

const fail = (post) => (e) => post({ error: String((e && e.message) || e) });

if (inNode) {
  const { parentPort } = await import("node:worker_threads");
  const post = (m, transfer) => parentPort.postMessage(m, transfer);
  parentPort.once("message", (job) => start(job, post).catch(fail(post)));
} else {
  const post = (m, transfer) => self.postMessage(m, transfer);
  self.onmessage = (e) => start(e.data, post).catch(fail(post));
}
