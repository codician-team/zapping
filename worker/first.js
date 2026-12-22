// "Nobody goes first", on Cloudflare Workers. The protocol is in docs/FIRST.md.
//
// One Durable Object holds one room: a sealed statement, the people on its
// list, and their signatures. Statement and names arrive encrypted under a key
// this server never has. What it does is hold the list still, check each
// signature against it, and keep quiet: until enough people have signed, no
// answer, version number or live message says that anybody has. Then it
// publishes all signatures at once. If the deadline comes first, it deletes
// them. Once it is open, others may add their names for a while, in public.
//
// A blank, from somebody who does not sign, goes the same way as a signature:
// the same check, the same row, the same answer or refusal. This server can
// tell the two apart, because it has to count; whoever watches cannot.
//
// The rules themselves are in site/js/first/rules.js, where the practice
// server and the tests ask for them too. Here they meet storage and time.

import { fromB64 } from "../site/js/core.js";
import {
  STAMP_BITS, HOUR, KEEP_OPEN, KEEP_EXPIRED, overdue, undecided, mayCreate, mayJoin, mayLeave, mayRemove, mayLock, mayClose, maySign, mayAdd, addingEnds, closing,
} from "../site/js/first/rules.js";
import { json, fail, Refused, refusal, limit, readEnvelope, LiveObject, zkVerify, MAX_PROOF_BYTES, MAX_PROOF_TEXT, PROOF_HEADERS } from "./common.js";

const SIGNATURES_PER_ANSWER = 16; // about 2.3 MB
// A signature and the blank of somebody who does not sign are answered no
// sooner than this, in milliseconds. Both take the same work; this hides what
// little is left, such as the opening itself.
const ANSWER_AFTER = 500;
const NO_ROOM = "There is nothing with that id.";
// Counts one kind of request apart from the others of an address, in the same
// counters. With a weight of 4, one request counts as four.
async function apart(counter, request, what, weight = 1) {
  if (counter) for (let i = 0; i < weight; i++) await limit({ limit: ({ key }) => counter.limit({ key: what + " " + key }) }, request);
}
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const refused = (err) => refusal(err && err.refused ? new Refused(err.status, err.message) : err);

// A proof's bytes, or null if it is none.
function readProof(text) {
  if (typeof text !== "string" || text.length > MAX_PROOF_TEXT) return null;
  try { const proof = fromB64(text); return proof.length <= MAX_PROOF_BYTES ? proof : null; } catch { return null; }
}

// ---------------------------------------------------------------- the Worker's side
// Everything that can be refused without the room is refused here, so junk
// never wakes a room's object.
export async function toSigning(request, env) {
  try { return await route(request, env); } catch (err) { return refused(err); }
}

async function route(request, env) {
  const [, id, path = ""] = /^\/api\/first(?:\/([^/]*)(\/.*)?)?$/.exec(new URL(request.url).pathname) || [];
  if (!/^[0-9a-f]{32}$/.test(id || "")) throw new Refused(400, "Give an id as 32 hex characters.");
  const room = () => env.SIGNING.get(env.SIGNING.idFromName(id));
  if (request.method === "POST" && !path) {
    // Nobody is kept on a list because others in the same office send too much,
    // junk or not: a request to leave is let through, and it is short.
    let busy = null;
    try { await limit(env.ROOM_POSTS, request); }
    catch (err) { busy = err; if (!(Number(request.headers.get("content-length")) <= 2000)) throw err; }
    const { body, proof } = await readEnvelope(request, id, STAMP_BITS).catch((err) => { throw busy || err; });
    if (busy && body.kind !== "leave") throw busy;
    if (body.kind === "create") await limit(env.ROOM_CREATES, request);
    // 60 a minute, so that a whole office can join at once. A leave that was
    // accepted is never refused, but it counts as five joins: whoever comes and
    // goes all the time is held up when they come.
    if (body.kind === "join") await apart(env.ROOM_POSTS, request, "join", 4);
    if (body.kind === "leave") {
      const done = await room().act(id, body);
      if (done.ok) await apart(env.ROOM_POSTS, request, "join", 20).catch(() => {});
      return done;
    }
    if (body.kind !== "sign" && body.kind !== "skip") return room().act(id, body, body.kind === "add" ? proof : undefined);
    const wait = pause(ANSWER_AFTER), no = await room().act(id, body, proof);
    await wait;
    return no || json({ ok: true });
  }
  if (request.method !== "GET") throw new Refused(405, "Use GET, or POST to /api/first/<id>.");
  if (path === "/live") {
    if ((request.headers.get("upgrade") || "").toLowerCase() !== "websocket") throw new Refused(426, "Open this address as a WebSocket.");
    await limit(env.ROOM_SOCKETS, request);
  } else {
    // About 960 a minute: a hundred pages in one office may open together.
    await apart(env.ROOM_POSTS, request, "read" + Math.floor(Math.random() * 4));
  }
  return room().fetch(request);
}

