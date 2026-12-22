// End-to-end check of "nobody goes first" on a running server:
//   npx wrangler dev -c wrangler.ci.jsonc --port 8790 --var TEST_HOUR:1000
//   node tests/first.e2e.js http://localhost:8790
//
// TEST_HOUR makes an hour last a second on that server, so that a deadline, and
// the day after it, can be waited for. Without it those parts are skipped.
// Every signature is a real proof made with the browser prover (site/zk).
import assert from "node:assert/strict";
import { randomBytes, randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";
import { solveStamp, checkStamp, toB64, hex, ZERO32 } from "../site/js/core.js";
import * as B from "../site/js/poll/ballot.js";
import * as R from "../site/js/first/rules.js";
import * as zk from "../site/zk/zk.js";

zk.initSync({ module: readFileSync(new URL("../site/zk/zk_bg.wasm", import.meta.url)) });

const base = process.argv[2] || "http://localhost:8790", TEXT = "The new rota is not safe.";
const rand = () => randomBytes(32).toString("hex"), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// A local server believes this header, so every run has a network address, and
// a rate limit, of its own. Cloudflare would refuse it.
const someone = () => (/\/\/(localhost|127\.0\.0\.1)\b/.test(base) ? { "cf-connecting-ip": "10." + [randomInt(256), randomInt(256), randomInt(1, 255)].join(".") } : {});
let me = someone();

// ---------------------------------------------------------------- talking to it
const url = (id, path = "") => base + "/api/first/" + id + path;
async function get(id, path) { const res = await fetch(url(id, path)); return { status: res.status, ...(await res.json()) }; }
// All of an answer that somebody could compare: status, headers and body.
async function whole(res) { const h = Object.fromEntries(res.headers); delete h.date; return JSON.stringify([res.status, h, await res.text()]); }
const look = async (id) => whole(await fetch(url(id)));
async function raw(id, body, { proof, stamp = true } = {}) {
  const text = JSON.stringify({ room: id, ...body }), n = Object.hasOwn(R.STAMP_BITS, body.kind) ? R.STAMP_BITS[body.kind] : 1;
  let nonce = 0;
  if (stamp) nonce = solveStamp(text, n); else while (checkStamp(text, nonce, n)) nonce++;
  return fetch(url(id), { method: "POST", headers: me, body: proof ? R.fill(text, nonce, toB64(proof)) : JSON.stringify({ body: text, nonce }) });
}
async function send(id, body, more) { const res = await raw(id, body, more); return { status: res.status, ...(await res.json()) }; }
const works = async (what, answer) => { const r = await answer; assert.ok(r.ok, what + ": " + r.error); return r; };
async function refused(status, what, answer) {
  const r = await answer;
  assert.equal(r.status, status, what + ": " + JSON.stringify(r).slice(0, 200));
  assert.ok(r.ok === false && r.error, what + " says why");
  assert.ok(!/[0-9a-f]{32}/.test(r.error), what + " repeats nothing it was sent");
}
const upgrade = (id) => new Promise((ok, no) => {
  const headers = { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": randomBytes(16).toString("base64") };
  http.get(url(id, "/live"), { headers }, (res) => { res.resume(); ok(res.statusCode); }).on("upgrade", (res, socket) => { socket.destroy(); ok(101); }).on("error", no);
});
async function until(what, test, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(25)) if (test()) return;
  assert.fail(what);
}
// An open page: it keeps everything the server says to it.
async function openPage(id) {
  const socket = new WebSocket(url(id, "/live").replace(/^http/, "ws")), heard = [];
  const closed = new Promise((ok) => socket.addEventListener("close", (e) => ok(e.code)));
  socket.addEventListener("message", (e) => heard.push(JSON.parse(e.data === "pong" ? '"pong"' : e.data)));
  await new Promise((ok, no) => { socket.addEventListener("open", ok); socket.addEventListener("error", () => no(new Error("the socket did not open"))); });
  return { socket, heard, closed };
}

// ---------------------------------------------------------------- rooms
async function newRoom({ k = 3, size = null, last = 7200000, ...more } = {}) {
  const end = Date.now() + last, { secret, sealed } = await R.writeStatement({ text: TEXT, k, until: end }), key = rand();
  return { secret, id: B.roomId(secret), key, token: B.joinToken(secret), end, body: { kind: "create", host: B.hostHash(key), pass: B.passHash(secret), size, sealed, k, until: end, ...more } };
}
async function person(room, name, invitation = null, made = name) {
  const { ballot, request } = await R.join(room.secret, name, { invitation, made });
  return { name, ballot, join: { kind: "join", ...request } };
}
const lock = (room, kind = "lock", key = room.key) => send(room.id, { kind, key });
async function closing(room) { const s = await get(room.id); return { kind: "close", key: room.key, v: s.v, tags: R.tagsOf(await R.readPeople(room.secret, s.members)) }; }
async function signature(room, who, kind = "sign") {
  const s = await get(room.id), { faults } = await R.check(room.secret, s), blank = kind === "skip", message = { sign: (m) => m, add: R.lateContract, skip: R.blankContract }[kind](R.contract(room.id, s));
  assert.deepEqual(faults, []);
  return { kind, code: R.codeOf(room.id, who.ballot.seed, blank), proof: zk.prove(R.toProve(room.id, s.members, who.ballot.seed, message, blank)), message: hex(message), sent: true };
}
const noise = (size) => new Uint8Array(randomBytes(size));
async function shut(room) { await works("lock", lock(room)); await works("close", send(room.id, await closing(room))); }
const sign = (room, s, over = {}) => send(room.id, { kind: "sign", code: s.code, token: room.token, ...over }, { proof: s.proof });
const add = (room, s, over = {}) => send(room.id, { kind: "add", code: s.code, token: room.token, ...over }, { proof: s.proof });
async function signatures(id, path = "/signatures", cache = "public, max-age=1209600, immutable") {
  const out = [];
  for (;;) {
    const res = await fetch(url(id, path + "?from=" + out.length)), all = new Uint8Array(await res.arrayBuffer()), view = new DataView(all.buffer), had = out.length;
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), cache);
    for (let o = 0; o < all.length;) { const n = view.getUint32(o + 32); out.push({ code: hex(all.subarray(o, o + 32)), proof: all.slice(o + 36, o + 36 + n) }); o += 36 + n; }
    if (out.length === had) return out;
  }
}
async function groupOf(names, options) {
  const room = await newRoom(options), who = [];
  await works("create", send(room.id, room.body));
  for (const n of names) { const p = await person(room, n); await works("join", send(room.id, p.join)); who.push(p); }
  return { room, who };
}

