// End-to-end check of anonymous polls on a running server. Run with a base URL:
//   node tests/room.e2e.js http://localhost:8787
//
// Every vote here is a real zero-knowledge proof made with the browser prover
// (site/zk), and every finished poll is recounted from what the server
// published, exactly as the page and the terminal do it.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { solveStamp, checkStamp, toB64, fromB64 } from "../site/js/core.js";
import * as B from "../site/js/poll/ballot.js";
import * as zk from "../site/zk/zk.js";

zk.initSync({ module: readFileSync(new URL("../site/zk/zk_bg.wasm", import.meta.url)) });

const base = process.argv[2] || "http://localhost:8787";
const rand = () => randomBytes(32).toString("hex");
const DAY = 86400;
// A local server believes this header, so every run has a network address, and
// a rate limit, of its own. Cloudflare would refuse it.
const someone = () => (/\/\/(localhost|127\.0\.0\.1)\b/.test(base) ? { "cf-connecting-ip": "10." + [randomInt(256), randomInt(256), randomInt(1, 255)].join(".") } : {});
let me = someone();

// ---------------------------------------------------------------- talking to it
const url = (id, path = "", more = "") => base + "/api/room" + path + "?id=" + id + more;
async function get(id, path, more) {
  const res = await fetch(url(id, path, more));
  return { status: res.status, ...(await res.json()) };
}
const missing = await get(B.roomId(B.newSecret()));
const bits = missing.stampBits;
const badNonce = (text, n) => { let i = 0; while (checkStamp(text, i, n)) i++; return i; };

const made = []; // every change the server said it made
async function send(id, body, { proof, stamp = true } = {}) {
  const text = JSON.stringify({ room: id, ...body }), n = Object.hasOwn(bits, body.kind) ? bits[body.kind] : 1;
  const nonce = stamp ? solveStamp(text, n) : badNonce(text, n);
  const res = await fetch(url(id), { method: "POST", headers: me, body: JSON.stringify({ body: text, nonce, ...(proof ? { proof } : {}) }) });
  const r = { status: res.status, ...(await res.json()) };
  if (r.ok) made.push({ id, v: r.v, ...body });
  return r;
}
const works = async (what, answer) => { const r = await answer; assert.ok(r.ok, what + ": " + r.error); return r; };
async function refused(status, what, answer) {
  const r = await answer;
  assert.equal(r.status, status, what + ": " + JSON.stringify(r).slice(0, 200));
  assert.ok(r.ok === false && r.error, what + " says why");
  assert.ok(!/[0-9a-f]{32}/.test(r.error), what + " repeats nothing it was sent");
}

