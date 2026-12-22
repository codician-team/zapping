// One person's side of "nobody goes first": what this device holds, what it
// may do next, and the talking to the server. No page code. Made like
// ../poll/room.js.
//
// The ballot a person signs with lives in this browser's storage and nowhere
// else. Whatever must survive a closed tab is saved before it is sent.
//
// Signing and not signing are to look the same to whoever watches the network,
// or looks over a shoulder: both are written down here in the same shape, make
// a proof, send the same number of bytes, get the same answer or refusal and
// look at the room again afterwards. Either is final. That ends when the names
// open: whoever adds theirs then does it in public.
import * as B from "../poll/ballot.js";
import * as R from "./rules.js";
import { hex, unhex, toB64 } from "../core.js";
import { random32 } from "../member.js";
import { stamp } from "../ui.js";
import { proveApart, verifier } from "../poll/room.js";

const KEY = "zapping.first.v1";
const all = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
export const known = () => Object.entries(all()).map(([secret, r]) => ({ secret, ...r })).sort((a, b) => b.at - a.at);
export function forget(secret) { const x = all(); delete x[secret]; localStorage.setItem(KEY, JSON.stringify(x)); }

// ---------------------------------------------------------------- the server
const midnight = () => { const d = new Date(); d.setUTCHours(24, 0, 0, 0); return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); };
async function answer(res) {
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); }
  // Cloudflare's own page for a free account that has done its day's work
  catch { data = { ok: false, error: /1027/.test(text) ? "So many people are using this today that the free hosting is used up. It starts again at " + midnight() + ", your time. Nothing you sent was counted." : "The server did not answer properly." }; }
  if (!res.ok || !data.ok) throw Object.assign(new Error(data.error || "The server refused."), { status: res.status });
  return data;
}
export function remote(id) {
  const at = "/api/first/" + id;
  // signatures of an open room from the `from`-th on, sixteen to a request
  const read = async (path, from, count) => {
    const out = [];
    while (from + out.length < count) {
      const res = await fetch(at + path + "?from=" + (from + out.length)), had = out.length;
      if (!res.ok) await answer(res);
      const bytes = new Uint8Array(await res.arrayBuffer()), view = new DataView(bytes.buffer);
      for (let o = 0; o + 36 <= bytes.length;) { const n = view.getUint32(o + 32); out.push({ code: hex(bytes.subarray(o, o + 32)), proof: bytes.slice(o + 36, o + 36 + n) }); o += 36 + n; }
      if (out.length === had) break;
    }
    return out;
  };
  return {
    state: async (v) => answer(await fetch(at + (v ? "?v=" + v : ""))),
    signatures: (count) => read("/signatures", 0, count), // the ones that opened it
    later: (from, count) => read("/later", from, count), // and the ones added since
    live: () => new WebSocket(new URL(at + "/live", location.href.replace(/^http/, "ws"))),
    async post(fields, proof) {
      const body = JSON.stringify({ room: id, ...fields }), { nonce } = await stamp(body, R.STAMP_BITS[fields.kind]);
      return answer(await fetch(at, { method: "POST", headers: { "content-type": "application/json" }, body: proof ? R.fill(body, nonce, toB64(proof)) : JSON.stringify({ body, nonce }) }));
    },
  };
}

// ---------------------------------------------------------------- the room
const blankSlate = () => ({ at: Date.now(), host: null, name: "", ballots: null, cards: [], seen: {}, cast: null, signed: false, declined: false });