// Is this a server whose hours are short?
const probe = await newRoom({ last: 60000 }), quick = (await send(probe.id, probe.body)).ok, LAST = quick ? 300000 : 7200000;
if (!quick) console.log("  (this server has hours of an hour, so no deadline is waited for)");

// ---------------------------------------------------------------- 1. making a room
const room = await newRoom({ k: 3, size: 5, last: LAST }), { id, key, token } = room;
let page;
{
  const c = room.body, missing = await get(id);
  assert.deepEqual([missing.status, missing.ok, missing.stampBits], [404, false, R.STAMP_BITS]);
  for (const bad of ["abc", id.toUpperCase().replace(/\d/g, "A"), ""]) await refused(400, "an id of the wrong shape", get(bad));
  await refused(404, "an address that is not there", get(id, "/votes"));
  await refused(405, "another method", fetch(url(id), { method: "DELETE" }).then(async (r) => ({ status: r.status, ...(await r.json()) })));
  await refused(400, "no stamp", send(id, c, { stamp: false }));
  await refused(400, "a stamp for another room", send(id, { ...c, room: B.roomId(B.newSecret()) }));
  await refused(400, "an unknown kind", send(id, { ...c, kind: "constructor" }));
  await refused(400, "a short statement", send(id, { ...c, sealed: c.sealed.slice(4) }));
  await refused(400, "a statement that is not base64", send(id, { ...c, sealed: "!" + c.sealed.slice(1) }));
  for (const k of [2, 101, 3.5, "3", undefined]) await refused(400, "the number " + k, send(id, { ...c, k }));
  for (const size of [2, 101, "5"]) await refused(400, "size " + size, send(id, { ...c, size }));
  await refused(400, "more signatures than people", send(id, { ...c, k: 6 }));
  for (const end of [Date.now() - 1, Date.now() + 16 * R.DAY, "soon", undefined]) await refused(400, "the deadline " + end, send(id, { ...c, until: end }));
  await refused(400, "no host", send(id, { ...c, host: key.slice(2) }));
  await refused(404, "joining what is not there", send(id, (await person(room, "Early")).join));
  assert.equal((await get(id)).status, 404, "refusals make nothing");
  assert.equal(await upgrade(id), 404);
  await works("create", send(id, c));
  await refused(409, "the same id again", send(id, c));
  const s = await get(id);
  assert.deepEqual(Object.keys(s).sort(), ["addUntil", "closed", "expires", "gone", "invited", "k", "later", "left", "members", "ok", "sealed", "size", "stampBits", "state", "status", "tags", "until", "v"]);
  assert.deepEqual([s.state, s.closed, s.k, s.until, s.size, s.members, s.gone, s.left, s.tags, s.invited, s.sealed], ["joining", false, 3, room.end, 5, [], [], [], null, null, c.sealed]);
  assert.deepEqual(await get(id, "?v=" + s.v), { status: 200, ok: true, v: s.v, same: true });
  await refused(426, "watching without a WebSocket", get(id, "/live"));
  page = await openPage(id);
  const noisy = await openPage(id);
  noisy.socket.send("ping");
  await until("an answer to a ping", () => noisy.heard.length);
  noisy.socket.send("hello");
  assert.equal(await noisy.closed, 1008, "a page that talks is hung up on");
  console.log("made; malformed, unstamped and misaddressed requests refused");
}

