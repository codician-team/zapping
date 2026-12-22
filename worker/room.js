// Anonymous polls, on Cloudflare Workers. The protocol is in docs/POLLS.md.
//
// One Durable Object holds one room: the people on its list, its questions
// and their votes. Names, questions and answers arrive encrypted under a key
// this server never has. What it does is hold the list still, check each
// vote's proof against it, refuse a ballot used twice, and publish the votes
// when the poll has ended, or delete them if too few people voted to hide in.
//
// It must not know more than it has to. No time is stored with a vote, votes
// have no order but their code's, and nothing from a request is ever logged.
//
// The Worker reads and checks a request before the room sees it. The room
// then applies it without waiting for anything, so two requests never see each
// other half done.

import { is32, merklePath, toB64, fromB64 } from "../site/js/core.js";
import { SLOTS, MIN_PEOPLE, MAX_PEOPLE, quorum, hostHash, passOf, ballotList, checkVote } from "../site/js/poll/ballot.js";
import { json, fail, Refused, refusal, limit, readEnvelope, LiveObject, zkVerify, MAX_PROOF_BYTES, MAX_PROOF_TEXT, PROOF_HEADERS } from "./common.js";

// Bits of work each action needs. A room's state carries them, and so does
// the answer that a room does not exist yet, for whoever is about to make it.
export const STAMP_BITS = { create: 18, join: 14, vote: 16, remove: 10, start: 10, end: 10, ask: 10 };
const DAY = 86400;
// Days a room is kept after its last action: with nobody in it, while its list
// is open, and from then on.
// Proofs are most of what is stored, and storage on
// a free account is small, so two weeks is all a finished poll gets.
const KEEP = { empty: 1, open: 7, closed: 14 };
const PROOFS_PER_ANSWER = 16; // about 2.3 MB

// Sealed text has one exact length: ballot.js pads a name to 128 bytes and a
// question to 2048, an answer is 1, and AES-GCM adds a 12-byte nonce and a
// 16-byte tag. Only the one standard base64 spelling is taken.
const PLAIN = { name: 128, question: 2048, answer: 1 };
function isSealed(text, what) {
  const size = 12 + PLAIN[what] + 16;
  if (typeof text !== "string" || text.length !== 4 * Math.ceil(size / 3)) return false;
  try { const b = fromB64(text); return b.length === size && toB64(b) === text; } catch { return false; }
}

const NO_ROOM = "There is no room with that id.";

// ---------------------------------------------------------------- the Worker's side
// Everything that can be refused without the room is refused here, so junk
// never wakes a room's object.
export async function toRoom(request, env) {
  try { return await route(request, env); } catch (err) { return refusal(err); }
}

async function route(request, env) {
  const url = new URL(request.url), id = url.searchParams.get("id");
  if (!/^[0-9a-f]{32}$/.test(id || "")) throw new Refused(400, "Give a room id as 32 hex characters.");
  const room = () => env.ROOM.get(env.ROOM.idFromName(id));
  if (request.method === "POST" && url.pathname === "/api/room") {
    await limit(env.ROOM_POSTS, request);
    const { body, proof } = await readEnvelope(request, id, STAMP_BITS);
    if (body.kind === "create") await limit(env.ROOM_CREATES, request);
    return room().act(id, body, proof);
  }
  if (request.method !== "GET") throw new Refused(405, "Use GET, or POST to /api/room.");
  if (url.pathname === "/api/room/live") {
    if ((request.headers.get("upgrade") || "").toLowerCase() !== "websocket") throw new Refused(426, "Open this address as a WebSocket.");
    await limit(env.ROOM_SOCKETS, request);
  }
  return room().fetch(request);
}

// ---------------------------------------------------------------- the room
export class Room extends LiveObject {
  async fetch(request) {
    const url = new URL(request.url), path = url.pathname;
    try {
      if (path === "/api/room") return this.getRoom(url);
      if (path === "/api/room/live") return this.getLive();
      if (path === "/api/room/votes") return this.getVotes(url);
      if (path === "/api/room/proof") return this.getProof(url);
      if (path === "/api/room/proofs") return this.getProofs(url);
      return fail(404, "No such endpoint.");
    } catch (err) { return refusal(err); }
  }

