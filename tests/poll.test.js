// The rules of an anonymous poll, end to end and without a server: honest
// polls count right, and every way we know to cheat is caught.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as zk from "../site/zk/zk.js";
import { entry, prove, verify, rootOf } from "../site/js/member.js";
import * as B from "../site/js/poll/ballot.js";
import { sha256, concat, utf8, unhex, u64be, toB64 } from "../site/js/core.js";

zk.initSync({ module: readFileSync(new URL("../site/zk/zk_bg.wasm", import.meta.url)) });

// One real poll, shared by the tests below: four people, three of whom vote.
const secret = B.newSecret(), id = B.roomId(secret), slot = 0;
const names = ["Ayşe", "Ben", "Chloé", "Deniz"], choices = [0, 1, 0];
const joined = await Promise.all(names.map((n) => B.join(secret, n)));
const members = joined.map((j) => j.request), people = await B.readMembers(secret, members);
const pollSealed = await B.writePoll(secret, slot, "Move the launch to January?", ["Yes", "No", "Don't mind"]);
const proofs = new Map(), votes = [];
for (const [i, choice] of choices.entries()) {
  const v = await B.prepareVote(secret, slot, { people, ballot: joined[i].ballots[slot], pollSealed, choice });
  proofs.set(v.code, zk.prove(v.json)); votes.push({ code: v.code, box: v.box });
}
const first = votes[0], byCode = (a, b) => (a.code < b.code ? -1 : 1);
votes.sort(byCode);
// Seals a text the way ballot.js does, but any text.
async function sealAs(secretHex, place, text, size) {
  const H = (...parts) => sha256(concat(...parts)), data = new Uint8Array(size).fill(32), at = utf8(place);
  data.set(utf8(text));
  const iv = H(utf8("zap/once"), unhex(secretHex), u64be(at.length), at, data).slice(0, 12);
  const key = await crypto.subtle.importKey("raw", H(utf8("zap/rkey"), unhex(secretHex)), "AES-GCM", false, ["encrypt"]);
  return toB64(concat(iv, new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: at }, key, data))));
}
const count = (over = {}) => B.recount(zk, secret, { members, slot, pollSealed, votes, proofOf: async (c) => proofs.get(c), ...over });

test("the library: on the list, for this scope, with this message, and nothing else", () => {
  const mine = entry("lunch"), list = [entry("lunch").commitment, mine.commitment, entry("lunch").commitment];
  const p = prove(zk, { list, entry: mine, scope: "lunch", message: "pizza" });
  const ok = { list, scope: "lunch", message: "pizza", code: p.code, proof: p.proof };
  assert.equal(verify(zk, ok), true);
  assert.equal(verify(zk, { ...ok, message: "soup" }), false);
  assert.equal(verify(zk, { ...ok, scope: "dinner" }), false);
  assert.equal(verify(zk, { ...ok, code: entry("lunch").code }), false);
  assert.equal(verify(zk, { ...ok, list: list.slice(0, 1) }), false);
  assert.throws(() => prove(zk, { list: list.slice(0, 1), entry: mine, scope: "lunch", message: "pizza" }), /not on the list/);
});

test("an honest poll adds up", async () => {
  const r = await count({ mine: { code: votes[1].code, box: votes[1].box } });
  assert.deepEqual([r.ok, r.problems, r.tally, r.votes, r.spoiled, r.counted], [true, [], [2, 1, 0], 3, 0, true]);
  assert.match(r.mark, /^([0-9A-Z]{4} ){5}[0-9A-Z]{4}$/);
  assert.deepEqual(r.people.map((p) => p.name), names);
});

test("the server cannot add, move or rename a voter", async () => {
  const other = await B.join(B.newSecret(), "Mallory"); // made without the link
  assert.equal((await count({ members: [...members, other.request] })).ok, false);
  const swapped = structuredClone(members); [swapped[0].name, swapped[1].name] = [swapped[1].name, swapped[0].name];
  assert.match((await count({ members: swapped })).problems.join(), /nobody with the link made/);
  assert.equal((await count({ members: members.slice(1) })).ok, false, "a shorter list has another root");
  assert.equal((await count({ members: [...members, members[0]] })).ok, false, "a repeated line");
});

