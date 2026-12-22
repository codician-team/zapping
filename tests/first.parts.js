// "Nobody goes first", without a network: an honest run opens all names at
// once, and every way we know to cheat is caught. One part runs worker/first.js
// itself on a stand-in for Cloudflare's storage. The last tests take one rule
// away at a time and show that the attack it stops then works.
import nodeTest from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as nodeModule from "node:module";
import * as zk from "../site/zk/zk.js";
import { entry, prove, random32, rootOf, scopeHash } from "../site/js/member.js";
import * as B from "../site/js/poll/ballot.js";
import * as R from "../site/js/first/rules.js";
import { hex, commitment, nullifier } from "../site/js/core.js";

zk.initSync({ module: readFileSync(new URL("../site/zk/zk_bg.wasm", import.meta.url)) });
// a stand-in for what the client finds in a browser
// Real proofs take a second each. So three files run a third of these each,
// side by side: first.test.js, first2.test.js and first3.test.js.
const [PART, PARTS] = globalThis.PART || [0, 1];
let nth = 0;
const test = (...what) => (nth++ % PARTS === PART ? nodeTest(...what) : undefined);

const shelf = new Map();
globalThis.localStorage = { getItem: (k) => shelf.get(k) ?? null, setItem: (k, v) => shelf.set(k, String(v)) };
globalThis.window = { matchMedia: () => ({ matches: false }), addEventListener() {} };
globalThis.document = { querySelector: () => null, querySelectorAll: () => [] };
globalThis.location = { origin: "https://zapp.ing", href: "https://zapp.ing/first/" };
const { Signing, pretendServer, known } = await import("../site/js/first/room.js");

const TEXT = "We ask for the on-call rota to change.", K = 3, NAMES = ["Ayşe", "Ben", "Chloé", "Deniz", "Mallory"];
const prover = async (json) => zk.prove(json), byCode = (a, b) => (a.code < b.code ? -1 : 1);
const soon = () => Date.now() + 2 * R.HOUR;
const noise = (size = 145000) => { const out = new Uint8Array(size); for (let i = 0; i < size; i += 65536) crypto.getRandomValues(out.subarray(i, i + 65536)); return out; };
const refused = (status, words) => (err) => err.status === status && words.test(err.message);

// ---------------------------------------------------------------- the rules
// A room at the level of the rules, where people can lie: `lies` gives the
// mark somebody writes into their card.
async function room({ names = NAMES, k = K, lies = {}, ballots = {}, now = Date.now } = {}) {
  const until = soon(), { secret, sealed } = await R.writeStatement({ text: TEXT, k, until }), id = B.roomId(secret), key = random32(), who = {}, server = pretendServer(zk, now), token = B.joinToken(secret);
  await server.post({ kind: "create", room: id, host: B.hostHash(key), pass: B.passHash(secret), sealed, k, until, size: null });
  for (const n of names) { who[n] = await R.join(secret, n, { ballot: ballots[n] || null, mark: lies[n] ? lies[n](id) : null }); await server.post({ kind: "join", ...who[n].request }); }
  const people = await R.readPeople(secret, (await server.state()).members);
  await server.post({ kind: "lock", key });
  await server.post({ kind: "close", key, v: (await server.state()).v, tags: R.tagsOf(people) });
  // what a page of one's own can send, without the checks of ours
  const make = (n, view, words = (m) => m, blank = false) => { const seed = who[n].ballot.seed, message = words(R.contract(id, view)); return { code: R.codeOf(id, seed, blank), proof: zk.prove(R.toProve(id, view.members, seed, message, blank)), message: hex(message), sent: true }; };
  const send = (kind) => (s) => server.post({ kind, token, code: s.code }, s.proof);
  return { secret, id, key, server, who, people, token, make, view: await server.state(), send: send("sign"), skip: send("skip"), add: send("add") };
}

const a = await room(), sig = {};
for (const n of ["Ayşe", "Ben", "Chloé", "Mallory"]) sig[n] = a.make(n, a.view);
const late = a.make("Deniz", a.view, R.lateContract), blank = a.make("Deniz", a.view, R.blankContract, true), trio = ["Ayşe", "Ben", "Chloé"].map((n) => sig[n]).sort(byCode);
const show = (first, later = [], { mine = null, over = {} } = {}) => R.open(zk, a.secret, { ...a.view, ...over }, { first, later }, { mine });

test("below the number nothing shows; with the last signature all names open together", async () => {
  const before = JSON.stringify(await a.server.state());
  assert.deepEqual(await a.send(sig.Ayşe), { ok: true });
  assert.deepEqual(await a.send(sig.Ben), { ok: true });
  assert.deepEqual(await a.send(sig.Ben), { ok: true }, "twice: the same answer, and it counts once");
  for (let i = 0; i < 2; i++) assert.deepEqual(await a.skip(blank), { ok: true }, "and so for a blank, which counts for nothing");
  assert.equal(JSON.stringify(await a.server.state()), before, "what anybody can read is the same, version included");
  await assert.rejects(a.server.signatures(), refused(403, /not opened/));
  assert.deepEqual(await a.send(sig.Chloé), { ok: true }, "not even the last one is told");
  const view = await a.server.state(), first = await a.server.signatures();
  assert.deepEqual([view.state, first.length], ["open", 3], "the blank is gone");
  const r = await R.open(zk, a.secret, view, { first }, { mine: sig.Ben });
  assert.deepEqual([r.ok, r.names, r.problems, r.mine, r.count, r.statement.text], [true, ["Ayşe", "Ben", "Chloé"], [], true, 3, TEXT]);
  await assert.rejects(a.send(sig.Mallory), refused(409, /names are open/));
  await assert.rejects(a.skip(blank), refused(409, /names are open/), "and a blank is refused in the same words");
});

test("there is no way back: nobody is taken off a closed list or leaves it, and it does not open again", async () => {
  const b = await room({ names: NAMES.slice(0, 3) }), { v, tags } = b.view, ben = b.who.Ben;
  await assert.rejects(b.server.post({ kind: "remove", key: b.key, cms: [ben.request.cm] }), refused(409, /list is closed/));
  await assert.rejects(b.server.post({ kind: "leave", ...R.leaving(ben.ballot) }), refused(409, /list is closed/));
  for (const kind of ["lock", "unlock"]) await assert.rejects(b.server.post({ kind, key: b.key }), refused(409, /locked/));
  await assert.rejects(b.server.post({ kind: "close", key: b.key, v, tags }), refused(409, /already closed/));
  await assert.rejects(b.server.post({ kind: "join", ...(await R.join(b.secret, "Eve")).request }), refused(409, /list is closed/));
});

test("a member cannot find out from the server whether somebody has signed", async () => {
  const b = await room({ names: NAMES.slice(0, 4) }), s = b.make("Ayşe", b.view), marks = b.people.map((p) => p.mark);
  const ask = (code) => b.send({ code, proof: sig.Mallory.proof }).then((r) => JSON.stringify(r), (e) => e.status + e.message);
  const asked = async () => { const all = []; for (const c of [...marks, s.code]) all.push(await ask(c)); return all; };
  const before = await asked();
  await b.send(s);
  assert.deepEqual(await asked(), before, "the same answers after Ayşe signed, even to her very code");
});

test("a signature that would not open to a name is refused before it counts", async () => {
  const b = await room({ lies: { Mallory: () => random32() } });
  await assert.rejects(b.send(b.make("Mallory", b.view)), refused(403, /belongs to nobody/));
  const other = { ...a.view, tags: [...a.view.tags.slice(1), random32()].sort() };
  assert.match((await R.check(a.secret, other)).faults.join(), /might not open to a name/);
  assert.deepEqual((await R.check(a.secret, a.view)).faults, []);
});

test("two who swap marks sign under each other's names, and touch nobody else", async () => {
  // Like lending somebody your ballot: both have to want it.
  const ballots = { Eve: { seed: random32() }, Mallory: { seed: random32() } }, of = (n) => (id) => R.markOf(R.codeOf(id, ballots[n].seed));
  const b = await room({ names: ["Ayşe", "Ben", "Eve", "Mallory"], ballots, lies: { Eve: of("Mallory"), Mallory: of("Eve") } });
  assert.deepEqual((await R.check(b.secret, b.view)).faults, [], "nobody can see it beforehand");
  for (const n of ["Ayşe", "Ben", "Mallory"]) await b.send(b.make(n, b.view));
  const r = await R.open(zk, b.secret, await b.server.state(), { first: await b.server.signatures() });
  assert.deepEqual(r.names, ["Ayşe", "Ben", "Eve"], "Mallory signed, and Eve is named");
});