// ---------------------------------------------------------------- the room
export class Signing extends LiveObject {
  // An hour, in milliseconds. A test may run its clock faster (`wrangler dev
  // --var TEST_HOUR:…`); the deployed server has no such variable.
  get hour() { return Number(this.env.TEST_HOUR) || HOUR; }

  async fetch(request) {
    const url = new URL(request.url), path = url.pathname.split("/").slice(4).join("/");
    try {
      if (path === "") return await this.getRoom(url);
      if (path === "live") { await this.current(); return this.getLive(); }
      if (path === "signatures") return await this.getSignatures(url);
      if (path === "later") return await this.getLater(url);
      return fail(404, "No such endpoint.");
    } catch (err) { return refused(err); }
  }

  // One action whose shape, room and stamp the Worker has checked. Signing
  // gives null when it is done: the Worker answers for it, always the same.
  async act(id, body, proof) {
    try {
      switch (body.kind) {
        case "create": return await this.create(body);
        case "join": return await this.join(body);
        case "leave": return await this.leave(body);
        case "remove": return await this.remove(body);
        case "lock": case "unlock": return await this.lock(body);
        case "close": return await this.close(id, body);
        case "sign": case "skip": return await this.sign(id, body, proof);
        case "add": return await this.add(id, body, proof);
      }
    } catch (err) { return refused(err); }
  }

  // ------------------------------------------------------------ storage
  createTables() {
    // `tags` and what follows are worked out once, when the list closes: every
    // signature is checked against them.
    this.sql.exec(`CREATE TABLE room (host TEXT NOT NULL, pass TEXT NOT NULL, size INTEGER, sealed TEXT NOT NULL, k INTEGER NOT NULL, until INTEGER NOT NULL, state TEXT NOT NULL, tags TEXT, root TEXT, blank_root TEXT, message TEXT, add_until INTEGER, v INTEGER NOT NULL, expires INTEGER NOT NULL)`);
    // SQLite numbers the rows of a normal table as they arrive, which would
    // keep the order in which people joined and signed. These tables have no
    // such number: they are in the order of their hashes. `gone` are those the
    // host took off, with their cards. Of those who left there is only what
    // shows that it was they who did.
    this.sql.exec(`CREATE TABLE member (cm TEXT PRIMARY KEY, card TEXT NOT NULL, blank TEXT NOT NULL, exit TEXT NOT NULL, who TEXT) WITHOUT ROWID`);
    this.sql.exec(`CREATE TABLE gone (cm TEXT PRIMARY KEY, card TEXT NOT NULL, blank TEXT NOT NULL, exit TEXT NOT NULL) WITHOUT ROWID`);
    this.sql.exec(`CREATE TABLE departed (cm TEXT PRIMARY KEY, key TEXT NOT NULL) WITHOUT ROWID`);
    // Where people have personal links: the hash of each, who is on the list
    // with it, and how often it was used.
    this.sql.exec(`CREATE TABLE seat (hash TEXT PRIMARY KEY, cm TEXT, uses INTEGER NOT NULL) WITHOUT ROWID`);
    // None of this helps with Cloudflare's own recovery log, which can take an
    // object back to any moment of the last 30 days. Blanks are kept among the
    // signatures until it opens or the time is up, so that both leave the same
    // marks behind.
    this.sql.exec(`CREATE TABLE signature (code TEXT PRIMARY KEY, blank INTEGER NOT NULL, proof BLOB NOT NULL) WITHOUT ROWID`);
    // Names added after it opened are apart, and public as they come: these
    // keep their order, so that a page asks only for those it does not have.
    this.sql.exec(`CREATE TABLE later (n INTEGER PRIMARY KEY, code TEXT NOT NULL, proof BLOB NOT NULL)`);
  }
  room() {
    if (!this.exists()) throw new Refused(404, NO_ROOM);
    const room = this.sql.exec(`SELECT host, pass, size, sealed, k, until, state, tags, root, blank_root AS blankRoot, message, add_until AS addUntil, v, expires FROM room`).one();
    return { ...room, tags: room.tags && JSON.parse(room.tags) };
  }
  has(table, column, value) { return this.sql.exec(`SELECT 1 FROM ${table} WHERE ${column} = ?`, value).toArray().length > 0; }
  count(table) { return this.sql.exec(`SELECT COUNT(*) AS n FROM ${table}`).one().n; }
  members() { return this.sql.exec(`SELECT card, cm, blank, exit, who FROM member ORDER BY cm`).toArray(); }
  gone() { return this.sql.exec(`SELECT card, cm, blank, exit FROM gone ORDER BY cm`).toArray(); }
  left() { return this.sql.exec(`SELECT cm, key FROM departed ORDER BY cm`).toArray(); }
  // How many personal links there are and how many are taken, never which; and
  // how a rule looks one up. Null where there are none.
  invited() { const { total, used } = this.sql.exec(`SELECT COUNT(*) AS total, COUNT(cm) AS used FROM seat`).one(); return total ? { total, used } : null; }
  seats() { return this.invited() && ((hash) => { const seat = this.sql.exec(`SELECT cm, uses FROM seat WHERE hash = ?`, hash).toArray()[0]; return seat && { taken: seat.cm !== null, uses: seat.uses }; }); }