test("the server cannot change a question or an answer, or repeat a vote", async () => {
  const again = await B.writePoll(secret, slot, "Move the launch to January?", ["No", "Yes", "Don't mind"]);
  assert.match((await count({ pollSealed: again })).problems.join(), /no valid proof/);
  const box = [{ ...votes[0], box: votes[1].box }, votes[1], votes[2]];
  assert.equal((await count({ votes: box })).ok, false);
  assert.match((await count({ votes: [...votes, votes[0]] })).problems.join(), /used twice/);
  assert.match((await count({ votes: [votes[1], votes[0], votes[2]] })).problems.join(), /order of their codes/, "arrival order would show who came when");
  assert.match((await count({ votes: votes.slice(1), mine: { code: votes[0].code } })).problems.join(), /missing/);
});

test("a ballot fits one poll only", async () => {
  await assert.rejects(B.readPoll(secret, 1, pollSealed), "a question cannot move to another slot");
  await assert.rejects(B.prepareVote(secret, slot, { people, ballot: joined[3].ballots[1], pollSealed, choice: 0 }), /not on the list/);
  const codes = joined.flatMap((j) => j.ballots.map((b, i) => entry(B.ballotScope(id, i), b.seed).code));
  assert.equal(new Set(codes).size, names.length * B.SLOTS, "every ballot has its own one-time code");
});

test("links, names and questions", async () => {
  assert.equal(B.secretFromLink("https://zapp.ing/poll/#" + B.secretToText(secret)), secret);
  assert.equal(B.secretToText(secret).length, 22);
  assert.throws(() => B.secretFromLink("https://zapp.ing/poll/"));
  assert.ok(!id.includes(secret) && id.length === 32);
  for (const blank of ["  \u200b ", "\u3164", "--"]) await assert.rejects(B.join(secret, blank), /Write a name/);
  await assert.rejects(B.writePoll(secret, 0, "Q", ["a"]), /between 2/);
  for (const two of [["a", "A"], ["Yes", "Yes\u3164"], ["Yes", "Y\u0435s"]]) await assert.rejects(B.writePoll(secret, 0, "Q", two), /the same/);
  for (const two of [["+1", "-1"], ["C", "C++"], ["\u{1F44D}", "\u{1F44E}"]]) assert.ok(await B.writePoll(secret, 0, "Q", two), "honest answers that differ by a sign");
  const sizes = await Promise.all(["Yes?", "A much longer question than that one, isn't it?"].map((q) => B.writePoll(secret, 0, q, ["a", "b"])));
  assert.equal(sizes[0].length, sizes[1].length, "sealed text does not show its length");
  await assert.rejects(B.readPoll(B.newSecret(), 0, pollSealed), "another link opens nothing");
});

test("the package works as the README shows it", async () => {
  const lib = await import("../lib/index.js");
  const me = lib.identity(), list = [lib.identity().commitment, lib.identity().commitment, me.commitment], root = lib.rootOf(list);
  const { code, proof } = lib.prove({ list, identity: me, scope: "acme/lunch", message: "pizza" });
  assert.equal(lib.verify({ root, scope: "acme/lunch", message: "pizza", code, proof }), true);
  assert.equal(lib.verify({ root, scope: "acme/lunch", message: "soup", code, proof }), false);
});

test("too few votes give no result, so nobody can end a poll to read one answer", async () => {
  const r = await count({ votes: votes.slice(0, 2) });
  assert.deepEqual([r.ok, r.tally], [false, null]);
  assert.match(r.problems.join(), /too few votes/);
  assert.deepEqual([3, 4, 7, 100].map(B.quorum), [3, 3, 4, 50]);
});

test("the server cannot mark a voter with a list or a question of their own", async () => {
  const shuffled = await B.readMembers(secret, [members[2], members[0], members[3], members[1]]);
  assert.equal(B.listSeal(shuffled, slot), B.listSeal(people, slot), "the order of the names does not change the root");
  assert.equal(await B.writePoll(secret, slot, "Move the launch to January?", ["Yes", "No", "Don't mind"]), pollSealed, "a question has one sealed form");
  await assert.rejects(B.readPoll(secret, slot, pollSealed + "\n"), "and one spelling");
  // the same words, spelled otherwise in JSON and sealed by someone with the link
  const other = JSON.stringify({ o: ["Yes", "No", "Don't mind"], q: "Move the launch to January?" });
  await assert.rejects(B.readPoll(secret, slot, await sealAs(secret, "poll:" + id + ":" + slot, other, 2048)), /damaged/);
  const honest = await sealAs(secret, "poll:" + id + ":" + slot, JSON.stringify({ q: "Move the launch to January?", o: ["Yes", "No", "Don't mind"] }), 2048);
  assert.equal(honest, pollSealed, "this helper seals as the library does");
});

test("two different results have different marks", async () => {
  const all = await count(), less = await count({ votes: votes.filter((v) => v !== first) });
  assert.notEqual(all.mark, less.mark);
  assert.equal((await count({ members: [...members].reverse() })).mark, all.mark, "the order of the names is not a difference");
});