// ---------------------------------------------------------------- 2. the list
const [ada, ben, cem, dee, eve, fay] = await Promise.all(["Ada", "Ben", "Cem", "Dee", "Eve", "Fay"].map((n) => person(room, n)));
{
  for (const t of [undefined, rand(), room.body.pass]) await refused(403, "joining without the link", send(id, { ...ada.join, token: t }));
  await works("join", send(id, ada.join));
  await refused(409, "the same ballot again", send(id, ada.join));
  await refused(400, "an empty ballot", send(id, { ...ben.join, cm: ZERO32 }));
  await refused(400, "a long name", send(id, { ...ben.join, card: ben.join.card + "AAAA" }));
  await works("join", send(id, eve.join));
  await refused(400, "a card without a second entry", send(id, { ...ben.join, blank: undefined }));
  for (const kind of ["sign", "skip"]) await refused(409, "a " + kind + " before the list closes", send(id, { kind, code: rand(), token }, { proof: noise(1000) }));
  await refused(409, "closing a list that is not locked", send(id, await closing(room)));
  await works("lock", lock(room));
  await refused(409, "closing with two", send(id, await closing(room)));
  await works("unlock", lock(room, "unlock"));
  await refused(403, "taking somebody off without the key", send(id, { kind: "remove", key: rand(), cms: [eve.join.cm] }));
  await refused(404, "taking off nobody", send(id, { kind: "remove", key, cms: [eve.join.cm, rand()] }));
  await works("remove", send(id, { kind: "remove", key, cms: [eve.join.cm] }));
  await works("join", send(id, ben.join)); await works("join", send(id, cem.join));
  const { cm } = ben.join;
  await refused(403, "taking somebody else off", send(id, { kind: "leave", ...R.leaving(ada.ballot), cm }));
  // an office that has sent too much for now: people can still leave from there
  const junk = JSON.stringify({ body: "{}", nonce: 0 }); let status = 0;
  for (let i = 0; i < 400 && status !== 429; i++) status = (await fetch(url(id), { method: "POST", headers: me, body: junk })).status;
  if (status !== 429) console.log("  (this server has no rate limits, so none was tested here)");
  await works("leave", send(id, { kind: "leave", ...R.leaving(ben.ballot) }));
  if (status === 429) await refused(429, "anything else from there", send(id, ben.join));
  me = someone();
  await refused(409, "putting him back", send(id, ben.join));
  Object.assign(ben, await person(room, "Ben"));
  await works("join again", send(id, ben.join));
  const t = await get(id), { changes } = await R.check(room.secret, t);
  assert.deepEqual([t.gone.map((m) => m.card), t.left.map((m) => m.cm), changes], [[eve.join.card], [cm], [{ name: "Eve", back: false }]], "only whom the host took off is on record by name");
  Object.assign(eve, await person(room, "Eve"));
  // two places left and three people at once
  const landed = await Promise.all([dee, eve, fay].map((p) => send(id, p.join)));
  assert.deepEqual(landed.map((r) => r.status).sort(), [200, 200, 409], "exactly two of three get in");
  assert.equal((await get(id)).state, "joining", "a full list does not close by itself");
  await refused(403, "locking without the key", lock(room, "lock", rand()));
  await works("lock", lock(room));
  await refused(409, "locking twice", lock(room));
  await refused(409, "joining a locked list", send(id, (await person(room, "Late")).join));
  await refused(409, "leaving a locked list", send(id, { kind: "leave", ...R.leaving(ada.ballot) }));
  const close = await closing(room);
  await refused(403, "closing without the key", send(id, { ...close, key: rand() }));
  await refused(409, "closing a list as it was", send(id, { ...close, v: close.v - 1 }));
  for (const tags of [undefined, close.tags.slice(1), [...close.tags].reverse(), [close.tags[0], ...close.tags.slice(0, 4)]]) await refused(400, "closing with other marks", send(id, { ...close, tags }));
  await works("close", send(id, close));
  await refused(409, "closing twice", send(id, close));
  await refused(409, "taking somebody off a closed list", send(id, { kind: "remove", key, cms: [ada.join.cm] }));
  await refused(409, "leaving a closed list", send(id, { kind: "leave", ...R.leaving(ada.ballot) }));
  await refused(409, "unlocking a closed list", lock(room, "unlock"));
  await refused(409, "joining a closed list", send(id, (await person(room, "Late")).join));
  const text = JSON.stringify(await get(id));
  for (const hidden of [token, room.body.pass, room.body.host, key]) assert.ok(!text.includes(hidden), "the state shows neither pass nor token");
  const { members } = await get(id);
  assert.deepEqual(members.map((m) => m.cm), members.map((m) => m.cm).sort(), "nobody can see who came first");
  console.log("list ok: only with the link; three raced for two places; closed by its host, for good");
}

