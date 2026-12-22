// A second verifier for Zapping's zero-knowledge proofs, written to be read.
//
//   verifySpend({ root, nf, d, c, m, proof })                      a vote of a live poll, a spent note
//   verifyMember({ list, scope, message, code, proof })            a proof of the library in lib/
//
// Both return true or false and never throw. Everything is in this one file:
// no imports, no WebAssembly, nothing that only Node or only a browser has.
//
// The first verifier is Plonky3 0.8.0, written in Rust. This one shares no
// code with it, so a false proof has to get past two programs that would have
// to be wrong in the same way.
//
// What a proof shows. The prover filled in a table of 4,096 rows and 493
// columns, in which every row is one round of SHA-256. If the table obeys the
// 745 rules in section 6, its owner knows the secrets behind an entry of the
// list (docs/MEMBERSHIP.md and prover/SOUNDNESS.md say why). The table itself
// is never shown. Each column is read as the values of a polynomial, and then:
//
//   1. The prover commits to all columns with one Merkle root (section 5).
//   2. If the rules hold on every row, one combination of them, "the
//      quotient", is a polynomial too. The prover commits to that as well.
//   3. We pick a random point zeta outside the table. The prover says what
//      every column and the quotient are worth there, and we check the rules at
//      that one point (section 7). Two different polynomials of low degree
//      agree almost nowhere, so one random point is enough.
//   4. The prover shows that the claimed values belong to the committed columns
//      and that these are polynomials of low degree: the FRI test (section 8).
//
// "Random" means: computed from a hash of everything the prover has said so
// far (section 3). A prover who changes a byte gets other questions.
//
// Any doubt ends in refuse(), and that ends in false.

const refuse = (why) => { throw new Error(why); };

const count = (n, make) => Array.from({ length: n }, (_, i) => make(i));
function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
const text = (s) => new TextEncoder().encode(s);
const wordAt = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
const wordsOf = (bytes) => count(bytes.length / 4, (i) => wordAt(bytes, 4 * i));
const bytesOf = (words) => Uint8Array.from(words.flatMap((w) => [w >>> 24, (w >>> 16) & 255, (w >>> 8) & 255, w & 255]));
const u64 = (n) => bytesOf([Math.floor(n / 2 ** 32), n % 2 ** 32]);

// ---------------------------------------------------------------- 1. SHA-256 (FIPS 180-4)

const IV = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
const rotate = (x, n) => (x >>> n) | (x << (32 - n));

// One block of 64 bytes: eight words in, eight words out.
function compress(state, bytes, at) {
  const w = new Uint32Array(64);
  for (let t = 0; t < 16; t++) w[t] = wordAt(bytes, at + 4 * t);
  for (let t = 16; t < 64; t++) {
    const x = w[t - 15], y = w[t - 2];
    w[t] = w[t - 16] + w[t - 7] + (rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3)) + (rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10));
  }
  let [a, b, c, d, e, f, g, h] = state;
  for (let t = 0; t < 64; t++) {
    const t1 = (h + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) + ((e & f) ^ (~e & g)) + K[t] + w[t]) | 0;
    const t2 = ((rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
    h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
  }
  return [a, b, c, d, e, f, g, h].map((x, i) => (x + state[i]) >>> 0);
}
function sha256(...parts) {
  const length = parts.reduce((n, p) => n + p.length, 0), padding = new Uint8Array(64 - ((length + 8) % 64));
  padding[0] = 0x80;
  const message = concat(...parts, padding, u64(8 * length));
  let state = IV;
  for (let at = 0; at < message.length; at += 64) state = compress(state, message, at);
  return bytesOf(state);
}

// ---------------------------------------------------------------- 2. Numbers

// BabyBear: whole numbers from 0 to P - 1, calculated modulo P. A product has up
// to 62 bits and a JavaScript number holds 53, so one factor goes in two halves.
// mod(x) is x % P for the x below 2^48 that occur here, only several times faster:
// x / P is then exact to far more than one P-th, so rounding down cannot go wrong.
const P = 15 * 2 ** 27 + 1;
const mod = (x) => x - Math.floor(x / P) * P;
const plus = (a, b) => (a + b) % P;
const minus = (a, b) => (a - b + P) % P;
const times = (a, b) => mod(mod(a * (b >>> 16)) * 65536 + a * (b & 0xffff));
function power(a, n) {
  let out = 1;
  for (; n > 0; n = Math.floor(n / 2)) { if (n % 2) out = times(out, a); a = times(a, a); }
  return out;
}
const invert = (a) => power(a, P - 2); // Fermat; only ever used on fixed numbers and powers of them, none of them 0

// rootOfUnity(k) has order 2^k: its powers are the 2^k points of a table with
// that many rows. SHIFT moves such a set of points to one that does not touch it.
const SHIFT = 31;
const rootOfUnity = (k) => power(0x1a427a41, 2 ** (27 - k));
const reverseBits = (x, bits) => { let out = 0; for (let i = 0; i < bits; i++) out = 2 * out + ((x >> i) & 1); return out; };