  // One action whose shape, room and stamp the Worker has checked.
  async act(id, body, proof) {
    try {
      switch (body.kind) {
        case "create": return await this.create(body);
        case "join": return await this.join(body);
        case "vote": return await this.vote(id, body, proof);
        case "remove": return await this.remove(body);
        case "start": return await this.start(body);
        case "end": return await this.end(body);
        case "ask": return await this.ask(body);
      }
    } catch (err) { return refusal(err); }
  }

  // ------------------------------------------------------------ storage
  createTables() {
    this.sql.exec(`CREATE TABLE room (host TEXT NOT NULL, pass TEXT NOT NULL, size INTEGER, started INTEGER NOT NULL, v INTEGER NOT NULL, expires INTEGER NOT NULL)`);
    this.sql.exec(`CREATE TABLE member (n INTEGER PRIMARY KEY, name TEXT NOT NULL, cms TEXT NOT NULL)`);
    // `root` is empty until the poll opens; `votes` is only a count, and stays
    // when the votes themselves are withheld
    this.sql.exec(`CREATE TABLE poll (slot INTEGER PRIMARY KEY, sealed TEXT NOT NULL, root TEXT, votes INTEGER NOT NULL, ended INTEGER NOT NULL, withheld INTEGER NOT NULL)`);
    // SQLite numbers the rows of a normal table as they arrive, which would
    // keep the order of the votes. This table has no such number. (It cannot
    // help with Cloudflare's own recovery log, which can take an object back
    // to any moment of the last 30 days.)
    this.sql.exec(`CREATE TABLE vote (slot INTEGER NOT NULL, code TEXT NOT NULL, box TEXT NOT NULL, proof BLOB NOT NULL, PRIMARY KEY (slot, code)) WITHOUT ROWID`);
  }
  room() {
    if (!this.exists()) throw new Refused(404, NO_ROOM);
    return this.sql.exec(`SELECT host, pass, size, started, v, expires FROM room`).one();
  }
  members() { return this.sql.exec(`SELECT name, cms FROM member ORDER BY n`).toArray().map((m) => ({ name: m.name, cms: JSON.parse(m.cms) })); }
  memberCount() { return this.sql.exec(`SELECT COUNT(*) AS n FROM member`).one().n; }
  poll(slot) {
    const rows = this.sql.exec(`SELECT slot, sealed, root, votes, ended, withheld FROM poll WHERE slot = ?`, slot).toArray();
    if (!rows.length) throw new Refused(404, "There is no poll in that slot.");
    return rows[0];
  }
  lastPoll() { return this.sql.exec(`SELECT slot, root, votes, ended FROM poll ORDER BY slot DESC LIMIT 1`).one(); }

  // Every change to a room goes through here: all of it happens, or none.
  // `news` says what the open pages hear of it besides the new version.
  // The alarm is a write of its own, so it is only moved when the day changes.
  async change(work, news = () => ({})) {
    let expires, before;
    this.ctx.storage.transactionSync(() => {
      work();
      before = this.room().expires;
      expires = this.nextExpiry();
      this.sql.exec(`UPDATE room SET v = v + 1, expires = ?`, expires);
    });
    const { v } = this.room();
    this.tell({ v, ...news() });
    if (expires !== before) await this.ctx.storage.setAlarm(expires * 1000);
    return json({ ok: true, v });
  }

  // A whole day, because the exact time would tell when the last vote came in.
  nextExpiry() {
    const keep = this.room().started ? KEEP.closed : this.memberCount() ? KEEP.open : KEEP.empty;
    return (Math.floor(Date.now() / 1000 / DAY) + keep + 1) * DAY;
  }

  async alarm() {
    if (!this.exists()) return;
    const due = this.room().expires * 1000;
    if (Date.now() < due) return this.ctx.storage.setAlarm(due);
    await this.deleteRoom();
  }

  // ------------------------------------------------------------ reading
  getRoom(url) {
    if (!this.exists()) return json({ ok: false, error: NO_ROOM, stampBits: STAMP_BITS }, 404);
    const room = this.room();
    if (url.searchParams.get("v") === String(room.v)) return json({ ok: true, v: room.v, same: true });
    const polls = this.sql.exec(`SELECT sealed, votes, ended, withheld FROM poll ORDER BY slot`).toArray();
    return json({
      ok: true, v: room.v, size: room.size, started: !!room.started, invited: this.invited(), members: this.members(),
      polls: polls.map((p) => ({ sealed: p.sealed, votes: p.votes, ended: !!p.ended, withheld: !!p.withheld })),
      expires: room.expires, stampBits: STAMP_BITS,
    });
  }