// ---------------------------------------------------------------- 3. silence below the number
const [a, b, c] = [await signature(room, ada), await signature(room, ben), await signature(room, cem)];
{
  const before = await look(id), heard = page.heard.length, took = [];
  const timed = async (body, proof) => { const at = performance.now(), res = await raw(id, body, { proof }), text = await whole(res); took.push(performance.now() - at); return text; };
  const first = await timed({ kind: "sign", code: a.code, token }, a.proof), blank = await signature(room, cem, "skip");
  const answers = [];
  for (const x of [blank, a, blank, b]) answers.push(await timed({ kind: x.kind, code: x.code, token }, x.proof));
  for (const x of answers) assert.equal(x, first, "a signature, the same again, a blank and the next one: one answer, headers included");
  assert.ok(Math.min(...took) >= 495, "none sooner than half a second: " + took.map(Math.round));
  assert.equal(await look(id), before, "two have signed, and what the server shows is the same to the byte");
  assert.equal(page.heard.length, heard, "open pages hear nothing");
  await refused(403, "reading signatures early", get(id, "/signatures"));
  await refused(403, "reading later ones early", get(id, "/later"));
  await refused(409, "adding a name early", add(room, await signature(room, cem, "add")));
  // questions about somebody's code are answered as if nobody had signed
  const answersFor = [await sign(room, a, {}), await sign(room, { ...a, proof: c.proof }), await sign(room, { ...c, proof: a.proof })];
  assert.deepEqual(answersFor.map((r) => r.status), [200, 403, 403]);
  assert.equal(answersFor[1].error, answersFor[2].error);
  await refused(403, "a code of nobody", sign(room, { ...c, code: rand() }));
  for (const t of [undefined, rand(), room.body.pass]) await refused(403, "signing without the link", sign(room, c, { token: t }));
  await refused(403, "a longer proof", sign(room, { ...c, proof: new Uint8Array([...c.proof, 0]) }));
  await refused(403, "no proof", send(id, { kind: "sign", code: c.code, token }));
  await refused(400, "a blank without a stamp", send(id, { kind: "skip", code: rand(), token }, { proof: noise(145000), stamp: false }));
  // a blank is checked as a signature is, and refused in the same way
  const wrong = await Promise.all([[c.code, "sign"], [rand(), "skip"]].map(async ([code, kind]) => whole(await raw(id, { kind, code, token }, { proof: noise(145000) }))));
  assert.equal(wrong[0], wrong[1]);
  assert.equal(await look(id), before);
  console.log("silence ok: two signatures, a repeat and a blank left no trace, all answered alike after", Math.round(Math.min(...took)) + "-" + Math.round(Math.max(...took)), "ms");
}

