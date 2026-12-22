// The rules of "nobody goes first". No page code and no network: the browser,
// the server and the tests all use this one file, so they cannot disagree.
// The protocol, and what it does not protect against, is in docs/FIRST.md.
//
// A room holds one statement, a list of people and a number k. People on the
// list may sign. The names open when k have signed, all at once, or never.
//
// A signature is a one-time code and the proof the polls use, unchanged:
// "one of the entries on this list is mine, this is its code, and I sign this".
// What turns a code into a name is a MARK, the hash of a person's own code,
// which they seal beside their name when they join. Whoever has the link can
// read the marks; the server cannot. When the list closes, the same marks are
// published once more, unsealed and sorted, and the server takes no signature
// whose code has no mark there. So a signature that counts always opens to a
// name, and everybody can check that before anybody signs.
//
// Whoever does not sign sends a blank: the same proof, over a second list with
// an entry of everybody's, which goes the same way through the server. Nobody
// can put a name to a blank, because its code has no mark.
//
// Once the names are open, whoever is on the list may still add theirs. Such a
// signature signs other words than one made before, so neither can be shown
// as the other, by the server either.
import * as B from "../poll/ballot.js";
import { entry, rootOf, witness, verify, random32 } from "../member.js";
import { sha256, hex, unhex, utf8, concat, u64be, is32, toB64, fromB64, ZERO32 } from "../core.js";

export const MIN_K = 3; // with two, whoever starts it could sign and unmask one person
export const MAX_PEOPLE = B.MAX_PEOPLE;
export const LIMITS = { name: 24, text: 600 };
export const HOUR = 3600000, DAY = 24 * HOUR;
export const KEEP_OPEN = 14, KEEP_EXPIRED = 1; // days a room stays after it opened, or after its deadline
export const SEAT_USES = 4; // how often one personal link can be used, by somebody who leaves and comes back
export const STAMP_BITS = { create: 18, join: 14, leave: 16, remove: 10, lock: 10, unlock: 10, close: 10, sign: 16, skip: 16, add: 16 };
// Sealed text has one exact length, so that it does not say how long the text is.
const PLAIN = { card: 192, statement: 2560 };

const H = (...parts) => sha256(concat(...parts));
const T = Object.fromEntries(["mark", "frst", "late", "skip", "tags", "list", "gone", "link", "seat", "who.", "exit", "fkey", "fonc"].map((t) => [t, utf8("zap/" + t)]));

// ---------------------------------------------------------------- sealing
// AES-256-GCM as in ballot.js, under a key of its own. The nonce comes from the
// text, so every text has one sealed form: a second one could be shown to one
// person only and would mark what that person sends.
async function keyOf(secret) { return crypto.subtle.importKey("raw", H(T.fkey, unhex(secret)), "AES-GCM", false, ["encrypt", "decrypt"]); }
async function seal(secret, place, value, size) {
  const text = utf8(JSON.stringify(value)), data = new Uint8Array(size).fill(32), ad = utf8(place);
  if (text.length > size) throw new Error("That text is too long.");
  data.set(text);
  const iv = H(T.fonc, unhex(secret), u64be(ad.length), ad, data).slice(0, 12);
  return toB64(concat(iv, new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: ad }, await keyOf(secret), data))));
}
async function unseal(secret, place, sealed) {
  const b = fromB64(sealed);
  const data = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b.slice(0, 12), additionalData: utf8(place) }, await keyOf(secret), b.slice(12));
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data).trimEnd());
}
export function isSealed(text, what) {
  const size = 12 + PLAIN[what] + 16;
  if (typeof text !== "string" || text.length !== 4 * Math.ceil(size / 3)) return false;
  try { const b = fromB64(text); return b.length === size && toB64(b) === text; } catch { return false; }
}