// A field element x is written as the 4 bytes of x * 2^32 mod P, lowest first:
// the form Plonky3 calculates in. Proofs, Merkle leaves and the transcript all use it.
const TWO32 = 2 ** 32 % P, FROM_TWO32 = invert(TWO32);
function encode(elements) {
  const out = new Uint8Array(4 * elements.length), view = new DataView(out.buffer);
  elements.forEach((x, i) => view.setUint32(4 * i, times(x, TWO32), true));
  return out;
}

// P has only 31 bits, too few to pick random points from. Those come from an
// extension of it: polynomials of degree below `degree`, modulo X^degree = w. An
// element is the array of its coefficients, constant first.
function extension(degree, w) {
  const E = {
    lift: (x) => count(degree, (i) => (i === 0 ? x : 0)), // a plain number as an element
    powerOfX: (k) => count(degree, (i) => (i === k ? 1 : 0)),
    add: (a, b) => a.map((x, i) => plus(x, b[i])),
    sub: (a, b) => a.map((x, i) => minus(x, b[i])),
    scale: (a, x) => a.map((c) => times(c, x)),
    mul(a, b) {
      const out = new Array(degree).fill(0);
      for (let i = 0; i < degree; i++) for (let j = 0; j < degree; j++) {
        const term = times(a[i], b[j]), k = i + j;
        if (k < degree) out[k] = plus(out[k], term);
        else out[k - degree] = plus(out[k - degree], times(term, w));
      }
      return out;
    },
    pow(a, n) { // n is a BigInt
      let out = E.lift(1);
      for (; n > 0n; n >>= 1n) { if (n & 1n) out = E.mul(out, a); a = E.mul(a, a); }
      return out;
    },
    isZero: (a) => a.every((x) => x === 0),
    same: (a, b) => E.isZero(E.sub(a, b)),
    // Dividing by zero would give 0 here and let a proof escape a check.
    inverse: (a) => (E.isZero(a) ? refuse("division by zero") : E.pow(a, BigInt(P) ** BigInt(degree) - 2n)),
    sum: (list) => list.reduce(E.add, E.lift(0)),
  };
  return E;
}

// ---------------------------------------------------------------- 3. The transcript

// Everything the prover says is absorbed here in order, and every random choice
// is a hash of all of it. The choices are read from the end of each hash.
class Transcript {
  constructor(label, degree) { this.heard = [text(label)]; this.unread = []; this.degree = degree; }
  absorb(bytes) { this.heard.push(bytes); this.unread = []; }
  absorbElements(elements) { this.absorb(encode(elements)); }
  absorbExtensions(list) { this.absorbElements(list.flat()); }
  squeeze() { const digest = sha256(...this.heard); this.heard = [digest]; this.unread = wordsOf(digest); }
  word() { if (!this.unread.length) this.squeeze(); return this.unread.pop(); }
  bits(n) { return this.word() % 2 ** n; }
  // Numbers from P up are thrown away: folding them back would favour small ones.
  element() { for (;;) { const x = this.bits(31); if (x < P) return x; } }
  challenge() { return count(this.degree, () => this.element()); }
  // Proof of work: `witness` must make the next bits zero, so whoever wants
  // another random choice has to pay about 2^bits hashes for each try.
  checkWork(witness, bits) {
    if (!this.unread.length) this.squeeze();
    this.absorbElements([witness]);
    if (this.bits(bits) !== 0) refuse("not enough proof of work");
  }
  // Plonky3 has three layers, and each begins by absorbing its name, the numbers
  // it was set up with, and a fingerprint: Keccak-256 of a listing of its steps.
  // As our steps never change, neither do the fingerprints, so they are constants
  // here. tests/verifier.test.js computes them from the listings. A wrong one
  // could only make honest proofs fail.
  begin(name, fingerprint, numbers) {
    const id = new Uint8Array(64);
    id.set([1, ...text(name)]); id[63] = name.length;
    const setup = concat(...numbers.map((n) => concat(bytesOf([8]), u64(n))));
    const label = concat(id, hexBytes(fingerprint, 32), bytesOf([setup.length]), setup, [0x80]);
    const packed = count(Math.ceil(label.length / 3), (i) => label[3 * i] | (label[3 * i + 1] << 8) | (label[3 * i + 2] << 16));
    this.absorbElements([label.length, ...packed]);
  }
}

// ---------------------------------------------------------------- 4. Reading a proof

const COLUMNS = 493, CHUNKS = 8, SALT = 4, FINAL = 32;
const LOG_ROWS = 12;      // the table: 4,096 rows
const LOG_COMMITTED = 13; // twice that, half of it random, so that opened rows give nothing away
const LOG_DOMAIN = 16;    // committed at 8 times as many points as the degree needs
const ROUNDS = 2, LOG_FOLD = 4, FOLD = 16; // the FRI test: 2^16 points, then 2^12, then 2^8