// The status of a plain request that asks to become a WebSocket.
const upgrade = (id) => new Promise((ok, no) => {
  const headers = { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": randomBytes(16).toString("base64") };
  http.get(url(id, "/live"), { headers }, (res) => { res.resume(); ok(res.statusCode); }).on("upgrade", (res, socket) => { socket.destroy(); ok(101); }).on("error", no);
});
// Send a body that has no Content-Length and does not end, until an answer comes.
const flood = (path) => new Promise((ok, no) => {
  let answer = null, sent = 0;
  const req = (base.startsWith("https:") ? https : http).request(base + path, { method: "POST", headers: me }, (res) => { answer = res.statusCode; res.resume(); req.destroy(); ok({ status: answer, sent }); });
  req.on("error", (err) => { if (!answer) no(err); });
  const more = () => { if (answer) return; if (sent > 2e7) return req.end(); sent += 16384; req.write("a".repeat(16384), () => setTimeout(more, 1)); };
  more();
});
async function until(what, test) {
  for (let i = 0; i < 200; i++) { if (test()) return; await new Promise((r) => setTimeout(r, 25)); }
  assert.fail(what);
}
// An open page: it keeps everything the server says to it.
async function openPage(id) {
  const socket = new WebSocket(url(id, "/live").replace(/^http/, "ws")), heard = [];
  const closed = new Promise((ok) => socket.addEventListener("close", (e) => ok(e.code)));
  socket.addEventListener("message", (e) => heard.push(e.data));
  await new Promise((ok, no) => { socket.addEventListener("open", ok); socket.addEventListener("error", () => no(new Error("the socket did not open"))); });
  return { socket, heard, closed };
}
// Go through every change that was made to a room and work out what the page
// must have heard: exactly that, in that order, and nothing else.
async function checkNews(id, size, page, invited = false) {
  const changes = made.filter((c) => c.id === id && c.kind !== "create").sort((a, b) => a.v - b.v);
  let people = 0, votes = 0;
  const expected = changes.map(({ v, kind, slot, name, cms }) => {
    if (kind === "join") return { v, started: ++people === size, invited: invited ? { total: size, used: people } : null, member: { name, cms } };
    if (kind === "vote") return { v, slot, votes: ++votes, ended: votes === people, withheld: false };
    if (kind === "remove") people--;
    votes = 0;
    return { v };
  });
  await until("a message for every change", () => page.heard.length >= expected.length || page.socket.readyState !== WebSocket.OPEN);
  assert.equal(page.socket.readyState, WebSocket.OPEN, "the page was cut off. Did the server restart during the test?");
  assert.deepEqual(page.heard.map((text) => JSON.parse(text)), expected);
  assert.deepEqual(expected.map((m) => m.v), expected.map((_, i) => i + 2), "every version from the first change on");
  assert.equal(expected.at(-1).v, (await get(id)).v);
  return expected.length;
}
// How many whole days after its last action a room is kept.
async function kept(id, days, when) {
  const { expires } = await get(id), left = expires - Date.now() / 1000;
  assert.ok(expires % DAY === 0 && left > days * DAY - 60 && left <= (days + 1) * DAY, when + ": kept " + (left / DAY).toFixed(2) + " days, not " + days + " to " + (days + 1));
}

// A room with its secrets, as the page of whoever asked holds them.
async function newRoom(size, question, options, more = {}) {
  const secret = B.newSecret(), id = B.roomId(secret), key = rand();
  const body = { kind: "create", host: B.hostHash(key), pass: B.passHash(secret), size, sealed: await B.writePoll(secret, 0, question, options), ...more };
  return { secret, id, key, body };
}
async function person(room, name) {
  const { ballots, request } = await B.join(room.secret, name);
  return { name, ballots, join: { kind: "join", ...request }, first: request.cms[0] };
}
// One sealed, proved vote on the list the server shows.
async function ballotPaper(room, who, slot, choice) {
  const state = await get(room.id), people = await B.readMembers(room.secret, state.members);
  assert.deepEqual(B.listFaults(people), []);
  const v = await B.prepareVote(room.secret, slot, { people, ballot: who.ballots[slot], pollSealed: state.polls[slot].sealed, choice });
  return { body: { kind: "vote", slot, code: v.code, box: v.box, token: B.joinToken(room.secret) }, proof: toB64(zk.prove(v.json)) };
}
const cast = (room, paper, over = {}) => send(room.id, { ...paper.body, ...over }, { proof: paper.proof });

async function recount(room, slot, mine) {
  const state = await get(room.id), { votes } = await works("votes", get(room.id, "/votes", "&slot=" + slot));
  for (const v of votes) assert.deepEqual(Object.keys(v).sort(), ["box", "code"], "a vote is a code and a box, nothing else");
  assert.deepEqual(votes.map((v) => v.code), votes.map((v) => v.code).sort(), "sorted by code");
  assert.equal(votes.length, state.polls[slot].votes);
  const proofOf = async (code) => new Uint8Array(await (await fetch(url(room.id, "/proof", "&slot=" + slot + "&code=" + code))).arrayBuffer());
  return B.recount(zk, room.secret, { members: state.members, slot, pollSealed: state.polls[slot].sealed, votes, proofOf, mine });
}

// The published proofs from the k-th on, from the one answer that holds many.
async function bundle(id, slot, from) {
  const res = await fetch(url(id, "/proofs", "&slot=" + slot + "&from=" + from)), all = Buffer.from(await res.arrayBuffer()), out = [];
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "public, max-age=2592000, immutable");
  for (let at = 0; at < all.length; at += 4 + all.readUInt32BE(at)) out.push(all.subarray(at + 4, at + 4 + all.readUInt32BE(at)));
  return out;
}
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