// ---------------------------------------------------------------- text
// The same cleaning as in ballot.js, which keeps it to itself: characters that
// show nothing go, so that two texts that differ can be seen to differ.
const cleanOnce = (s, max) => [...s.normalize("NFC").replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/gu, " ").replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}\u2800]/gu, "").replace(/\s+/g, " ").trim()].slice(0, max).join("").trim();
function settled(text, step) { let s = String(text), was; do { was = s; s = step(s); } while (s !== was); return s; }
const cleanName = (text) => settled(text, (s) => cleanOnce(s, LIMITS.name));
// A statement may have paragraphs: its lines are cleaned one by one.
const cleanText = (text) => settled(text, (s) => [...s.split(/\r\n|\r|\n/).map((line) => cleanOnce(line, LIMITS.text)).join("\n").replace(/\n{3,}/g, "\n\n").trim()].slice(0, LIMITS.text).join("").trim());
const visible = (s) => /[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(s);

// ---------------------------------------------------------------- the statement
// The link is made from the statement: its secret is a hash of the words, the
// number, the deadline and some randomness that is sealed with them. So other
// words can never stand behind a link, whoever tries, and however long after.
const linkFor = (words) => hex(H(T.link, utf8(JSON.stringify(words)))).slice(0, 32);
const statementPlace = (secret) => "first/statement:" + B.roomId(secret);
export const sealWords = (secret, words) => seal(secret, statementPlace(secret), words, PLAIN.statement);
export async function writeStatement({ text, k, until }, salt = random32()) {
  const words = cleanText(text);
  if (!visible(words)) throw new Error("Write a statement.");
  if ([...String(text).trim()].length > LIMITS.text) throw new Error("A statement has at most " + LIMITS.text + " characters.");
  if (!Number.isInteger(k) || k < MIN_K || k > MAX_PEOPLE) throw new Error("At least " + MIN_K + " people must sign, and at most " + MAX_PEOPLE + ".");
  if (!Number.isSafeInteger(until) || until <= 0) throw new Error("Set a deadline.");
  const all = [words, k, until, salt], secret = linkFor(all);
  return { secret, sealed: await sealWords(secret, all) };
}
// Holds what it reads to the rules it would write by, and to the link.
export async function readStatement(secret, sealed) {
  const [text, k, until, salt] = await unseal(secret, statementPlace(secret), sealed), again = await writeStatement({ text, k, until }, salt);
  if (typeof text !== "string" || !is32(salt) || again.secret !== secret || again.sealed !== sealed) throw new Error("Not the statement of this link.");
  return { text, k, until };
}
// A deadline is an hour to two weeks away. Clocks differ, so there is some room.
export function deadlineFault(until, now, hour = HOUR) {
  if (until - now < hour - hour / 6) return "The deadline must be at least an hour away.";
  if (until - now > 14 * 24 * hour + hour / 6) return "The deadline can be at most 14 days away.";
  return null;
}
// How long people can still add their names after it opened: until the deadline
// they knew, or for a day if that is later. The day is filled up to the hour,
// so that the time does not say exactly when the last of the first signed.
export const addingEnds = (until, opened, hour = HOUR) => Math.max(until, (Math.ceil(opened / hour) + 24) * hour);

// ---------------------------------------------------------------- joining
export const scopeOf = (id) => "zapping-first:" + id;
const blankScope = (id) => "zapping-first-blank:" + id;
export const markOf = (code) => hex(H(T.mark, unhex(code)));
const cardPlace = (id, { cm, blank, exit }) => "first/card:" + id + ":" + cm + ":" + blank + ":" + exit;

// A personal link is for one name. The server keeps a hash of both, so it
// lets nobody in under that link who does not say `who` it was made for, and
// shows `who` beside the card. It cannot read a name from it. Whoever wrote the
// statement has such a link like everybody, so nothing marks them.
export const whoOf = (secret, name) => hex(H(T["who."], unhex(secret), utf8(cleanName(name))));
export const seatOf = (token, who) => hex(H(T.seat, unhex(token), unhex(who)));
// What a person shows to take themselves off, and nothing else: a random number
// made with the ballot, whose hash is published beside it and locked to the
// card. It is not made from the ballot's seed, so it can say nothing about it.
// That matters: a server could refuse the leave, keep the entry, and try to
// sign with what it was given. Every page that has seen the entry can check the
// number, and so knows who left from who was made to disappear.
export const leaving = (ballot) => ({ cm: ballot.commitment, key: ballot.exit });
const exitOf = (key) => hex(H(T.exit, unhex(key)));
export const hasLeft = (exit, key) => is32(key) && exitOf(key) === exit;

// What a person needs to join. With `ballot`, the same one again (after a lost
// answer). `made` is the name their link was made for. `mark` is for the
// tests, where some people lie about theirs.
export async function join(secret, name, { ballot = null, invitation = null, made = name, mark = null } = {}) {
  const id = B.roomId(secret), who = cleanName(name), mine = entry(scopeOf(id), ballot && ballot.seed ? ballot.seed : undefined), cm = mine.commitment, blank = entry(blankScope(id), mine.seed).commitment, key = (ballot && ballot.exit) || random32(), exit = exitOf(key);
  if (!visible(who)) throw new Error("Write a name, so the others know who is on the list.");
  return {
    ballot: { seed: mine.seed, commitment: cm, exit: key },
    request: {
      card: await seal(secret, cardPlace(id, { cm, blank, exit }), [who, mark || markOf(mine.code)], PLAIN.card), cm, blank, exit,
      ...(invitation ? { token: B.inviteToken(secret, invitation), who: whoOf(secret, made) } : { token: B.joinToken(secret) }),
    },
  };
}
// The list, with everybody's mark. An entry that cannot be read has name null.
export async function readPeople(secret, members) {
  const id = B.roomId(secret);
  return Promise.all(members.map(async (m) => {
    const { card, cm, exit, who = null } = m;
    try {
      const [name, mark] = await unseal(secret, cardPlace(id, m), card);
      if (typeof name !== "string" || cleanName(name) !== name || !visible(name) || !is32(mark)) throw new Error("shape");
      if (await seal(secret, cardPlace(id, m), [name, mark], PLAIN.card) !== card) throw new Error("another spelling");
      return { name, mark, cm, exit, who };
    } catch { return { name: null, mark: null, cm, exit, who }; }
  }));
}
// What whoever closes the list publishes: everybody's mark, sorted, so that
// the order says nothing. Everyone with the link works out the same.
export const tagsOf = (people) => people.map((p) => p.mark).sort();
const entries = (members, blank) => members.map((m) => (blank ? m.blank : m.cm)).sort();
export const listRoot = (members, blank = false) => rootOf(entries(members, blank));

// ---------------------------------------------------------------- what is signed
// The room, the sealed statement, the number, the deadline, the whole list
// with its sealed cards, everybody whom the host took off it, and the published
// marks. Two people who were shown different things sign different messages,
// and a server that follows the rules counts only those for the one it holds.
export function contract(id, { sealed, k, until, members, gone, tags }) {
  const all = (list) => list.map((m) => hex(H(sha256(utf8(m.card)), unhex(m.cm), unhex(m.blank), unhex(m.exit), unhex(m.who || ZERO32)))).sort().map(unhex);
  return H(T.frst, unhex(id), sha256(utf8(sealed)), u64be(k), u64be(until), H(T.list, ...all(members)), H(T.gone, ...all(gone)), H(T.tags, ...tags.map(unhex)));
}
// What somebody signs who adds their name after it opened, and what a blank
// signs, both from `contract`.
export const lateContract = (message) => H(T.late, message);
export const blankContract = (message) => H(T.skip, message);
export const codeOf = (id, seed, blank = false) => entry((blank ? blankScope : scopeOf)(id), seed).code;
// What the prover needs, as JSON (zk.prove).
export const toProve = (id, members, seed, message, blank = false) => { const scope = (blank ? blankScope : scopeOf)(id); return witness({ list: entries(members, blank), entry: entry(scope, seed), scope, message }); };
export function checkSignature(zk, id, root, message, code, proof, blank = false) {
  try { return is32(code) && verify(zk, { root, scope: (blank ? blankScope : scopeOf)(id), message, code, proof }); } catch { return false; }
}

// ---------------------------------------------------------------- before signing
const same = (a, b) => (B.looks(a) || a) === (B.looks(b) || b); // to the eye
const quoted = (name) => "“" + name + "”";
// Whom the host took off, and whether somebody of that name is there now.
function changesIn(people, gone) {
  const out = [];
  for (const { name } of gone) if (name && !out.some((c) => same(c.name, name))) out.push({ name, back: people.some((p) => p.name && same(p.name, name)) });
  return out;
}
// Everything a page checks, in plain sentences. `view` is what the server says.
export async function check(secret, view) {
  const faults = [], people = await readPeople(secret, view.members), gone = await readPeople(secret, view.gone);
  let statement = null;
  try { statement = await readStatement(secret, view.sealed); } catch { faults.push("The statement cannot be read, or is not the one this link was made for."); }
  if (statement && (statement.k !== view.k || statement.until !== view.until)) faults.push("The server states another number of signatures, or another deadline, than the statement does.");
  const unread = people.filter((p) => p.name === null).length, named = people.filter((p) => p.name !== null);
  if (unread) faults.push(unread === 1 ? "One entry on the list cannot be read." : unread + " entries on the list cannot be read.");
  if (new Set(people.map((p) => p.cm)).size !== people.length) faults.push("The same entry is on the list twice.");
  named.forEach((p, i) => {
    const twin = named.slice(0, i).find((q) => same(p.name, q.name)), copy = named.slice(0, i).find((q) => q.mark === p.mark);
    if (twin) faults.push(p.name === twin.name ? "There are two entries under the name " + quoted(p.name) + "." : quoted(twin.name) + " and " + quoted(p.name) + " look the same.");
    if (copy) faults.push(quoted(p.name) + " carries the mark of " + quoted(copy.name) + ", so the two could not be told apart.");
  });
  // Where people join by personal links, everybody's was made for their name.
  if (view.invited || people.some((p) => p.who)) for (const p of named) if (p.who !== whoOf(secret, p.name)) faults.push(quoted(p.name) + " joined with a link that was made for somebody else.");
  // A list that was never closed can only expire.
  if (!["joining", "locked"].includes(view.state) && !(view.state === "expired" && !view.tags)) {
    if (view.k > people.length) faults.push("Fewer people are on the list than must sign.");
    if (!Array.isArray(view.tags) || view.tags.join() !== tagsOf(people).join()) faults.push("The marks that were published are not those of the people on the list, so a signature might not open to a name.");
  }
  return { people, gone, statement, faults, changes: changesIn(people, gone), twins: B.twins(people) };
}

// ---------------------------------------------------------------- opening
// `first` are the signatures that opened it, `later` the ones added since. The
// names of the first show only if all of them hold and there are exactly as
// many as it takes; only then can anybody have added a name. `mine` is what
// this device signed, if it did: { code, message, sent }. `held` remembers what
// was checked before, for a page that looks again when a name is added.
export async function open(zk, secret, view, { first, later = [] }, { mine = null, held = new Map(), onStep = () => {} } = {}) {
  const id = B.roomId(secret), { people, statement, faults } = await check(secret, view), problems = [...faults], all = [...first, ...later], signers = [];
  const has = mine ? all.some((s) => s && s.code === mine.code) : null;
  // One that was sent but never confirmed may be missing without anybody's fault.
  const result = () => {
    signers.sort((a, b) => a.name.localeCompare(b.name, "en"));
    const names = (late) => signers.filter((s) => late === undefined || s.late === late).map((s) => s.name);
    return { ok: !problems.length, signers, names: names(), first: names(false), later: names(true), problems: [...new Set(problems)], mine: has || (mine && mine.sent) ? has : null, count: signers.length, statement };
  };
  if (problems.length) return result();
  const message = contract(id, view), late = lateContract(message), root = listRoot(view.members), byMark = new Map(people.map((p) => [p.mark, p]));
  if (mine && mine.message !== hex(message) && mine.message !== hex(late)) { problems.push("This is not what you signed."); return result(); }
  let before = "", done = 0;
  const seen = new Set(), signer = (s, words) => {
    const code = s && is32(s.code) ? s.code : "", who = code ? byMark.get(markOf(code)) : undefined, what = hex(words);
    const good = who !== undefined && (held.get(s) === what || checkSignature(zk, id, root, words, code, s.proof));
    if (good) held.set(s, what);
    onStep("signature", { done: ++done, of: all.length, ok: good });
    return good ? who : null;
  };
  const early = [];
  for (const s of first) {
    const who = signer(s, message);
    if (who === null) { problems.push("A signature is not valid."); continue; }
    if (s.code <= before) problems.push("The signatures are not in the order of their codes, which could show when each one came.");
    before = s.code; seen.add(s.code); early.push({ name: who.name, cm: who.cm, late: false });
  }
  if (!problems.length && early.length < view.k) problems.push("The server published this before enough people had signed.");
  if (!problems.length && early.length > view.k) problems.push("The server counts more people among the first than it took to open this.");
  if (problems.length) return result();
  signers.push(...early);
  // Whatever is wrong with these, the first stand.
  for (const s of later) {
    const who = signer(s, late);
    if (who === null) problems.push("A name that was added later has no valid signature.");
    else if (seen.has(s.code)) problems.push("Somebody is counted twice.");
    else { seen.add(s.code); signers.push({ name: who.name, cm: who.cm, late: true }); }
  }
  if (mine && mine.sent && !has) problems.push("Your own signature is missing.");
  // Their first try may have crossed with the opening and been kept.
  if (mine && mine.message === hex(late) && first.some((s) => s.code === mine.code)) problems.push("You are shown among the first, although you added your name later.");
  return result();
}

// ---------------------------------------------------------------- on the wire
// Whoever watches the network sees how much is sent. A proof's size varies
// with chance, so a signature is filled up to one length, and so is a blank.
// "sign" and "skip" are equally long.
export const ENVELOPE = 205000; // characters; a proof of 145 KB is about 195,000
export function fill(body, nonce, proof) {
  const bare = JSON.stringify({ body, nonce, proof, pad: "" });
  if (bare.length > ENVELOPE) throw new Error("That proof is too long.");
  return JSON.stringify({ body, nonce, proof, pad: "0".repeat(ENVELOPE - bare.length) });
}

// ---------------------------------------------------------------- the server's side
// What a server checks before it changes anything. worker/first.js and the
// practice server both ask here. `room` is { host, pass, size, sealed, k,
// until, state, v, tags }, and `state` is joining, locked, signing, open or
// expired.
const no = (status, words) => { throw Object.assign(new Error(words), { status, refused: true }); };
const hosted = (room, key) => { if (!is32(key) || B.hostHash(key) !== room.host) no(403, "Only whoever started this can do that."); };
const inTime = (room) => { if (room.state === "expired") no(409, "The deadline has passed."); };
export const undecided = (room) => ["joining", "locked", "signing"].includes(room.state);
export const overdue = (room, now) => undecided(room) && now >= room.until;
// People come and go only while the host lets them.
const joinable = (room, what) => {
  inTime(room);
  if (room.state === "locked") no(409, "The list is about to be closed. Nobody can join or leave it now.");
  if (room.state !== "joining") no(409, "The list is closed. " + what);
};

export function mayCreate({ host, pass, size = null, sealed, k, until, invites = null }, now, hour = HOUR) {
  if (!is32(host)) no(400, "This needs the hash of its host's key, as 64 hex characters.");
  if (!is32(pass)) no(400, "This needs the hash of its pass, as 64 hex characters.");
  if (!isSealed(sealed, "statement")) no(400, "The sealed statement is malformed.");
  if (!Number.isInteger(k) || k < MIN_K || k > MAX_PEOPLE) no(400, "At least " + MIN_K + " people must sign, and at most " + MAX_PEOPLE + ".");
  if (size !== null && !(Number.isInteger(size) && size >= MIN_K && size <= MAX_PEOPLE)) no(400, "size is a number from " + MIN_K + " to " + MAX_PEOPLE + ", or null.");
  if (size !== null && size < k) no(400, "Fewer people can join than must sign.");
  if (!Number.isSafeInteger(until)) no(400, "The deadline is a time in milliseconds.");
  const late = deadlineFault(until, now, hour);
  if (late) no(400, late);
  if (invites === null) return;
  if (!Array.isArray(invites) || invites.length < MIN_K || invites.length > MAX_PEOPLE || !invites.every(is32)) no(400, "invites are " + MIN_K + " to " + MAX_PEOPLE + " hashes, each 64 hex characters, or null.");
  if (new Set(invites).size !== invites.length || invites.includes(pass)) no(400, "Every invitation must be different, also from the room's pass.");
  if (size !== invites.length) no(400, "size must be the number of invitations.");
}
// `members` are on the list, and `past` are the commitments of all who were.
// `seat` finds a personal link by its hash, { taken, uses }; it is null where
// there are none. Gives the hash of the link that is used, or null.
export function mayJoin(room, members, past, { card, cm, blank, exit, token, who = null }, seats = null) {
  const most = room.size || MAX_PEOPLE, hash = seats && is32(token) && is32(who) ? seatOf(token, who) : "", seat = seats && seats(hash);
  if (seats && !seat) no(403, "Only someone with a personal link can join this, under the name it was made for.");
  if (!seats && (!is32(token) || B.passOf(token) !== room.pass)) no(403, "Only someone with the link can join this.");
  joinable(room, "Nobody can join any more.");
  if (seat && seat.taken) no(409, "This personal link has already been used.");
  if (seat && seat.uses >= SEAT_USES) no(409, "This personal link has been used too often.");
  if (!isSealed(card, "card")) no(400, "The sealed name is malformed.");
  if (![cm, blank, exit].every((x) => is32(x) && x !== ZERO32) || cm === blank) no(400, "Joining takes two commitments and a hash, each 64 hex characters.");
  if (members.length >= most) no(409, "The list is full.");
  // Every entry is used once, so whoever left cannot be put back by somebody
  // who kept their card. It also means that coming and going runs out.
  if (past.includes(cm) || members.some((m) => [m.cm, m.blank].some((x) => x === cm || x === blank))) no(409, "That entry is or was on the list already.");
  if (!seats && members.length + past.length >= 3 * most) no(409, "So many people have come and gone that this list takes no more. Start a new one, with a personal link for each.");
  return seat ? hash : null;
}
// Until the list closes. In a poll the host may still do this later, which
// deletes the votes; here it would be a way to take signatures back.
export function mayRemove(room, members, { key, cms }) {
  hosted(room, key);
  inTime(room);
  if (room.state !== "joining" && room.state !== "locked") no(409, "The list is closed. Nobody can be taken off it any more.");
  if (!Array.isArray(cms) || !cms.length || cms.length > MAX_PEOPLE || new Set(cms).size !== cms.length) no(400, "Name the people by their commitments, each once.");
  if (!cms.every((cm) => members.some((m) => m.cm === cm))) no(404, "That person is not on the list.");
}
export function mayLeave(room, members, { cm, key }) {
  const mine = members.find((m) => m.cm === cm);
  if (!mine || !hasLeft(mine.exit, key)) no(403, "Only the person themselves can do that.");
  joinable(room, "Nobody can leave it any more.");
}
// First the host locks the list, so that it holds still while they look at it.
// Then they close it for good, or unlock it.
export function mayLock(room, { kind, key }) {
  hosted(room, key);
  inTime(room);
  if (room.state !== (kind === "lock" ? "joining" : "locked")) no(409, kind === "lock" ? "The list is locked or closed already." : "The list is not locked.");
}
// `v` is the version the host has looked at: they could have two pages open.
// The marks cannot be checked here, only counted: they are sealed. Every page
// checks them before it signs.
export function mayClose(room, members, { key, v, tags }) {
  hosted(room, key);
  inTime(room);
  if (room.state === "joining") no(409, "Lock the list first, and look at it. Then close it.");
  if (room.state !== "locked") no(409, "The list is already closed.");
  if (v !== room.v) no(409, "The list has changed. Look at it again before you close it.");
  if (members.length < room.k) no(409, "The list needs at least " + room.k + " people, because " + room.k + " must sign. " + members.length + (members.length === 1 ? " is" : " are") + " on it.");
  if (!Array.isArray(tags) || tags.length !== members.length || !tags.every((t, i) => is32(t) && (!i || t > tags[i - 1]))) no(400, "Closing takes one mark for each person, all different and sorted.");
}
// What every signature is checked against, worked out once when the list closes.
export const closing = (id, room, members, gone, tags) => ({ root: listRoot(members), blankRoot: listRoot(members, true), message: hex(contract(id, { ...room, members, gone, tags })) });

const linked = (room, token) => { if (!is32(token) || B.passOf(token) !== room.pass) no(403, "Only someone with the link can sign, with the token that everyone shares."); };
// One code has one mark, and there is one mark for each person: nobody counts
// twice, and there are never more signatures than people.
const proved = (zk, id, room, code, message, proof) => {
  if (!is32(code)) no(400, "A signature needs its one-time code, as 64 hex characters.");
  if (!room.tags.includes(markOf(code))) no(403, "That code belongs to nobody on the list.");
  if (!proof || !checkSignature(zk, id, room.root, message, code, proof)) no(403, "The proof does not verify.");
};
// A signature, or a blank, which is proved and refused in just the same way.
// The proof is checked before anything is said about the code. Whether the
// code is there already is for the caller, who must answer the same either way.
// `room` also has what `closing` gives.
export function maySign(zk, id, room, { kind, code, token }, proof) {
  linked(room, token);
  inTime(room);
  if (room.state === "joining" || room.state === "locked") no(409, "Signing starts when the list is closed.");
  if (room.state === "open") no(409, "Enough people have signed already, and the names are open.");
  if (kind !== "skip") return proved(zk, id, room, code, unhex(room.message), proof);
  if (!proof || !checkSignature(zk, id, room.blankRoot, blankContract(unhex(room.message)), code, proof, true)) no(403, "The proof does not verify.");
}
// Adding a name to those that are open. It is refused before, whatever the
// number of signatures: it could not be secret. `room` also has `addUntil`.
export function mayAdd(zk, id, room, { code, token }, proof, now) {
  linked(room, token);
  inTime(room);
  if (room.state !== "open") no(409, "The names have not opened yet.");
  if (now >= room.addUntil) no(409, "It is too late to add a name.");
  proved(zk, id, room, code, lateContract(unhex(room.message)), proof);
}