export class Signing {
  // `secret` is null for whoever is about to write a statement: the link is
  // made from it. `keep: false` is for practice: nothing is written to storage.
  constructor(secret, { server = null, prove = proveApart, checker = null, keep = true, invitation = null, now = Date.now } = {}) {
    this.invitation = invitation; this.checker = checker; this.now = now; this.prove = prove; this.keep = keep;
    this.given = server; this.listeners = new Set(); this.sending = null;
    this.state = null; this.statement = null; this.people = []; this.faults = []; this.changes = []; this.twins = []; this.seal = null;
    // the signatures read so far, and which of them were found good
    this.first = null; this.later = []; this.held = new Map(); this.doubt = false; this.shown = false;
    this.become(secret);
  }
  become(secret) {
    this.secret = secret; this.id = secret && B.roomId(secret);
    this.server = this.given || (secret && remote(this.id));
    this.me = (this.keep && secret && all()[secret]) || blankSlate();
  }
  on(fn) { this.listeners.add(fn); }
  tell() { this.listeners.forEach((fn) => fn(this)); }
  // Change what this device remembers. It starts from what is stored now, not
  // from what this tab last saw: another tab may have signed meanwhile.
  update(change) {
    if (!this.keep) { change(this.me); return; }
    const x = all(), me = x[this.secret] || this.me;
    change(me); x[this.secret] = this.me = me;
    try { localStorage.setItem(KEY, JSON.stringify(x)); }
    catch { throw new Error("This browser does not let the page store what you sign with. Leave private browsing, or use another browser."); }
  }
  reload() { if (this.keep) this.me = all()[this.secret] || this.me; }
  link(origin = location.origin) { return origin + "/first/#" + B.secretToText(this.secret); }

  // the invitation this device may use, if people join by invitation
  get mine() { return this.invitation || (this.me.invites ? this.me.invites[0].code : null); }
  get uninvited() { return !!(this.state && this.state.invited) && !this.mine; }
  linkFor(i, origin = location.origin) { return origin + "/first/#" + B.inviteText(this.secret, i.code, i.name); }

  get entry() { const b = this.me.ballots; return b ? this.people.find((p) => p.cms[0] === b[0].commitment) || null : null; }
  get joined() { return !!this.entry; }
  get isHost() { return !!this.me.host; }
  // the host has stopped all joining and leaving, to look at the list
  get locked() { return !!this.state && this.state.state === "locked"; }
  // someone who was on the list, did not leave, and is not on it any more
  get removed() { return !!this.me.listed && !this.joined; }
  // A choice that was sent but never confirmed, whichever it was. resend()
  // sends the same one again, which is safe: it cannot count twice.
  get unsure() { return !!this.me.cast && !this.me.cast.sent; }
  // where this person stands, in one word
  get stage() {
    const s = this.state;
    if (!s) return "loading";
    if (s.state === "open" || s.state === "expired") return s.state;
    if (s.state === "joining" || s.state === "locked") return this.joined ? "waiting" : "joining";
    if (!this.joined) return "outside";
    return this.me.signed ? "signed" : "signing";
  }
  // Whether this person can still add their name to those that are open. Not
  // where the first signatures did not hold: then it may not be open at all.
  get canAdd() {
    const s = this.state, { ballots, signed } = this.me;
    return !!s && s.state === "open" && this.joined && !signed && !!ballots[0].seed && !this.faults.length && !this.doubt && !this.shown && this.now() < s.addUntil;
  }