// ---------------------------------------------------------------- 1. making a room
assert.equal(missing.status, 404);
assert.equal(missing.ok, false);
await refused(400, "an id of the wrong shape", get("abc"));
const room = await newRoom(4, "Move the launch to January?", ["Yes", "No", "Don't mind"]);
const { id, key } = room;
let page;
{
  const c = room.body, flip = c.sealed.slice(0, -1) + (c.sealed.endsWith("A") ? "B" : "A");
  await refused(400, "no stamp", send(id, c, { stamp: false }));
  await refused(400, "a stamp for another room", send(id, { ...c, room: B.roomId(B.newSecret()) }));
  await refused(400, "an unknown kind", send(id, { ...c, kind: "constructor" }));
  await refused(400, "a short question", send(id, { ...c, sealed: c.sealed.slice(4) }));
  await refused(400, "a long question", send(id, { ...c, sealed: c.sealed + "AAAA" }));
  await refused(400, "a question that is not base64", send(id, { ...c, sealed: "!" + c.sealed.slice(1) }));
  for (const size of [2, 101, 3.5, "4"]) await refused(400, "size " + size, send(id, { ...c, size }));
  await refused(400, "no host", send(id, { ...c, host: key.slice(2) }));
  await refused(400, "no pass", send(id, { ...c, pass: undefined }));
  await refused(404, "joining a room that is not there", send(id, (await person(room, "Early")).join));
  assert.equal((await get(id)).status, 404, "refusals make no room");
  assert.equal(await upgrade(id), 404, "nothing to watch without a room");
  await works("create", send(id, c));
  await refused(409, "the same id again", send(id, { ...c, sealed: flip }));
  const s = await get(id);
  assert.deepEqual(Object.keys(s).sort(), ["expires", "invited", "members", "ok", "polls", "size", "stampBits", "started", "status", "v"]);
  assert.deepEqual([s.size, s.started, s.invited, s.members, s.polls], [4, false, null, [], [{ sealed: c.sealed, votes: 0, ended: false, withheld: false }]]);
  await kept(id, 1, "a room nobody joined");
  assert.deepEqual(await get(id, "", "&v=" + s.v), { status: 200, ok: true, v: s.v, same: true });
  console.log("room made; malformed, unstamped and misaddressed requests refused");

  for (const path of ["/api/room?id=" + id, "/api/board"]) {
    const { status, sent } = await flood(path);
    assert.ok(status === 413 && sent < 2e6, path + " stops reading a body that is too long: " + status + " after " + sent);
  }
  await refused(426, "watching without a WebSocket", get(id, "/live"));
  page = await openPage(id);
  const noisy = await openPage(id), gone = await openPage(id);
  noisy.socket.send("ping");
  await until("an answer to a ping", () => noisy.heard.length);
  assert.deepEqual(noisy.heard, ["pong"]);
  noisy.socket.send("hello");
  assert.equal(await noisy.closed, 1008, "a page that talks is hung up on");
  gone.socket.close();
  console.log("live ok: ping answered, a page that talks is hung up on; endless bodies cut off");
}

