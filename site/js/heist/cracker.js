// Finds a toy mint's key: solves K = kG by parallel Pollard rho with
// distinguished points (van Oorschot and Wiener, 1999), on every core.
//
// Each worker (crack-worker.js, running crack.wasm) moves a batch of walks
// through the curve's points. Every point on a walk is a G + b K for numbers
// a, b the walk keeps track of. A walk reports only its "distinguished"
// points, about one in 2^dbits, and carries on. When two walks reach the same
// point, by the birthday paradox after about sqrt(pi n / 2) steps in all, they
// share every point from then on, so they soon report the same distinguished
// point. This file keeps those points in a Map keyed by x; when two match,
//   a + b k = a' + b' k   gives   k = (a - a') / (b' - b) mod n.
// The work grows with the square root of n: about 2^31 steps for a 64-bit
// toy, about 2^127 for secp256k1. That gap, not the method, is why real
// mints are safe from this search today.
import { vault } from "./curves.js";
import { mul, invert, equal, generator } from "./toymint.js";

const inNode = typeof process === "object" && typeof process.versions?.node === "string";
const FIELDS = 7; // u64s per distinguished point: x, y, a, b, from, len, walk

// How many distinguished points a run should find before the walks meet:
// enough trails for the page to draw, few enough to keep in memory.
const TRAILS = 5000;
// One round of a thread (every walk one step) shares a single inversion,
// which costs about as much as INVERSION steps. More walks per thread spread
// it thinner, but when two walks meet, the second still has to reach a
// distinguished point, about 2^dbits more steps while every walk on every
// thread keeps going. plan() balances the two.
const INVERSION = 9;

export function expectedSteps(v) {
  return Math.sqrt((Math.PI * Number(v.n)) / 2); // no negation map, so not sqrt(pi n / 4)
}

function plan(v, threads) {
  const expected = expectedSteps(v);
  const dbits = Math.max(0, Math.round(Math.log2(expected / TRAILS)));
  const points = expected / 2 ** dbits;
  const walks = Math.min(1024, Math.max(8, Math.round(Math.sqrt((INVERSION * points) / threads))));
  return { walks, dbits, expected: expected + threads * walks * 2 ** dbits };
}

// navigator.hardwareConcurrency (Node: os.availableParallelism()), at most
// 16, and one core left for the page when there are more than four.
export async function defaultThreads() {
  let cores = 4;
  if (inNode) cores = (await import("node:os")).availableParallelism();
  else if (typeof navigator === "object" && navigator.hardwareConcurrency) cores = navigator.hardwareConcurrency;
  return Math.max(1, Math.min(16, cores > 4 ? cores - 1 : cores));
}

// A worker with one interface for the browser and Node.
async function spawn() {
  const url = new URL("./crack-worker.js", import.meta.url);
  if (inNode) {
    const { Worker } = await import("node:worker_threads");
    const w = new Worker(url, { execArgv: [] }); // not the parent's flags: --input-type would stop it
    return {
      send: (m) => w.postMessage(m),
      listen: (fn) => {
        w.on("message", fn);
        w.on("error", (e) => fn({ error: e.message }));
      },
      stop: () => w.terminate(),
    };
  }
  const w = new Worker(url, { type: "module" });
  return {
    send: (m) => w.postMessage(m),
    listen: (fn) => {
      w.onmessage = (e) => fn(e.data);
      w.onerror = (e) => { e.preventDefault(); fn({ error: e.message || "the worker failed to start" }); };
    },
    stop: () => w.terminate(),
  };
}

async function spawnAll(threads, signal) {
  const workers = await Promise.all(Array.from({ length: threads }, spawn));
  if (signal?.aborted) {
    await Promise.all(workers.map((w) => w.stop()));
    throw stopped();
  }
  return workers;
}

const stopped = () => new DOMException("The search was stopped", "AbortError");

function seeds(count) {
  return crypto.getRandomValues(new BigUint64Array(count));
}

function job(v, K, p, extra) {
  return { p: v.p, n: v.n, gx: v.gx, gy: v.gy, kx: K.x, ky: K.y, walks: p.walks, dbits: p.dbits, ...extra };
}