  // The room as it is now: every request comes through here first. The alarm
  // comes at the deadline or a little later, and could fail for hours. Whatever
  // is asked in between, the deadline is kept before it is answered.
  async current() {
    const room = this.room();
    if ((room.state === "open" || room.state === "expired") && Date.now() >= room.expires) {
      await this.deleteRoom();
      throw new Refused(404, NO_ROOM);
    }
    if (!overdue(room, Date.now())) return room;
    await this.change(() => {
      this.sql.exec(`DELETE FROM signature`);
      this.sql.exec(`UPDATE room SET state = 'expired'`);
    }, { alarm: room.expires });
    return this.room();
  }

  // Every change that people may know of goes through here: all of it happens,
  // or none. A signature is no such change, unless it is the last one needed.
  // `news` says what the open pages hear besides the new version.
  async change(work, { news = () => ({}), alarm = null } = {}) {
    this.ctx.storage.transactionSync(() => {
      work();
      this.sql.exec(`UPDATE room SET v = v + 1`);
    });
    const { v } = this.room();
    this.tell({ v, ...news() });
    if (alarm) await this.ctx.storage.setAlarm(alarm);
    return json({ ok: true, v });
  }

  // Cloudflare tries a failed alarm again a few times within minutes. After
  // that this asks for another one, an hour later, for as long as it takes.
  async alarm(tried) {
    try {
      if (!this.exists()) return;
      const { state, until, expires } = await this.current();
      await this.ctx.storage.setAlarm(undecided({ state }) ? until : expires);
    } catch (err) {
      if (err instanceof Refused) return; // it has just been deleted
      if (tried && tried.retryCount >= 4) return this.ctx.storage.setAlarm(Date.now() + this.hour);
      throw err;
    }
  }

  // ------------------------------------------------------------ reading
  async getRoom(url) {
    if (!this.exists()) return json({ ok: false, error: NO_ROOM, stampBits: STAMP_BITS }, 404);
    const { v, sealed, k, until, size, state, tags, addUntil, expires } = await this.current();
    if (url.searchParams.get("v") === String(v)) return json({ ok: true, v, same: true });
    return json({ ok: true, v, sealed, k, until, size, state, closed: !!tags, members: this.members(), gone: this.gone(), left: this.left(), tags, invited: this.invited(), addUntil, later: this.count("later"), expires, stampBits: STAMP_BITS });
  }

  // The signatures are public once enough people have signed, and to nobody
  // before. Those that opened it never change again, so a browser may keep
  // them. Those that were added since come in the order they came.
  getSignatures(url) { return this.published(url, `SELECT code, proof FROM signature ORDER BY code LIMIT ? OFFSET ?`, PROOF_HEADERS); }
  getLater(url) { return this.published(url, `SELECT code, proof FROM later ORDER BY n LIMIT ? OFFSET ?`, { ...PROOF_HEADERS, "cache-control": "no-store" }); }
  // For each signature its code (32 bytes), the length of its proof (four
  // bytes, the highest first) and the proof.
  async published(url, query, headers) {
    const { state } = await this.current(), from = url.searchParams.get("from") || "0";
    if (state !== "open") throw new Refused(403, "The names have not opened.");
    if (!/^\d{1,3}$/.test(from)) throw new Refused(400, "from is the number of signatures to skip.");
    const rows = this.sql.exec(query, SIGNATURES_PER_ANSWER, Number(from)).toArray();
    const out = new Uint8Array(rows.reduce((n, { proof }) => n + 36 + proof.byteLength, 0)), view = new DataView(out.buffer);
    let at = 0;
    for (const { code, proof } of rows) {
      for (let i = 0; i < 32; i++) out[at + i] = parseInt(code.slice(2 * i, 2 * i + 2), 16);
      view.setUint32(at + 32, proof.byteLength);
      out.set(new Uint8Array(proof), at + 36);
      at += 36 + proof.byteLength;
    }
    return new Response(out, { headers });
  }