// ---------------------------------------------------------------- 2. the list
const [ada, ben, eve, cem, dee, fay] = await Promise.all(["Ada", "Ben", "Eve", "Cem", "Dee", "Fay"].map((n) => person(room, n)));
// knowing the room's id, or even the hash the server keeps, is not the link
for (const token of [undefined, rand(), room.body.pass, B.joinToken(B.newSecret())]) await refused(403, "joining without the link", send(id, { ...ada.join, token }));
await works("join", send(id, ada.join));
await kept(id, 7, "an open list");
await works("join", send(id, ben.join));
await works("join", send(id, eve.join));
await refused(409, "the same ballots again", send(id, ada.join));
await refused(409, "one ballot of somebody else", send(id, { ...cem.join, cms: [...cem.join.cms.slice(0, 11), ben.join.cms[3]] }));
await refused(400, "one ballot twice", send(id, { ...cem.join, cms: [...cem.join.cms.slice(0, 11), cem.join.cms[0]] }));
await refused(400, "eleven ballots", send(id, { ...cem.join, cms: cem.join.cms.slice(1) }));
await refused(400, "a long name", send(id, { ...cem.join, name: cem.join.name + "AAAA" }));
await refused(409, "a vote before the list closes", send(id, { kind: "vote", slot: 0, code: rand(), box: toB64(randomBytes(29)), token: B.joinToken(room.secret) }, { proof: "AAAA" }));
await refused(403, "removing without the key", send(id, { kind: "remove", key: rand(), cm: eve.first }));
await refused(404, "removing by another commitment", send(id, { kind: "remove", key, cm: eve.join.cms[1] }));
await works("remove", send(id, { kind: "remove", key, cm: eve.first }));
await refused(409, "starting with two", send(id, { kind: "start", key }));
// two places left and three people at once
const rush = [cem, dee, fay], landed = await Promise.all(rush.map((p) => send(id, p.join)));
assert.deepEqual(landed.map((r) => r.status).sort(), [200, 200, 409], "exactly two of three get in");
const group = [ada, ben, ...rush.filter((_, i) => landed[i].ok)];
let state = await get(id);
assert.ok(state.started && state.members.length === 4, "the list closed with the fourth person");
assert.deepEqual(state.members.map((m) => m.cms[0]).sort(), group.map((p) => p.first).sort());
await kept(id, 30, "a closed list");
await refused(409, "joining after the close", send(id, eve.join));
await refused(409, "closing twice", send(id, { kind: "start", key }));
console.log("list ok: only with the link; one person taken off, three raced for two places, closed by itself at four");

// Until the first poll ends, the host can take somebody off, also when votes
// are in: otherwise one person could join to spoil the list and vote at once.
// That opens the list again, deletes the votes, and a proof made for the old
// list is worth nothing.
{
  const old = await ballotPaper(room, ada, 0, 1), spoiler = group.at(-1);
  await works("vote", cast(room, await ballotPaper(room, spoiler, 0, 0)));
  assert.equal((await get(id)).polls[0].votes, 1);
  const out = group.pop(), late = rush[landed.findIndex((r) => !r.ok)];
  await refused(403, "reopening without the key", send(id, { kind: "remove", key: rand(), cm: out.first }));
  await works("remove", send(id, { kind: "remove", key, cm: out.first }));
  state = await get(id);
  assert.deepEqual([state.started, state.members.length, state.polls.length, state.polls[0].votes], [false, 3, 1, 0], "the list is open again and the vote is gone");
  await refused(409, "voting on an open list", cast(room, old));
  await works("join", send(id, late.join));
  group.push(late);
  state = await get(id);
  assert.ok(state.started && state.members.length === 4, "and closes again when it is full");
  await refused(403, "a proof for the old list", cast(room, old));
  assert.ok(!JSON.stringify(state).includes(room.body.pass) && !JSON.stringify(state).includes(late.join.token), "the state shows neither pass nor token");
  console.log("recovery ok: somebody who had voted was taken off, another person took the place");
}