  async refresh() {
    const s = await this.server.state(this.state ? this.state.v : 0);
    if (s.same) { this.tidy(); return false; }
    await this.take(s);
    return true;
  }
  // A short message about one change: applied here if it is the next one,
  // otherwise the whole room is fetched.
  async hear(m) {
    const s = this.state;
    if (!s || !m || typeof m.v !== "number" || m.v <= s.v) return;
    if (m.v === s.v + 1 && m.member) return this.take({ ...s, v: m.v, members: [...s.members, m.member].sort((a, b) => (a.cm < b.cm ? -1 : 1)), ...(m.invited ? { invited: m.invited } : {}) });
    if (m.v === s.v + 1 && typeof m.later === "number") return this.take({ ...s, v: m.v, later: m.later });
    await this.refresh();
  }
  async take(s) {
    if (this.state && s.v < this.state.v) return; // an older answer that came late
    const { people, gone, statement, faults, changes, twins } = await R.check(this.secret, s);
    if (this.state && s.v < this.state.v) return; // a newer one came while this was read
    this.reload();
    const { ballots, cards, seen = {} } = this.me, own = ballots && s.members.find((m) => m.cm === ballots[0].commitment);
    // What only somebody with the link and the server together could do.
    if (own && !cards.includes(own.card)) faults.push("Your own entry on the list is not as you made it.");
    // Whoever this device has seen on the list is there still, was taken off on
    // record, or has left, which only they can show. A server that hides that
    // the host took somebody off is found out by those who were here.
    const left = s.left.filter(({ cm, key }) => (seen[cm] && R.hasLeft(seen[cm].exit, key)) || (ballots && ballots[0].exit === key)), there = new Set([...people, ...gone, ...left].map((p) => p.cm)), lost = Object.entries(seen).map(([cm, was]) => ({ cm, ...was })).filter((p) => !there.has(p.cm));
    for (const { name } of lost) faults.push("“" + name + "” was on the list before, and the server does not say what became of them.");
    this.changes = changes;
    this.people = people.map(({ name, cm }) => ({ name, cms: [cm], me: !!own && cm === own.cm }));
    this.statement = statement; this.faults = faults; this.twins = twins; this.state = s;
    this.seal = people.length ? R.listRoot(s.members) : null;
    this.remember(Object.fromEntries([...people, ...lost].filter((p) => p.name).map(({ cm, name, exit }) => [cm, { name, exit }])));
    // An entry is used once. Whoever comes back does so with a new ballot.
    if (ballots && [...gone, ...left].some((p) => p.cm === ballots[0].commitment)) this.update((m) => { m.ballots = null; if (left.some((p) => p.cm === ballots[0].commitment)) m.listed = false; });
    this.tidy();
    this.tell();
  }
  // Only while people come and go, and for those who take part: somebody who
  // only looked leaves nothing in this browser.
  remember(seen) {
    if (!R.undecided(this.state)) seen = {};
    if (JSON.stringify(seen) === JSON.stringify(this.me.seen || {})) return;
    if (this.me.host || this.me.ballots) this.update((m) => { m.seen = seen; }); else this.me.seen = seen;
  }
  // Drop what no longer matters and could show what this person did. If too
  // few signed, nobody is to find out who did, so not from this device either.
  tidy() {
    const { state, addUntil } = this.state, { me } = this, seed = me.ballots && me.ballots[0].seed;
    if (this.joined && !me.listed) this.update((m) => { m.listed = true; });
    if (state === "expired" && (me.cast || me.signed || me.declined || seed)) this.update((m) => { m.cast = null; m.signed = m.declined = false; if (m.ballots) delete m.ballots[0].seed; });
    // Whoever has not signed needs their ballot for as long as they can add their name.
    const over = state === "open" && (me.signed || this.now() >= addUntil), blank = me.cast && me.cast.kind === "skip";
    if (state === "open" && (me.declined || blank || (seed && over))) this.update((m) => { m.declined = false; if (blank) m.cast = null; if (m.ballots && over) delete m.ballots[0].seed; });
  }

