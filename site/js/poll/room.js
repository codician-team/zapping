// One person's side of a poll room: what this device holds, what it may do
// next, and the talking to the server. No page code.
//
// Ballots live in this browser's storage and nowhere else. Whatever must
// survive a closed tab is saved before it is sent.
import * as B from "./ballot.js";
import { toB64 } from "../core.js";
import { random32 } from "../member.js";
import { stamp } from "../ui.js";

const KEY = "zapping.polls.v1";
const BITS = { create: 18, join: 14, vote: 16, remove: 10, start: 10, end: 10, ask: 10 };
const all = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
export const known = () => Object.entries(all()).map(([secret, r]) => ({ secret, ...r })).sort((a, b) => b.at - a.at);
export function forget(secret) { const x = all(); delete x[secret]; localStorage.setItem(KEY, JSON.stringify(x)); }

// ---------------------------------------------------------------- the server
const midnight = () => { const d = new Date(); d.setUTCHours(24, 0, 0, 0); return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); };
const DAY_DONE = "So many people are using this today that the free hosting is used up. It starts again at " + midnight() + ", your time. Nothing you sent was counted.";
async function answer(res) {
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); }
  // Cloudflare's own page for a free account that has done its day's work
  catch { data = { ok: false, error: /1027/.test(text) ? DAY_DONE : "The server did not answer properly." }; }
  if (!res.ok || !data.ok) throw Object.assign(new Error(data.error || "The server refused."), { status: res.status });
  return data;
}
export function remote(id) {
  const at = (path, more = "") => path + "?id=" + id + more;
  return {
    state: async (v) => answer(await fetch(at("/api/room", v ? "&v=" + v : ""))),
    votes: async (slot) => (await answer(await fetch(at("/api/room/votes", "&slot=" + slot)))).votes,
    // every proof of a finished poll, sixteen to a request
    async proofs(slot, votes) {
      const out = new Map();
      while (out.size < votes.length) {
        const res = await fetch(at("/api/room/proofs", "&slot=" + slot + "&from=" + out.size));
        if (!res.ok) await answer(res);
        const all = new Uint8Array(await res.arrayBuffer()), view = new DataView(all.buffer), had = out.size;
        for (let o = 0; o + 4 <= all.length && out.size < votes.length;) { const n = view.getUint32(o); out.set(votes[out.size].code, all.subarray(o + 4, o + 4 + n)); o += 4 + n; }
        if (out.size === had) break;
      }
      return out;
    },
    live: () => new WebSocket(new URL(at("/api/room/live"), location.href.replace(/^http/, "ws"))),
    proof: async (slot, code) => { const r = await fetch(at("/api/room/proof", "&slot=" + slot + "&code=" + code)); return r.ok ? new Uint8Array(await r.arrayBuffer()) : null; },
    async post(fields, proof) {
      const body = JSON.stringify({ room: id, ...fields }), { nonce } = await stamp(body, BITS[fields.kind]);
      return answer(await fetch(at("/api/room"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ body, nonce, ...(proof ? { proof: toB64(proof) } : {}) }) }));
    },
  };
}

// ---------------------------------------------------------------- the prover
let worker = null, seq = 0;
const waiting = new Map();
export function proveApart(json) {
  if (!worker) {
    worker = new Worker("/js/prove-worker.js", { type: "module" });
    worker.onmessage = ({ data }) => { const w = waiting.get(data.id); waiting.delete(data.id); if (w) data.error ? w.reject(new Error(data.error)) : w.resolve(data.proof); };
    worker.onerror = (e) => { for (const w of waiting.values()) w.reject(new Error("The proof could not be made here: " + (e.message || "this browser stopped it") + ".")); waiting.clear(); worker = null; };
  }
  const id = ++seq;
  return new Promise((resolve, reject) => { waiting.set(id, { resolve, reject }); worker.postMessage({ id, json }); });
}
let zk = null;
export async function verifier() {
  if (!zk) { zk = await import("/zk/zk.js"); await zk.default(); }
  return zk;
}