// The format is postcard: a list is its length and its items, an option is 0, or
// 1 and a value. All lengths but one are known beforehand, and any other is
// refused, so nothing in a proof goes unread.
class Reader {
  constructor(bytes) { this.bytes = bytes; this.at = 0; }
  take(n) {
    if (this.at + n > this.bytes.length) refuse("the proof is too short");
    return this.bytes.subarray(this.at, (this.at += n));
  }
  byte(expected) { if (this.take(1)[0] !== expected) refuse("an unexpected byte"); }
  // Seven bits per byte, lowest first; a byte from 128 up means that more follow. A
  // last byte of 0 would add nothing, and with it one proof could be written in many ways.
  number() {
    for (let i = 0, value = 0; i < 5; i++) {
      const b = this.take(1)[0];
      value += (b % 128) * 2 ** (7 * i);
      if (b >= 128) continue;
      if (i > 0 && b === 0) refuse("a number written in more bytes than it needs");
      return value;
    }
    return refuse("a number without an end");
  }
  list(length, item) {
    const n = this.number();
    if (length !== null && n !== length) refuse("a list of the wrong length");
    const out = [];
    for (let i = 0; i < n; i++) out.push(item(i));
    return out;
  }
  element = () => {
    const b = this.take(4), x = b[0] + b[1] * 2 ** 8 + b[2] * 2 ** 16 + b[3] * 2 ** 24;
    return x < P ? times(x, FROM_TWO32) : refuse("a number that is not below P");
  };
  digest = () => this.take(32);
  // A tree has one root. Plonky3 0.8.0 by itself also reads 2, 4, 8... roots, checks the
  // first and ignores the others; prover/zap-spend/src/lib.rs refuses them, as we do here.
  root = () => this.list(1, this.digest)[0];
}

function readProof(bytes, S) {
  const r = new Reader(bytes), D = S.degree;
  const element = r.element, value = () => count(D, element), values = (n) => r.list(n, value);
  // For every query a row from every matrix of a tree, then their salts, then the
  // hashes that lead from there to the root. Only the last list varies in length.
  const openedRows = (...widths) => ({
    rows: r.list(S.queries, () => r.list(widths.length, (m) => r.list(widths[m], element))),
    ...openedPaths(widths.length),
  });
  const openedPaths = (matrices) => ({
    salts: r.list(S.queries, () => r.list(matrices, () => r.list(SALT, element))),
    path: r.list(null, r.digest),
  });
  const zero = () => (element() === 0 ? 0 : refuse("an unused field that is not zero"));

  r.byte(S.version);
  const p = { traceRoot: r.root(), quotientRoot: r.root() };
  r.byte(1); p.maskRoot = r.root();
  p.trace = values(COLUMNS);                      // every column at zeta
  r.byte(1); p.traceNext = values(COLUMNS);       // and at the point one row further
  r.byte(0); r.byte(0);                           // no fixed columns in the proof: ours are in section 6
  p.quotient = r.list(CHUNKS, () => values(D));   // the quotient at zeta, in eight pieces
  r.byte(1); p.mask = values(D);                  // a random polynomial that hides the FRI test
  // Each tree also holds D random columns per matrix; this is what those are worth.
  const extras = (matrices, points) => r.list(matrices, () => r.list(points, () => values(D)));
  if (r.number() !== 3) refuse("a list of the wrong length");
  p.extras = { mask: extras(1, 1), trace: extras(1, 2), quotient: extras(CHUNKS, 1) };
  p.batchWork = element();
  p.foldRoots = r.list(ROUNDS, r.root);
  r.list(ROUNDS, zero);                           // proof of work per round, which we do not ask for
  if (r.number() !== 3) refuse("a list of the wrong length");
  p.opened = { mask: openedRows(2 * D), trace: openedRows(COLUMNS + D), quotient: openedRows(...count(CHUNKS, () => 2 * D)) };
  p.folds = r.list(ROUNDS, () => ({ siblings: r.list(S.queries, () => values(FOLD - 1)), ...openedPaths(1) }));
  p.final = values(FINAL);
  p.queryWork = element();
  if (r.number() !== LOG_COMMITTED) refuse("a table of another height");
  zero();                                         // proof of work before zeta, which we do not ask for
  if (r.at !== bytes.length) refuse("bytes after the end of the proof");
  return p;
}

// ---------------------------------------------------------------- 5. Merkle trees

// A node is one compression of its two children, without padding: always 64 bytes.
const node = (left, right) => bytesOf(compress(IV, concat(left, right), 0));