// ---------------------------------------------------------------- 4. it opens
{
  const inside = (await get(id)).members.map((m) => m.cm), others = [dee, eve, fay].filter((p) => inside.includes(p.join.cm)), d = await signature(room, others[0]);
  // the last place, and two signatures for it
  const last = await Promise.all([sign(room, c), sign(room, d)]);
  assert.deepEqual(last.map((r) => r.status).sort(), [200, 409], "one of two makes it enough, the other comes too late");
  const s = await get(id), out = await signatures(id);
  assert.deepEqual([s.state, out.length], ["open", 3]);
  assert.ok(!Object.hasOwn(s, "signed"));
  const day = quick ? 24000 : R.DAY, left = (s.expires - Date.now()) / day;
  assert.ok(s.expires % day === 0 && left > 13.9 && left <= 15, "kept 14 to 15 days: " + left);
  const r = await R.open(zk, room.secret, s, { first: out }, { mine: a });
  assert.deepEqual([r.ok, r.names, r.problems, r.mine], [true, ["Ada", "Ben", last[0].ok ? "Cem" : others[0].name], [], true]);
  await refused(409, "signing afterwards", sign(room, a));
  await refused(400, "signatures from nowhere", get(id, "/signatures?from=-1"));
  assert.equal(s.later, 0);
  assert.ok(quick ? s.addUntil === room.end : s.addUntil > room.end, "until the deadline, or for a day if that is later");
  // whoever came too late adds their name, now in public
  const early = last[0].ok ? d : c, missed = last[0].ok ? others[0] : cem, rest = [ada, ben, cem, ...others].filter((p) => p !== missed && !r.names.includes(p.name));
  await refused(403, "a signature made before, as a later one", add(room, early));
  const x = await signature(room, missed, "add"), y = await signature(room, rest[0], "add");
  await refused(409, "a later one, as one made before", sign(room, x));
  await refused(403, "adding a name without the link", add(room, x, { token: rand() }));
  assert.deepEqual((await Promise.all([add(room, x), add(room, x), add(room, y)])).map((z) => z.status), [200, 200, 200]);
  await works("adding a name that is there", add(room, { ...a, proof: (await signature(room, ada, "add")).proof }));
  const t = await get(id), later = await signatures(id, "/later", "no-store"), full = await R.open(zk, room.secret, t, { first: await signatures(id), later }, { mine: x });
  assert.deepEqual([t.later, t.v, t.state, t.expires], [2, s.v + 2, "open", s.expires], "two names more, and the list has no others");
  assert.deepEqual([full.ok, full.first, full.later, full.names.length, full.mine], [true, r.names, [missed.name, rest[0].name].sort(), 5, true]);
  // what the open page heard: people coming and going, the closing, the opening
  await until("news of the added names", () => page.heard.at(-1).v === t.v);
  assert.deepEqual(page.heard.slice(-2), [{ v: s.v + 1, later: 1 }, { v: s.v + 2, later: 2 }]);
  page.heard.splice(-2);
  assert.deepEqual(page.heard.map((m) => m.v), page.heard.map((_, i) => i + 2), "every change once, in order");
  assert.deepEqual(page.heard.slice(-2).map((m) => Object.keys(m)), [["v"], ["v"]]);
  assert.equal(page.heard.filter((m) => m.member).length, 7);
  page.socket.close();
  console.log("open ok: two raced for the third signature, three names opened together, and two were added later");
}