// ---------------------------------------------------------------- 3. a poll that ends by itself
{
  const papers = [];
  for (const [i, choice] of [0, 1, 0, 2].entries()) papers.push(await ballotPaper(room, group[i], 0, choice));
  const [a, b, c, d] = papers;
  await works("vote", cast(room, a));
  await refused(409, "voting twice", cast(room, a));
  await refused(409, "voting twice with another answer", cast(room, a, { box: b.body.box }));
  await refused(403, "a tampered box", cast(room, b, { box: toB64(fromB64(b.body.box).map((x, i) => (i === 20 ? x ^ 1 : x))) }));
  await refused(403, "somebody else's proof", cast(room, { body: b.body, proof: a.proof }));
  await refused(403, "a made-up code", cast(room, b, { code: rand() }));
  await refused(403, "a longer proof", cast(room, { body: b.body, proof: toB64(new Uint8Array([...fromB64(b.proof), 0])) }));
  await refused(400, "no proof", send(id, b.body));
  for (const token of [undefined, rand(), room.body.pass]) await refused(403, "voting without the link", cast(room, b, { token }));
  await refused(400, "a short box", cast(room, b, { box: b.body.box.slice(4) }));
  await refused(400, "a slot that cannot be", cast(room, b, { slot: 12 }));
  await refused(404, "a slot with no poll", cast(room, b, { slot: 1 }));
  { // Ada's second ballot, honestly proved for slot 1, does not vote again in slot 0
    const people = await B.readMembers(room.secret, state.members);
    const v = await B.prepareVote(room.secret, 1, { people, ballot: ada.ballots[1], pollSealed: state.polls[0].sealed, choice: 0 });
    await refused(403, "another slot's ballot", cast(room, { body: { kind: "vote", slot: 0, code: v.code, box: v.box, token: B.joinToken(room.secret) }, proof: toB64(zk.prove(v.json)) }));
  }
  await refused(403, "reading votes early", get(id, "/votes", "&slot=0"));
  await refused(403, "reading a proof early", get(id, "/proof", "&slot=0&code=" + a.body.code));
  await refused(403, "reading all proofs early", get(id, "/proofs", "&slot=0&from=0"));
  await refused(409, "the next question too early", send(id, { kind: "ask", key, slot: 1, sealed: room.body.sealed }));
  assert.equal((await get(id)).polls[0].votes, 1, "only the honest vote counted");
  // the last three together: the poll ends once, in the same step as the last
  for (const r of await Promise.all([b, c, d].map((p) => cast(room, p)))) assert.ok(r.ok, r.error);
  state = await get(id);
  assert.deepEqual([state.polls[0].votes, state.polls[0].ended], [4, true]);
  await refused(409, "voting after the end", cast(room, a));
  await refused(409, "ending twice", send(id, { kind: "end", key, slot: 0 }));
  await refused(400, "votes of no slot", get(id, "/votes"));
  await refused(404, "a proof that is not there", get(id, "/proof", "&slot=0&code=" + rand()));
  const r = await recount(room, 0, { code: c.body.code, box: c.body.box });
  assert.deepEqual([r.ok, r.problems, r.tally, r.votes, r.spoiled, r.counted], [true, [], [2, 1, 1], 4, 0, true]);
  // the bundle holds the same proofs, in the order of the codes
  const single = [];
  for (const { code } of (await get(id, "/votes", "&slot=0")).votes) single.push(digest(new Uint8Array(await (await fetch(url(id, "/proof", "&slot=0&code=" + code))).arrayBuffer())));
  assert.equal(new Set(single).size, 4);
  for (const from of [0, 1, 3, 4, 99]) assert.deepEqual((await bundle(id, 0, from)).map(digest), single.slice(from), "proofs from " + from);
  await refused(400, "proofs from nowhere", get(id, "/proofs", "&slot=0&from=-1"));
  console.log("first poll ok: ended with its fourth vote, recounted 2-1-1");
}

// ---------------------------------------------------------------- 4. the same group again
{
  const sealed = await B.writePoll(room.secret, 1, "Pizza?", ["Yes", "Of course"]);
  await refused(403, "asking without the key", send(id, { kind: "ask", key: rand(), slot: 1, sealed }));
  for (const slot of [undefined, 0, 2]) await refused(409, "asking in slot " + slot, send(id, { kind: "ask", key, slot, sealed }));
  await works("ask", send(id, { kind: "ask", key, slot: 1, sealed }));
  await refused(409, "removing in a later poll", send(id, { kind: "remove", key, cm: ada.first }));
  for (const [i, choice] of [1, 1, 0, 1].entries()) await works("vote", cast(room, await ballotPaper(room, group[i], 1, choice)));
  const r = await recount(room, 1);
  assert.deepEqual([r.ok, r.tally, r.votes], [true, [1, 3], 4]);
  assert.equal(new Set([0, 1].map((slot) => B.listSeal(r.people, slot))).size, 2, "every poll has its own list of ballots");
  console.log("second question ok: nobody joined again, recounted 1-3");
}