test("nobody signs as somebody else, without the link, elsewhere, or with a blank", async () => {
  const b = await room({ names: NAMES.slice(0, 3) }), s = b.make("Ayşe", b.view), t = b.make("Ben", b.view), empty = b.make("Ben", b.view, R.blankContract, true);
  await assert.rejects(b.send(sig.Ayşe), refused(403, /belongs to nobody/), "a signature from another room");
  await assert.rejects(b.send({ code: t.code, proof: s.proof }), refused(403, /does not verify/));
  await assert.rejects(b.send(empty), refused(403, /belongs to nobody/), "a blank as a signature");
  await assert.rejects(b.skip(s), refused(403, /does not verify/), "a signature as a blank");
  await assert.rejects(b.skip({ code: random32(), proof: noise() }), refused(403, /does not verify/), "a blank is checked, not waved through");
  for (const token of [random32(), undefined, B.passHash(b.secret)]) for (const [kind, x] of [["sign", s], ["skip", empty]]) await assert.rejects(b.server.post({ kind, token, code: x.code }, x.proof), refused(403, /with the link/));
  assert.equal((await b.server.state()).state, "signing");
});

test("statement, number, deadline or list changed for one person: not signed, not counted, not opened", async () => {
  const { view, secret } = a, faults = async (over) => (await R.check(secret, { ...view, ...over })).faults.join();
  assert.match(await faults({ k: 4 }), /another number/);
  assert.match(await faults({ until: view.until + 1 }), /another deadline/);
  assert.match(await faults({ members: view.members.slice(1) }), /not those of the people/);
  const stranger = (await R.join(B.newSecret(), "Eve")).request;
  assert.match(await faults({ members: [...view.members, stranger] }), /cannot be read/);
  const swapped = view.members.map((m, i) => (i ? m : { ...m, exit: random32() }));
  assert.match(await faults({ members: swapped }), /cannot be read/, "what somebody can leave with is locked to their card");
  // whoever has the link can seal other words with it, but the link was made from these
  for (const words of [["Something else.", K, view.until], [TEXT, 4, view.until], [TEXT, K, view.until + 1]]) {
    const over = { sealed: await R.sealWords(secret, [...words, random32()]), k: words[1], until: words[2] };
    assert.match(await faults(over), /not the one this link was made for/);
    const r = await show(trio, [], { over, mine: sig.Ayşe });
    assert.deepEqual([r.ok, r.names], [false, []]);
  }
  const b = await room({ names: NAMES.slice(0, 3) });
  await assert.rejects(b.send(b.make("Ayşe", { ...b.view, k: 4 })), refused(403, /does not verify/));
});

test("a server that drops, repeats, reorders or publishes too early is noticed", async () => {
  const [x, y, z] = trio, less = ["Ayşe", "Chloé", "Mallory"].map((n) => sig[n]).sort(byCode);
  const without = await show(less, [], { mine: sig.Ben });
  assert.deepEqual([without.ok, without.mine, without.names.length], [false, false, 3]);
  assert.match(without.problems.join(), /Your own signature is missing/);
  const lost = await show(less, [], { mine: { ...sig.Ben, sent: false } });
  assert.deepEqual([lost.ok, lost.mine], [true, null], "one that was never confirmed may be missing");
  for (const list of [[x, y], [x, x, y], [y, x, z], [{ ...x, proof: y.proof }, y, z], [], [x, y, z, sig.Mallory].sort(byCode)]) { const r = await show(list); assert.deepEqual([r.ok, r.names], [false, []]); }
});

test("THE STATED LIMITS: the server with one member; and k - 1 who sign together", async () => {
  const b = await room({ names: ["Boss", "Friend", "Victim"] }), s = b.make("Victim", b.view), empty = b.make("Victim", b.view, R.blankContract, true);
  // what the server stores is enough for anybody who has the link
  assert.equal(b.people.find((p) => p.mark === R.markOf(s.code)).name, "Victim");
  // without the link the server has sealed cards and sorted marks, and nothing that joins the two
  assert.ok(!b.view.members.some((m) => JSON.stringify(m).includes(R.markOf(s.code))));
  // a blank's code names nobody. But when everybody else has signed, it is no secret whose it is.
  assert.ok(!b.people.some((p) => p.mark === R.markOf(empty.code)) && !JSON.stringify(b.view).includes(empty.code));
  for (const x of [s, b.make("Boss", b.view), b.make("Friend", b.view)]) await b.send(x);
  assert.deepEqual((await R.open(zk, b.secret, await b.server.state(), { first: await b.server.signatures() })).names, ["Boss", "Friend", "Victim"], "but they are named as well");
});

test("limits of a statement, its deadline and its number", async () => {
  const until = soon(), write = (over) => R.writeStatement({ text: TEXT, k: 3, until, ...over });
  for (const k of [2, 101, 3.5, "3"]) await assert.rejects(write({ k }), /At least 3/);
  for (const text of ["", " \u200b\n ", "--"]) await assert.rejects(write({ text }), /Write a statement/);
  await assert.rejects(write({ text: "a".repeat(601) }), /at most 600/);
  const long = await write({ text: "\u{1F600}".repeat(600) }), short = await write({}), lines = await write({ text: " Dear all,\r\n\r\n\r\n\r\nno\u200b more.\n" });
  assert.equal(long.sealed.length, short.sealed.length, "sealed text does not show its length");
  assert.ok(R.isSealed(long.sealed, "statement") && short.secret !== (await write({})).secret, "every link is another");
  assert.equal((await R.readStatement(lines.secret, lines.sealed)).text, "Dear all,\n\nno more.");
  await assert.rejects(R.readStatement(long.secret, long.sealed + "\n"));
  const now = Date.now(), fault = (ms) => R.deadlineFault(now + ms, now), t = 1000 * R.HOUR;
  assert.deepEqual([fault(R.HOUR), fault(14 * R.DAY)], [null, null]);
  assert.match(fault(R.HOUR / 2), /an hour/); assert.match(fault(15 * R.DAY), /14 days/); assert.match(fault(-1), /an hour/);
  // names can be added until the deadline, or for a day after the opening if that is later
  assert.deepEqual([R.addingEnds(t + 3 * R.DAY, t), R.addingEnds(t + 60000, t), R.addingEnds(t + 60000, t + 1)], [t + 3 * R.DAY, t + R.DAY, t + R.DAY + R.HOUR]);
});

test("names can be added once it is open: never before, once each, and for a time", async () => {
  let at = Date.now();
  const b = await room({ names: NAMES.slice(0, 4), now: () => at }), early = ["Ayşe", "Ben", "Chloé"].map((n) => b.make(n, b.view)), dee = b.make("Deniz", b.view, R.lateContract), soonest = refused(409, /not opened yet/);
  await assert.rejects(b.add(dee), soonest);
  await b.send(early[0]); await b.send(early[1]);
  await assert.rejects(b.add(dee), soonest, "the same words with two signatures as with none");
  await assert.rejects(b.server.later(0), refused(403, /not opened/));
  await b.send(early[2]);
  const open = await b.server.state();
  assert.deepEqual([open.state, open.later, open.addUntil], ["open", 0, R.addingEnds(b.view.until, at)]);
  await assert.rejects(b.add(b.make("Deniz", open)), refused(403, /does not verify/), "a signature of the other kind");
  for (let i = 0; i < 2; i++) await b.add(dee);
  await b.add({ ...early[0], proof: b.make("Ayşe", open, R.lateContract).proof });
  const all = await b.server.state(), r = await R.open(zk, b.secret, all, { first: await b.server.signatures(), later: await b.server.later(0) });
  assert.deepEqual([all.later, all.v], [1, open.v + 1], "twice, and by somebody who is named already: nothing changes");
  assert.deepEqual([r.ok, r.names, r.first, r.later], [true, ["Ayşe", "Ben", "Chloé", "Deniz"], ["Ayşe", "Ben", "Chloé"], ["Deniz"]]);
  at = open.addUntil;
  await assert.rejects(b.add(dee), refused(409, /too late/));
});

test("the server cannot show a late name as one of the first, or the other way round", async () => {
  const honest = await show(trio, [late], { mine: late });
  assert.deepEqual([honest.ok, honest.first, honest.later, honest.mine], [true, ["Ayşe", "Ben", "Chloé"], ["Deniz"], true]);
  assert.deepEqual((await show([trio[0], trio[1], late].sort(byCode))).names, []);
  const demoted = await show(trio, [late, sig.Mallory]);
  assert.deepEqual([demoted.ok, demoted.first.length, demoted.later], [false, 3, ["Deniz"]]);
  assert.match(demoted.problems.join(), /added later has no valid signature/);
  assert.match((await show([...trio, sig.Mallory].sort(byCode))).problems.join(), /more people among the first/);
  assert.match((await show(trio, [late, late])).problems.join(), /counted twice/);
  assert.match((await show(trio, [], { mine: late })).problems.join(), /own signature is missing/);
  // somebody whose first try crossed with the opening, and was kept
  const kept = a.make("Mallory", a.view, R.lateContract);
  assert.match((await show([trio[0], trio[1], sig.Mallory].sort(byCode), [], { mine: kept })).problems.join(), /among the first, although/);
});