test("look-alike names are pointed out, and the link is needed to join", async () => {
  const alike = ["Ben", "\u0412\u0435n", "Ay\u015fe", "Ay\u015fe K"], list = await B.readMembers(secret, (await Promise.all(alike.map((n) => B.join(secret, n)))).map((j) => j.request));
  assert.deepEqual(B.twins(list), [["Ben", "\u0412\u0435n"]]);
  assert.equal(B.passOf(joined[0].request.token), B.passHash(secret));
  assert.notEqual(B.passHash(B.newSecret()), B.passHash(secret));
});

test("the library: one seed, two scopes, nothing to connect them", () => {
  const a = entry("monday"), b = entry("friday", a.seed);
  assert.notEqual(a.code, b.code); assert.notEqual(a.commitment, b.commitment);
  assert.deepEqual(entry("monday", a.seed), a);
});

// ---------------------------------------------------------------- one device
// The client, against the practice server, with a stand-in for storage.
const shelf = new Map();
globalThis.localStorage = { getItem: (k) => shelf.get(k) ?? null, setItem: (k, v) => shelf.set(k, String(v)) };
globalThis.window = { matchMedia: () => ({ matches: false }), addEventListener() {} };
globalThis.document = { querySelector: () => null, querySelectorAll: () => [] };
const { Room, pretendServer } = await import("../site/js/poll/room.js");
async function roomOf(n) {
  const s = B.newSecret(), server = pretendServer(B.roomId(s), zk), prove = async (json) => zk.prove(json);
  const all = Array.from({ length: n }, () => new Room(s, { server, prove, checker: zk, keep: false }));
  await all[0].create("Lunch?", ["Yes", "No"], null);
  for (const [i, r] of all.entries()) await r.join(["Ada", "Ben", "Cem", "Dee"][i]);
  for (const r of all) await r.refresh();
  return all;
}
const kept = (r) => JSON.stringify(r.me);

test("an answer chosen early waits for its owner", async () => {
  const [host, ben] = await roomOf(3);
  ben.choose(1);
  await host.start(); await ben.refresh();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(ben.stage, "voting"); assert.equal(ben.sending, null); assert.equal(ben.cast, null);
  assert.equal(host.state.polls[0].votes, 0, "closing the list sends nobody's answer");
});

test("a device forgets what could show its answer, and notices another result later", async () => {
  const all = await roomOf(3), [host, ben] = all;
  await host.start();
  for (const r of all) { await r.refresh(); r.choose(0); await r.vote(); }
  for (const r of all) await r.refresh();
  const seed = ben.me.ballots[0].seed, code = ben.me.cast[0].code, r = await ben.recount(0);
  assert.deepEqual([r.ok, r.counted], [true, true]);
  ben.settle(0, r.mark);
  assert.ok(!kept(ben).includes(seed) && !kept(ben).includes(code) && !("0" in ben.me.pick));
  assert.equal((await ben.recount(0)).counted, true, "the same result still counts it");
  const votes = await ben.server.votes(0);
  ben.server = { ...ben.server, votes: async () => votes.slice(1) };
  const later = await ben.recount(0);
  assert.deepEqual([later.ok, later.counted], [false, false]);
  assert.match(later.problems.join(), /not the result this device counted before/);
  // a dropped poll and one that was never opened are forgotten too
  await host.ask("Tea?", ["Yes", "No"]); await host.refresh();
  assert.ok(!host.me.ballots[0].seed, "the next question clears the last one");
  host.choose(1); await host.end(); await host.refresh();
  assert.ok(host.state.polls[1].withheld && !host.me.ballots[1].seed && !("1" in host.me.pick));
});

test("a lost reply never turns one answer into another", async () => {
  const all = await roomOf(3), [host, ben] = all;
  await host.start();
  for (const r of all) await r.refresh();
  // Ben's "Yes" arrives, but the answer to it does not
  const real = ben.server;
  ben.server = { ...real, post: async (m, p) => { await real.post(m, p); if (m.kind === "vote") throw new Error("connection lost"); } };
  ben.choose(0);
  await assert.rejects(ben.vote(), /connection lost/);
  const box = ben.me.cast[0].box;
  assert.equal(ben.stage, "voting"); assert.equal(ben.pick, 0);
  ben.choose(1); // he cannot change what may already be counted
  assert.equal(ben.pick, 0);
  ben.server = real;
  await ben.vote();
  assert.equal(ben.stage, "sent"); assert.equal(ben.me.cast[0].box, box, "the same sealed answer");
  for (const r of [all[0], all[2]]) { r.choose(1); await r.vote(); }
  await ben.refresh();
  const r = await ben.recount(0);
  assert.deepEqual([r.ok, r.counted, r.tally], [true, true, [1, 2]]);
});