// Checks many leaves of one tree at once. `leaves` holds [place, hash] pairs. The
// path gives, level by level and from left to right, just those neighbours that
// cannot be computed from other leaves.
function checkLeaves(root, height, leaves, path) {
  let level = new Map(), used = 0;
  for (const [place, hash] of [...leaves].sort((a, b) => a[0] - b[0])) {
    if (level.has(place) && !sameBytes(level.get(place), hash)) refuse("two answers for one leaf");
    level.set(place, hash);
  }
  for (let i = 0; i < height; i++) {
    const above = new Map();
    for (const [place, hash] of level) {
      const parent = place >> 1;
      if (above.has(parent)) continue; // its left neighbour was here before
      const other = level.get(place ^ 1) ?? path[used++] ?? refuse("a Merkle path that is too short");
      above.set(parent, place & 1 ? node(other, hash) : node(hash, other));
    }
    level = above;
  }
  if (used !== path.length) refuse("a Merkle path that is too long");
  if (!sameBytes(level.get(0), root)) refuse("a row that is not in the Merkle tree");
}
const sameBytes = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// ---------------------------------------------------------------- 6. The rules of the table

// The table has 64 slots of 64 rows. A slot hashes one block, a row is one round:
//
//   slot 0          the one-time code            one block
//   slots 1, 2      the entry, or note           two blocks
//   slots 3 to 42   the 20 levels of the tree    two blocks each
//   slots 43 to 63  more of the same, unused; the root is checked on the first row of 43
//
// A 32-bit word is either 32 columns of one bit each, lowest first, or two columns
// of 16 bits, [low, high]. This is the order of the columns:
function columns(row) {
  let at = 0;
  const take = (n) => row.slice(at, (at += n)), bits = () => take(32), word = () => take(2);
  const c = {
    state: count(8, bits),    // a to h before this round
    newA: bits(), newE: bits(),
    w0Bits: bits(), w14Bits: bits(),
    Sigma1: word(), ch: word(), sum1: word(), t1: word(), Sigma0: word(), maj: word(),
    w: count(16, word),       // the message schedule, this round's word first
    sigma0: word(), sigma1: word(), sum2: word(), w16: word(),
    start: count(8, word),    // the state this slot began with
    result: count(8, word),   // first row: what the slot before came to
    tailBefore: count(2, word), // first row: `tail` of the slot before
    tail: count(2, word),     // the last 8 bytes of a right-hand child, on their way to the second block
    secret: count(8, word),   // s, the same on every row
    isRight: take(1)[0],      // is the node we come from the right-hand child?
  };
  if (at !== row.length) throw new Error("the columns do not add up");
  return c;
}
const ZAP = 0x7a61702f, NULL = 0x6e756c6c, NOTE = 0x6e6f7465, NODE = 0x6e6f6465; // "zap/", "null", "note", "node"
const PAD = 0x80000000; // the bit that SHA-256 puts after a message

// Fixed columns that say which row we are on, at the point zeta. A column that is 1
// on one row of every `period` rows and 0 on the others is a polynomial with a
// short formula: (y^n - 1) x / (n (y - x)), where n is the period, y is zeta^(4096/n)
// and x the point of that row.
function fixedColumns(E, zeta) {
  const vanishing = E.sub(E.pow(zeta, 2n ** BigInt(LOG_ROWS)), E.lift(1));
  const oneAt = (logPeriod, row) => {
    const x = power(rootOfUnity(logPeriod), row), y = E.pow(zeta, 2n ** BigInt(LOG_ROWS - logPeriod));
    return E.scale(E.mul(vanishing, E.inverse(E.sub(y, E.lift(x)))), times(x, invert(2 ** logPeriod)));
  };
  const round = count(64, (t) => oneAt(6, t));
  const constant = (part) => E.sum(round.map((is, t) => E.scale(is, part(K[t]))));
  return {
    k: [constant((x) => x & 0xffff), constant((x) => x >>> 16)],
    lastRound: round[63],
    even: oneAt(7, 0), odd: oneAt(7, 64), // the first row of even slots, of odd slots
    slot0: oneAt(12, 0), slot1: oneAt(12, 64), slot2: oneAt(12, 128), slot43: oneAt(12, 43 * 64),
  };
}

