// Prove that you are on a list without saying which entry is yours.
//
// The list is public. Each entry is a commitment: a SHA-256 hash over secrets
// that never leave the device that made it. A proof says "one of these
// entries is mine, and I sign this message with it", and comes with a
// one-time code (a nullifier). The same entry always gives the same code, so
// nobody can use an entry twice, and nothing connects the code to the entry.
//
//   import { entry, prove, verify } from "./member.js";
//   const mine = entry("lunch-friday");                         // keep secret
//   list.push(mine.commitment);                                 // publish
//   const p = prove(zk, { list, entry: mine, scope: "lunch-friday", message: "pizza" });
//   verify(zk, { list, scope: "lunch-friday", message: "pizza", code: p.code, proof: p.proof });  // true
//
// `scope` names what the list is for: an entry made for one scope proves
// nothing in another. The secrets of an entry are derived from a seed and the
// scope, so one seed may serve many scopes: neither the entries nor the codes
// of two scopes can be connected without it.
//
// Whoever verifies must know the list is the right one. Everybody has to
// prove against the same list: someone who is shown a list of their own can
// be told apart by it. If you pass `root` instead of `list`, compute it
// yourself, from a list you have checked.
//
// `zk` is the prover module (site/zk/zk.js), already initialised. The proof is
// the same hash-only STARK that spends Zapping's notes, unchanged: an entry is
// a note of denomination 1 whose condition field holds the scope. It uses
// SHA-256 and nothing else. See prover/SOUNDNESS.md for what it guarantees
// and what has not been reviewed.
import { commitment, nullifier, merklePath, Tree, sha256, hex, utf8, unhex, concat, u64be } from "./core.js";

const TAG_SCOPE = utf8("zap/scop"), TAG_SAID = utf8("zap/said"), TAG_SEED = utf8("zap/seed");
const bytes = (x) => (typeof x === "string" ? utf8(x) : x);
const framed = (tag, x) => hex(sha256(concat(tag, u64be(bytes(x).length), bytes(x))));

export const scopeHash = (scope) => framed(TAG_SCOPE, scope);
export const messageHash = (message) => framed(TAG_SAID, message);
export const random32 = () => hex(crypto.getRandomValues(new Uint8Array(32)));

// The two secrets the proof is about, for one seed in one scope.
function secrets(scope, seed) {
  const c = unhex(scopeHash(scope)), part = (n) => hex(sha256(concat(TAG_SEED, u64be(n), c, unhex(seed))));
  return { s: part(0), rho: part(1) };
}
export function entry(scope, seed = random32()) {
  const { s, rho } = secrets(scope, seed);
  return { seed, commitment: commitment(1, s, rho, scopeHash(scope)), code: nullifier(s) };
}

export function rootOf(list) {
  const tree = new Tree();
  for (const cm of list) tree.append(cm);
  return tree.root();
}

const statement = (root, code, scope, message) => ({ root, nf: code, d: 1, c: scopeHash(scope), m: messageHash(message) });

// What the prover needs, as JSON: for provers that run in a worker.
export function witness({ list, entry: mine, scope, message }) {
  const index = list.indexOf(mine.commitment);
  if (index < 0) throw new Error("This entry is not on the list.");
  const { root, siblings } = merklePath(list, index), { s, rho } = secrets(scope, mine.seed);
  const st = statement(root, nullifier(s), scope, message);
  return JSON.stringify({ s, rho, siblings, index, root, d: st.d, c: st.c, m: st.m });
}

export function prove(zk, args) {
  return { code: args.entry.code, proof: zk.prove(witness(args)) };
}

// `root` may stand in for `list` when many proofs share one list (see above).
export function verify(zk, { list, root, scope, message, code, proof }) {
  try { return zk.verify(JSON.stringify(statement(root || rootOf(list), code, scope, message)), proof) === true; }
  catch { return false; }
}