  // `until` is a time in milliseconds, one hour to 14 days away. `invites` are
  // the names of the others, who each get a link of their own, and `me` is the
  // name of whoever starts it, whose link is the first of me.invites. Every try
  // makes a link of its own, so use link() only after this.
  async create({ text, k, until, size = null, invites = null, me: name = "" }) {
    if (invites && !B.looks(name)) throw new Error("Write your own name too. Your link is for one name, like everybody's.");
    const late = R.deadlineFault(until, Date.now()), made = invites && [name, ...invites].map((name) => ({ name, code: B.newSecret() }));
    if (late) throw new Error(late);
    if (made && made.length > R.MAX_PEOPLE) throw new Error("At most " + R.MAX_PEOPLE + " people can join.");
    if ((made ? made.length : size || R.MAX_PEOPLE) < k) throw new Error("Fewer people can join than must sign.");
    const { secret, sealed } = await R.writeStatement({ text, k, until });
    this.become(secret);
    this.update((me) => { me.host = random32(); if (made) me.invites = made; });
    const seats = made && made.map((i) => R.seatOf(B.inviteToken(secret, i.code), R.whoOf(secret, i.name))).sort();
    try { await this.server.post({ kind: "create", room: this.id, host: B.hostHash(this.me.host), pass: B.passHash(secret), size: made ? made.length : size || null, sealed, k, until, invites: seats }); }
    catch (err) {
      // Nobody else can make a room for this secret: if there is one, it arrived.
      await this.refresh().catch(() => {});
      if (!this.state) { if (this.keep) forget(secret); throw err; }
    }
    await this.refresh();
  }
  // The ballot is made once and kept. If the answer gets lost, the next try
  // sends the same one, and finding it on the list is success. With a personal
  // link the name is the one it was made for.
  async join(name) {
    await this.refresh();
    if (this.joined) return;
    if (!this.statement) throw new Error("The statement cannot be read, or is not the one this link was made for. There is nothing to join.");
    const same = this.people.find((p) => p.name && B.looks(p.name) === B.looks(name) && B.looks(name));
    if (same) throw new Error("There is already a " + same.name + " on the list. Add something, so the others can tell you apart.");
    const { ballot, request } = await R.join(this.secret, name, { ballot: this.me.ballots && this.me.ballots[0], invitation: this.mine });
    this.update((me) => { me.name = name; me.ballots = [ballot]; me.cards = [...new Set([...me.cards, request.card])]; });
    try { await this.server.post({ kind: "join", ...request }); }
    catch (err) { await this.refresh().catch(() => {}); if (!this.joined) throw err; }
    await this.refresh();
  }
  // Until the host locks the list, people can take themselves off. No name stays.
  async leave() {
    if (this.stage !== "waiting") return;
    try { await this.server.post({ kind: "leave", ...R.leaving(this.me.ballots[0]) }); }
    catch (err) { await this.refresh().catch(() => {}); if (this.joined) throw err; }
    await this.refresh();
  }
  async remove(...cms) { await this.server.post({ kind: "remove", key: this.me.host, cms }); await this.refresh(); }
  // All entries that nobody can read, in one step.
  async removeUnreadable() { const cms = this.people.filter((p) => p.name === null).map((p) => p.cms[0]); if (cms.length) await this.remove(...cms); }
  // In two steps: lock() makes the list hold still, for its host to look at.
  // Then close() is for good, and people can sign; unlock() lets them come and
  // go again.
  lock() { return this.move("lock", "locked"); }
  unlock() { return this.move("unlock", "joining"); }
  async close() {
    const { state, statement, people, faults } = this;
    if (state.state === "joining") throw new Error("Lock the list first, and look at it. Then close it.");
    if (state.state !== "locked") return;
    if (faults.length) throw new Error(faults.join(" "));
    if (people.length < statement.k) throw new Error("The list needs at least " + statement.k + " people, because " + statement.k + " must sign. " + people.length + (people.length === 1 ? " is" : " are") + " on it.");
    await this.move("close", "signing", { v: state.v, tags: R.tagsOf(await R.readPeople(this.secret, state.members)) });
  }
  // A step of the host's. If its answer is lost, the room shows whether it came.
  async move(kind, to, fields = {}) {
    try { await this.server.post({ kind, key: this.me.host, ...fields }); }
    catch (err) { await this.refresh().catch(() => {}); if (this.state.state !== to) throw err; }
    await this.refresh();
  }

  // Sign, or send a blank. The first choice is final, and the other does
  // nothing after it, until the names are open: then sign() adds this person's,
  // for everybody to see at once.
  sign() { return this.once(() => this.choose("sign")); }
  decline() { return this.once(() => this.choose("skip")); }
  // The same choice again, after no answer came. If it has opened meanwhile,
  // only a name that was to be added in public is: whoever chose before the
  // opening finds out from reveal() what became of it, and is asked again.
  resend() { return this.once(() => (!this.unsure ? null : this.stage !== "open" ? this.send() : this.me.cast.kind === "add" ? this.add() : null)); }
  // Asking twice at the same time sends once.
  once(work) { return this.sending || (this.sending = (async () => work())().finally(() => { this.sending = null; this.tell(); })); }