// The rules: a list of values that are all 0 on every row of an honest table. At
// zeta they are not 0. Their order matters, as each is multiplied by its own power
// of a random number: it is that of prover/zap-spend/src/air.rs, and the names in
// capitals are those of prover/SOUNDNESS.md, section 4.
function rules(E, claim, row, nextRow, fixed) {
  const { add, sub, mul, scale, lift } = E, ONE = lift(1);
  const now = columns(row), next = columns(nextRow), out = [];
  const number = (x) => [lift(x & 0xffff), lift(x >>> 16)]; // a 32-bit number as a word
  const asWord = (x) => (typeof x === "number" ? number(x) : x);
  const pack = (bits) => [0, 16].map((from) => E.sum(count(16, (i) => scale(bits[from + i], 2 ** i))));

  // `when` is a column that is 1 on the rows where the rule applies.
  const rule = (value, when) => out.push(when ? mul(when, value) : value);
  const equal = (x, y, when) => { for (const half of [0, 1]) rule(sub(asWord(x)[half], asWord(y)[half]), when); };
  const allEqual = (xs, ys, when) => xs.forEach((x, i) => equal(x, ys[i], when));
  // total = the sum of the parts mod 2^32. What is lost by the wrap-around is 0, 1
  // or (with three parts) 2 times 2^32, so one of these factors is 0. The same is
  // asked of the low halves, because P is smaller than 2^32.
  const adds = (total, parts, when) => {
    const off = [0, 1].map((half) => parts.reduce((x, part) => sub(x, part[half]), total[half]));
    const wraps = (x, unit) => parts.map((_, j) => add(x, lift(times(j, unit)))).reduce(mul);
    rule(wraps(add(off[0], scale(off[1], 65536)), TWO32), when);
    rule(wraps(off[0], 65536), when);
  };
  // On bits, a + b - 2ab is "a or b but not both".
  const xor = (a, b) => sub(add(a, b), scale(mul(a, b), 2));
  // The rotations of SHA-256. In the last of three, `shift` drops bits instead.
  const mix = (x, r1, r2, r3, shift) => pack(count(32, (i) => {
    const two = xor(x[(i + r1) % 32], x[(i + r2) % 32]);
    return shift && i + r3 > 31 ? two : xor(two, x[(i + r3) % 32]);
  }));

  const [a, b, c, d, e, f, g, h] = now.state;
  const { lastRound, slot0, slot1, slot2 } = fixed;
  const notLast = sub(ONE, lastRound), first = add(fixed.odd, fixed.even);

  // BOOL: every bit is 0 or 1
  for (const bit of [...now.state, now.newA, now.newE, now.w0Bits, now.w14Bits, [now.isRight]].flat()) rule(mul(bit, sub(bit, ONE)));

  // One round: SIG1, CH, SIG0, MAJ, ADD_TMP1, ADD_T1, ADD_NA, ADD_NE
  equal(now.Sigma1, mix(e, 6, 11, 25));
  equal(now.ch, pack(count(32, (i) => add(mul(e[i], f[i]), mul(sub(ONE, e[i]), g[i])))));
  equal(now.Sigma0, mix(a, 2, 13, 22));
  equal(now.maj, pack(count(32, (i) => add(mul(a[i], b[i]), mul(c[i], xor(a[i], b[i]))))));
  adds(now.sum1, [pack(h), now.Sigma1, now.ch]);
  adds(now.t1, [now.sum1, fixed.k, now.w[0]]);
  adds(pack(now.newA), [now.t1, now.Sigma0, now.maj]);
  adds(pack(now.newE), [pack(d), now.t1]);
  // SHIFT: the next row goes on from there
  const after = [now.newA, a, b, c, now.newE, e, f, g].map(pack);
  allEqual(next.state.map(pack), after, notLast);

  // The message schedule: W0_BRIDGE, W14_BRIDGE, SSIG0, SSIG1, ADD_STMP, ADD_NW, WIN_SHIFT
  equal(now.w[0], pack(now.w0Bits));
  equal(now.w[14], pack(now.w14Bits));
  equal(now.sigma0, mix(next.w0Bits, 7, 18, 3, true));
  equal(now.sigma1, mix(now.w14Bits, 17, 19, 10, true));
  adds(now.sum2, [now.sigma1, now.w[9]]);
  adds(now.w16, [now.sum2, now.sigma0, now.w[0]]);
  allEqual(next.w, [...now.w.slice(1), now.w16], notLast);

  // From the first row of a slot to its last: HIN_FIRST, HIN_COPY, CARRY_R_COPY
  allEqual(now.start, now.state.map(pack), first);
  allEqual(next.start, now.start, notLast);
  allEqual(next.tail, now.tail, notLast);
  // From one slot to the next: DIGEST, XFER, and CARRY_S on every row
  next.result.forEach((word, j) => adds(word, [now.start[j], after[j]], lastRound));
  allEqual(next.tailBefore, now.tail, lastRound);
  allEqual(next.secret, now.secret);

  // Where a slot begins: IV_START for a first block, CHAIN_START for a second
  allEqual(now.state.map(pack), IV, add(slot0, fixed.odd));
  allEqual(now.state.map(pack), now.result, sub(fixed.even, slot0));

  // What the slots hash. Slot 0, the code: MSG_NF, and PUB_T for a member
  allEqual(now.w, claim.codeBlock(now.secret), slot0);
  // Slot 1, "zap/note" d s rho: MSG_CM1, PUB_D. The first half of rho is free. PUB_NF: slot 0 gave the code
  allEqual([now.w[0], now.w[1], ...now.w.slice(4, 12)], [ZAP, NOTE, ...now.secret], slot1);
  allEqual(now.w.slice(2, 4), claim.denomination, slot1);
  allEqual(now.result, claim.code, slot1);
  // Slot 2, the rest of rho, c, and the end of a message of 112 bytes: MSG_CM2, PUB_C
  allEqual(now.w.slice(12), [PAD, 0, 0, 8 * 112], slot2);
  allEqual(now.w.slice(4, 12), claim.condition, slot2);
  // Odd slots from 3, "zap/node" left right: NODE1_TAG, and MUX, by which the node we
  // come from is the left or the right child. The other one is free.
  const level = sub(fixed.odd, slot1), left = now.w.slice(2, 10), right = [...now.w.slice(10), ...now.tail];
  allEqual(now.w.slice(0, 2), [ZAP, NODE], level);
  now.result.forEach((word, j) => {
    for (const half of [0, 1]) rule(mul(sub(ONE, now.isRight), sub(left[j][half], word[half])), level);
    for (const half of [0, 1]) rule(mul(now.isRight, sub(right[j][half], word[half])), level);
  });
  // Even slots from 4, the last 8 bytes and the end of a message of 72 bytes: MSG_NODE2
  allEqual(now.w, [...now.tailBefore, PAD, ...count(12, () => 0), 8 * 72], sub(sub(fixed.even, slot0), slot2));
  // PUB_ROOT: the twentieth level gave the root
  allEqual(now.result, claim.root, fixed.slot43);
  if (out.length !== 745) throw new Error("a rule is missing");
  return out;
}

