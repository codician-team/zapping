// The rules of an anonymous poll. No page code and no network: the browser,
// the terminal recount and the tests all use this one file, so they cannot
// disagree. The protocol, and what it does not protect against, is written
// up in docs/POLLS.md.
//
// A room is a group of people and up to SLOTS polls. Its link carries one
// 16-byte secret after the "#", which browsers never send. Everything a
// person could read (names, questions, answers) is encrypted under a key made
// from that secret; the server stores it without being able to open it.
import { entry, scopeHash, rootOf, witness, verify } from "../member.js";
import { sha256, hex, unhex, utf8, concat, u64be, is32, toB64, fromB64 } from "../core.js";

export const SLOTS = 12; // polls one group can hold: a ballot for each is sealed on joining
export const MIN_PEOPLE = 3; // fewer than this and there is no crowd to hide in
export const MAX_PEOPLE = 100;
export const LIMITS = { name: 24, question: 140, option: 48, options: 6 };
// The fewest votes a result may be made of. Without it, whoever asked could
// end a poll right after one person voted and read that person's answer.
export const quorum = (people) => Math.max(MIN_PEOPLE, Math.ceil(people / 2));

const TAG_ROOM = utf8("zap/room"), TAG_RKEY = utf8("zap/rkey"), TAG_HOST = utf8("zap/host"), TAG_JOIN = utf8("zap/join"), TAG_POLL = utf8("zap/poll");
const TAG_INVITE = utf8("zap/invt"), TAG_TOKEN = utf8("zap/tokn"), TAG_PASS = utf8("zap/pass"), TAG_NONCE = utf8("zap/once"), TAG_RESULT = utf8("zap/rslt");
// Base64 has several spellings of the same bytes; only the standard one counts.
function from64(text) {
  const b = fromB64(text);
  if (toB64(b) !== text) throw new Error("not canonical");
  return b;
}

// ---------------------------------------------------------------- the link
export const newSecret = () => hex(crypto.getRandomValues(new Uint8Array(16)));
const url64 = (bytes) => toB64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unurl64 = (text) => fromB64(text.replace(/-/g, "+").replace(/_/g, "/"));
const is16 = (h) => typeof h === "string" && /^[0-9a-f]{32}$/.test(h);
export const secretToText = (secret) => url64(unhex(secret));
// A personal link carries two more parts after the secret: an invitation that
// works once, and the name it was made for.
export const inviteText = (secret, invitation, name) => [secretToText(secret), url64(unhex(invitation)), url64(utf8(clean(name, LIMITS.name)))].join(".");
export function readLink(link) {
  const [text, invitation, name] = String(link).trim().split("#").pop().split(".");
  if (!/^[A-Za-z0-9_-]{22}$/.test(text) || (invitation !== undefined && !/^[A-Za-z0-9_-]{22}$/.test(invitation))) throw new Error("That is not a poll link.");
  const out = { secret: hex(unurl64(text)), invitation: invitation ? hex(unurl64(invitation)) : null, name: "" };
  try { if (name) out.name = clean(read(unurl64(name)), LIMITS.name); } catch { /* a damaged name can be typed */ }
  return out;
}
export const secretFromLink = (link) => readLink(link).secret;
// what the server knows the room by: a hash of the secret, so the name of a
// room does not open it
export const roomId = (secret) => hex(sha256(concat(TAG_ROOM, unhex(secret)))).slice(0, 32);
// What someone with the link shows the server to join, and what the server
// keeps to check it: knowing a room's id is not enough to add an entry.
export const joinToken = (secret) => hex(sha256(concat(TAG_TOKEN, unhex(secret))));
// The token of one personal invitation. It is shown once, to join. A vote is
// sent with the token everyone shares, or it would carry a name.
export const inviteToken = (secret, invitation) => hex(sha256(concat(TAG_INVITE, unhex(secret), unhex(invitation))));
export const passOf = (token) => hex(sha256(concat(TAG_PASS, unhex(token))));
export const passHash = (secret) => passOf(joinToken(secret));
export const hostHash = (key) => hex(sha256(concat(TAG_HOST, unhex(key))));

