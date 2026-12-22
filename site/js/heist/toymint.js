// A toy ecash mint with a signing key, for the heist.
// It runs the blind signature of Cashu's secp256k1 keysets (NUT-00, "BDHKE")
// on one of the small curves in curves.js. The mint keeps a secret k and
// publishes K = kG. A wallet hides a token's point Y as B = Y + rG, the mint
// answers kB without seeing Y, and the wallet removes the blinding to get the
// token's signature C = kY. The mint accepts (secret, C) whenever C = kY.
// The weakness the heist shows: everything rests on k, and k is the discrete
// logarithm of the public K. On a toy curve a browser finds it in seconds; on
// secp256k1 no known computer can today, but a large quantum computer could.
//
// BigInt arithmetic throughout, written for clarity rather than speed.
// Points are { x, y }, and null is the point at infinity.
import { sha256, utf8, concat, hex } from "../core.js";

const mod = (a, m) => ((a % m) + m) % m;

function power(b, e, m) {
  let r = 1n;
  b = mod(b, m);
  for (; e > 0n; e >>= 1n) {
    if (e & 1n) r = (r * b) % m;
    b = (b * b) % m;
  }
  return r;
}

// 1/a mod m by the extended Euclidean algorithm; a must be invertible.
export function invert(a, m) {
  let [r0, r1, s0, s1] = [mod(a, m), m, 1n, 0n];
  while (r1) {
    const q = r0 / r1;
    [r0, r1, s0, s1] = [r1, r0 - q * r1, s1, s0 - q * s1];
  }
  if (r0 !== 1n) throw new Error("not invertible");
  return mod(s0, m);
}

export const generator = (v) => ({ x: v.gx, y: v.gy });
export const equal = (P, Q) => P === Q || (P !== null && Q !== null && P.x === Q.x && P.y === Q.y);
export const negate = (v, P) => (P === null ? null : { x: P.x, y: mod(-P.y, v.p) });

export function onCurve(v, P) {
  if (P === null) return true;
  if (!P || typeof P.x !== "bigint" || typeof P.y !== "bigint") return false;
  const { x, y } = P;
  return x >= 0n && x < v.p && y >= 0n && y < v.p && (y * y - x * x * x - 7n) % v.p === 0n;
}

export function add(v, P, Q) {
  if (P === null) return Q;
  if (Q === null) return P;
  const p = v.p;
  let lam;
  if (P.x === Q.x) {
    if (mod(P.y + Q.y, p) === 0n) return null; // P + (-P)
    lam = (3n * P.x * P.x * invert(2n * P.y, p)) % p; // tangent
  } else {
    lam = mod((Q.y - P.y) * invert(Q.x - P.x, p), p); // chord
  }
  const x = mod(lam * lam - P.x - Q.x, p);
  return { x, y: mod(lam * (P.x - x) - P.y, p) };
}

// kP by double-and-add. Every point but infinity has order n, so k counts mod n.
export function mul(v, k, P) {
  let R = null;
  for (let e = mod(BigInt(k), v.n); e > 0n; e >>= 1n) {
    if (e & 1n) R = add(v, R, P);
    P = add(v, P, P);
  }
  return R;
}

// Uniform in [1, n - 1], from the platform's cryptographic generator.
export function randomScalar(v) {
  const bits = v.n.toString(2).length;
  const bytes = new Uint8Array(Math.ceil(bits / 8));
  for (;;) {
    crypto.getRandomValues(bytes);
    const r = BigInt("0x" + hex(bytes)) >> BigInt(bytes.length * 8 - bits);
    if (r >= 1n && r < v.n) return r;
  }
}

// Cashu's hash_to_curve: Y has the x-coordinate SHA-256(SHA-256(domain ||
// secret) || counter), for the first counter that lands on the curve, and the
// even y (the 02 prefix). The secret is hashed as UTF-8 text, as in Cashu.
// On a toy curve the 256-bit hash is reduced mod p first.
const DOMAIN = utf8("Secp256k1_HashToCurve_Cashu_");

export function hashToCurve(v, secretHex) {
  const p = v.p;
  const start = sha256(concat(DOMAIN, utf8(String(secretHex))));
  for (let counter = 0; counter < 65536; counter++) {
    const le = new Uint8Array([counter & 255, counter >> 8, 0, 0]);
    const x = BigInt("0x" + hex(sha256(concat(start, le)))) % p;
    const rhs = (x * x * x + 7n) % p;
    const y = power(rhs, (p + 1n) / 4n, p); // a square root, since p = 3 mod 4
    if ((y * y) % p === rhs) return { x, y: y & 1n ? p - y : y };
  }
  throw new Error("no point found for this secret");
}

// The wallet's side: Y = hash_to_curve(secret), blinded as B = Y + rG.
export function blind(v, secretHex, r = randomScalar(v)) {
  const Y = hashToCurve(v, secretHex);
  return { secret: secretHex, r, Y, B: add(v, Y, mul(v, r, generator(v))) };
}

// S = kB = kY + rK, so C = S - rK = kY.
export const unblind = (v, S, r, K) => add(v, S, negate(v, mul(v, r, K)));

// What a thief does with the key: sign any secret without the mint.
export const forge = (v, k, secretHex) => ({ secret: secretHex, C: mul(v, k, hashToCurve(v, secretHex)) });

export class ToyMint {
  #k;

  constructor(v, k = randomScalar(v)) {
    k = BigInt(k);
    if (k < 1n || k >= v.n) throw new Error("the key must be in [1, n - 1]");
    this.v = v;
    this.#k = k;
    this.K = mul(v, k, generator(v)); // the public key, all anyone needs to find k
    this.issued = 0;
    this.redeemed = 0;
    this.log = []; // every blind signature: the mint sees B and S, never Y or C
    this.spent = new Set(); // secrets already redeemed
  }

  // Blind-sign B for a note worth `value`.
  issue(B, value) {
    if (B === null || !onCurve(this.v, B)) throw new Error("B is not a point on the curve");
    const S = mul(this.v, this.#k, B);
    this.issued += value;
    this.log.push({ B, S, value });
    return S;
  }

  // Is C a valid signature on the secret? This is all the mint can ask of a
  // token, which is why a forged one passes.
  check({ secret, C } = {}) {
    if (typeof secret !== "string" || C === null || !onCurve(this.v, C)) return false;
    return equal(mul(this.v, this.#k, hashToCurve(this.v, secret)), C);
  }

  redeem(token, value) {
    if (!this.check(token)) return { ok: false, reason: "invalid signature" };
    if (this.spent.has(token.secret)) return { ok: false, reason: "already spent" };
    this.spent.add(token.secret);
    this.redeemed += value;
    return { ok: true };
  }
}