// ---------------------------------------------------------------- one device
const person = (secret, server, over = {}) => new Signing(secret, { server, prove: prover, checker: zk, keep: false, ...over });
async function circle(names, { k = 3, now = Date.now, invites = null, over = {} } = {}) {
  const server = pretendServer(zk, now), host = person(null, server, { now });
  await host.create({ text: TEXT, k, until: soon(), invites, me: names[0], ...over });
  const all = [host, ...names.slice(1).map((n) => person(host.secret, server, { now, invitation: invites && host.me.invites.find((i) => i.name === n).code }))];
  for (const [i, r] of all.entries()) await r.join(names[i]);
  await everyone(all);
  return Object.assign(all, { server });
}
const everyone = (all) => Promise.all(all.map((r) => r.refresh())), cut = (server) => ({ ...server, post: async () => { throw new TypeError("network cut"); } }), lossy = (server) => ({ ...server, post: async (m, p) => { await server.post(m, p); throw new Error("connection lost"); } });
const shutList = async (host) => { await host.lock(); await host.close(); }, closed = async (names, options) => { const all = await circle(names, options); await shutList(all[0]); await everyone(all); return all; };

test("the client: from the first name to the last signature", async () => {
  const all = await circle(NAMES.slice(0, 4)), [host, ben, chloe, deniz] = all, eve = person(host.secret, all.server);
  await eve.refresh();
  assert.deepEqual([eve.stage, eve.statement.text, eve.isHost, eve.joined], ["joining", TEXT, false, false], "readable before joining");
  await assert.rejects(eve.join("BEN"), /already a Ben/);
  assert.deepEqual([ben.stage, ben.people.map((p) => [p.name, p.me, p.cms.length]).sort()], ["waiting", [["Ayşe", false, 1], ["Ben", true, 1], ["Chloé", false, 1], ["Deniz", false, 1]]]);
  await ben.sign();
  assert.equal(ben.me.cast, null, "nothing is signed while the list is open");
  await shutList(host); await everyone(all); await eve.refresh();
  assert.deepEqual([host.stage, eve.stage, ben.faults, ben.changes, host.state.closed], ["signing", "outside", [], [], true]);
  await host.sign(); await ben.sign(); await deniz.decline();
  assert.deepEqual([ben.stage, deniz.stage, deniz.me.declined, chloe.stage], ["signed", "signing", true, "signing"]);
  assert.equal(await chloe.refresh(), false, "there is nothing new to see");
  // a choice is final
  await deniz.sign(); await ben.decline();
  assert.deepEqual([deniz.me.signed, deniz.me.cast.kind, ben.me.cast.kind, ben.me.declined], [false, "skip", "sign", false]);
  await chloe.sign(); await everyone(all);
  assert.deepEqual(all.map((r) => r.stage), ["open", "open", "open", "open"]);
  const steps = [], r = await ben.reveal((step, d) => steps.push([step, d.done, d.of, d.ok]));
  assert.deepEqual([r.ok, r.names, r.problems, r.mine, r.count], [true, ["Ayşe", "Ben", "Chloé"], [], true, 3]);
  assert.deepEqual(r.signers, ["Ayşe", "Ben", "Chloé"].map((name) => ({ name, cm: ben.people.find((p) => p.name === name).cms[0], late: false })));
  assert.deepEqual(steps, [["signature", 1, 3, true], ["signature", 2, 3, true], ["signature", 3, 3, true]]);
  assert.ok(!ben.me.ballots[0].seed, "what it signed with is no longer needed, and gone");
  // whoever declined can add their name now, in public
  assert.deepEqual([(await deniz.reveal()).mine, deniz.canAdd, ben.canAdd, deniz.me.declined], [null, true, false, false]);
  const sent = [], real = all.server;
  deniz.server = { ...lossy(real), post: async (m, p) => { sent.push(m.kind); return lossy(real).post(m, p); } };
  await assert.rejects(deniz.sign(), /connection lost/);
  assert.equal(deniz.unsure, true);
  await deniz.resend();
  assert.deepEqual([sent, deniz.me.signed, deniz.canAdd, deniz.unsure], [["add"], true, false, false], "found there already");
  // a page that is open hears of it, and fetches only what is new
  ben.server = { ...real, signatures: async () => { throw new Error("read twice"); } };
  await ben.hear({ v: ben.state.v + 1, later: 1 });
  const after = await ben.reveal();
  assert.deepEqual([after.ok, after.first, after.later, after.signers.filter((s) => s.late).length], [true, r.names, ["Deniz"], 1]);
});