// ---------------------------------------------------------------- sealing text
// AES-256-GCM, and every text is locked to its place: a name to the ballots
// that came with it, a question to its slot, an answer to its one-time code.
async function roomKey(secret) {
  if (!is16(secret)) throw new Error("bad room secret");
  return crypto.subtle.importKey("raw", sha256(concat(TAG_RKEY, unhex(secret))), "AES-GCM", false, ["encrypt", "decrypt"]);
}
async function lock(secret, place, data, iv = crypto.getRandomValues(new Uint8Array(12))) {
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf8(place) }, await roomKey(secret), data);
  return toB64(concat(iv, new Uint8Array(ct)));
}
async function unlock(secret, place, text) {
  const b = from64(text);
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b.slice(0, 12), additionalData: utf8(place) }, await roomKey(secret), b.slice(12)));
}
// Names and questions have exactly one sealed form each: the nonce comes from
// the text itself. Otherwise a second sealing of the same question could be
// shown to one person, and would mark that person's vote.
const nonceFor = (secret, place, data) => sha256(concat(TAG_NONCE, unhex(secret), u64be(utf8(place).length), utf8(place), data)).slice(0, 12);
const lockText = (secret, place, data) => lock(secret, place, data, nonceFor(secret, place, data));
async function unlockText(secret, place, text) {
  const data = await unlock(secret, place, text);
  if (await lockText(secret, place, data) !== text) throw new Error("another sealing");
  return read(data);
}
const read = (bytes) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);

