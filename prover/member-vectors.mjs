// The hashing rules of docs/MEMBERSHIP.md written a third time, from the text
// and with Node's own SHA-256: nothing here is shared with lib/, site/js/ or
// the Rust crate. tests/lib.test.js and prover/zap-spend/tests/vectors.rs check
// that all of them agree on the values in lib/vectors.json.
//
//   node prover/member-vectors.mjs      writes lib/vectors.json, with a new proof
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const H = (...parts) => parts.reduce((h, p) => h.update(p), createHash("sha256")).digest();
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };
const node = (l, r) => H("zap/node", l, r);

export function identityOf(secret) {
  const [s, rho] = [0, 1].map((n) => H("zap/iden", u64(n), Buffer.from(secret, "hex")));
  return { s, rho, commitment: H("zap/note", u64(0), s, rho, H("zap/memb")) };
}
// The whole tree, level by level; an empty place is 32 zero bytes.
export function rootOf(list) {
  let level = list.map((x) => Buffer.from(x, "hex")), empty = Buffer.alloc(32);
  for (let i = 0; i < 20; i++) {
    const next = [];
    for (let k = 0; k < Math.max(level.length, 1); k += 2) next.push(node(level[k] ?? empty, level[k + 1] ?? empty));
    level = next; empty = node(empty, empty);
  }
  return level[0].toString("hex");
}
// The root above a leaf, given its twenty siblings.
export function climb(leaf, index, siblings) {
  let at = Buffer.from(leaf, "hex");
  siblings.forEach((x, i) => { const sib = Buffer.from(x, "hex"); at = (index >> i) & 1 ? node(sib, at) : node(at, sib); });
  return at.toString("hex");
}
// Every value of one case, from its inputs.
export function derive({ secret, scope, message, list }) {
  const { s, rho, commitment } = identityOf(secret);
  const sc = Buffer.from(scope, "utf8"), msg = Buffer.from(message, "utf8");
  const scopeHash = H("zap/scop", u64(sc.length), sc), t = scopeHash.subarray(0, 20);
  const out = { s, rho, commitment, scopeHash, t, m: H("zap/sign", scopeHash, u64(msg.length), msg), code: H(s, t) };
  for (const k in out) out[k] = out[k].toString("hex");
  return { ...out, index: list.indexOf(out.commitment), root: rootOf(list) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { prove } = await import("../lib/index.js");
  const secret = (n) => H("example secret", u64(n)).toString("hex"), A = secret(0), B = secret(1);
  const others = (n) => Array.from({ length: n }, (_, i) => identityOf(secret(100 + i)).commitment.toString("hex"));
  const at = (who, index, size) => { const l = others(size - 1); l.splice(index, 0, identityOf(who).commitment.toString("hex")); return l; };
  const cases = [
    { name: "a list of one", secret: A, scope: "lunch", message: "pizza", list: at(A, 0, 1) },
    { name: "the same identity in another scope", secret: A, scope: "dinner", message: "pizza", list: at(A, 0, 1) },
    { name: "text beyond ASCII", secret: A, scope: "Öğle yemeği, cuma", message: "köfte 🥙, şimdi", list: at(A, 1, 3) },
    { name: "one precomposed letter in the scope", secret: A, scope: "caf\u00e9", message: "\u00e9", list: at(A, 1, 3) },
    { name: "the same letters, decomposed: another scope", secret: A, scope: "cafe\u0301", message: "e\u0301", list: at(A, 1, 3) },
    { name: "empty scope and message", secret: B, scope: "", message: "", list: at(B, 4, 5) },
    { name: "zero bytes, a byte order mark, spaces and line ends are kept", secret: B, scope: "\ufeffa\u0000b", message: " yes\r\n", list: at(B, 0, 2) },
    { name: "the boundary between scope and message, 1", secret: B, scope: "ab", message: "c", list: at(B, 6, 8) },
    { name: "the boundary between scope and message, 2", secret: B, scope: "a", message: "bc", list: at(B, 6, 8) },
    { name: "52 bytes under the scope's hash", secret: "00".repeat(32), scope: "s".repeat(36), message: "m".repeat(4), list: at("00".repeat(32), 2, 4) },
    { name: "several blocks of message, a longer list", secret: "ff".repeat(32), scope: "s".repeat(200), message: "0123456789".repeat(100), list: at("ff".repeat(32), 32, 37) },
  ].map((c) => ({ ...c, ...derive(c) }));
  const sibling = (i) => H("example sibling", u64(i)).toString("hex");
  const paths = [["the first place", 0], ["the last place", 2 ** 20 - 1], ["one in between", 0x5a5a5]].map(([name, index]) => {
    const commitment = cases[0].commitment, siblings = Array.from({ length: 20 }, (_, i) => sibling(i));
    return { name, commitment, index, siblings, root: climb(commitment, index, siblings) };
  });
  const proven = 2, c = cases[proven];
  const { proof } = prove({ list: c.list, identity: { secret: c.secret }, scope: c.scope, message: c.message });
  writeFileSync(new URL("../lib/vectors.json", import.meta.url), JSON.stringify({
    about: "Test vectors for docs/MEMBERSHIP.md. All hashes are lowercase hex. Scopes and messages are hashed as UTF-8. These secrets are public: never use them.",
    statement: "zapping/member-proof/v2/plonky3-0.8.0/babybear5/sha256",
    condition: H("zap/memb").toString("hex"), emptyRoot: rootOf([]),
    cases, paths,
    proof: { case: proven, base64: Buffer.from(proof).toString("base64") },
  }, null, 1) + "\n");
}