// ---------------------------------------------------------------- 5. personal invitations
{
  me = someone(); // another group, in another office
  const codes = [B.newSecret(), B.newSecret(), B.newSecret()], club = await newRoom({ size: 3, last: LAST });
  const names = ["Gül", "Hal", "Ida"], invites = codes.map((x, i) => R.seatOf(B.inviteToken(club.secret, x), R.whoOf(club.secret, names[i])));
  for (const [what, over] of [["two", { invites: invites.slice(1), size: 2 }], ["repeated", { invites: [invites[0], ...invites], size: 4 }], ["the room's own", { invites: [...invites.slice(1), club.body.pass] }], ["unsized", { invites, size: null }]]) await refused(400, what + " invitations", send(club.id, { ...club.body, ...over }));
  await works("create", send(club.id, { ...club.body, invites }));
  await refused(403, "joining with the shared link only", send(club.id, (await person(club, "Eve")).join));
  await refused(403, "joining under another name", send(club.id, (await person(club, "Hal", codes[0])).join));
  const race = await Promise.all(["phone", "laptop"].map(async () => send(club.id, (await person(club, "Gül", codes[0])).join)));
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 409], "one of two devices gets in");
  const s = await get(club.id);
  assert.deepEqual(s.invited, { total: 3, used: 1 });
  await works("remove", send(club.id, { kind: "remove", key: club.key, cms: [s.members[0].cm] }));
  const group = [];
  // Gül's own link with Hal's name on the card: taken, and seen by everybody
  const liar = await person(club, "Hal", codes[0], "Gül");
  await works("join", send(club.id, liar.join));
  assert.match((await R.check(club.secret, await get(club.id))).faults.join(), /made for somebody else/);
  await works("remove", send(club.id, { kind: "remove", key: club.key, cms: [liar.join.cm] }));
  for (const [i, n] of names.entries()) { const p = await person(club, n, codes[i]); await works("join", send(club.id, p.join)); group.push(p); }
  await shut(club);
  const g = await signature(club, group[0]);
  await refused(403, "signing with a personal invitation", sign(club, g, { token: B.inviteToken(club.secret, codes[0]) }));
  await works("sign", sign(club, g));
  console.log("invitations ok: one place each, however many devices; signatures never carry one");
}

// ---------------------------------------------------------------- 6. the deadline
if (quick) {
  const { room: open } = await groupOf(["Ada", "Ben", "Cem"], { last: 12000 });
  const { room, who } = await groupOf(["Ada", "Ben", "Cem"], { last: 12000 }), { id } = room;
  await shut(room);
  const [x, y, z] = [await signature(room, who[0]), await signature(room, who[1]), await signature(room, who[2])];
  await works("sign", sign(room, x)); await works("sign", sign(room, y));
  assert.ok(Date.now() < room.end, "this computer is too slow for the test");
  const page = await openPage(id), before = await get(id);
  // nobody asks for anything: only the alarm can tell this page
  await until("the alarm", () => page.heard.length, room.end - Date.now() + 8000);
  assert.ok(Date.now() >= room.end - 50, "not before the deadline");
  // a list that was never closed ends the same way, also if nobody has asked
  await until("the other deadline", () => Date.now() > open.end, 5000);
  const o = await get(open.id), s = await get(id);
  assert.deepEqual([o.state, o.closed, o.members.length], ["expired", false, 3]);
  assert.deepEqual([s.state, s.closed, s.v, Object.keys(s).sort()], ["expired", true, before.v + 1, Object.keys(before).sort()], "expired, and no word about how many");
  await refused(409, "signing after the deadline", sign(room, z));
  await refused(403, "reading signatures that are gone", get(id, "/signatures"));
  // one that opens shortly before its deadline takes names for a day more
  const short = await groupOf(["Ada", "Ben", "Cem", "Dee"], { last: 15000 });
  await shut(short.room);
  for (const p of short.who.slice(0, 3)) await works("sign", sign(short.room, await signature(short.room, p)));
  const dee = await signature(short.room, short.who[3], "add"), lasts = await get(short.room.id);
  assert.ok(lasts.state === "open" && lasts.addUntil > lasts.until && lasts.addUntil % 1000 === 0 && lasts.addUntil - Date.now() < 25000);
  assert.equal(await page.closed, 1001, "a day later the room is deleted");
  assert.ok(Date.now() >= room.end + 24000 - 50);
  assert.equal((await get(id)).status, 404);
  await sleep(Math.max(0, lasts.addUntil - Date.now()) + 50);
  await refused(409, "adding a name a day after it opened", add(short.room, dee));
  assert.deepEqual([(await get(short.room.id)).state, (await get(short.room.id)).later], ["open", 0]);
  console.log("deadline ok: the alarm deleted the signatures, and the room a day later; names can be added for a day");
}