// ---------------------------------------------------------------- 7. The check at zeta

function check(S, claim, bytes) {
  const E = extension(S.degree, S.w), p = readProof(bytes, S), D = S.degree;
  const publics = claim.said.flatMap((w) => [w & 0xffff, w >>> 16]);

  // The numbers: heights with and without the random half, columns, fixed columns that
  // are in the proof (none) and that are not (nine), pieces of the quotient, and
  // whether the next row is opened, for the columns (yes) and the fixed ones (no).
  const transcript = new Transcript(S.label, D);
  transcript.begin("p3-uni-stark", S.fingerprints.stark, [LOG_COMMITTED, LOG_ROWS, COLUMNS, 0, 9, CHUNKS, 1, 0]);
  transcript.absorb(p.traceRoot);
  transcript.absorbElements(publics);
  const alpha = transcript.challenge();
  transcript.absorb(p.quotientRoot);
  transcript.absorb(p.maskRoot);
  const zeta = transcript.challenge();

  // The rules, each times its own power of alpha, must equal the quotient times a
  // polynomial that is 0 on every row. Then they are 0 on every row themselves.
  const vanishing = E.sub(E.pow(zeta, 2n ** BigInt(LOG_ROWS)), E.lift(1));
  const total = rules(E, claim, p.trace, p.traceNext, fixedColumns(E, zeta)).reduce((sum, r) => E.add(E.mul(sum, alpha), r));
  if (!E.same(total, E.mul(quotientAt(E, zeta, p.quotient), vanishing))) refuse("the rules do not hold");

  // What section 8 has to confirm: these values, at these points, in these trees.
  const zetaNext = E.scale(zeta, rootOfUnity(LOG_ROWS)), { mask, trace, quotient } = p.extras;
  const trees = [
    { root: p.maskRoot, opened: p.opened.mask, matrices: [[{ point: zeta, values: [...p.mask, ...mask[0][0]] }]] },
    { root: p.traceRoot, opened: p.opened.trace, matrices: [[{ point: zeta, values: [...p.trace, ...trace[0][0]] }, { point: zetaNext, values: [...p.traceNext, ...trace[0][1]] }]] },
    { root: p.quotientRoot, opened: p.opened.quotient, matrices: p.quotient.map((v, i) => [{ point: zeta, values: [...v, ...quotient[i][0]] }]) },
  ];
  checkOpenings(E, S, transcript, p, trees);
}

// The quotient has too high a degree for one matrix, so its values on 2^15 points
// come in eight pieces, every eighth point in each. A piece counts fully on its own
// points and not at all on those of the others.
function quotientAt(E, zeta, pieces) {
  const starts = count(CHUNKS, (i) => times(SHIFT, power(rootOfUnity(LOG_ROWS + 3), i)));
  const isZeroOn = (start, x) => E.sub(E.pow(E.scale(x, invert(start)), 2n ** BigInt(LOG_ROWS)), E.lift(1));
  return E.sum(pieces.map((piece, i) => {
    const others = starts.filter((_, j) => j !== i);
    const weight = others.map((s) => E.mul(isZeroOn(s, zeta), E.inverse(isZeroOn(s, E.lift(starts[i]))))).reduce(E.mul);
    // The piece is an extension element that was committed as one column per coefficient.
    const value = E.sum(piece.map((v, k) => E.mul(v, E.powerOfX(k))));
    return E.mul(weight, value);
  }));
}

// ---------------------------------------------------------------- 8. The FRI test