  // Votes and proofs are public once the poll has ended, and to nobody before.
  // A poll that ended with too few votes has none left to show.
  endedSlot(url) {
    this.room();
    const slot = url.searchParams.get("slot") || "";
    if (!/^\d{1,2}$/.test(slot)) throw new Refused(400, "Give a poll's slot as a number.");
    const poll = this.poll(Number(slot));
    if (!poll.ended) throw new Refused(403, "This poll has not ended. Its votes are published when it does.");
    if (poll.withheld) throw new Refused(403, "This poll ended with too few votes to publish.");
    return poll.slot;
  }
  getVotes(url) {
    const slot = this.endedSlot(url);
    return json({ ok: true, slot, votes: this.sql.exec(`SELECT code, box FROM vote WHERE slot = ? ORDER BY code`, slot).toArray() });
  }
  getProof(url) {
    const slot = this.endedSlot(url), code = url.searchParams.get("code");
    if (!is32(code)) throw new Refused(400, "Give a vote's code as 64 hex characters.");
    const rows = this.sql.exec(`SELECT proof FROM vote WHERE slot = ? AND code = ?`, slot, code).toArray();
    if (!rows.length) throw new Refused(404, "There is no vote with that code.");
    return new Response(rows[0].proof, { headers: PROOF_HEADERS });
  }
  // Many proofs in one answer, in order of code: for each its length, as four
  // bytes with the highest first, and then the proof.
  getProofs(url) {
    const slot = this.endedSlot(url), from = url.searchParams.get("from") || "0";
    if (!/^\d{1,3}$/.test(from)) throw new Refused(400, "from is the number of proofs to skip.");
    const rows = this.sql.exec(`SELECT proof FROM vote WHERE slot = ? ORDER BY code LIMIT ? OFFSET ?`, slot, PROOFS_PER_ANSWER, Number(from)).toArray();
    const out = new Uint8Array(rows.reduce((n, { proof }) => n + 4 + proof.byteLength, 0)), view = new DataView(out.buffer);
    let at = 0;
    for (const { proof } of rows) {
      view.setUint32(at, proof.byteLength);
      out.set(new Uint8Array(proof), at + 4);
      at += 4 + proof.byteLength;
    }
    return new Response(out, { headers: PROOF_HEADERS });
  }

  // ------------------------------------------------------------ writing
  create({ host, pass, size, sealed, invites = null }) {
    if (!is32(host)) throw new Refused(400, "A room needs the hash of its host's key, as 64 hex characters.");
    if (!is32(pass)) throw new Refused(400, "A room needs the hash of its pass, as 64 hex characters.");
    if (size !== null && !(Number.isInteger(size) && size >= MIN_PEOPLE && size <= MAX_PEOPLE)) throw new Refused(400, "size is a number from " + MIN_PEOPLE + " to " + MAX_PEOPLE + ", or null.");
    if (!isSealed(sealed, "question")) throw new Refused(400, "The sealed question is malformed.");
    if (invites !== null) this.checkInvites(invites, size, pass);
    if (this.exists()) throw new Refused(409, "There is already a room with that id.");
    return this.change(() => {
      this.createTables();
      this.sql.exec(`INSERT INTO room (host, pass, size, started, v, expires) VALUES (?, ?, ?, 0, 0, 0)`, host, pass, size);
      this.addPoll(0, sealed);
      if (invites) this.addInvites(invites);
    });
  }
  // One invitation for each person, and none that everybody in the room has.
  checkInvites(invites, size, pass) {
    if (!Array.isArray(invites) || invites.length < MIN_PEOPLE || invites.length > MAX_PEOPLE || !invites.every(is32)) throw new Refused(400, "invites are " + MIN_PEOPLE + " to " + MAX_PEOPLE + " hashes, each 64 hex characters, or null.");
    if (new Set(invites).size !== invites.length || invites.includes(pass)) throw new Refused(400, "Every invitation must be different, also from the room's pass.");
    if (size !== invites.length) throw new Refused(400, "size must be the number of invitations.");
  }