// ---------------------------------------------------------------- the room
export class Room {
  // `keep: false` is for practice: nothing is written to storage
  constructor(secret, { server, prove = proveApart, checker = null, keep = true, invitation = null } = {}) {
    this.invitation = invitation;
    this.checker = checker;
    this.secret = secret; this.id = B.roomId(secret);
    this.server = server || remote(this.id); this.prove = prove; this.keep = keep;
    this.state = null; this.people = []; this.polls = []; this.faults = [];
    this.me = (keep && all()[secret]) || { at: Date.now(), host: null, name: "", ballots: null, pick: {}, cast: {} };
    this.listeners = new Set(); this.sending = null;
  }
  on(fn) { this.listeners.add(fn); }
  tell() { this.listeners.forEach((fn) => fn(this)); }
  // Change what this device remembers. It starts from what is stored now, not
  // from what this tab last saw: another tab may have voted meanwhile.
  update(change) {
    if (!this.keep) { change(this.me); return; }
    const x = all(), me = x[this.secret] || this.me;
    change(me); x[this.secret] = this.me = me;
    try { localStorage.setItem(KEY, JSON.stringify(x)); }
    catch { throw new Error("This browser does not let the page store your ballot. Leave private browsing, or use another browser."); }
  }
  reload() { if (this.keep) this.me = all()[this.secret] || this.me; }
  link(origin = location.origin) { return origin + "/poll/#" + B.secretToText(this.secret); }

  // the invitation this device may use, if the poll is by invitation
  get mine() { return this.invitation || (this.me.invites ? this.me.invites[0].code : null); }
  get uninvited() { return !!(this.state && this.state.invited) && !this.mine; }
  linkFor(i, origin = location.origin) { return origin + "/poll/#" + B.inviteText(this.secret, i.code, i.name); }

  get slot() { return this.state ? this.state.polls.length - 1 : 0; }
  get poll() { return this.polls[this.slot]; }
  get joined() { return !!this.me.ballots && this.people.some((p) => p.cms[0] === this.me.ballots[0].commitment); }
  get isHost() { return !!this.me.host; }
  get cast() { const c = this.me.cast[this.slot]; return c && (c.sent || c.done) ? c : null; }
  // an answer that was sealed and sent, but never confirmed: it cannot change
  get unsure() { const c = this.me.cast[this.slot]; return c && !c.sent && !c.done ? c : null; }
  get pick() { const p = this.unsure ? this.unsure.choice : this.me.pick[this.slot]; return p === undefined ? null : p; }
  // where this person stands, in one word
  get stage() {
    const s = this.state;
    if (!s) return "loading";
    if (s.polls[this.slot].ended) return "result";
    if (!s.started) return this.joined ? "waiting" : "joining";
    if (!this.joined) return "outside";
    return this.cast ? "sent" : "voting";
  }

  async refresh() {
    const s = await this.server.state(this.state ? this.state.v : 0);
    if (s.same) return false;
    await this.take(s);
    return true;
  }
  // A short message about one change: applied here if it is the next one,
  // otherwise the whole room is fetched.
  async hear(m) {
    const s = this.state;
    if (!s || !m || typeof m.v !== "number" || m.v <= s.v) return;
    const next = m.v === s.v + 1;
    if (next && m.member) return this.take({ ...s, v: m.v, started: m.started, members: [...s.members, m.member], ...(m.invited ? { invited: m.invited } : {}) });
    if (next && typeof m.votes === "number" && s.polls[m.slot]) return this.take({ ...s, v: m.v, polls: s.polls.map((p, i) => (i === m.slot ? { ...p, votes: m.votes, ended: m.ended, withheld: m.withheld } : p)) });
    await this.refresh();
  }
  async take(s) {
    if (this.state && s.v < this.state.v) return; // an older answer that came late
    this.reload();
    this.people = await B.readMembers(this.secret, s.members);
    this.faults = s.started ? B.listFaults(this.people) : [];
    this.polls = await Promise.all(s.polls.map(async (p, i) => { try { return await B.readPoll(this.secret, i, p.sealed); } catch { return null; } }));
    this.state = s;
    this.tidy();
    this.seal = this.people.length && this.people.every((p) => p.cms.length === B.SLOTS) ? B.listSeal(this.people, this.slot) : null;
    this.tell();
  }
  // someone who was on the list, and is not any more
  get removed() { return !!this.me.listed && !this.joined; }
  // Drop what no longer holds or no longer matters.
  tidy() {
    if (this.joined && !this.me.listed) this.update((me) => { me.listed = true; });
    const s = this.state, first = this.me.cast[0];
    // While the first poll is open, whoever asked can take someone off the
    // list. That deletes the votes so far: this one has to be cast again, on
    // the new list, if its owner still wants to.
    if (first && first.root && !s.polls[0].ended && (!s.started || first.root !== B.listSeal(this.people, 0))) this.update((me) => { delete me.cast[0]; if (first.sent) me.again = true; if (first.choice !== undefined) me.pick[0] = first.choice; });
    s.polls.forEach((p, i) => { if (p.ended && (p.withheld || i < s.polls.length - 1)) this.settle(i); });
  }