  // ------------------------------------------------------------ writing
  async create(body) {
    mayCreate(body, Date.now(), this.hour);
    if (this.exists()) await this.current();
    if (this.exists()) throw new Refused(409, "There is already something with that id.");
    const { host, pass, size = null, sealed, k, until, invites = null } = body;
    return this.change(() => {
      this.createTables();
      this.sql.exec(`INSERT INTO room (host, pass, size, sealed, k, until, state, v, expires) VALUES (?, ?, ?, ?, ?, ?, 'joining', 0, ?)`, host, pass, size, sealed, k, until, until + KEEP_EXPIRED * 24 * this.hour);
      for (const hash of invites || []) this.sql.exec(`INSERT INTO seat (hash, cm, uses) VALUES (?, NULL, 0)`, hash);
    }, { alarm: until });
  }

  async join(body) {
    const room = await this.current(), { card, cm, blank, exit } = body, past = [...this.gone(), ...this.left()].map((m) => m.cm);
    const seat = mayJoin(room, this.members(), past, body, this.seats()), who = seat ? body.who : null;
    return this.change(() => {
      this.sql.exec(`INSERT INTO member (cm, card, blank, exit, who) VALUES (?, ?, ?, ?, ?)`, cm, card, blank, exit, who);
      if (seat) this.sql.exec(`UPDATE seat SET cm = ?, uses = uses + 1 WHERE hash = ?`, cm, seat);
    }, { news: () => ({ member: { card, cm, blank, exit, who }, invited: this.invited() }) });
  }

  // Whoever leaves is gone, without a name. Whom the host takes off stays on
  // record with it, for all to see.
  async leave({ cm, key }) {
    mayLeave(await this.current(), this.members(), { cm, key });
    return this.change(() => { this.takeOff(cm); this.sql.exec(`INSERT INTO departed (cm, key) VALUES (?, ?)`, cm, key); });
  }
  async remove({ key, cms }) {
    mayRemove(await this.current(), this.members(), { key, cms });
    return this.change(() => { for (const cm of cms) { const { card, blank, exit } = this.takeOff(cm); this.sql.exec(`INSERT INTO gone (cm, card, blank, exit) VALUES (?, ?, ?, ?)`, cm, card, blank, exit); } });
  }
  takeOff(cm) {
    this.sql.exec(`UPDATE seat SET cm = NULL WHERE cm = ?`, cm);
    return this.sql.exec(`DELETE FROM member WHERE cm = ? RETURNING card, blank, exit`, cm).one();
  }

  async lock({ kind, key }) {
    mayLock(await this.current(), { kind, key });
    return this.change(() => this.sql.exec(`UPDATE room SET state = ?`, kind === "lock" ? "locked" : "joining"));
  }

  async close(id, { key, v, tags }) {
    const room = await this.current(), members = this.members();
    mayClose(room, members, { key, v, tags });
    const { root, blankRoot, message } = closing(id, room, members, this.gone(), tags);
    return this.change(() => this.sql.exec(`UPDATE room SET state = 'signing', tags = ?, root = ?, blank_root = ?, message = ?`, JSON.stringify(tags), root, blankRoot, message));
  }

  // A signature or a blank: one row and nothing else. The version, the time the
  // room is kept and the open pages stay as they were. One that is there
  // already gets the same answer and is not stored again. The signature that
  // makes it enough opens all of them in the same step.
  async sign(id, { kind, code, token }, proofText) {
    const room = await this.current(), proof = readProof(proofText), blank = kind === "skip" ? 1 : 0;
    maySign({ verify: zkVerify }, id, room, { kind, code, token }, proof);
    if (this.has("signature", "code", code)) return null;
    const store = () => this.sql.exec(`INSERT INTO signature (code, blank, proof) VALUES (?, ?, ?)`, code, blank, proof);
    const { n } = this.sql.exec(`SELECT COUNT(*) AS n FROM signature WHERE blank = 0`).one();
    if (blank || n + 1 < room.k) { store(); return null; }
    // a whole day, as for the polls, rather than the moment it opened
    const now = Date.now(), day = 24 * this.hour, addUntil = addingEnds(room.until, now, this.hour), expires = Math.max(addUntil, (Math.floor(now / day) + KEEP_OPEN + 1) * day);
    await this.change(() => { store(); this.sql.exec(`DELETE FROM signature WHERE blank = 1`); this.sql.exec(`UPDATE room SET state = 'open', add_until = ?, expires = ?`, addUntil, expires); }, { alarm: expires });
    return null;
  }

  // One more name, once it is open. Nothing about it is secret any more, so it
  // is a change like any other. Whoever is named already is told that it worked.
  async add(id, { code, token }, proofText) {
    const room = await this.current(), proof = readProof(proofText);
    mayAdd({ verify: zkVerify }, id, room, { code, token }, proof, Date.now());
    if (this.has("signature", "code", code) || this.has("later", "code", code)) return json({ ok: true, v: room.v });
    return this.change(() => this.sql.exec(`INSERT INTO later (code, proof) VALUES (?, ?)`, code, proof), { news: () => ({ later: this.count("later") }) });
  }
}
