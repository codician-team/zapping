// The heist's mathematics: the toy curves, the toy mint's blind signatures,
// and the key search that breaks it.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { VAULTS, vault } from "../site/js/heist/curves.js";
import {
  add, mul, onCurve, negate, generator, equal, randomScalar, hashToCurve, blind, unblind, forge, ToyMint,
} from "../site/js/heist/toymint.js";
import { crack, measure, expectedSteps } from "../site/js/heist/cracker.js";

function power(b, e, m) {
  let r = 1n;
  for (b %= m; e > 0n; e >>= 1n) {
    if (e & 1n) r = (r * b) % m;
    b = (b * b) % m;
  }
  return r;
}

// Miller-Rabin with the first 13 primes as bases: exact below 3.3e24.
function isPrime(n) {
  const bases = [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n, 41n];
  if (n < 2n) return false;
  for (const q of bases) if (n % q === 0n) return n === q;
  let d = n - 1n, s = 0;
  while (!(d & 1n)) { d >>= 1n; s++; }
  outer: for (const a of bases) {
    let x = power(a, d, n);
    if (x === 1n || x === n - 1n) continue;
    for (let i = 1; i < s; i++) {
      x = (x * x) % n;
      if (x === n - 1n) continue outer;
    }
    return false;
  }
  return true;
}

const randomPoint = (v) => mul(v, randomScalar(v), generator(v));

test("toy curves: y² = x³ + 7 with a prime number of points", () => {
  assert.deepEqual(VAULTS.map((v) => v.bits), [32, 40, 48, 56, 64]);
  assert.equal(isPrime(2n ** 61n - 1n), true);
  assert.equal(isPrime(2n ** 61n + 1n), false);
  for (const v of VAULTS) {
    assert.equal(vault(v.bits), v);
    assert.ok(isPrime(v.p) && isPrime(v.n), v.bits + " bits: p and n prime");
    assert.notEqual(v.n, v.p, "not anomalous");
    assert.equal(v.n.toString(2).length, v.bits);
    assert.equal(v.p % 12n, 7n, "p = 1 mod 3 and 3 mod 4, as for secp256k1");
    assert.ok((v.p + 1n - v.n) ** 2n <= 4n * v.p, "Hasse bound");
    const G = generator(v);
    assert.ok(onCurve(v, G));
    assert.equal(mul(v, v.n, G), null, "nG = O");
    assert.ok(equal(mul(v, v.n - 1n, G), negate(v, G)));
  }
  assert.throws(() => vault(33));
});

test("group laws", () => {
  for (const v of [vault(32), vault(64)]) {
    const G = generator(v);
    for (let i = 0; i < 10; i++) {
      const [P, Q, R] = [randomPoint(v), randomPoint(v), randomPoint(v)];
      assert.ok(onCurve(v, P) && onCurve(v, add(v, P, Q)));
      assert.ok(equal(add(v, add(v, P, Q), R), add(v, P, add(v, Q, R))), "associative");
      assert.ok(equal(add(v, P, Q), add(v, Q, P)), "commutative");
      assert.ok(equal(add(v, P, null), P) && equal(add(v, null, P), P), "identity");
      assert.equal(add(v, P, negate(v, P)), null, "inverse");
      assert.ok(equal(add(v, P, P), mul(v, 2n, P)), "doubling");
      const [a, b] = [randomScalar(v), randomScalar(v)];
      assert.ok(equal(mul(v, a + b, G), add(v, mul(v, a, G), mul(v, b, G))), "aG + bG = (a + b)G");
      assert.ok(equal(mul(v, a, mul(v, b, G)), mul(v, a * b, G)), "a(bG) = (ab)G");
    }
  }
});