// If a column f is a polynomial and f(z) = v, then (v - f(x)) / (z - x) is one too,
// of lower degree. All these fractions are added up, each times its own power of a
// random number, and the prover has to show that the sum F is a polynomial of low
// degree: if one v is wrong, it is far from every such polynomial.
function checkOpenings(E, S, transcript, p, trees) {
  const openings = trees.flatMap((t) => t.matrices.flat());
  // the numbers of matrices per tree and of points per matrix
  transcript.begin("p3-fri-pcs", S.fingerprints.openings, [trees.length, ...trees.flatMap((t) => [t.matrices.length, ...t.matrices.map((m) => m.length)])]);
  for (const o of openings) transcript.absorbExtensions(o.values);
  transcript.checkWork(p.batchWork, 8);
  const alpha = transcript.challenge();
  let next = E.lift(1);
  for (const o of openings) {
    o.powers = o.values.map(() => { const now = next; next = E.mul(next, alpha); return now; });
    o.claimed = E.sum(o.values.map((v, i) => E.mul(v, o.powers[i])));
  }

  // Folding: from a polynomial and a random beta, one with a sixteenth of the degree.
  // After two rounds 32 coefficients are left, and the prover sends them.
  // The numbers: how much larger the domain is than the degree, the largest fold
  // allowed, and the fold of each round, all as powers of two.
  transcript.begin("p3-fri", S.fingerprints.folding, [LOG_DOMAIN - LOG_COMMITTED, LOG_FOLD, ...count(ROUNDS, () => LOG_FOLD)]);
  const betas = p.foldRoots.map((root) => { transcript.absorb(root); return transcript.challenge(); });
  transcript.absorbExtensions(p.final);
  transcript.checkWork(p.queryWork, 16);
  const queries = count(S.queries, () => transcript.bits(LOG_DOMAIN));

  // The rows that were opened are in the trees we have the roots of.
  for (const { root, opened } of trees) {
    const leaf = (q) => sha256(encode(opened.rows[q].flatMap((row, m) => [...row, ...opened.salts[q][m]])));
    checkLeaves(root, LOG_DOMAIN, queries.map((place, q) => [place, leaf(q)]), opened.path);
  }

  // Every query follows one point through all rounds: F there from the opened rows,
  // then both folds, then the final polynomial.
  const leaves = p.foldRoots.map(() => []);
  queries.forEach((query, q) => {
    const x = E.lift(times(SHIFT, pointAt(LOG_DOMAIN, query)));
    let value = E.sum(trees.flatMap(({ opened, matrices }) => matrices.flatMap((points, m) => points.map((o) => {
      const found = E.sum(opened.rows[q][m].map((v, i) => E.scale(o.powers[i], v)));
      return E.mul(E.sub(o.claimed, found), E.inverse(E.sub(o.point, x)));
    }))));
    let place = query, height = LOG_DOMAIN;
    betas.forEach((beta, round) => {
      const row = [...p.folds[round].siblings[q]];
      row.splice(place % FOLD, 0, value); // our own value takes the place that was left out
      place = Math.floor(place / FOLD);
      leaves[round].push([place, sha256(encode([...row.flat(), ...p.folds[round].salts[q][0]]))]);
      value = fold(E, row, place * FOLD, height, beta);
      height -= LOG_FOLD;
    });
    const end = pointAt(height, place);
    const expected = p.final.reduceRight((sum, coefficient) => E.add(E.scale(sum, end), coefficient));
    if (!E.same(value, expected)) refuse("the folds do not lead to the final polynomial");
  });
  p.foldRoots.forEach((root, round) => checkLeaves(root, LOG_DOMAIN - LOG_FOLD * (round + 1), leaves[round], p.folds[round].path));
}

// The points are stored in bit-reversed order, which puts x and -x side by side and
// all points of one fold in one row.
const pointAt = (height, place) => power(rootOfUnity(height), reverseBits(place, height));

// Sixteen neighbours become one value, by halving four times. Any polynomial is
// even(x^2) + x odd(x^2); from its values at x and -x we get even and odd at x^2, and
// even + beta odd is a random mixture of the two with half the degree.
function fold(E, row, place, height, beta) {
  while (row.length > 1) {
    row = count(row.length / 2, (i) => {
      const [atX, atMinusX] = [row[2 * i], row[2 * i + 1]], half = invert(2), x = pointAt(height, place + 2 * i);
      const even = E.scale(E.add(atX, atMinusX), half), odd = E.scale(E.sub(atX, atMinusX), times(half, invert(x)));
      return E.add(even, E.mul(beta, odd));
    });
    beta = E.mul(beta, beta); place /= 2; height -= 1;
  }
  return row[0];
}

// ---------------------------------------------------------------- 9. The two statements