  // `others`: the names of the people who each get a link of their own. The
  // first invitation is for whoever asks.
  async create(question, options, size, others = null) {
    const invites = others ? ["", ...others].map((name) => ({ name, code: B.newSecret() })) : null;
    if (invites) this.update((me) => { me.invites = invites; });
    this.update((me) => { me.host = random32(); });
    await this.server.post({ kind: "create", host: B.hostHash(this.me.host), pass: B.passHash(this.secret), invites: invites && invites.map((i) => B.passOf(B.inviteToken(this.secret, i.code))), size: invites ? invites.length : size || null, sealed: await B.writePoll(this.secret, 0, question, options) });
    await this.refresh();
  }
  // Ballots are made once and kept. If the answer gets lost, the next try
  // sends the same ones, and finding them on the list is success.
  async join(name) {
    await this.refresh();
    if (this.joined) return;
    const same = this.people.find((p) => p.name && B.looks(p.name) === B.looks(name) && B.looks(name));
    if (same) throw new Error("There is already a " + same.name + " on the list. Add something, so the others can tell you apart.");
    const { ballots, request } = await B.join(this.secret, name, this.me.ballots, this.mine);
    this.update((me) => { me.name = name; me.ballots = me.ballots || ballots; });
    try { await this.server.post({ kind: "join", ...request }); }
    catch (err) { await this.refresh().catch(() => {}); if (!this.joined) throw err; }
    await this.refresh();
  }
  // An answer can be chosen before the list closes, but it is only sent when
  // its owner says so, after seeing the names it will hide among.
  choose(choice) { if (this.unsure) return; this.update((me) => { me.pick[this.slot] = choice; }); this.tell(); }

  // Prove and send this person's answer. Asking twice sends once.
  vote() { return this.sending || (this.sending = this.send().finally(() => { this.sending = null; })); }
  async send() {
    const slot = this.slot, choice = this.pick, list = B.listSeal(this.people, slot);
    if (this.stage !== "voting" || choice === null) return;
    if (this.faults.length) throw new Error(this.faults.join(" "));
    // The sealed answer is written down before it leaves. A second try sends
    // that same one, so what this device says was counted is what was.
    const known = this.unsure && this.unsure.root === list ? this.unsure.box : null;
    const v = await B.prepareVote(this.secret, slot, { people: this.people, ballot: this.me.ballots[slot], pollSealed: this.state.polls[slot].sealed, choice, box: known });
    const proof = await this.prove(v.json);
    this.update((me) => { me.cast[slot] = { code: v.code, box: v.box, choice, root: list }; delete me.pick[slot]; });
    try { await this.server.post({ kind: "vote", slot, code: v.code, box: v.box, token: B.joinToken(this.secret) }, proof); }
    catch (err) {
      // Only this device can make this code, so "already used" means an
      // earlier try arrived although its answer did not.
      if (!(err.status === 409 && /already/.test(err.message))) {
        if (err.status >= 400 && err.status < 500) this.update((me) => { delete me.cast[slot]; me.pick[slot] = choice; }); // refused: nothing was counted
        throw err;
      }
    }
    this.update((me) => { if (me.cast[slot]) me.cast[slot].sent = true; delete me.again; });
    this.tell(); // the count follows with the next word from the server
  }

  // Fewer votes than this and ending the poll gives no result.
  get quorum() { return B.quorum(this.people.length); }
  // Once a poll is over, this device forgets what could show its answer: the
  // ballot's seed, the sealed vote and a choice never sent. It keeps the
  // result's mark, to notice if a different result is shown later.
  settle(slot, mark = null) {
    const { ballots, cast, pick } = this.me;
    if (!((ballots && ballots[slot].seed) || pick[slot] !== undefined || (cast[slot] && cast[slot].code))) return;
    this.update((me) => {
      if (me.ballots) delete me.ballots[slot].seed;
      delete me.pick[slot];
      if (me.cast[slot]) me.cast[slot] = { done: true, mark };
    });
  }