  // Only someone with the link can join: the token is made from its secret,
  // and the room holds the token's hash. Where there are personal invitations,
  // it takes one that nobody on the list has used.
  admit(token, room) {
    const hash = is32(token) ? passOf(token) : "";
    if (!this.hasTable("invite")) {
      if (hash !== room.pass) throw new Refused(403, "Only someone with the link can join this room.");
      return null;
    }
    const invite = this.invite(hash);
    if (!invite) throw new Refused(403, "Only someone with a personal invitation can join this room.");
    if (invite.n !== null) throw new Refused(409, "This invitation has already been used.");
    return hash;
  }

  // The last person to join a room of an agreed size closes its list.
  join({ name, cms, token }) {
    const room = this.room(), invitation = this.admit(token, room);
    if (room.started) throw new Refused(409, "The list is closed. Nobody can join any more.");
    if (!isSealed(name, "name")) throw new Refused(400, "The sealed name is malformed.");
    if (!Array.isArray(cms) || cms.length !== SLOTS || !cms.every(is32)) throw new Refused(400, "Joining takes " + SLOTS + " commitments, each 64 hex characters.");
    if (new Set(cms).size !== SLOTS) throw new Refused(400, "The same commitment appears twice.");
    const count = this.memberCount();
    if (count >= MAX_PEOPLE) throw new Refused(409, "The list is full.");
    const taken = new Set(this.members().flatMap((m) => m.cms));
    if (cms.some((cm) => taken.has(cm))) throw new Refused(409, "A commitment is already on the list.");
    return this.change(() => {
      const { n } = this.sql.exec(`INSERT INTO member (name, cms) VALUES (?, ?) RETURNING n`, name, JSON.stringify(cms)).one();
      if (invitation) this.sql.exec(`UPDATE invite SET n = ? WHERE hash = ?`, n, invitation);
      if (count + 1 === room.size) this.closeList();
    }, () => ({ started: !!this.room().started, invited: this.invited(), member: { name, cms } }));
  }

  // `room` must have been made by whoever holds this key. Only its hash is
  // stored, and only hashes are compared.
  hosted(key) {
    const room = this.room();
    if (!is32(key) || hostHash(key) !== room.host) throw new Refused(403, "Only whoever made this room can do that.");
    return room;
  }

  // Until the first poll ends, taking somebody off a closed list opens it
  // again and deletes the votes so far: they were proved against the old list
  // and no longer fit. Without this, one person who joins to spoil the list
  // and votes at once could not be removed any more. Their invitation, if they
  // had one, can be used again.
  remove({ key, cm }) {
    const { started } = this.hosted(key), first = this.lastPoll();
    if (started && (first.slot > 0 || first.ended)) throw new Refused(409, "The first poll is over. Nobody can be taken off the list any more.");
    if (!is32(cm)) throw new Refused(400, "Name the person by their first commitment.");
    const found = this.sql.exec(`SELECT n, cms FROM member`).toArray().find((m) => JSON.parse(m.cms)[0] === cm);
    if (!found) throw new Refused(404, "That person is not on the list.");
    return this.change(() => {
      this.sql.exec(`DELETE FROM member WHERE n = ?`, found.n);
      if (this.hasTable("invite")) this.sql.exec(`UPDATE invite SET n = NULL WHERE n = ?`, found.n);
      if (started) this.reopenList();
    });
  }

  // `v` is the version of the room its host was looking at, so that nobody
  // closes a list they have not seen, or closes it again by a late repeat.
  start({ key, v }) {
    const room = this.hosted(key);
    if (room.started) throw new Refused(409, "The list is already closed.");
    if (v !== undefined && v !== room.v) throw new Refused(409, "The list has changed. Look at it again before you close it.");
    if (this.memberCount() < MIN_PEOPLE) throw new Refused(409, "A poll needs at least " + MIN_PEOPLE + " people.");
    return this.change(() => this.closeList());
  }

  // Few votes and a host who knows who cast them would give the answers away,
  // so below the quorum the votes are deleted, not published. `end` and `ask`
  // name their slot, so that one sent twice cannot act on the next poll.
  end({ key, slot }) {
    this.hosted(key);
    const poll = this.lastPoll();
    if (!poll.root || poll.ended) throw new Refused(409, "No poll is open.");
    if (slot !== poll.slot) throw new Refused(409, "That is not the poll that is open.");
    const withheld = poll.votes < quorum(this.memberCount());
    return this.change(() => {
      if (withheld) this.sql.exec(`DELETE FROM vote WHERE slot = ?`, poll.slot);
      this.sql.exec(`UPDATE poll SET ended = 1, withheld = ? WHERE slot = ?`, withheld ? 1 : 0, poll.slot);
    });
  }