const SPEND = {
  version: 1, label: "zapping/spend-proof/v1/plonky3-0.8.0/babybear4/sha256",
  degree: 4, w: 11, queries: 30,
  fingerprints: {
    stark: "daf4fdccde7fe487b47a8955d880d80d65c1df6d3266889959be6a8404b8ac14",
    openings: "c011330c80451c9d3753f43d2f71fd5ddfe11e938c4209e29f82241eeeeaa6c2",
    folding: "93262976c1a2af9ae010fe9e722b840a5b1c84cac9adb6ec33c3da0fc55fc438",
  },
};
const MEMBER = {
  version: 130, label: "zapping/member-proof/v2/plonky3-0.8.0/babybear5/sha256",
  degree: 5, w: 2, queries: 64,
  fingerprints: {
    stark: "f9fe9cc8ee87d28ca3580d6f8432e9751c4eb3596cc5289af0005f114124baf3",
    openings: "60742f355d92ce66b0fded57b9ff3600d615288589fdfd4ac18f8dc17bf80871",
    folding: "85090bdac97150e67b6689643b99e094f739e106e0e09dfcaccb5e51cf2f1988",
  },
};

// Lowercase hex of exactly this many bytes. A second spelling of a code would look
// like a second code to whoever keeps a list of those already used.
function hexBytes(hex, length) {
  if (typeof hex !== "string" || hex.length !== 2 * length || /[^0-9a-f]/.test(hex)) refuse("not lowercase hex of the right length");
  return Uint8Array.from(count(length, (i) => parseInt(hex.slice(2 * i, 2 * i + 2), 16)));
}
const hashWords = (hex) => wordsOf(hexBytes(hex, 32));
function proofBytes(proof) {
  if (Object.prototype.toString.call(proof) !== "[object Uint8Array]") refuse("the proof is not a Uint8Array");
  return new Uint8Array(proof); // a copy, which nobody can change while we read it
}
function answer(run) { try { run(); return true; } catch { return false; } }

// A note of `d` sats with the condition hash `c` is in the tree under `root`, its
// one-time code is `nf`, and its owner signed the digest `m`. A vote in a poll is the
// same with d = 1, and for c and m the hashes of its poll and of the sealed answer.
export function verifySpend(input) {
  return answer(() => {
    const { root, nf, d, c, m, proof } = input;
    if (typeof d !== "bigint" && !Number.isSafeInteger(d)) refuse("d is not a whole number");
    if (d < 0 || d >= 2 ** 64) refuse("d does not fit in 64 bits");
    const denomination = [Number(BigInt(d) >> 32n), Number(BigInt(d) & 0xffffffffn)];
    const claim = {
      root: hashWords(root), code: hashWords(nf), condition: hashWords(c), denomination,
      codeBlock: (s) => [ZAP, NULL, ...s, PAD, 0, 0, 0, 0, 8 * 40], // "zap/null" s, 40 bytes
    };
    claim.said = [...claim.root, ...claim.code, ...denomination, ...claim.condition, ...hashWords(m)];
    check(SPEND, claim, proofBytes(proof));
  });
}

// Somebody on the list signed `message` in `scope`, and `code` is theirs there. As in
// lib/index.js, `root` may stand in for `list`. docs/MEMBERSHIP.md has the hashes.
export function verifyMember(input) {
  return answer(() => {
    const { list, root, scope, message, code, proof } = input;
    const expected = list === undefined ? hexBytes(root, 32) : listRoot(list);
    if (root !== undefined && !sameBytes(hexBytes(root, 32), expected)) refuse("the root is not that of the list");
    const scopeHash = sha256(text("zap/scop"), framed(scope)), tag = wordsOf(scopeHash).slice(0, 5);
    const digest = sha256(text("zap/sign"), scopeHash, framed(message));
    const claim = {
      root: wordsOf(expected), code: hashWords(code),
      denomination: [0, 0], condition: wordsOf(sha256(text("zap/memb"))),
      codeBlock: (s) => [...s, ...tag, PAD, 0, 8 * 52], // s and the scope tag, 52 bytes
    };
    claim.said = [...claim.root, ...claim.code, ...tag, ...wordsOf(digest)];
    check(MEMBER, claim, proofBytes(proof));
  });
}

// Text goes in as its length and its UTF-8 bytes. Half of a surrogate pair has no
// UTF-8 form, and an encoder would turn every such half into the same character.
function framed(string) {
  if (typeof string !== "string" || /\p{Surrogate}/u.test(string)) refuse("not well-formed text");
  const bytes = text(string);
  return concat(u64(bytes.length), bytes);
}

// The root of a list: a tree of depth 20 with 32 zero bytes in every empty place.
function listRoot(list) {
  if (!Array.isArray(list) || list.length > 2 ** 20) refuse("not a list of at most 2^20 entries");
  const join = (left, right) => sha256(text("zap/node"), left, right);
  let empty = new Uint8Array(32), level = Array.from(list, (entry) => hexBytes(entry, 32));
  if (level.some((entry) => sameBytes(entry, empty))) refuse("an entry that stands for an empty place");
  for (let i = 0; i < 20; i++) {
    level = count(Math.ceil(level.length / 2), (k) => join(level[2 * k], level[2 * k + 1] ?? empty));
    empty = join(empty, empty);
  }
  return level[0] ?? empty;
}