// Steps per second on this device, all threads together, timed over about
// 200 ms of walking on the 56-bit curve (the rate barely depends on the size).
export async function measure({ threads } = {}) {
  threads = threads || (await defaultThreads());
  const v = vault(56), p = plan(v, threads);
  const [table, ...walkSeeds] = seeds(threads + 1);
  const workers = await spawnAll(threads);
  try {
    const rates = await Promise.all(workers.map((w, t) => new Promise((resolve, reject) => {
      w.listen((m) => (m.error ? reject(new Error(m.error)) : resolve(m.rate)));
      w.send(job(v, generator(v), p, { tableSeed: table, walkSeed: walkSeeds[t], measureMs: 200 }));
    })));
    return rates.reduce((a, b) => a + b, 0);
  } finally {
    await Promise.all(workers.map((w) => w.stop()));
  }
}

const mod = (a, m) => ((a % m) + m) % m;

// Two distinguished points with the same x: P = a G + b K and Q = a' G + b' K
// are equal or opposite. Returns k, or null when the two carry the same
// numbers (a useless collision, as when a walk meets itself).
function solve(v, P, Q) {
  const [num, den] = P.y === Q.y ? [P.a - Q.a, Q.b - P.b] : [-(P.a + Q.a), P.b + Q.b];
  if (mod(den, v.n) === 0n) return null;
  return mod(num * invert(den, v.n), v.n);
}

// Finds k with kG = K. Resolves to { k, ms, steps, threads, rate, collision };
// rate is steps per second while walking, all threads together, and ms the
// whole time including starting the workers.
export async function crack(v, K, { threads, signal, onTrails, onProgress } = {}) {
  if (!K || typeof K.x !== "bigint") throw new Error("K must be a point { x, y }");
  if (signal?.aborted) throw stopped();
  const t0 = performance.now();
  threads = Math.max(1, Math.floor(threads || (await defaultThreads())));
  const p = plan(v, threads);
  const [table, ...walkSeeds] = seeds(threads + 1);
  const workers = await spawnAll(threads, signal);
  const frac = (x) => Number((x << 53n) / v.p) / 2 ** 53; // x / p in [0, 1)

  return new Promise((resolve, reject) => {
    const seen = new Map(); // x -> { y, a, b, trail }
    const steps = new Array(threads).fill(0), busy = new Array(threads).fill(0);
    let pending = [], trails = 0, nextId = 0, ticks = 0, over = false;
    const total = () => steps.reduce((a, b) => a + b, 0);
    const rate = () => steps.reduce((r, s, t) => (busy[t] ? r + (s / busy[t]) * 1000 : r), 0);

    const flush = () => {
      if (pending.length && onTrails) onTrails(pending);
      pending = [];
    };
    const progress = () => onProgress?.({ steps: total(), rate: rate(), expected: p.expected, elapsedMs: performance.now() - t0, trails });
    const timer = setInterval(() => {
      try {
        flush();
        if (++ticks % 2 === 0) progress();
      } catch (e) {
        finish(e);
      }
    }, 33);

    const onAbort = () => finish(stopped());
    signal?.addEventListener("abort", onAbort, { once: true });

    async function finish(error, result) {
      if (over) return;
      over = true;
      clearInterval(timer);
      signal?.removeEventListener("abort", onAbort);
      await Promise.all(workers.map((w) => w.stop()));
      if (error) return reject(error);
      try {
        flush();
        progress();
      } catch (e) {
        return reject(e);
      }
      resolve(result);
    }

    function found(t, recs) {
      for (let i = 0; i < recs.length; i += FIELDS) {
        const x = recs[i], y = recs[i + 1], a = recs[i + 2], b = recs[i + 3];
        const trail = { id: nextId++, t, from: frac(recs[i + 4]), to: frac(x), len: Number(recs[i + 5]) };
        pending.push(trail);
        trails++;
        const other = seen.get(x);
        if (!other) {
          seen.set(x, { y, a, b, trail });
          continue;
        }
        const k = solve(v, other, { y, a, b });
        if (k !== null && equal(mul(v, k, generator(v)), K)) {
          const ms = performance.now() - t0;
          return finish(null, { k, ms, steps: total(), threads, rate: rate(), collision: { x, a: other.trail, b: trail } });
        }
      }
    }

    workers.forEach((w, t) => {
      w.listen((m) => {
        if (over) return;
        if (m.error) return finish(new Error("search worker: " + m.error));
        steps[t] += m.steps;
        busy[t] += m.ms;
        if (m.recs) found(t, m.recs);
      });
      w.send(job(v, K, p, { tableSeed: table, walkSeed: walkSeeds[t] }));
    });
  });
}