test("a lost reply to joining does not put one person on the list twice", async () => {
  const [host, ben] = await roomOf(3), s = host.secret, real = host.server;
  const cem = new Room(s, { server: { ...real, post: async (m, p) => { await real.post(m, p); throw new Error("connection lost"); } }, keep: false });
  await cem.join("Zoe"); // found on the list, so it worked after all
  assert.equal(cem.joined, true);
  await cem.join("Zoe K"); // asking again changes nothing
  await host.refresh();
  assert.equal(host.people.filter((p) => p.name.startsWith("Zoe")).length, 1);
  // a request that never arrived is sent again with the same ballots
  const dee = new Room(s, { server: { ...real, post: async () => { throw new Error("offline"); } }, keep: false });
  await assert.rejects(dee.join("Dora"), /offline/);
  const made = dee.me.ballots[0].commitment;
  dee.server = real; await dee.join("Dora B");
  assert.ok(dee.joined && dee.me.ballots[0].commitment === made && ben);
});

test("two tabs of one person share one ballot", async () => {
  shelf.clear();
  const s = B.newSecret(), server = pretendServer(B.roomId(s), zk), open = () => new Room(s, { server, prove: async (j) => zk.prove(j), checker: zk });
  const one = open(), others = ["Ben", "Cem"].map(() => new Room(s, { server, prove: async (j) => zk.prove(j), checker: zk, keep: false }));
  await one.create("Lunch?", ["Yes", "No"], null); await one.join("Ada");
  for (const [i, o] of others.entries()) await o.join(["Ben", "Cem"][i]);
  const two = open(); await two.refresh();
  assert.ok(two.joined && two.isHost, "the second tab knows who it is");
  await one.start(); await one.refresh(); await two.refresh();
  two.choose(1); one.choose(0); await one.vote();
  two.choose(1); // a tap in the old tab must not erase that this person voted
  await two.refresh();
  assert.equal(two.stage, "sent");
  const again = open(); await again.refresh();
  assert.ok(again.stage === "sent" && again.me.ballots[0].seed, "nor after a reload");
});

test("a name that one device writes, every other can read", async () => {
  for (const odd of ["e\u034F\u0301", "\u09C7\u200C\u09BE \u0995", "\u1100\u200B\u1161 kim", "  Ay\u200Dşe  "]) {
    const s = B.newSecret(), [who] = await B.readMembers(s, [(await B.join(s, odd)).request]);
    assert.ok(who.name, JSON.stringify(odd));
    assert.ok((await B.readPoll(s, 0, await B.writePoll(s, 0, odd + "?", [odd, "no"]))).question);
  }
});

test("what is said about a close result is true", () => {
  assert.deepEqual([[3, 0], [2, 1], [5, 1, 0], [2, 2], [3, 2, 1]].map((t) => B.hides(t, t.reduce((a, b) => a + b))), ["all", "one", "one", "well", "well"]);
});

test("personal links: read back whole, work once, and never travel with a vote", async () => {
  const s = B.newSecret(), code = B.newSecret(), link = "https://zapp.ing/poll/#" + B.inviteText(s, code, " Ay\u015fe  K ");
  assert.deepEqual(B.readLink(link), { secret: s, invitation: code, name: "Ay\u015fe K" });
  assert.equal(B.secretFromLink(link), s, "the recount takes a personal link too");
  assert.deepEqual(B.readLink("#" + B.secretToText(s)), { secret: s, invitation: null, name: "" });
  for (const bad of [link.slice(0, -40), "#" + B.secretToText(s) + ".abc"]) assert.throws(() => B.readLink(bad));
  const { request } = await B.join(s, "Ay\u015fe", null, code);
  assert.equal(request.token, B.inviteToken(s, code));
  assert.notEqual(request.token, B.joinToken(s)); assert.notEqual(B.inviteToken(s, B.newSecret()), request.token);
  // what the client sends when it votes
  const sent = [], [host, ben, cem] = await roomOf(3);
  ben.invitation = code;
  await host.start(); await ben.refresh();
  ben.server = { ...ben.server, post: async (m) => { sent.push(m); } };
  ben.choose(0); await ben.vote();
  assert.equal(sent[0].token, B.joinToken(ben.secret)); assert.ok(!JSON.stringify(sent).includes(B.inviteToken(ben.secret, code)) && cem);
});