test("a device forgets what it signed with when that is no longer needed", async () => {
  let at = Date.now();
  shelf.clear();
  const server = pretendServer(zk, () => at), open = (secret, keep) => person(secret, server, { keep, now: () => at }), one = open(null, true);
  await one.create({ text: TEXT, k: 3, until: soon() }); await one.join("Ada");
  const others = [open(one.secret, false), open(one.secret, false)];
  for (const [i, o] of others.entries()) await o.join(["Ben", "Cem"][i]);
  const two = open(one.secret, true); await two.refresh(); await one.refresh();
  assert.ok(two.joined && two.isHost, "the second tab knows who it is");
  await shutList(one); await two.refresh(); await one.sign();
  await two.decline(); // an old tab must not change what this person chose
  assert.equal(two.stage, "signed");
  const again = open(one.secret, true); await again.refresh();
  assert.ok(again.stage === "signed" && known()[0].secret === one.secret);
  const { seed } = again.me.ballots[0], { code } = again.me.cast;
  at = again.state.until; await again.refresh();
  assert.equal(again.stage, "expired");
  const kept = [...shelf.values()].join();
  assert.ok(!kept.includes(seed) && !kept.includes(code) && !/"(signed|declined)":true|"seen":\{"/.test(kept), "nothing on this device says who signed, or who was there");
  await assert.rejects(server.signatures(), refused(403, /not opened/));
  assert.ok(!Object.keys(again.state).some((k) => /count|signatures|votes/.test(k)));
});

test("the client adds no name where the server only says that it is open", async () => {
  const all = await closed(NAMES.slice(0, 3)), [host, ben] = all, sent = [];
  await host.sign();
  const early = { code: host.me.cast.code, proof: zk.prove(R.toProve(host.id, host.state.members, host.me.ballots[0].seed, R.contract(host.id, host.state))) };
  ben.server = { ...all.server, state: async () => ({ ...host.state, v: 99, state: "open", addUntil: soon(), later: 0 }), signatures: async () => [early], post: async (m) => { sent.push(m); return { ok: true }; } };
  await ben.refresh();
  assert.ok(ben.stage === "open" && ben.canAdd);
  await assert.rejects(ben.sign(), /before enough people had signed/);
  assert.deepEqual([sent, ben.canAdd, ben.me.signed], [[], false, false]);
});

test("a list too short to reach the number cannot be closed", async () => {
  const all = await circle(NAMES.slice(0, 3), { k: 4 }), [host] = all;
  await host.lock();
  await assert.rejects(host.close(), /at least 4 people, because 4 must sign. 3 are on it/);
  await assert.rejects(all.server.post({ kind: "close", key: host.me.host, v: host.state.v, tags: [] }), refused(409, /at least 4 people/));
  await assert.rejects(person(null, pretendServer(zk)).create({ text: TEXT, k: 4, until: soon(), invites: ["Ben", "Cem"], me: "Ada" }), /Fewer people/);
});

test("a lost answer to starting, joining or leaving does no harm", async () => {
  const real = pretendServer(zk), host = person(null, lossy(real));
  await host.create({ text: TEXT, k: 3, until: soon(), invites: ["Ben", "Cem"], me: "Ada" });
  assert.deepEqual([host.stage, host.me.invites.length, host.state.invited], ["joining", 3, { total: 3, used: 0 }]);
  await host.join("Ada"); await host.join("Ada again");
  assert.deepEqual([host.joined, host.people.length, host.faults], [true, 1, []]);
  await host.lock(); await host.unlock();
  await host.leave();
  assert.deepEqual([host.stage, host.removed, host.state.invited.used], ["joining", false, 0]);
  assert.match(host.linkFor(host.me.invites[1], "https://zapp.ing"), /^https:\/\/zapp\.ing\/first\/#[\w-]{22}\.[\w-]{22}\.\w+$/);
  // a try that never arrived leaves nothing behind, and the next one is another link
  shelf.clear();
  const late = person(null, cut(pretendServer(zk)), { keep: true });
  await assert.rejects(late.create({ text: TEXT, k: 3, until: soon() }), /network cut/);
  assert.equal(known().length, 0);
});

test("a lost answer: the same choice is sent again and counts once", async () => {
  const all = await closed(NAMES.slice(0, 4)), [host, ben, chloe, deniz] = all, real = all.server;
  for (const [r, act] of [[ben, "sign"], [deniz, "decline"]]) {
    r.server = lossy(real);
    await assert.rejects(r[act](), /connection lost/);
    const { code } = r.me.cast;
    assert.ok(r.unsure && r.stage === "signing");
    r.server = real; await r.resend();
    assert.deepEqual([r.unsure, r.me.cast.code === code, r.me.signed, r.me.declined], [false, true, act === "sign", act === "decline"]);
  }
  await host.sign(); await chloe.refresh();
  assert.equal(chloe.stage, "signing", "two people have signed, not three");
  // the answer to the last one is lost: it is open, and Chloé is among them
  chloe.server = lossy(real);
  await assert.rejects(chloe.sign(), /connection lost/);
  assert.equal(chloe.stage, "open");
  assert.deepEqual([(await chloe.reveal()).mine, chloe.me.signed, chloe.unsure], [true, true, false]);
});

// ---------------------------------------------------------------- the review
// What a hostile reviewer got through, one test for each.

test("review, swap: whom the host took off is known to all, whoever comes after", async () => {
  const all = await circle(["Hana", "Ben", "Chloé", "Victoria"]), [host, ben, chloe, victim] = all;
  for (const r of [ben, chloe]) await host.remove(r.me.ballots[0].commitment);
  await ben.refresh();
  assert.deepEqual([ben.stage, ben.removed, ben.me.ballots], ["joining", true, null]);
  for (const name of ["Ben", "\u0181loe"]) await person(host.secret, all.server).join(name); // one looks the same, one nearly
  await host.refresh(); await shutList(host);
  const late = person(host.secret, all.server); // somebody who never saw the real ones
  for (const r of [victim, late]) { await r.refresh(); assert.deepEqual([...r.changes].sort((x, y) => (x.name < y.name ? -1 : 1)), [{ name: "Ben", back: true }, { name: "Chloé", back: false }]); }
  // a server that hides it from her asks her to sign something else, and is noticed by whoever saw them
  const hidden = { ...victim.state, gone: [] };
  assert.notEqual(hex(R.contract(host.id, hidden)), hex(R.contract(host.id, victim.state)));
  victim.me.seen = { ...victim.me.seen, [host.state.gone[0].cm]: { name: "Ben", exit: host.state.gone[0].exit } };
  for (const left of [[], [{ cm: host.state.gone[0].cm, key: random32() }]]) { // nor can it say that he left
    victim.server = { ...all.server, state: async () => ({ ...hidden, left, v: victim.state.v + 1 }) };
    await victim.refresh();
    assert.match(victim.faults.join(), /“Ben” was on the list before/);
    await assert.rejects(victim.sign(), /was on the list before/);
  }
});

test("review, two: people can leave while the list is open, only they themselves, and no name stays", async () => {
  const all = await circle(["Hana", "Ben", "Chloé"]), [host, ben, chloe] = all, { server, secret } = Object.assign(host, { server: all.server }), { seed, commitment: cm } = ben.me.ballots[0], card = ben.state.members.find((m) => m.cm === cm);
  for (const proof of [{ ...R.leaving(chloe.me.ballots[0]), cm }, { cm, key: random32() }, { cm, key: card.exit }, { cm }]) await assert.rejects(server.post({ kind: "leave", ...proof }), refused(403, /themselves/));
  await ben.leave(); await everyone(all);
  assert.deepEqual([ben.stage, ben.removed, ben.me.ballots, host.people.length], ["joining", false, null, 2]);
  assert.ok(!JSON.stringify(host.state).includes(card.card), "his card is gone");
  for (const r of [host, chloe]) assert.deepEqual([r.changes, r.faults], [[], []], "those who saw him are not alarmed: he has shown that it was he who left");
  // nobody can put him back, not with everything that was ever public about him
  await assert.rejects(server.post({ kind: "join", ...card, token: B.joinToken(secret) }), refused(409, /is or was on the list/));
  await ben.join("Ben"); await everyone(all);
  assert.ok(ben.joined && ben.me.ballots[0].commitment !== cm && ben.me.ballots[0].seed !== seed, "he comes back with a new ballot");
  assert.deepEqual([host.changes, host.faults], [[], []]);
  // people who come and go cannot write anything on the record of an honest list
  for (const n of ["HR knows about this", "Hana K"]) { const p = person(secret, server); await p.join(n); await p.leave(); }
  await chloe.refresh();
  assert.deepEqual([chloe.changes, chloe.faults], [[], []]);
  await host.remove(ben.me.ballots[0].commitment);
  await assert.rejects(server.post({ kind: "join", ...host.state.gone[0], token: B.joinToken(secret) }), refused(409, /is or was on the list/));
});

// Everything that follows from a ballot's seed and must stay on the device.
const secretsOf = (id, { seed, commitment: cm }) => {
  const blank = entry("zapping-first-blank:" + id, seed).commitment;
  return [seed, ...[false, true].flatMap((b) => { const { s, rho } = JSON.parse(R.toProve(id, [{ cm, blank }], seed, "", b)); return [s, rho]; })];
};

test("review, five A: what leaving gives the server is of no use for signing", async () => {
  const all = await circle(["Hana", "Ben", "Cem", "Dee"]), [host, ben] = all, real = all.server, caught = [];
  ben.server = { ...real, post: async (m, p) => { if (m.kind !== "leave") return real.post(m, p); caught.push(m); throw Object.assign(new Error("The list is about to be closed. Nobody can join or leave it now."), { status: 409 }); } };
  await assert.rejects(ben.leave(), /about to be closed/);
  await shutList(host); await everyone(all);
  // the server tries every value it was given, and all that is public, as whatever could sign
  const values = [...new Set((JSON.stringify(caught) + JSON.stringify(ben.state)).match(/[0-9a-f]{64}/g))], { members, tags } = ben.state, cms = members.map((m) => m.cm), c = scopeHash(R.scopeOf(ben.id));
  assert.equal(caught.length, 1); assert.ok(values.length > 10);
  for (const x of values) {
    assert.ok(!cms.includes(entry(R.scopeOf(ben.id), x).commitment) && !tags.includes(R.markOf(nullifier(x))) && !tags.includes(R.markOf(x)), "a seed, a secret or a code");
    for (const y of values) assert.ok(!cms.includes(commitment(1, x, y, c)), "an opening");
  }
  assert.deepEqual(Object.keys(caught[0]).sort(), ["cm", "key", "kind"]);
});

test("review, five A: a page says so if its own name is shown and it never signed", async () => {
  const all = await closed(["Hana", "Ben", "Cem", "Dee"]), [host, ben, cem, dee] = all, says = /Your name is shown, but this device did not sign/;
  const thief = Object.assign(person(host.secret, all.server), { me: structuredClone(ben.me) }); // whoever has his ballot
  await thief.refresh(); await ben.decline();
  await thief.sign(); await cem.sign(); await dee.sign(); await everyone(all); await thief.refresh();
  const r = await ben.reveal();
  assert.deepEqual([r.ok, r.names.includes("Ben"), ben.canAdd], [false, true, false]);
  assert.match(r.problems.join(), says);
  await assert.rejects((async () => { ben.shown = false; await ben.sign(); })(), says);
  // nobody else is alarmed: those who signed, those who did not, and a browser that was cleared
  for (const x of [thief, cem, dee, host, person(host.secret, all.server)]) { await x.refresh(); const y = await x.reveal(); assert.deepEqual([y.ok, y.problems], [true, []]); }
});

test("review, five: no request carries what a person signs with, or anything it follows from", async () => {
  const sent = [], all = await circle(["Hana", "Ben", "Cem", "Dee"], { invites: ["Ben", "Cem", "Dee"] }), real = all.server, watched = { ...real, post: async (m, p) => { sent.push(m); return real.post(m, p); } };
  const spare = person(null, { ...pretendServer(zk), post: async (m) => { sent.push(m); throw new Error("enough"); } });
  await assert.rejects(spare.create({ text: TEXT, k: 3, until: soon(), invites: ["Ben", "Cem"], me: "Hana" }), /enough/);
  const [host, ben, cem, dee] = all, ballots = [];
  for (const r of all) r.server = watched;
  const keep = () => all.forEach((r) => r.me.ballots && ballots.push({ ...r.me.ballots[0] }));
  keep(); await ben.leave(); await ben.join("Ben"); keep();
  await host.refresh(); await host.remove(cem.me.ballots[0].commitment); await cem.refresh(); await cem.join("Cem"); keep();
  await host.refresh(); await host.lock(); await host.unlock(); await shutList(host); await everyone(all);
  await dee.decline(); for (const r of [host, ben, cem]) await r.sign();
  await dee.refresh(); await dee.sign();
  const fields = {};
  for (const { kind, ...m } of sent) fields[kind] = [...new Set([...(fields[kind] || "").split(" "), ...Object.keys(m)])].sort().join(" ").trim();
  assert.deepEqual(fields, {
    create: "host invites k pass room sealed size until", join: "blank card cm exit token who", leave: "cm key", remove: "cms key",
    lock: "key", unlock: "key", close: "key tags v", sign: "code token", skip: "code token", add: "code token",
  });
  const all64 = (ms) => JSON.stringify(ms), without = all64(sent.filter((m) => m.kind !== "leave"));
  for (const b of ballots) {
    for (const x of secretsOf(host.id, b)) assert.ok(!all64(sent).includes(x), "a seed or an opening");
    assert.ok(!without.includes(b.exit), "what it takes to leave, before anybody leaves");
    // nor is it made from them: another ballot of the same seed has another
    assert.notEqual((await R.join(host.secret, "x", { ballot: { seed: b.seed } })).ballot.exit, b.exit);
  }
  // a code is sent by whoever signs, and by nobody else
  const codes = [...new Set(ballots.map((b) => R.codeOf(host.id, b.seed)))];
  assert.equal(codes.filter((c) => all64(sent).includes(c)).length, 4);
});

test("review, flap: coming and going does not keep the list from closing, and runs out", async () => {
  for (const invites of [null, ["Ben", "Cem", "Mal"]]) {
    const all = await circle(["Hana", "Ben", "Cem"], { invites, over: invites ? {} : { size: 4 } }), [host] = all, mal = person(host.secret, all.server, { invitation: invites && host.me.invites[3].code });
    let turns = 0;
    await assert.rejects((async () => { for (;; turns++) { await mal.join("Mal"); await mal.leave(); } })(), refused(409, invites ? /used too often/ : /takes no more/));
    assert.equal(turns, invites ? R.SEAT_USES : 3 * 4 - 3);
    if (invites) { await all[1].leave(); await all[1].join("Ben"); } // others are not held up by it
    await host.lock();
    await assert.rejects(person(host.secret, all.server).join("Eve"), refused(invites ? 403 : 409, invites ? /personal link/ : /about to be closed/));
    await assert.rejects(all[2].server.post({ kind: "leave", ...R.leaving(all[2].me.ballots[0]) }), refused(409, /about to be closed/));
    await host.close();
    assert.deepEqual([host.stage, host.changes], ["signing", []]);
  }
});

test("review, two: nothing says who wrote it, or who came when", async () => {
  const all = await circle(["Zoe", "Ben", "Ann", "Cem"], { invites: ["Ben", "Ann", "Cem"] }), [host] = all, people = await R.readPeople(host.secret, host.state.members);
  for (const p of people) assert.equal(p.who, R.whoOf(host.secret, p.name), "the writer's link is for a name like everybody's");
  await assert.rejects(person(null, pretendServer(zk)).create({ text: TEXT, k: 3, until: soon(), invites: ["Ben", "Cem"] }), /your own name/);
  await assert.rejects((async () => { await host.leave(); await host.join("Somebody"); })(), refused(403, /under the name it was made for/));
  // the same order for everybody, whether their page heard of each one or read the list at once
  const heard = person(host.secret, all.server); await heard.refresh();
  const news = (await R.join(host.secret, "Dee")).request;
  await heard.hear({ v: heard.state.v + 1, member: { card: news.card, cm: news.cm, blank: news.blank, exit: news.exit, who: null } });
  for (const list of [people, heard.people.map((p) => ({ cm: p.cms[0] })), all[1].state.members]) assert.deepEqual(list.map((p) => p.cm), list.map((p) => p.cm).sort());
});

test("review, recreate and rejoin: other words never stand behind the same link", async () => {
  const all = await circle(["Ann", "Ben", "Cem"]), [ann] = all, { secret } = ann, until = soon();
  // the room is gone, and somebody with the link makes it again
  const again = pretendServer(zk), forged = await R.sealWords(secret, ["The boss must go.", 3, until, random32()]);
  await again.post({ kind: "create", room: ann.id, host: B.hostHash(random32()), pass: B.passHash(secret), size: null, sealed: forged, k: 3, until });
  for (const r of [person(secret, again), Object.assign(person(secret, again), { me: { ...ann.me, ballots: [{ commitment: ann.me.ballots[0].commitment }] } })]) {
    await r.refresh();
    assert.equal(r.statement, null);
    assert.match(r.faults.join(), /not the one this link was made for/);
    await assert.rejects(r.join("Ann"), /nothing to join/);
  }
  // a ballot whose secret is gone is replaced, not half kept
  const b = await circle(["Ann", "Ben"]), back = person(b[0].secret, b.server); back.me.ballots = [{ commitment: random32() }];
  await back.join("Cem");
  assert.ok(back.joined && back.me.ballots[0].seed);
});

test("review, closerace: the list holds still while its host looks at it", async () => {
  const all = await circle(["Hana", "Ben", "Chloé"]), [host, ben] = all, late = person(host.secret, all.server);
  await assert.rejects(host.close(), /Lock the list first/);
  await assert.rejects(all.server.post({ kind: "close", key: host.me.host, v: host.state.v, tags: [] }), refused(409, /Lock the list first/));
  await assert.rejects(all.server.post({ kind: "lock", key: random32() }), refused(403, /whoever started this/));
  await late.join("Mallory"); // just before
  await host.lock(); await ben.refresh(); await late.refresh();
  assert.deepEqual([host.state.state, host.locked, ben.locked, ben.stage, host.people.length], ["locked", true, true, "waiting", 4], "and now they can look");
  await host.remove(late.me.ballots[0].commitment);
  await assert.rejects(late.join("Mallory"), refused(409, /about to be closed/));
  await host.unlock();
  assert.equal(host.locked, false);
  await late.join("Mallory"); await host.lock();
  // the host's other page, which has not seen it all
  await assert.rejects(all.server.post({ kind: "close", key: host.me.host, v: host.state.v - 1, tags: [] }), refused(409, /list has changed/));
  await host.close();
  assert.deepEqual([host.stage, host.changes], ["signing", [{ name: "Mallory", back: true }]]);
});

test("review, invite: a personal link is for one name", async () => {
  const all = await circle(["Hana", "Ben"], { invites: ["Ben", "Chloé", "Dee"] }), [host] = all, { secret } = host, code = (n) => host.me.invites.find((i) => i.name === n).code;
  await all[1].leave();
  // her page would not, but a page of her own can put another name on the card, or claim his seat
  const chloe = person(secret, all.server, { invitation: code("Chloé") });
  await assert.rejects(chloe.join("Ben"), refused(403, /under the name it was made for/));
  const { ballot, request } = await R.join(secret, "Ben", { invitation: code("Chloé"), made: "Chloé" });
  await all.server.post({ kind: "join", ...request });
  const ben = person(secret, all.server, { invitation: code("Ben") });
  for (const r of [host, ben]) { await r.refresh(); assert.match(r.faults.join(), /“Ben” joined with a link that was made for somebody else/); }
  // if she leaves again, nothing is said about the real Ben
  await all.server.post({ kind: "leave", ...R.leaving(ballot) });
  await ben.join("Ben"); await chloe.join("Chloé");
  assert.deepEqual([ben.changes, ben.faults], [[], []]);
  await assert.rejects(person(secret, all.server, { invitation: code("Ben") }).join("Benny"), refused(403, /under the name/));
  await host.refresh();
  assert.deepEqual([host.faults, host.people.map((p) => p.name)], [[], host.people.map((p) => p.name)]);
  assert.deepEqual(host.people.map((p) => p.name).sort(), ["Ben", "Chloé", "Hana"]);
});

test("review, twins: two entries that look the same must be settled before closing", async () => {
  const all = await circle(["Ann", "Ben", "Cem"]), [host] = all;
  for (const twin of ["Ben", "\u0412\u0435n"]) {
    const { request } = await R.join(host.secret, twin);
    await all.server.post({ kind: "join", ...request });
    await host.refresh();
    assert.match(host.faults.join(), /two entries under the name “Ben”|look the same/);
    await host.lock();
    await assert.rejects(host.close(), /name “Ben”|look the same/);
    // a host who closes it all the same gets no signature
    const view = { ...host.state, state: "signing", closed: true, tags: R.tagsOf(await R.readPeople(host.secret, host.state.members)) };
    assert.equal((await R.check(host.secret, view)).faults.length, 1);
    await host.remove(request.cm); await host.unlock();
  }
  await shutList(host);
  assert.equal(host.stage, "signing");
});

test("review, lost: a cut connection does not show which choice was made", async () => {
  shelf.clear();
  const all = await closed(["Hana", "Yes", "No"]), look = (r) => [r.unsure, r.stage, r.canAdd, r.sending, JSON.stringify({ ...r.me, ballots: 0, cards: 0, name: 0, seen: 0, at: 0 }).replace(/[0-9a-f]{64}/g, "#").length], [, yes, no] = all;
  for (const r of [yes, no]) r.server = cut(all.server);
  const words = [];
  for (const [r, act] of [[yes, "sign"], [no, "decline"]]) await assert.rejects(r[act](), (e) => words.push(e.message) > 0);
  assert.deepEqual([look(yes), words[0]], [look(no), words[1]]);
  assert.equal(yes.unsure, true);
  await yes.decline(); await no.sign(); // the first choice stands, sent or not
  assert.deepEqual([yes.me.cast.kind, no.me.cast.kind], ["sign", "skip"]);
  for (const r of [yes, no]) { r.server = all.server; await r.resend(); }
  assert.deepEqual([yes.me.signed, no.me.signed, look(yes).at(-1)], [true, false, look(no).at(-1)]);
});

test("a blank that is still unconfirmed when it opens never turns into a name", async () => {
  const all = await closed(NAMES.slice(0, 4)), deniz = all[3], sent = [];
  deniz.server = cut(all.server);
  await assert.rejects(deniz.decline(), /network cut/);
  for (const r of all.slice(0, 3)) await r.sign();
  deniz.server = { ...all.server, post: async (m, p) => { sent.push(m.kind); return all.server.post(m, p); } };
  await assert.rejects(deniz.resend(), /names are open/);
  await deniz.resend();
  assert.deepEqual([deniz.stage, sent.includes("add"), deniz.unsure, deniz.canAdd], ["open", false, false, true]);
});

test("review, liar: marks are checked whatever the server calls the list", async () => {
  const all = await closed(["Hana", "Vic", "Omar"]), vic = all[1], fake = Array.from({ length: 3 }, random32).sort(), sent = [];
  for (const over of [{ closed: true }, { closed: false }, { closed: undefined, state: "signing" }, { state: "something" }]) {
    vic.server = { ...all.server, state: async () => ({ ...all[0].state, tags: fake, v: vic.state.v + 1, ...over }), post: async (m) => { sent.push(m); return { ok: true }; } };
    await vic.refresh();
    assert.match(vic.faults.join(), /marks that were published/);
    await assert.rejects(vic.sign(), /marks that were published/);
  }
  assert.equal(sent.length, 0);
});

test("review, fill: entries nobody can read go in one step, and a list does not grow for ever", async () => {
  const all = await circle(["Hana", "Ben", "Cem"]), [host] = all, real = await R.join(host.secret, "x");
  const junk = () => ({ ...real.request, card: Buffer.from(noise(220)).toString("base64"), cm: random32(), blank: random32() });
  const fill = async () => { for (;;) await all.server.post({ kind: "join", ...junk() }); };
  await assert.rejects(fill(), refused(409, /list is full/));
  await host.refresh();
  assert.match(host.faults.join(), /97 entries on the list cannot be read/);
  await host.removeUnreadable();
  assert.deepEqual([host.people.length, host.faults, host.changes], [3, [], []], "nobody is reported gone who was never there");
  await assert.rejects(fill(), refused(409, /list is full/)); await host.refresh(); await host.removeUnreadable();
  await assert.rejects(fill(), refused(409, /list is full/)); await host.refresh(); await host.removeUnreadable();
  await assert.rejects(fill(), refused(409, /takes no more/));
  await host.refresh(); await host.lock(); await host.removeUnreadable(); await host.close();
  assert.equal(host.stage, "signing");
});

// ---------------------------------------------------------------- the server itself
// worker/first.js as it is deployed, on SQLite in memory. Needs Node 22.15.
let object = null;
try {
  const { DatabaseSync } = await import("node:sqlite");
  nodeModule.registerHooks({
    resolve: (what, context, next) => (what === "cloudflare:workers" ? { url: "data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }", shortCircuit: true } : next(what, context)),
    load: (url, context, next) => (url.endsWith(".wasm") ? { format: "module", shortCircuit: true, source: `import { readFileSync } from "node:fs"; export default new WebAssembly.Module(readFileSync(new URL(${JSON.stringify(url)})));` } : next(url, context)),
  });
  globalThis.WebSocketRequestResponsePair = class {};
  const { Signing: Room, toSigning } = await import("../worker/first.js");
  object = (env = {}) => {
    const rooms = new Map(), counter = (most) => { const seen = {}; return { limit: async ({ key }) => ({ success: (seen[key] = (seen[key] || 0) + 1) <= most }) }; };
    const make = () => {
      const at = { db: new DatabaseSync(":memory:"), alarm: null, log: [], heard: [], full: false }, writes = /^\s*(INSERT|UPDATE|DELETE|CREATE)/;
      const spent = () => { if (at.full) throw new Error("Exceeded allowed rows written in Durable Objects free tier."); };
      const exec = (query, ...args) => { if (writes.test(query)) spent(); at.log.push(query); const rows = at.db.prepare(query).all(...args); return { toArray: () => rows, one: () => { assert.equal(rows.length, 1, query); return rows[0]; } }; };
      const storage = { sql: { exec }, transactionSync: (work) => { at.db.exec("BEGIN"); try { work(); at.db.exec("COMMIT"); } catch (e) { at.db.exec("ROLLBACK"); throw e; } }, setAlarm: async (t) => { spent(); at.alarm = t; }, deleteAll: async () => { spent(); at.db = new DatabaseSync(":memory:"); at.alarm = null; } };
      return Object.assign(at, { room: new Room({ storage, setWebSocketAutoResponse() {}, getWebSockets: () => [{ send: (m) => at.heard.push(JSON.parse(m)), close() {} }] }, env) });
    };
    const all = { ROOM_POSTS: counter(240), ROOM_CREATES: counter(20), ROOM_SOCKETS: counter(240), SIGNING: { idFromName: (id) => id, get: (id) => { if (!rooms.has(id)) rooms.set(id, make()); return rooms.get(id).room; } } };
    return { rooms, fetch: (path, options) => toSigning(new Request(new URL(path, location.href), options), all) };
  };
} catch { /* an older Node: these tests are skipped, and first.e2e.js covers most of them */ }
const onServer = (what, work) => test(what, { skip: object ? false : "needs Node 22.15" }, async (t) => {
  const net = object(), real = [globalThis.fetch, Date.now, console.error]; let skew = 0;
  globalThis.fetch = net.fetch; Date.now = () => real[1]() + skew; console.error = () => {};
  t.after(() => { [globalThis.fetch, Date.now, console.error] = real; });
  await work(net, (ms) => { skew += ms; });
});
// Four people over the real client, the real requests and the real object.
async function gathered(names = ["Ann", "Ben", "Cem", "Dee"]) {
  const host = person(null, null); await host.create({ text: TEXT, k: 3, until: soon() });
  const all = [host, ...names.slice(1).map(() => person(host.secret, null))];
  for (const [i, r] of all.entries()) await r.join(names[i]);
  await host.refresh(); await shutList(host); await everyone(all);
  return all;
}
// One request, as the network sees it, and what the object did for it.
async function traced(net, r, act) {
  const at = net.rooms.get(r.id), wire = [], fetch = globalThis.fetch;
  at.log.length = 0;
  globalThis.fetch = async (path, options = {}) => { const res = await fetch(path, options), copy = res.clone(); wire.push([options.method || "GET", path, (options.body || "").length, res.status, (await copy.text()).length, JSON.stringify([...res.headers])]); return res; };
  let error = null;
  try { await act(); } catch (e) { error = e.message; }
  globalThis.fetch = fetch;
  return { wire, error, sql: at.log.slice() };
}

onServer("review, flood: a blank costs the server what a signature costs", async (net) => {
  const [ann, ben] = await gathered();
  const yes = await traced(net, ann, () => ann.sign()), no = await traced(net, ben, () => ben.decline());
  assert.deepEqual(no, yes, "the same requests, answers and statements, in the same order");
  assert.equal(yes.wire[0][2], R.ENVELOPE);
  assert.equal(yes.sql.filter((q) => /INSERT|UPDATE|DELETE/.test(q)).length, 1, "one row each");
  const db = net.rooms.get(ann.id).db;
  assert.deepEqual(db.prepare("SELECT blank, length(proof) > 140000 AS whole FROM signature ORDER BY blank").all().map((x) => ({ ...x })), [{ blank: 0, whole: 1 }, { blank: 1, whole: 1 }]);
  assert.equal(net.rooms.get(ann.id).heard.filter((m) => m.v > ann.state.v).length, 0);
});

onServer("review, replies: a blank is refused where a signature is, in the same words", async (net, wait) => {
  const [ann, ben, cem, dee] = await gathered(), at = net.rooms.get(ann.id);
  // the free allowance is used up: nothing can be written
  at.full = true;
  const yes = await traced(net, ann, () => ann.sign()), no = await traced(net, ben, () => ben.decline());
  assert.deepEqual([no, yes.wire[0][3]], [yes, 503]);
  assert.ok(ann.unsure && ben.unsure);
  at.full = false;
  await ann.resend(); await ben.resend();
  // the deadline passes while both are deciding, and the alarm does not come
  assert.equal(at.alarm, ann.state.until);
  wait(3 * R.HOUR);
  const late = [];
  for (const [r, act] of [[cem, "sign"], [dee, "decline"]]) late.push(await traced(net, r, () => r[act]()));
  assert.equal(late[0].error, "The deadline has passed.");
  assert.deepEqual([late[1].wire[0], late[1].error], [late[0].wire[0], late[0].error]);
  assert.equal(at.db.prepare("SELECT COUNT(*) AS n FROM signature").get().n, 0, "the first request after the deadline deleted what was there");
  assert.deepEqual([cem.stage, cem.me.cast, dee.me.cast], ["expired", null, null]);
});

onServer("an alarm that fails: signatures go with the next request of any kind, and it keeps trying", async (net, wait) => {
  const count = (at) => at.db.prepare("SELECT COUNT(*) AS n FROM signature").get().n;
  for (const ask of [(r) => r.server.state(1), (r) => fetch("/api/first/" + r.id + "/live", { headers: { upgrade: "websocket" } }), (r) => fetch("/api/first/" + r.id + "/signatures"), (r) => r.server.post({ kind: "unlock", key: random32() })]) {
    const [ann] = await gathered(["Ann", "Ben", "Cem"]), at = net.rooms.get(ann.id);
    await ann.sign();
    wait(9 * R.HOUR);
    assert.equal(count(at), 1);
    await Promise.resolve(ask(ann)).catch(() => {});
    assert.equal(count(at), 0, String(ask));
    assert.equal(at.alarm, ann.state.until + R.DAY, "the next alarm deletes the room");
  }
  const [ann] = await gathered(["Ann", "Ben", "Cem"]), at = net.rooms.get(ann.id);
  await ann.sign();
  wait(9 * R.HOUR); at.full = true;
  await assert.rejects(at.room.alarm({ retryCount: 0 }), /Exceeded/, "Cloudflare tries again");
  assert.equal((await fetch("/api/first/" + ann.id)).status, 503, "what cannot be deleted is not shown either");
  // storage works again, but only after the last of those tries has begun
  const { change } = at.room; at.room.change = () => { at.full = false; throw new Error("still failing"); };
  await at.room.alarm({ retryCount: 5 });
  assert.ok(at.alarm > Date.now() && at.alarm <= Date.now() + R.HOUR);
  at.room.change = change; wait(R.HOUR);
  await at.room.alarm({ retryCount: 0 });
  assert.equal(count(at), 0);
  // and a room whose last alarm never came is gone when somebody asks for it
  wait(2 * R.DAY);
  assert.equal((await fetch("/api/first/" + ann.id)).status, 404);
  assert.throws(() => count(at), /no such table/);
});

onServer("review, flood and fill: one address can neither read nor join without end", async () => {
  const host = person(null, null), headers = { "cf-connecting-ip": "203.0.113.7" }; await host.create({ text: TEXT, k: 3, until: soon() });
  const real = globalThis.fetch, statuses = async (n, act) => { const seen = []; for (let i = 0; i < n; i++) seen.push((await act()).status); return seen; };
  const reads = await statuses(1600, () => real("/api/first/" + host.id + "?v=1", { headers })), most = reads.filter((x) => x === 200).length;
  assert.deepEqual([most, new Set(reads.slice(-50))], [960, new Set([429])], "a hundred pages may look, but not for ever");
  globalThis.fetch = (path, options) => real(path, { ...options, headers: { ...options.headers, ...headers } });
  let joined = 0;
  const { request } = await R.join(host.secret, "x");
  await assert.rejects((async () => { for (;; joined++) await host.server.post({ kind: "join", ...request, cm: random32(), blank: random32() }); })(), { status: 429 });
  assert.equal(joined, 60);
});

onServer("review, five B: nobody is kept on a list by what others in their office send", async () => {
  const real = globalThis.fetch, from = (address) => { globalThis.fetch = (path, options = {}) => real(path, { ...options, headers: { ...options.headers, "cf-connecting-ip": address } }); };
  const host = person(null, null), ben = () => person(host.secret, null); await host.create({ text: TEXT, k: 3, until: soon() });
  from("203.0.113.7");
  const [one, two] = [ben(), ben()]; await one.join("Ben"); await two.join("Dee");
  // junk from the same address, until it can send nothing else
  let sent = 0;
  await assert.rejects((async () => { for (;; sent++) await host.server.post({ kind: "unlock", key: random32() }).catch((e) => { if (e.status !== 403) throw e; }); })(), { status: 429 });
  for (let i = 0; i < 5; i++) await assert.rejects(host.server.post({ kind: "leave", cm: random32(), key: random32() }), refused(403, /themselves/));
  await one.leave();
  assert.equal(one.joined, false);
  // whoever comes and goes is held up when they come, not when they go
  from("203.0.113.8");
  const mal = ben(); let turns = 0;
  await assert.rejects((async () => { for (;; turns++) { await mal.join("Mal"); await mal.leave(); } })(), { status: 429 });
  assert.equal(turns, 10);
  await two.leave();
  assert.equal(two.joined, false);
  // and a leave that was refused costs nobody anything
  from("203.0.113.9");
  for (let i = 0; i < 15; i++) await assert.rejects(host.server.post({ kind: "leave", cm: random32(), key: random32() }), refused(403, /themselves/));
  await ben().join("Eve");
});

onServer("the real server keeps no order of joining, and no name of whoever left", async (net) => {
  const host = person(null, null), names = ["Zoe", "Ann", "Mia", "Ben", "Cem"]; await host.create({ text: TEXT, k: 3, until: soon(), invites: names.slice(1), me: "Zoe" });
  const all = [host, ...host.me.invites.slice(1).map((i) => person(host.secret, null, { invitation: i.code }))];
  for (const [i, r] of all.entries()) await r.join(names[i]);
  const mia = all[2], { card } = mia.state.members.find((m) => m.cm === mia.me.ballots[0].commitment), { db } = net.rooms.get(host.id);
  await mia.leave(); await everyone(all);
  const everything = JSON.stringify(["room", "member", "gone", "departed", "seat"].map((t) => db.prepare("SELECT * FROM " + t).all()));
  assert.ok(!everything.includes(card));
  for (const table of ["member", "seat"]) assert.throws(() => db.prepare("SELECT rowid FROM " + table).all(), /no such column/, table);
  assert.deepEqual([host.state.invited, host.changes, host.faults], [{ total: 5, used: 4 }, [], []]);
  await mia.join("Mia"); await host.remove(mia.me.ballots[0].commitment); await all[1].refresh();
  assert.deepEqual([all[1].changes, all[1].state.gone.length, all[1].state.left.length], [[{ name: "Mia", back: false }], 1, 1]);
  for (let i = 2; i < R.SEAT_USES; i++) { await mia.join("Mia"); await mia.leave(); }
  await assert.rejects(mia.join("Mia"), refused(409, /used too often/));
  assert.deepEqual([host.state.members.map((m) => m.cm)], [host.state.members.map((m) => m.cm).sort()]);
});

onServer("the whole way over the wire: join, leave, sign, decline, open, add", async (net) => {
  const all = await gathered(), [ann, ben, cem, dee] = all, at = net.rooms.get(ann.id);
  await dee.decline();
  for (const r of [ann, ben, cem]) await r.sign();
  await dee.refresh();
  assert.equal(at.db.prepare("SELECT COUNT(*) AS n FROM signature").get().n, 3, "blanks go when it opens");
  assert.ok(dee.stage === "open" && dee.canAdd);
  await dee.sign(); await ann.refresh();
  const r = await ann.reveal();
  assert.deepEqual([r.ok, r.first, r.later, at.heard.at(-1)], [true, ["Ann", "Ben", "Cem"], ["Dee"], { v: ann.state.v, later: 1 }]);
});

// ---------------------------------------------------------------- one rule less
// The rules with one of them taken out, to see that the attack it stops works
// then. A rule nobody needs, or a test that tests nothing, would show here.
const source = readFileSync(new URL("../site/js/first/rules.js", import.meta.url), "utf8");
async function without(...cuts) {
  let less = source;
  for (const [rule, instead = ""] of typeof cuts[0] === "string" ? [cuts] : cuts) { assert.equal(less.split(rule).length, 2, "found once: " + rule); less = less.replace(rule, () => instead); }
  const text = less.replace(/from "(\.[^"]+)"/g, (_, path) => `from "${new URL(path, new URL("../site/js/first/rules.js", import.meta.url))}"`);
  return import("data:text/javascript;base64," + Buffer.from(text).toString("base64"));
}
const line = (start) => source.split("\n").find((l) => l.trim().startsWith(start));
const shut = { ...a.view, pass: B.passHash(a.secret), host: B.hostHash(a.key), ...R.closing(a.id, a.view, a.view.members, [], a.view.tags) }, joining = { ...shut, state: "joining" }, locked = { ...shut, state: "locked" };

test("each rule of the server is needed", async () => {
  const works = (f) => { try { f(); return true; } catch { return false; } }, by = (kind, s, token = a.token) => ({ kind, code: s.code, token }), ben = a.who.Ben.request;
  const cases = [
    ["a code without a mark counts", line("if (!room.tags.includes(markOf(code)))"), (X) => X.maySign(zk, a.id, { ...shut, tags: [] }, by("sign", sig.Ben), sig.Ben.proof)],
    ["a proof of somebody else's counts", line("if (!proof || !checkSignature(zk, id, room.root, message"), (X) => X.maySign(zk, a.id, shut, by("sign", sig.Ben), sig.Ayşe.proof)],
    ["a blank is not checked, and can be told by it", line("if (!proof || !checkSignature(zk, id, room.blankRoot"), (X) => X.maySign(zk, a.id, shut, by("skip", blank), noise())],
    ["whoever has the id can sign", ` if (!is32(token) || B.passOf(token) !== room.pass) no(403, "Only someone with the link can sign, with the token that everyone shares.");`, (X) => X.maySign(zk, a.id, shut, by("sign", sig.Ben, random32()), sig.Ben.proof)],
    ["somebody signs after the deadline", ` if (room.state === "expired") no(409, "The deadline has passed.");`, (X) => X.maySign(zk, a.id, { ...shut, state: "expired" }, by("sign", sig.Ben), sig.Ben.proof)],
    ["a name is added before it is open", line("if (room.state !== \"open\")"), (X) => X.mayAdd(zk, a.id, { ...shut, addUntil: 1 }, by("add", late), late.proof, 0)],
    ["a name is added for ever", line("if (now >= room.addUntil)"), (X) => X.mayAdd(zk, a.id, { ...shut, state: "open", addUntil: 1 }, by("add", late), late.proof, 1)],
    ["the host takes back signatures", line("if (room.state !== \"joining\" && room.state !== \"locked\")"), (X) => X.mayRemove(shut, shut.members, { key: a.key, cms: [ben.cm] })],
    ["anybody takes somebody else off", line("if (!mine || !hasLeft(mine.exit, key))"), (X) => X.mayLeave(joining, shut.members, { cm: ben.cm, key: random32() })],
    ["people come and go while the host looks", [[line("if (room.state === \"locked\") no(409")], [`if (room.state !== "joining") no(409, "The list is closed. " + what);`]], (X) => X.mayLeave(locked, shut.members, R.leaving(a.who.Ben.ballot))],
    ["a list closes that nobody has looked at", line("if (room.state === \"joining\") no(409, \"Lock"), (X) => X.mayClose(joining, shut.members, { key: a.key, v: shut.v, tags: shut.tags }), `if (room.state === "joining") room = { ...room, state: "locked" };`],
    ["a list closes that its host has not seen", line("if (v !== room.v)"), (X) => X.mayClose(locked, shut.members, { key: a.key, v: shut.v - 1, tags: shut.tags })],
    ["a list closes that can never reach the number", line("if (members.length < room.k)"), (X) => X.mayClose({ ...locked, k: 6 }, shut.members, { key: a.key, v: shut.v, tags: shut.tags })],
    ["somebody joins twice with one personal link", line("if (seat && seat.taken)"), (X) => X.mayJoin(joining, [], [], { ...ben, who: random32() }, () => ({ taken: true, uses: 1 }))],
    ["a personal link is used without end", line("if (seat && seat.uses >= SEAT_USES)"), (X) => X.mayJoin(joining, [], [], { ...ben, who: random32() }, () => ({ taken: false, uses: R.SEAT_USES }))],
    ["people come and go without end", line("if (!seats && members.length + past.length"), (X) => X.mayJoin(joining, [], Array(300).fill(""), ben)],
    ["somebody who left is put back", `past.includes(cm) || `, (X) => X.mayJoin(joining, [], [ben.cm], ben)],
  ];
  for (const [what, rule, attack, instead = ""] of cases) {
    const loose = await without(...(Array.isArray(rule) ? rule : [[rule, instead]]));
    assert.equal(works(() => attack(R)), false, "refused: " + what);
    assert.equal(works(() => attack(loose)), true, "possible without its rule: " + what);
  }
});

test("each check of the page is needed", async () => {
  const names = async (X, first) => (await X.open(zk, a.secret, a.view, { first })).names.length, faults = async (X, over) => (await X.check(a.secret, { ...a.view, ...over })).faults.length;
  const four = [...trio, sig.Mallory].sort(byCode), other = { sealed: await R.sealWords(a.secret, ["Something else.", K, a.view.until, random32()]) }, twin = (await R.join(a.secret, "Ben")).request;
  const same = await without("H(T.late, message)", "message"), crossed = a.make("Deniz", a.view, same.lateContract);
  for (const [what, X, attack, strict, loose] of [
    ["names before enough have signed", await without(line("if (!problems.length && early.length < view.k)")), (X) => names(X, trio.slice(1)), 0, 2],
    ["more first ones than it took", await without(line("if (!problems.length && early.length > view.k)")), (X) => names(X, four), 0, 4],
    ["one signature counted twice", await without(line("if (s.code <= before)")), (X) => names(X, [trio[0], trio[0], trio[1]]), 0, 3],
    ["marks of nobody", await without(line("if (!Array.isArray(view.tags)")), (X) => faults(X, { tags: [...a.view.tags.slice(1), random32()].sort() }), 1, 0],
    ["marks unchecked where the server denies that the list is closed", await without(`!["joining", "locked"].includes(view.state) && !(view.state === "expired" && !view.tags)`, "view.closed"), (X) => faults(X, { closed: false, tags: [...a.view.tags.slice(1), random32()].sort() }), 1, 0],
    ["another number than the statement says", await without(line("if (statement && (statement.k")), (X) => faults(X, { k: 5 }), 1, 0],
    ["other words behind the link", await without(" || again.secret !== secret || again.sealed !== sealed", ""), (X) => faults(X, other), 1, 0],
    ["two people under one name", await without(line("if (twin)")), (X) => faults(X, { state: "joining", members: [...a.view.members, twin] }), 1, 0],
    ["a late name among the first", same, (X) => names(X, [trio[0], trio[1], X === R ? late : crossed].sort(byCode)), 0, 3],
  ]) assert.deepEqual([await attack(R), await attack(X)], [strict, loose], what);
  // what is part of the signed words cannot differ between two people
  const words = hex(R.contract(a.id, a.view));
  for (const over of [{ k: 4 }, { until: 1 }, { sealed: other.sealed }, { members: a.view.members.slice(1) }, { gone: [twin] }, { tags: a.view.tags.slice(1) }]) assert.notEqual(hex(R.contract(a.id, { ...a.view, ...over })), words, Object.keys(over)[0]);
});

test("why the marks: people who did not sign can clear themselves, but only afterwards", async () => {
  // With a sealed box in place of a mark, one box of nonsense would expose the
  // others. Then this is the remedy, with the same proof over a list of one.
  const scope = R.scopeOf(a.id), mine = entry(scope, a.who.Deniz.ballot.seed), p = prove(zk, { list: [mine.commitment], entry: mine, scope, message: "not me" });
  assert.equal(R.checkSignature(zk, a.id, rootOf([mine.commitment]), "not me", p.code, p.proof), true);
  assert.notEqual(p.code, sig.Mallory.code);
});