// ---------------------------------------------------------------- 5. the host ends early
const ask = async (slot, question) => works("ask", send(id, { kind: "ask", key, slot, sealed: await B.writePoll(room.secret, slot, question, ["Yes", "No"]) }));
const end = (slot, k = key) => send(id, { kind: "end", key: k, slot });
const papersFor = async (slot, n) => { const all = []; for (const p of group.slice(0, n)) all.push(await ballotPaper(room, p, slot, 0)); return all; };
async function withheld(slot, votes, papers) {
  const p = (await get(id)).polls[slot];
  assert.deepEqual([p.votes, p.ended, p.withheld], [votes, true, true]);
  await refused(403, "votes that are withheld", get(id, "/votes", "&slot=" + slot));
  await refused(403, "proofs that are withheld", get(id, "/proofs", "&slot=" + slot));
  for (const { body } of papers) await refused(403, "a proof that is withheld", get(id, "/proof", "&slot=" + slot + "&code=" + body.code));
}
assert.equal(B.quorum(4), 3);
{ // exactly at the quorum: published
  await ask(2, "Dessert?");
  for (const p of await papersFor(2, 3)) await works("vote", cast(room, p));
  await refused(403, "ending without the key", end(2, rand()));
  for (const slot of [undefined, 1, 3]) await refused(409, "ending slot " + slot, end(slot));
  await works("end", end(2));
  assert.equal((await get(id)).polls[2].withheld, false);
  const r = await recount(room, 2);
  assert.deepEqual([r.ok, r.tally, r.votes], [true, [3, 0], 3]);
  console.log("third question ok: ended early with 3 of 4 votes, exactly the quorum, and published");
}
{ // one vote below it: withheld for good
  await ask(3, "Coffee?");
  const papers = await papersFor(3, 2);
  for (const p of papers) await works("vote", cast(room, p));
  await works("end", end(3));
  await withheld(3, 2, papers);
  await refused(409, "voting on a withheld poll", cast(room, papers[0]));
  await refused(409, "ending it again", end(3));
  console.log("fourth question ok: ended with 2 of 4 votes, and nothing was published");
}
{ // the vote that makes the quorum and the end together: either order, never half
  await ask(4, "Tea?");
  const papers = await papersFor(4, 3);
  for (const p of papers.slice(0, 2)) await works("vote", cast(room, p));
  const [vote, ended] = await Promise.all([cast(room, papers[2]), end(4)]);
  assert.ok(ended.ok, ended.error);
  if (vote.ok) { const r = await recount(room, 4); assert.deepEqual([r.ok, r.tally, r.votes], [true, [3, 0], 3]); }
  else { assert.equal(vote.status, 409); await withheld(4, 2, papers); }
  console.log("fifth question ok: the deciding vote raced the end and " + (vote.ok ? "was first, so 3 votes were published" : "was too late, so nothing was published"));
}

// ---------------------------------------------------------------- 6. an open size, and abuse
{
  const other = await newRoom(null, "Open house?", ["Yes", "No"]);
  await works("create", send(other.id, other.body));
  for (const name of ["Gül", "Hal", "Ida"]) await works("join", send(other.id, (await person(other, name)).join));
  assert.equal((await get(other.id)).started, false, "without a size the list stays open");
  await refused(403, "starting with another room's key", send(other.id, { kind: "start", key }));
  const { v } = await get(other.id);
  for (const seen of [v - 1, v + 1, String(v), null]) await refused(409, "closing a list as it was at " + seen, send(other.id, { kind: "start", key: other.key, v: seen }));
  await works("start", send(other.id, { kind: "start", key: other.key, v }));
  const junk = { body: { kind: "vote", slot: 0, code: rand(), box: toB64(randomBytes(29)) }, proof: toB64(randomBytes(1000)) };
  junk.body.token = B.joinToken(other.secret);
  // junk is refused one by one and never stops anybody else from voting
  for (let i = 0; i < 8; i++) await refused(403, "a wrong proof", cast(other, junk));
  assert.ok((await get(other.id)).ok, "the room can still be read");
  assert.ok((await get(id)).ok, "and other rooms do not notice");
  console.log("open room ok: closed by its host; wrong proofs refused");
}

// ---------------------------------------------------------------- 7. what an open page heard
{
  const n = await checkNews(id, 4, page);
  page.socket.close();
  await page.closed;
  console.log("live ok: an open page heard all", n, "changes in order, and nothing more");
}