// Control characters become spaces and characters that show nothing go, so
// that two texts that differ can be seen to differ.
const cleanOnce = (s, max) => [...String(s).normalize("NFC").replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/gu, " ").replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}\u2800]/gu, "").replace(/\s+/g, " ").trim()].slice(0, max).join("").trim();
// Taking a character out can let its neighbours join, so clean until nothing
// changes: what one device writes, every other must find clean.
function clean(text, max) {
  let s = String(text), was;
  do { was = s; s = cleanOnce(s, max); } while (s !== was);
  return s;
}
const visible = (s) => /[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(s);
// A rough form in which look-alikes meet: accents, case and the letters that
// Latin, Cyrillic and Greek share by shape. It is for warnings only.
const TWIN = { а: "a", в: "b", е: "e", к: "k", м: "m", н: "h", о: "o", р: "p", с: "c", т: "t", у: "y", х: "x", і: "i", ј: "j", ѕ: "s", ԁ: "d", ո: "n", α: "a", β: "b", ε: "e", η: "n", ι: "i", κ: "k", μ: "m", ν: "v", ο: "o", ρ: "p", τ: "t", υ: "u", χ: "x", ı: "i", l: "i", 1: "i", "|": "i", 0: "o" };
export const looks = (s) => [...s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()].map((c) => TWIN[c] || c).join("").replace(/[^\p{L}\p{N}\p{Extended_Pictographic}]/gu, "");
// Text is padded with spaces to a fixed size, so its length says nothing.
const padded = (text, size) => { const b = utf8(text), out = new Uint8Array(size).fill(32); if (b.length > size) throw new Error("That text is too long."); out.set(b); return out; };

// ---------------------------------------------------------------- joining
export const ballotScope = (id, slot) => "zapping-poll:" + id + ":" + slot;

// Everything a person needs for every poll this room will hold.
// With `ballots`, the same ballots again under this name (after a lost answer).
export async function join(secret, name, ballots = null, invitation = null) {
  const id = roomId(secret), who = clean(name, LIMITS.name);
  if (!visible(who)) throw new Error("Write a name, so the others know who is on the list.");
  ballots = ballots || Array.from({ length: SLOTS }, (_, i) => { const e = entry(ballotScope(id, i)); return { seed: e.seed, commitment: e.commitment }; });
  const cms = ballots.map((b) => b.commitment);
  return { ballots, request: { name: await sealName(secret, id, cms, who), cms, token: invitation ? inviteToken(secret, invitation) : joinToken(secret) } };
}
const sealName = (secret, id, cms, name) => lockText(secret, joinPlace(id, cms), padded(JSON.stringify(name), 128));
const joinPlace = (id, cms) => "join:" + id + ":" + hex(sha256(concat(TAG_JOIN, ...cms.map(unhex))));

// The names on the list. A line the link did not make cannot be opened and
// comes back with `name: null`: nobody should vote on a list that has one.
export async function readMembers(secret, members) {
  const id = roomId(secret);
  return Promise.all(members.map(async (m) => {
    const cms = Array.isArray(m && m.cms) ? m.cms : [];
    try {
      if (cms.length !== SLOTS || !cms.every(is32)) throw new Error("shape");
      const name = JSON.parse((await unlockText(secret, joinPlace(id, cms), m.name)).trimEnd());
      if (typeof name !== "string" || clean(name, LIMITS.name) !== name || !visible(name)) throw new Error("name");
      if (await sealName(secret, id, cms, name) !== m.name) throw new Error("another spelling");
      return { name, cms };
    } catch { return { name: null, cms }; }
  }));
}
// Faults in a list that make a vote on it meaningless, in words.
export function listFaults(people) {
  const faults = [], all = people.flatMap((p) => p.cms);
  if (people.some((p) => p.name === null)) faults.push("The list has an entry that nobody with the link made.");
  if (new Set(all).size !== all.length) faults.push("The same ballot is on the list twice.");
  if (people.length < MIN_PEOPLE) faults.push("There are fewer than " + MIN_PEOPLE + " people on the list.");
  return faults;
}
// Names that look the same: perhaps two Bens, perhaps one Ben with two ballots.
export function twins(people) {
  const seen = new Map();
  for (const p of people) if (p.name) { const k = looks(p.name); seen.set(k, [...(seen.get(k) || []), p.name]); }
  return [...seen.values()].filter((names) => names.length > 1);
}
// One slot's ballots, in the order of their hashes: a list has one root,
// however the server orders the names.
export const ballotList = (people, slot) => people.map((p) => p.cms[slot]).sort();
// One picture for the whole list: everyone in the room must see the same one.
export const listSeal = (people, slot) => rootOf(ballotList(people, slot));

// ---------------------------------------------------------------- questions
// Answers must differ to the eye, but there a sign or a dot is a difference.
const sameAnswer = (x) => [...x.normalize("NFKC").toLowerCase().replace(/\s+/g, "")].map((c) => TWIN[c] || c).join("");
function checkPoll(question, options) {
  const q = clean(question, LIMITS.question), o = options.map((x) => clean(x, LIMITS.option)).filter(Boolean);
  if (!visible(q)) throw new Error("Write a question.");
  if (o.length < 2 || o.length > LIMITS.options) throw new Error("Give between 2 and " + LIMITS.options + " answers.");
  if (!o.every((x) => /\S/.test(x))) throw new Error("An answer is empty.");
  if (new Set(o.map(sameAnswer)).size !== o.length) throw new Error("Two answers look the same.");
  return { q, o };
}
const pollPlace = (secret, slot) => "poll:" + roomId(secret) + ":" + slot;
export async function writePoll(secret, slot, question, options) {
  return lockText(secret, pollPlace(secret, slot), padded(JSON.stringify(checkPoll(question, options)), 2048));
}
// Holds what it reads to the rules it would write by, so whoever asked cannot
// hide a second "Yes" in the answers either.
export async function readPoll(secret, slot, sealed) {
  const { q, o } = JSON.parse((await unlockText(secret, pollPlace(secret, slot), sealed)).trimEnd());
  if (typeof q !== "string" || !Array.isArray(o) || !o.every((x) => typeof x === "string")) throw new Error("The question is damaged.");
  // The same question can be spelled in JSON in many ways. Only the one this
  // file writes is taken, or a second spelling could mark one person's vote.
  if (await writePoll(secret, slot, q, o) !== sealed) throw new Error("The question is damaged.");
  return { question: q, options: o };
}

// ---------------------------------------------------------------- voting
// What a vote signs: this room, this slot, this exact question and this exact
// sealed answer. A proof made for one of them fits no other.
export const voteMessage = (id, slot, pollSealed, box) =>
  concat(TAG_POLL, unhex(id), u64be(slot), sha256(from64(pollSealed)), sha256(from64(box)));
const votePlace = (id, slot, code) => "vote:" + id + ":" + slot + ":" + code;

// Everything but the proof. `json` goes to the prover (zk.prove).
// With `box`, a proof for an answer that was sealed before.
export async function prepareVote(secret, slot, { people, ballot, pollSealed, choice, box = null }) {
  const id = roomId(secret), mine = entry(ballotScope(id, slot), ballot.seed);
  if (!box) box = await lock(secret, votePlace(id, slot, mine.code), Uint8Array.of(choice));
  const json = witness({ list: ballotList(people, slot), entry: mine, scope: ballotScope(id, slot), message: voteMessage(id, slot, pollSealed, box) });
  return { code: mine.code, box, json };
}
// The statement a vote's proof is checked against. The server runs this too:
// it needs the public list, never the link.
export function checkVote(zk, id, slot, root, pollSealed, vote, proof) {
  try { return is32(vote.code) && verify(zk, { root, scope: ballotScope(id, slot), message: voteMessage(id, slot, pollSealed, vote.box), code: vote.code, proof }); }
  catch { return false; }
}

// ---------------------------------------------------------------- the recount
// Twenty-four letters and digits for a whole result: the names and their
// ballots, the question and every vote. A server could show two people different results that are each
// correct in themselves; then these differ. It is on the picture people post.
const LETTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export function resultMark(id, slot, members, pollSealed, votes) {
  const list = members.map((m) => hex(sha256(concat(sha256(from64(m.name)), ...m.cms.map(unhex))))).sort();
  const h = sha256(concat(TAG_RESULT, unhex(id), u64be(slot), u64be(list.length), ...list.map(unhex), sha256(from64(pollSealed)), ...votes.map((v) => concat(unhex(v.code), sha256(from64(v.box))))));
  return Array.from({ length: 24 }, (_, i) => LETTERS[h[i] & 31]).join("").replace(/(.{4})(?=.)/g, "$1 ");
}

// How much a result hides. "all": everyone said the same, so everyone knows.
// "one": a single answer differs, and whoever gave it knows all the others.
export function hides(tally, votes) {
  const most = Math.max(...tally);
  return most >= votes ? "all" : most === votes - 1 ? "one" : "well";
}
export const hidesWords = (tally, votes) => ({ all: "Everyone said the same.", one: "Only one answer differs, so whoever gave it knows what the others said.", well: "Nobody can tell who said what." })[hides(tally, votes)];

// Checks a finished poll from nothing but the link and what the server
// published. `proofOf(code)` returns the bytes of one proof. `mine` is this
// device's own vote, if it cast one. With too few votes there is no tally:
// it would show what single people said.
export async function recount(zk, secret, { members, slot, pollSealed, votes, proofOf, mine, onStep = () => {} }) {
  const id = roomId(secret), problems = [];
  const people = await readMembers(secret, members);
  problems.push(...listFaults(people));
  onStep("list", { people });
  let poll = null;
  try { poll = await readPoll(secret, slot, pollSealed); } catch { problems.push("The question cannot be read."); }
  if (!poll || people.some((p) => p.cms.length !== SLOTS || !p.cms.every(is32))) return { ok: false, problems, poll, people, root: null, tally: null, votes: 0, spoiled: 0, counted: null, mark: null };
  onStep("question", poll);
  const root = listSeal(people, slot), seen = new Set(), tally = poll.options.map(() => 0);
  let good = 0, spoiled = 0, before = "";
  for (const v of votes) {
    const code = v && is32(v.code) ? v.code : "", proof = code ? await proofOf(code) : null;
    const proved = !!proof && checkVote(zk, id, slot, root, pollSealed, v, proof), fresh = !seen.has(code);
    seen.add(code);
    if (!proved) problems.push("A vote has no valid proof.");
    if (!fresh) problems.push("A ballot was used twice.");
    else if (code <= before) problems.push("The votes are not in the order of their codes, which could show when each one came.");
    before = code;
    if (proved && fresh) {
      good++;
      let choice = -1;
      try { const b = await unlock(secret, votePlace(id, slot, code), v.box); if (b.length === 1 && b[0] < tally.length) choice = b[0]; } catch { /* spoiled */ }
      if (choice < 0) spoiled++; else tally[choice]++;
    }
    onStep("vote", { done: seen.size, of: votes.length, ok: proved && fresh });
  }
  if (good > people.length) problems.push("There are more votes than people.");
  let counted = null;
  if (mine) {
    counted = votes.some((v) => v.code === mine.code && (!mine.box || v.box === mine.box));
    if (!counted) problems.push("Your own vote is missing.");
  }
  const few = good < quorum(people.length);
  if (few) problems.push("There are too few votes to count without giving people away.");
  let mark = null;
  try { mark = resultMark(id, slot, members, pollSealed, votes); } catch { /* a malformed vote, already a problem */ }
  return { ok: !problems.length, problems: [...new Set(problems)], poll, people, root, tally: few ? null : tally, votes: good, spoiled, counted, mark, twins: twins(people) };
}