test("blind signatures: issue, unblind, redeem once", () => {
  const v = vault(48);
  const k = randomScalar(v);
  const mint = new ToyMint(v, k);
  assert.ok(equal(mint.K, mul(v, k, generator(v))));
  const secret = "5e".repeat(32);
  const Y = hashToCurve(v, secret);
  assert.ok(onCurve(v, Y) && !(Y.y & 1n), "on the curve, even y");
  assert.ok(equal(hashToCurve(v, secret), Y), "deterministic");

  const b = blind(v, secret);
  assert.ok(equal(b.Y, Y) && !equal(b.B, Y));
  const S = mint.issue(b.B, 8);
  assert.deepEqual(mint.log, [{ B: b.B, S, value: 8 }]);
  const C = unblind(v, S, b.r, mint.K);
  assert.ok(equal(C, mul(v, k, Y)), "C = kY");
  assert.ok(mint.check({ secret, C }));

  assert.deepEqual(mint.redeem({ secret, C: add(v, C, generator(v)) }, 8), { ok: false, reason: "invalid signature" });
  assert.deepEqual(mint.redeem({ secret: "5f".repeat(32), C }, 8), { ok: false, reason: "invalid signature" });
  assert.deepEqual(mint.redeem({ secret, C }, 8), { ok: true });
  assert.deepEqual(mint.redeem({ secret, C }, 8), { ok: false, reason: "already spent" });
  assert.equal(mint.issued, 8);
  assert.equal(mint.redeemed, 8);
  assert.throws(() => mint.issue({ x: 1n, y: 1n }, 8));
  assert.throws(() => new ToyMint(v, 0n));
});

test("a forged token passes the mint's own check", () => {
  const v = vault(40);
  const k = randomScalar(v);
  const mint = new ToyMint(v, k);
  const token = forge(v, k, "ab".repeat(32));
  assert.ok(mint.check(token));
  assert.deepEqual(mint.redeem(token, 1024), { ok: true });
  assert.equal(mint.redeemed, 1024);
  assert.equal(mint.issued, 0, "printed, never issued");
  assert.equal(mint.check(forge(v, k + 1n, "cd".repeat(32))), false, "the wrong key fails");
});

test("crack finds the key on the 32-bit curve", async () => {
  const v = vault(32);
  const k = randomScalar(v);
  const trails = [];
  let progress = 0;
  const r = await crack(v, new ToyMint(v, k).K, { threads: 4, onTrails: (l) => trails.push(...l), onProgress: () => progress++ });
  assert.equal(r.k, k);
  assert.equal(r.threads, 4);
  assert.ok(r.steps > 0 && r.rate > 0 && r.ms > 0);
  assert.ok(trails.length > 100, "trails delivered");
  for (const t of trails) {
    assert.ok(t.from >= 0 && t.from < 1 && t.to >= 0 && t.to < 1 && t.len > 0 && t.t >= 0 && t.t < 4);
  }
  assert.equal(r.collision.a.to, r.collision.b.to);
  assert.equal(Number((r.collision.x << 53n) / v.p) / 2 ** 53, r.collision.a.to);
  assert.ok(progress >= 1);
});

test("crack finds the key on the 40-bit curve, and the extreme keys", async () => {
  const v = vault(40);
  const k = randomScalar(v);
  assert.equal((await crack(v, new ToyMint(v, k).K)).k, k);
  const small = vault(32);
  for (const k of [1n, small.n - 1n]) {
    assert.equal((await crack(small, new ToyMint(small, k).K, { threads: 2 })).k, k);
  }
});

test("measure reports a rate", async () => {
  const rate = await measure({ threads: 2 });
  assert.ok(Number.isFinite(rate) && rate > 1e5, "rate " + rate);
  assert.ok(expectedSteps(vault(56)) > 2 ** 28);
});

test("abort stops the search and leaves no worker behind", async () => {
  const v = vault(64);
  const stopped = new AbortController();
  stopped.abort();
  await assert.rejects(crack(v, generator(v), { signal: stopped.signal }), { name: "AbortError" });

  // In a fresh process, which must then exit by itself.
  const url = new URL("../site/js/heist/cracker.js", import.meta.url).href;
  const code = `
    import { crack } from ${JSON.stringify(url)};
    import { vault } from ${JSON.stringify(new URL("../site/js/heist/curves.js", import.meta.url).href)};
    const v = vault(64), c = new AbortController();
    setTimeout(() => c.abort(), 300);
    crack(v, { x: v.gx, y: v.gy }, { threads: 2, signal: c.signal }).then(
      () => console.log("finished"), (e) => console.log(e.name));`;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", timeout: 5000 });
  assert.equal(child.signal, null, "the process exited by itself");
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout.trim(), "AbortError");
});