// ---------------------------------------------------------------- 7. the client itself
{
  me = someone();
  const real = fetch, sent = [];
  globalThis.location = { origin: base, href: base + "/first/" };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  globalThis.window = { matchMedia: () => ({ matches: false }), addEventListener() {} };
  globalThis.document = { querySelector: () => null, querySelectorAll: () => [] };
  const { Signing } = await import("../site/js/first/room.js");
  globalThis.fetch = (path, options = {}) => { sent.push([options.method || "GET", String(path), options.body ? options.body.length : 0]); return real(new URL(path, base), { ...options, headers: { ...options.headers, ...me } }); };
  const open = (secret) => new Signing(secret, { keep: false, prove: async (j) => zk.prove(j), checker: zk }), words = TEXT + "\nIt has to change.";
  let host = open(null);
  if (quick) { // the client keeps to real hours, which this server finds too long
    const club = await newRoom(), end = Date.now() + LAST, { secret, sealed } = await R.writeStatement({ text: words, k: 3, until: end });
    host = open(secret); host.me.host = club.key;
    await assert.rejects(host.refresh(), { status: 404 });
    await host.server.post({ ...club.body, pass: B.passHash(secret), sealed, until: end });
  } else await host.create({ text: words, k: 3, until: Date.now() + 7200000 });
  const all = [host, open(host.secret), open(host.secret), open(host.secret)], [, two, three, four] = all;
  for (const [i, r] of all.entries()) await r.join(["Ada", "Ben", "Cem", "Dee"][i]);
  await two.refresh();
  const live = two.server.live(), news = [];
  live.onmessage = (e) => { news.push(e.data); two.hear(JSON.parse(e.data)); };
  await new Promise((ok) => { live.onopen = ok; });
  await four.leave(); await four.join("Dee");
  await until("four people, by word of the server alone", () => two.people.length === 4 && two.state.left.length === 1);
  assert.deepEqual([two.changes, two.faults], [[], []]);
  await host.lock();
  await until("the lock, by word of the server alone", () => two.locked);
  await host.close();
  await until("the closing, by word of the server alone", () => two.stage === "signing");
  await three.refresh(); await four.refresh();
  const traffic = async (act) => { sent.length = 0; await act(); return JSON.stringify(sent); };
  const signing = await traffic(() => host.sign());
  assert.equal(await traffic(() => four.decline()), signing, "a signature and a blank: the same requests of the same length");
  assert.equal(JSON.parse(signing)[0][2], R.ENVELOPE);
  await two.sign();
  assert.equal(news.length, 4, "one left and came back, the list was locked and closed, and that is all that was heard");
  await three.sign();
  await until("the opening, by word of the server alone", () => two.stage === "open");
  const r = await two.reveal();
  assert.deepEqual([r.ok, r.names, r.mine, r.statement.text], [true, ["Ada", "Ben", "Cem"], true, words]);
  assert.deepEqual([r.sealed.codes.length, r.sealed.cards.length], [3, 4]);
  await four.refresh();
  assert.ok(four.canAdd && !three.canAdd);
  await four.sign();
  await until("the added name, by word of the server alone", () => two.state.later === 1);
  const more = await two.reveal();
  assert.deepEqual([more.ok, more.first, more.later, news.length], [true, r.names, ["Dee"], 6]);
  live.close();
  globalThis.fetch = real;
  console.log("client ok: four people over the wire, one of them declined, nobody could tell, and she added her name later");
}

// ---------------------------------------------------------------- 8. too much from one address
{
  const { id, body } = await newRoom({ last: LAST }), text = JSON.stringify({ room: id, ...body }), headers = someone();
  const again = JSON.stringify({ body: text, nonce: solveStamp(text, R.STAMP_BITS.create) }), seen = [];
  while (seen.length < 45 && seen.at(-1) !== 429) seen.push((await fetch(url(id), { method: "POST", headers, body: again })).status);
  if (seen.at(-1) !== 429) console.log("  (this server has no rate limits, so none was tested)");
  else { assert.ok(seen.length > 20); console.log("rate limit ok: refused after", seen.length - 1, "from one address in a minute"); }
}
console.log("ALL CHECKS PASSED");