// ---------------------------------------------------------------- 8. personal invitations
{
  me = someone(); // another group, in another office
  const tokens = [rand(), rand(), rand()], invites = tokens.map(B.passOf), club = await newRoom(3, "Who runs it?", ["Gül", "Hal"], { invites }), { id, key } = club;
  const shared = B.joinToken(club.secret), votes = [];
  const join = async (name, token) => { const p = await person(club, name); p.join.token = token; return { ...p, answer: await send(id, p.join) }; };
  const used = async () => (await get(id)).invited;
  for (const [what, over] of [["two", { invites: invites.slice(1), size: 2 }], ["repeated", { invites: [invites[0], ...invites.slice(1), invites[0]], size: 4 }], ["malformed", { invites: [...invites.slice(1), "x"] }], ["the room's own", { invites: [...invites.slice(1), club.body.pass] }], ["too few for the size,", { size: 4 }], ["unsized", { size: null }]]) {
    await refused(400, what + " invitations", send(id, { ...club.body, ...over }));
  }
  await works("create", send(id, club.body));
  assert.deepEqual(await used(), { total: 3, used: 0 });
  const page = await openPage(id);

  await refused(403, "joining with the shared link only", (await join("Eve", shared)).answer);
  await refused(403, "joining with another room's invitation", (await join("Eve", rand())).answer);
  await refused(403, "an invitation in a room without any", send(room.id, { ...(await person(room, "Eve")).join, token: tokens[0] }));
  const gul = await join("Gül", tokens[0]);
  assert.ok(gul.answer.ok, gul.answer.error);
  await refused(409, "joining twice with one invitation", (await join("Gül again", tokens[0])).answer);
  const race = await Promise.all([join("Hal's phone", tokens[1]), join("Hal's laptop", tokens[1])]);
  assert.deepEqual(race.map((p) => p.answer.status).sort(), [200, 409], "one of two devices gets in");
  assert.deepEqual(await used(), { total: 3, used: 2 });
  const hal = race.find((p) => p.answer.ok);
  await works("remove", send(id, { kind: "remove", key, cm: gul.first }));
  assert.deepEqual(await used(), { total: 3, used: 1 }, "taking somebody off frees their invitation");
  const back = await join("Gül", tokens[0]), ida = await join("Ida", tokens[2]);
  assert.ok(back.answer.ok && ida.answer.ok, back.answer.error || ida.answer.error);
  const state = await get(id);
  assert.deepEqual([state.started, state.invited], [true, { total: 3, used: 3 }]);
  await refused(409, "a used invitation after the close", (await join("Eve", tokens[2])).answer);
  for (const secret of [...tokens, ...invites, shared]) assert.ok(!JSON.stringify(state).includes(secret) && !page.heard.join().includes(secret), "no invitation and no token is ever shown");

  const group = [back, hal, ida];
  for (const [i, choice] of [0, 1, 0].entries()) votes.push(await ballotPaper(club, group[i], 0, choice));
  for (const token of tokens) {
    const r = await cast(club, votes[0], { token });
    await refused(403, "voting with a personal invitation", r);
    assert.match(r.error, /never with a personal invitation/);
  }
  assert.equal((await get(id)).polls[0].votes, 0);
  for (const paper of votes) await works("vote", cast(club, paper));
  const r = await recount(club, 0, { code: votes[2].body.code, box: votes[2].body.box });
  assert.deepEqual([r.ok, r.problems, r.tally, r.votes, r.counted], [true, [], [2, 1], 3, true]);
  await checkNews(id, 3, page, true);
  page.socket.close();
  console.log("invitations ok: one place each, however many devices; votes never carry one; recounted 2-1");
}

// ---------------------------------------------------------------- 9. too much from one address
{
  const { id, body } = await newRoom(3, "Again?", ["Yes", "No"]), text = JSON.stringify({ room: id, ...body }), headers = someone();
  const again = JSON.stringify({ body: text, nonce: solveStamp(text, bits.create) }), seen = [];
  while (seen.length < 45 && seen.at(-1) !== 429) seen.push((await fetch(url(id), { method: "POST", headers, body: again })).status);
  if (seen.at(-1) !== 429) console.log("  (this server has no rate limits, so none was tested)");
  else {
    assert.ok(seen.length > 20, "twenty rooms a minute are fine");
    assert.ok((await get(id)).ok, "and reading is not limited");
    console.log("rate limit ok: refused after", seen.length - 1, "rooms from one address in a minute");
  }
}
console.log("ALL CHECKS PASSED");