  async choose(kind) {
    this.reload();
    if (this.canAdd) return kind === "sign" ? this.add() : undefined;
    if (this.stage !== "signing" || this.me.cast) return;
    if (this.faults.length) throw new Error(this.faults.join(" "));
    const blank = kind === "skip", message = R.contract(this.id, this.state);
    // Written down before anything is sent, so that no answer that is lost, and
    // no page that is closed, makes the two look different.
    this.update((me) => { me.cast = { kind, code: R.codeOf(this.id, me.ballots[0].seed, blank), message: hex(blank ? R.blankContract(message) : message), sent: false }; });
    await this.send(true);
  }
  async send(first = false) {
    this.reload();
    const { cast, ballots } = this.me, blank = cast.kind === "skip";
    if (this.stage !== "signing") return;
    if (this.faults.length) throw new Error(this.faults.join(" "));
    try {
      const proof = await this.prove(R.toProve(this.id, this.state.members, ballots[0].seed, unhex(cast.message), blank));
      await this.server.post({ kind: cast.kind, code: cast.code, token: B.joinToken(this.secret) }, proof);
    } catch (err) {
      // Refused, so this one was not counted. An earlier one may have been.
      if (first && err.status >= 400 && err.status < 500) this.update((me) => { me.cast = null; });
      await this.refresh().catch(() => {});
      throw err;
    }
    this.update((me) => { if (me.cast) { me.cast.sent = true; me[blank ? "declined" : "signed"] = true; } }); // unless it ended meanwhile
    await this.refresh().catch(() => {});
  }

  // Add a name to those that are open. First this device checks that they are:
  // a server that only says so could have a name shown that was to stay sealed.
  async add() {
    const r = await this.reveal();
    if (r.mine) return; // an earlier try arrived after all
    if (!r.ok) throw new Error(r.problems.join(" "));
    if (!this.canAdd) return;
    const { state } = this, seed = this.me.ballots[0].seed, code = R.codeOf(this.id, seed), message = R.lateContract(R.contract(this.id, state));
    const proof = await this.prove(R.toProve(this.id, state.members, seed, message));
    this.update((me) => { me.cast = { kind: "add", code, message: hex(message), sent: false }; });
    try { await this.server.post({ kind: "add", code, token: B.joinToken(this.secret) }, proof); }
    catch (err) {
      if (err.status >= 400 && err.status < 500) this.update((me) => { me.cast = null; });
      await this.refresh().catch(() => {});
      throw err;
    }
    this.update((me) => { me.cast.sent = true; me.signed = true; });
    await this.refresh().catch(() => {});
  }

  // Once it is open: check every signature here, and read the names. It can be
  // called again after a change, and then fetches and checks only what is new.
  // `sealed` is what the server holds, for the page to show.
  async reveal(onStep) {
    if (this.stage !== "open") throw new Error("The names have not opened.");
    this.reload();
    const s = this.state, zk = this.checker || await verifier(), first = this.first || await this.server.signatures(s.k), had = this.later;
    const later = s.later > had.length ? [...had, ...await this.server.later(had.length, s.later)] : had;
    const r = await R.open(zk, this.secret, s, { first, later }, { mine: this.me.cast, held: this.held, onStep });
    this.doubt = !r.first.length;
    if (!this.doubt) this.first = first;
    if (r.ok && later.length > this.later.length) this.later = later;
    // Whatever was unsure is settled now: it is there, or it never arrived.
    if (!this.doubt && this.unsure) { this.update((me) => { if (r.mine) { me.cast.sent = true; me.signed = true; } else me.cast = null; }); this.tidy(); }
    // The proofs cannot show this: that this person is named and did not sign.
    // Where the storage was cleared, the device does not know who it was. Where
    // it was copied, they may have signed on the other one.
    this.shown = this.joined && r.signers.some((x) => x.cm === this.entry.cms[0]);
    if (this.shown && !this.me.cast && !this.me.signed) { r.ok = false; r.problems.push("Your name is shown, but this device did not sign. Unless you signed or tried to somewhere, tell the others."); }
    return { ...r, sealed: { statement: s.sealed, cards: s.members.map((m) => m.card), codes: first.map((x) => x.code), later: later.map((x) => x.code) } };
  }
}