  ask({ key, slot, sealed }) {
    this.hosted(key);
    if (!isSealed(sealed, "question")) throw new Refused(400, "The sealed question is malformed.");
    const last = this.lastPoll();
    if (!last.ended) throw new Refused(409, "The last poll has not ended yet.");
    if (last.slot + 1 >= SLOTS) throw new Refused(409, "This group has used all of its " + SLOTS + " ballots. Make a new room.");
    if (slot !== last.slot + 1) throw new Refused(409, "That is not the next free slot.");
    return this.change(() => { this.addPoll(slot, sealed); this.openPoll(slot); });
  }

  addPoll(slot, sealed) { this.sql.exec(`INSERT INTO poll (slot, sealed, root, votes, ended, withheld) VALUES (?, ?, NULL, 0, 0, 0)`, slot, sealed); }
  closeList() {
    this.sql.exec(`UPDATE room SET started = 1`);
    this.openPoll(0);
  }
  reopenList() {
    this.sql.exec(`UPDATE room SET started = 0`);
    this.sql.exec(`DELETE FROM vote WHERE slot = 0`);
    this.sql.exec(`UPDATE poll SET root = NULL, votes = 0 WHERE slot = 0`);
  }
  // Work out the root of this slot's list once, and keep it: every vote is
  // checked against it. A path from the first leaf ends in the same root as
  // the append-only tree and takes a twentieth of the hashing.
  openPoll(slot) {
    this.sql.exec(`UPDATE poll SET root = ? WHERE slot = ?`, merklePath(ballotList(this.members(), slot), 0).root, slot);
  }

  // Cheap checks first, the proof last. The last vote ends the poll. The
  // token says only that the voter has the link: everyone's is the same. A
  // personal one would say whose vote it is, so it is never taken.
  vote(id, { slot, code, box, token }, proofText) {
    const { pass } = this.room(), hash = is32(token) ? passOf(token) : "";
    if (this.invite(hash)) throw new Refused(403, "Vote with the token everyone in the room shares, never with a personal invitation: that would show whose vote it is.");
    if (hash !== pass) throw new Refused(403, "Only someone with the link can vote.");
    if (!Number.isInteger(slot) || slot < 0 || slot >= SLOTS) throw new Refused(400, "Give a poll's slot as a number.");
    if (!is32(code)) throw new Refused(400, "A vote needs its one-time code, as 64 hex characters.");
    if (!isSealed(box, "answer")) throw new Refused(400, "The sealed answer is malformed.");
    const poll = this.poll(slot);
    if (!poll.root) throw new Refused(409, "Voting starts when the list is closed.");
    if (poll.ended) throw new Refused(409, "This poll has ended.");
    if (this.sql.exec(`SELECT 1 FROM vote WHERE slot = ? AND code = ?`, slot, code).toArray().length) throw new Refused(409, "This ballot has already been used.");
    const proof = this.checkProof(id, poll, { code, box }, proofText);
    return this.change(() => {
      this.sql.exec(`INSERT INTO vote (slot, code, box, proof) VALUES (?, ?, ?, ?)`, slot, code, box, proof);
      this.sql.exec(`UPDATE poll SET votes = votes + 1, ended = (votes + 1 >= ?) WHERE slot = ?`, this.memberCount(), slot);
    }, () => { const { votes, ended, withheld } = this.poll(slot); return { slot, votes, ended: !!ended, withheld: !!withheld }; });
  }

  checkProof(id, poll, vote, text) {
    let proof = null;
    try { if (typeof text === "string" && text.length <= MAX_PROOF_TEXT) proof = fromB64(text); } catch { /* refused below */ }
    if (!proof || !proof.length || proof.length > MAX_PROOF_BYTES) throw new Refused(400, "The proof is not base64 of a proof.");
    if (!checkVote({ verify: zkVerify }, id, poll.slot, poll.root, poll.sealed, vote, proof)) throw new Refused(403, "The proof does not verify.");
    return proof;
  }
}