  async host(kind, fields = {}) { await this.server.post({ kind, key: this.me.host, ...fields }); await this.refresh(); }
  start() { return this.host("start", { v: this.state.v }); }
  end() { return this.host("end", { slot: this.slot }); }
  remove(cm) { return this.host("remove", { cm }); }
  async ask(question, options) { const slot = this.state.polls.length; await this.host("ask", { slot, sealed: await B.writePoll(this.secret, slot, question, options) }); }

  // Count a finished poll here, from the proofs up.
  async recount(slot, onStep) {
    const votes = await this.server.votes(slot), proofs = await this.server.proofs(slot, votes), mod = this.checker || await verifier();
    const result = await B.recount(mod, this.secret, {
      members: this.state.members, slot, pollSealed: this.state.polls[slot].sealed, votes,
      proofOf: (code) => proofs.get(code) || null, mine: this.me.cast[slot] && this.me.cast[slot].code ? this.me.cast[slot] : null, onStep,
    });
    const before = this.me.cast[slot];
    if (before && before.done && before.mark) { // counted here once: it must be the same result still
      result.counted = before.mark === result.mark;
      if (!result.counted) { result.ok = false; result.problems.push("This is not the result this device counted before."); }
    }
    return { ...result, sealed: votes };
  }
}

// ---------------------------------------------------------------- practice
// The server's rules, in this tab: enough of worker/room.js to run a poll
// with pretend friends. Same ballots, same proofs, nothing sent.
export function pretendServer(id, checker = null) {
  let v = 0, size = null, started = false, host = null, pass = null;
  const members = [], polls = [], votes = [], proofs = new Map();
  const no = (status, message) => { throw Object.assign(new Error(message), { status }); };
  const end = (p, slot) => { p.ended = true; if (p.votes < B.quorum(members.length)) { p.withheld = true; votes[slot] = []; } };
  return {
    state: async (seen) => (seen === v ? { ok: true, v, same: true } : structuredClone({ ok: true, v, size, started, members, polls, expires: 0 })),
    votes: async (slot) => (polls[slot].ended && !polls[slot].withheld ? votes[slot].slice().sort((a, b) => (a.code < b.code ? -1 : 1)) : no(403, "The poll is still open.")),
    proofs: async (slot, votes) => new Map(votes.map((v) => [v.code, proofs.get(slot + v.code)])),
    async post(m, proof) {
      const p = polls[polls.length - 1], slot = polls.length - 1;
      if (["start", "end", "ask", "remove"].includes(m.kind) && B.hostHash(m.key) !== host) no(403, "Only the person who asked can do that.");
      if (m.kind === "create") { host = m.host; size = m.size; pass = m.pass; polls.push({ sealed: m.sealed, votes: 0, ended: false, withheld: false }); votes.push([]); }
      if (m.kind === "join") { if (started) no(409, "The list is closed."); if (B.passOf(m.token) !== pass) no(403, "Only someone with the link can join."); members.push({ name: m.name, cms: m.cms }); if (members.length === size) started = true; }
      if (m.kind === "start") started = true;
      if (m.kind === "ask") { polls.push({ sealed: m.sealed, votes: 0, ended: false, withheld: false }); votes.push([]); }
      if (m.kind === "end") end(p, slot);
      if (m.kind === "vote") {
        if (B.passOf(m.token) !== pass) no(403, "Only someone with the link can vote.");
        if (votes[slot].some((x) => x.code === m.code)) no(409, "That ballot has already been used.");
        const mod = checker || await verifier(), people = members.map((x) => ({ cms: x.cms }));
        if (!B.checkVote(mod, id, slot, B.listSeal(people, slot), p.sealed, { code: m.code, box: m.box }, proof)) no(403, "That proof does not verify.");
        votes[slot].push({ code: m.code, box: m.box }); proofs.set(slot + m.code, proof); p.votes++;
        if (p.votes === members.length) end(p, slot);
      }
      v++;
      return { ok: true };
    },
  };
}
