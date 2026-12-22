// Prove that you are on a list without saying which entry is yours, from
// SHA-256 alone. One identity works in any number of scopes.
//
//   import { identity, prove, verify } from "zapping";
//   const me = identity();                                        // me.secret stays on the device
//   list.push(me.commitment);                                     // public
//   const { code, proof } = prove({ list, identity: me, scope: "lunch-friday", message: "pizza" });
//   verify({ list, scope: "lunch-friday", message: "pizza", code, proof });   // true
//
// The same identity always gives the same code in the same scope, so a scope
// can refuse a second proof. Its codes in different scopes have no visible
// connection to each other or to its place on the list.
//
// lib/README.md says what a verifier has to do besides calling verify();
// docs/MEMBERSHIP.md specifies every byte.
import {
  sha256, concat, utf8, u64be, hex, unhex, is32, commitment, merklePath, DEPTH, EMPTY_ROOT, ZERO32,
} from "../site/js/core.js";
import * as zk from "./zk/zk.js";

const wasm = new URL("./zk/zk_bg.wasm", import.meta.url);
if (wasm.protocol === "file:") {
  const { readFileSync } = await import(/* webpackIgnore: true */ /* @vite-ignore */ "node:fs");
  zk.initSync({ module: readFileSync(wasm) });
} else await zk.default({ module_or_path: wasm });

// A crash inside WebAssembly leaves its memory in an unknown state, so the
// next call gets a fresh instance.
function run(call) {
  try { return call(); }
  catch (e) { zk.__wbg_reset_state(); throw e; }
}

// ---------------------------------------------------------------- hashing rules
const TAG_SCOPE = utf8("zap/scop"), TAG_SIGN = utf8("zap/sign"), TAG_IDENTITY = utf8("zap/iden");
const CONDITION = hex(sha256(utf8("zap/memb"))); // the same in every entry, as is the denomination 0
const LIST_MAX = 2 ** DEPTH, PROOF_MAX = 2 ** 20; // entries; bytes (a real proof is about 295 KB)

const isBytes = (x) => ArrayBuffer.isView(x) && Object.prototype.toString.call(x) === "[object Uint8Array]";

// Every value has one accepted form, so that nothing can pass twice by being
// written differently: hashes are lowercase hex, scopes and messages are
// strings and nothing else, and the prover module refuses a proof that is not
// encoded the one right way.
//
// Text counts as its UTF-8 bytes, exactly as given. Half of a surrogate pair
// has no UTF-8 form: an encoder would quietly turn different texts into one.
function bytesOf(x, what) {
  if (typeof x !== "string") throw new TypeError(`The ${what} must be a string.`);
  if (/\p{Surrogate}/u.test(x)) throw new TypeError(`The ${what} is not well-formed text.`);
  return utf8(x);
}

function readScope(scope) {
  const b = bytesOf(scope, "scope"), hash = sha256(concat(TAG_SCOPE, u64be(b.length), b));
  return { hash, tag: hash.slice(0, 20) };
}
// What the proof signs. All 32 bytes of the scope's hash go in, not only the tag.
function digest(scopeHash, message) {
  const b = bytesOf(message, "message");
  return sha256(concat(TAG_SIGN, scopeHash, u64be(b.length), b));
}

// The two values behind an entry, and the entry.
function open(who) {
  const secret = who?.secret;
  if (!is32(secret)) throw new TypeError("This is not an identity: its secret must be 64 lowercase hex characters.");
  const [s, rho] = [0, 1].map((n) => sha256(concat(TAG_IDENTITY, u64be(n), unhex(secret))));
  return { s, rho, entry: commitment(0, hex(s), hex(rho), CONDITION) };
}
const codeOf = (s, scopeTag) => sha256(concat(s, scopeTag));

// A checked copy of the list. Everything after this works on the copy, so an
// array that answers differently the second time changes nothing.
function readList(list) {
  if (!Array.isArray(list)) throw new TypeError("The list must be an array of commitments.");
  if (list.length > LIST_MAX) throw new RangeError(`A list holds at most ${LIST_MAX} entries.`);
  const copy = Array.from(list);
  if (copy.length > LIST_MAX) throw new RangeError(`A list holds at most ${LIST_MAX} entries.`);
  // Sixty-four zeros stand for an empty place in the tree.
  for (const cm of copy) if (!is32(cm) || cm === ZERO32) throw new TypeError("An entry of the list is not a commitment.");
  return copy;
}
const rootOfCopy = (copy) => (copy.length ? merklePath(copy, 0).root : EMPTY_ROOT);

// ---------------------------------------------------------------- the library

// Called with nothing at all, makes a new random secret. Called with one,
// gives the same identity again. A secret is 32 random bytes, as such or as
// hex; never a password. undefined and null are errors, not requests for a new
// identity: they are what a secret that was never stored reads as.
export function identity(secret) {
  if (arguments.length === 0) secret = crypto.getRandomValues(new Uint8Array(32));
  const text = isBytes(secret) && secret.length === 32 ? hex(new Uint8Array(secret)) : secret;
  return { secret: text, commitment: open({ secret: text }).entry };
}

// The one value that stands for a whole list, order included.
export function rootOf(list) {
  return rootOfCopy(readList(list));
}

export function codeFor(who, scope) {
  return hex(codeOf(open(who).s, readScope(scope).tag));
}

// Takes about a second and blocks: in a page, use proveInWorker from
// "zapping/browser".
export function prove({ list, identity: who, scope, message }) {
  const { s, rho, entry } = open(who), at = readScope(scope), m = digest(at.hash, message);
  const copy = readList(list), index = copy.indexOf(entry);
  if (index < 0) throw new Error("This identity is not on the list.");
  const { root, siblings } = merklePath(copy, index), code = codeOf(s, at.tag);
  const proof = run(() => zk.prove(s, rho, concat(...siblings.map(unhex)), index, unhex(root), code, at.tag, m));
  return { code: hex(code), proof };
}

// True only if somebody on the list proved this message, in this scope, with
// this code. Anything else, malformed input included, is false. Whether the
// code was used before is for the caller to remember. `root` may stand in for
// `list`; compute it yourself, with rootOf, from a list you have checked.
export function verify(claim) {
  try {
    const { list, root, scope, message, code, proof } = claim;
    if (!is32(code) || !isBytes(proof) || proof.length > PROOF_MAX) return false;
    const expected = list === undefined ? root : rootOf(list);
    if (!is32(expected) || (root !== undefined && root !== expected)) return false;
    const at = readScope(scope), m = digest(at.hash, message);
    return run(() => zk.verify(unhex(expected), unhex(code), at.tag, m, new Uint8Array(proof))) === true;
  } catch { return false; }
}