// ---------------------------------------------------------------- practice
// The server's rules, in this tab, with pretend friends: the same checks as
// worker/first.js, the same proofs, nothing sent. It holds one room, the one
// that is made first. `now` lets a test move time.
export function pretendServer(checker = null, now = Date.now) {
  let room = null, members = [];
  const gone = [], left = [], seats = new Map(), signatures = new Map(), later = new Map(), sorted = (list) => [...list].sort((a, b) => (a.cm < b.cm ? -1 : 1));
  const seat = () => (seats.size ? (hash) => { const s = seats.get(hash); return s && { taken: !!s.cm, uses: s.uses }; } : null);
  const changed = () => { room.v++; return { ok: true, v: room.v }; };
  const no = (status, words) => { throw Object.assign(new Error(words), { status }); };
  const current = () => {
    if (!room) no(404, "There is nothing with that id.");
    if (R.overdue(room, now())) { signatures.clear(); room.state = "expired"; changed(); }
    return room;
  };
  const takeOff = (cm) => {
    const { card, blank, exit } = members.find((m) => m.cm === cm);
    members = members.filter((m) => m.cm !== cm);
    for (const s of seats.values()) if (s.cm === cm) s.cm = null;
    return { card, cm, blank, exit };
  };
  return {
    async state(seen) {
      const { v, sealed, k, until, size, state, tags, addUntil } = current();
      if (seen === v) return { ok: true, v, same: true };
      return structuredClone({ ok: true, v, sealed, k, until, size, state, closed: !!tags, members: sorted(members), gone: sorted(gone), left: sorted(left), tags, invited: seats.size ? { total: seats.size, used: [...seats.values()].filter((s) => s.cm).length } : null, addUntil, later: later.size, expires: 0 });
    },
    async signatures() {
      if (current().state !== "open") no(403, "The names have not opened.");
      return [...signatures].map(([code, { proof }]) => ({ code, proof })).sort((a, b) => (a.code < b.code ? -1 : 1));
    },
    async later(from) {
      if (current().state !== "open") no(403, "The names have not opened.");
      return [...later].map(([code, proof]) => ({ code, proof })).slice(from);
    },
    async post(body, proof) {
      const { kind, card, cm, blank, exit, key, code, tags } = body;
      if (kind === "create") {
        R.mayCreate(body, now());
        if (room) no(409, "There is already something with that id.");
        room = { id: body.room, host: body.host, pass: body.pass, size: body.size, sealed: body.sealed, k: body.k, until: body.until, state: "joining", tags: null, addUntil: null, v: 0 };
        for (const hash of body.invites || []) seats.set(hash, { cm: null, uses: 0 });
      }
      if (kind === "join") {
        const hash = R.mayJoin(current(), members, [...gone, ...left].map((m) => m.cm), body, seat());
        members.push({ card, cm, blank, exit, who: hash ? body.who : null });
        if (hash) seats.set(hash, { cm, uses: seats.get(hash).uses + 1 });
      }
      if (kind === "leave") { R.mayLeave(current(), members, body); takeOff(cm); left.push({ cm, key }); }
      if (kind === "remove") { R.mayRemove(current(), members, body); gone.push(...body.cms.map(takeOff)); }
      if (kind === "lock" || kind === "unlock") { R.mayLock(current(), body); room.state = kind === "lock" ? "locked" : "joining"; }
      if (kind === "close") {
        R.mayClose(current(), members, body);
        Object.assign(room, { state: "signing", tags }, R.closing(room.id, room, members, gone, tags));
      }
      if (kind === "sign" || kind === "skip") {
        const zk = checker || await verifier();
        R.maySign(zk, current().id, room, body, proof);
        if (!signatures.has(code)) signatures.set(code, { blank: kind === "skip", proof });
        if ([...signatures.values()].filter((x) => !x.blank).length < room.k) return { ok: true };
        for (const [c, x] of signatures) if (x.blank) signatures.delete(c);
        room.state = "open"; room.addUntil = R.addingEnds(room.until, now());
        changed();
        return { ok: true };
      }
      if (kind === "add") {
        const zk = checker || await verifier();
        R.mayAdd(zk, current().id, room, body, proof, now());
        if (signatures.has(code) || later.has(code)) return { ok: true, v: room.v };
        later.set(code, proof);
      }
      return changed();
    },
  };
}
