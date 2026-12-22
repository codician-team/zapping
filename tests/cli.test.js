// The terminal client (cli/), without a network: a small mint in this file
// stands in for the real one, with the same rules and real proofs.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync, statSync, readdirSync, existsSync, rmSync } from "node:fs";
import { tmpdir, hostname } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Tree, DENOMINATIONS, seal, commitment, checkStamp } from "../site/js/core.js";
import { FileStorage, Lock } from "../cli/shim.js";
import { parse, Usage } from "../cli/main.js";
import { parseLink } from "../cli/wallet.js";
import { engrave, rosetteBands, sealLines } from "../cli/seal.js";
import { Screen, widthOf, clip, wrap } from "../cli/term.js";
import { replay, verifier, bothVerifiers } from "../cli/audit.js";
import { parsePollLink, recountPoll } from "../cli/recount.js";
import * as B from "../site/js/poll/ballot.js";
import { prove } from "../site/zk/zk.js";

const CLI = fileURLToPath(new URL("../cli/zapping.js", import.meta.url));
const temps = [];
const folder = () => { const d = mkdtempSync(join(tmpdir(), "zapping-test-")); temps.push(d); return d; };
const clone = (x) => JSON.parse(JSON.stringify(x));

// ---------------------------------------------------------------- a small mint
class SmallMint {
  constructor() { this.trees = {}; this.leaves = {}; this.spent = {}; this.txs = []; this.proofs = new Map(); this.pause = 0; this.lose = null; this.paid = new Map(); for (const d of DENOMINATIONS) { this.trees[d] = new Tree(); this.leaves[d] = []; this.spent[d] = new Set(); } }
  state() {
    const trees = {}; let supply = 0, leaves = 0, spent = 0;
    for (const d of DENOMINATIONS) { trees[d] = { leaves: this.trees[d].count, spent: this.spent[d].size, root: this.trees[d].root() }; supply += d * (trees[d].leaves - trees[d].spent); leaves += trees[d].leaves; spent += trees[d].spent; }
    return { ok: true, epoch: "test", supply, leaves, spent, transactions: this.txs.length, seal: seal(trees), trees, now: Math.floor(Date.now() / 1000),
      rules: { faucetMax: 64, maxProofs: 4, stampBits: { faucet: 4, swap: 4, burn: 4, withdraw: 4 } } };
  }
  async answer(req, res) {
    const url = new URL(req.url, "http://mint"), q = url.searchParams, send = (data, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
    if (url.pathname === "/api/state") return send(this.state());
    if (url.pathname === "/api/log") return send({ ok: true, total: this.txs.length, txs: this.txs.filter((t) => t.id >= Number(q.get("from"))) });
    if (url.pathname === "/api/leaves") { const l = this.leaves[q.get("d")]; return send({ ok: true, total: l.length, leaves: l.slice(Number(q.get("from"))) }); }
    if (url.pathname === "/api/proof") { const p = this.proofs.get(q.get("tx") + ":" + q.get("i")); if (!p) return send({ ok: false, error: "none" }, 404); return res.end(p); }
    if (url.pathname === "/api/spent") return send({ ok: true, spent: q.get("nf").split(",").filter((nf) => DENOMINATIONS.some((d) => this.spent[d].has(nf))) });
    if (url.pathname === "/api/found") { const found = {}; for (const cm of q.get("cm").split(",")) for (const d of DENOMINATIONS) { const index = this.leaves[d].indexOf(cm); if (index >= 0) found[cm] = { d, index }; } return send({ ok: true, found }); }
    if (url.pathname === "/api/payout") { const hash = createHash("sha256").update(q.get("bolt11")).digest("hex"); return send({ ok: true, amount: 5, fee_reserve: 1, total: 6, payment_hash: hash, extra: "ln:" + hash + ":5000" }); }
    if (url.pathname === "/api/withdrawal") { const w = this.paid.get(q.get("id")); return w ? send({ ok: true, state: "done", fee_paid: 1, outputs: w }) : send({ ok: false, error: "There is no payout with that id." }, 404); }
    if (url.pathname !== "/api/tx") return send({ ok: false, error: "No such endpoint." }, 404);
    let raw = ""; for await (const c of req) raw += c;
    const { body: text, nonce, proofs = [] } = JSON.parse(raw), body = JSON.parse(text);
    if (this.lose === "request") return res.destroy();
    if (!checkStamp(text, nonce, 4)) return send({ ok: false, error: "stamp" }, 400);
    const inputs = (body.inputs || []).map((i) => ({ ...i, c: "0".repeat(64), zk: 1 }));
    if (inputs.some((i) => this.spent[i.d].has(i.nf))) return send({ ok: false, error: "A note has already been spent." }, 409);
    const id = this.txs.length + 1;
    inputs.forEach((i, k) => { this.spent[i.d].add(i.nf); this.proofs.set(id + ":" + k, Buffer.from(proofs[k], "base64")); });
    const outputs = body.outputs.map((o) => { this.leaves[o.d].push(o.cm); return { ...o, index: this.trees[o.d].append(o.cm) }; });
    const pays = body.kind === "withdraw" ? { ln: { hash: createHash("sha256").update(body.bolt11).digest("hex"), msat: 5000, reserve: 1 } } : {};
    if (pays.ln) this.paid.set(pays.ln.hash, outputs);
    this.txs.push({ id, ts: Date.now(), kind: body.kind, inputs, outputs, ...pays });
    if (this.lose === "answer") return res.destroy();
    if (this.pause) await new Promise((r) => setTimeout(r, this.pause));
    send({ ok: true, tx: id, outputs, state: this.state(), ...(pays.ln ? { payout: { fee_paid: 1 } } : {}) });
  }
}
let mint, server, origin;
const rooms = new Map(), asked = []; // polls kept in memory, and every request made for them
function answerRoom(req, res) {
  asked.push(req.method + " " + req.url + " " + JSON.stringify(req.headers));
  const url = new URL(req.url, "http://room"), q = url.searchParams, room = rooms.get(q.get("id")), slot = Number(q.get("slot"));
  const send = (data, status = 200) => { res.writeHead(status); res.end(JSON.stringify(data)); };
  if (!room) return send({ ok: false, error: "There is no room with that id." }, 404);
  if (room.error) return send({ ok: false, error: room.error }, 400);
  if (url.pathname === "/api/room") return send({ ok: true, ...room.state });
  if (!room.state.polls[slot].ended) return send({ ok: false, error: "This poll has not ended." }, 403);
  if (url.pathname === "/api/room/votes") return send({ ok: true, votes: room.votes[slot] });
  const proof = room.proofs.get(q.get("code"));
  return proof ? res.end(proof) : send({ ok: false, error: "none" }, 404);
}
before(async () => {
  mint = new SmallMint();
  server = createServer((req, res) => Promise.resolve(req.url.startsWith("/api/room") ? answerRoom(req, res) : mint.answer(req, res)).catch((e) => { res.writeHead(500); res.end(String(e)); }));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  origin = "http://127.0.0.1:" + server.address().port;
});
after(() => { server.close(); server.closeAllConnections(); temps.forEach((d) => rmSync(d, { recursive: true, force: true })); });

const envFor = (home) => ({ PATH: process.env.PATH, HOME: home, ZAPPING_HOME: home });
function zapping(home, args, input) {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [CLI, ...args, "--mint", origin], { env: envFor(home) }, (e, stdout, stderr) => resolve({ code: e ? e.code : 0, stdout, stderr }));
    child.stdin.end(input || "");
  });
}

// ---------------------------------------------------------------- arguments
test("arguments: commands, defaults and refusals", () => {
  assert.deepEqual(parse([]), { command: "help", origin: "https://zapp.ing", json: false, back: false });
  assert.equal(parse(["audit", "--json", "--mint", "http://localhost:9/x"]).origin, "http://localhost:9");
  assert.equal(parse(["audit", "--mint", "example.org"]).origin, "https://example.org");
  assert.equal(parse(["gift"]).amount, 21);
  assert.equal(parse(["send", "5"]).amount, 5);
  assert.equal(parse(["send", "--back"]).back, true);
  assert.equal(parse(["claim", "abc"]).link, "abc");
  assert.deepEqual([parse(["recount", "x#y", "2"]).link, parse(["recount", "x#y", "2"]).question, parse(["recount", "x#y"]).question], ["x#y", 2, undefined]);
  assert.equal(parse(["send", "--help"]).command, "help");
  for (const bad of [["send"], ["send", "0"], ["send", "1.5"], ["send", "-5"], ["send", "5", "6"], ["rob"], ["constructor"], ["audit", "x"], ["seal", "--json"], ["audit", "--back"], ["audit", "--loud"], ["withdraw"], ["recount"], ["recount", "x#y", "0"]]) {
    assert.throws(() => parse(bad), Usage, bad.join(" "));
  }
  assert.deepEqual(parseLink(" https://zapp.ing/play/#take=W3si_-0\n"), { origin: "https://zapp.ing", token: "W3si_-0" });
  assert.throws(() => parseLink("https://zapp.ing/pay/#abc"));
  // a link pasted in the wrong place is not repeated in the complaint
  for (const bad of [["https://zapp.ing/poll/#SECRET"], ["recount", "2", "https://zapp.ing/poll/#SECRET"], ["send", "x#SECRET"]]) {
    assert.throws(() => parse(bad), (e) => e instanceof Usage && !e.message.includes("SECRET"));
  }
});

// ---------------------------------------------------------------- storage
test("storage: private, whole or not at all, one wallet per mint, written only under the lock", () => {
  const dir = folder(), a = new FileStorage("https://a", dir), path = join(dir, "wallet.json");
  assert.equal(a.getItem("k"), null);
  assert.throws(() => a.setItem("k", "1"), /locked/);
  assert.ok(!existsSync(path));
  assert.ok(a.lock.tryTake());
  a.setItem("k", "1");
  assert.equal(statSync(path).mode & 0o777, 0o600);
  a.lock.release();
  const b = new FileStorage("https://b", dir);
  assert.equal(b.getItem("k"), null, "another mint has its own notes");
  assert.ok(b.lock.tryTake());
  b.setItem("k", "2"); b.setItem("gone", "x"); b.removeItem("gone");
  b.lock.release();
  const again = new FileStorage("https://a", dir);
  assert.equal(again.getItem("k"), "1", "writing for one mint keeps the other's notes");
  assert.equal(new FileStorage("https://b", dir).getItem("gone"), null);
  assert.deepEqual(readdirSync(dir), ["wallet.json"], "no temporary file or lock is left");
  writeFileSync(path, "{ half a file");
  assert.throws(() => new FileStorage("https://a", dir), /damaged/);
  assert.equal(readFileSync(path, "utf8"), "{ half a file", "a damaged file is never overwritten");
});

test("lock: one holder, a dead holder is replaced, a live one is waited for", async () => {
  const path = join(folder(), "wallet.lock"), a = new Lock(path), b = new Lock(path);
  assert.ok(a.tryTake());
  assert.ok(!b.tryTake());
  await assert.rejects(b.take({ patience: 100 }), /Another zapping command/);
  setTimeout(() => a.release(), 150);
  await b.take({ patience: 5000 });
  a.release(); // no longer a's to release
  assert.ok(existsSync(path));
  b.release();
  assert.ok(!existsSync(path));
  // a process that has ended leaves its lock behind
  const pid = await new Promise((r) => { const p = spawn(process.execPath, ["-e", ""]); p.on("exit", () => r(p.pid)); });
  writeFileSync(path, JSON.stringify({ pid, host: hostname(), token: "x" }));
  await a.take({ patience: 2000 });
  a.release();
});

// ---------------------------------------------------------------- the seal
test("seal: fits its plate, follows the hash, and uses the site's rosette", () => {
  const state = { seal: createHash("sha256").update("a").digest("hex"), supply: 1234, trees: { 1: { leaves: 3 }, 2: { leaves: 40 } } };
  const plain = new Screen({ isTTY: false, write() {} });
  for (const cols of [26, 34, 76]) {
    const lines = sealLines(plain, state, cols);
    assert.equal(lines.length, Math.ceil(cols / 2));
    for (const l of lines) { assert.equal(widthOf(l), cols); assert.ok(!l.includes("\x1b"), "no colour off a terminal"); }
    assert.ok(lines.join("").includes("1,234"));
    const p = engrave(state, cols), lit = p.cells.filter(Boolean).length / p.cells.length;
    assert.ok(lit > 0.25 && lit < 0.75, "engraved, neither empty nor solid: " + lit);
  }
  const flipped = { ...state, seal: (state.seal[0] === "0" ? "1" : "0") + state.seal.slice(1) };
  assert.notDeepEqual(engrave(state, 34).cells, engrave(flipped, 34).cells);
  // the copy here must stay the one in site/js/medallion.js
  const source = readFileSync(new URL("../site/js/medallion.js", import.meta.url), "utf8").match(/function rosetteBands[\s\S]*?\n}\n/)[0];
  const theirs = new Function("TAU", source + "return rosetteBands;")(Math.PI * 2), bytes = createHash("sha256").update("b").digest();
  assert.deepEqual(rosetteBands(bytes), theirs(bytes));
});

test("text: cut and wrapped by what is visible", () => {
  assert.equal(clip("\x1b[1mabcdef\x1b[0m", 3), "\x1b[1mabc\x1b[0m");
  assert.deepEqual(wrap("one two three four", 9), ["one two", "three", "four"]);
});

// ---------------------------------------------------------------- the wallet and the audit, end to end
test("gift, send, claim: only the link is on stdout, and the audit agrees", async () => {
  const alice = folder(), bob = folder();
  let r = await zapping(alice, ["gift", "8"]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /You hold 8 test sats in 1 note\./);

  r = await zapping(alice, ["send", "5"]); // breaks the 8, with a real proof
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, new RegExp("^" + origin.replaceAll(".", "\\.") + "/play/#take=[A-Za-z0-9_-]+\n$"));
  assert.match(r.stderr, /5 test sats sent/);
  assert.ok(!r.stderr.includes(r.stdout.trim().split("=")[1]), "the link is not repeated on stderr");
  const link = r.stdout;

  r = await zapping(bob, ["claim"], link);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /You hold 5 test sats in 2 notes\./);
  const { notes } = JSON.parse(JSON.parse(readFileSync(join(bob, "wallet.json"), "utf8"))[origin]["zapping.mutinynet-1.wallet"]);
  for (const n of notes) assert.ok(!r.stdout.includes(n.s) && !r.stderr.includes(n.s), "secrets are never printed");
  r = await zapping(bob, ["claim", link.trim()]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /already been claimed/);
  r = await zapping(bob, ["claim"], "");
  assert.equal(r.code, 1);
  assert.match(r.stderr, /No link arrived/);
  r = await zapping(bob, ["send", "50"]);
  assert.equal(r.code, 1);
  assert.equal(r.stdout, "", "nothing on stdout when there is no link");

  r = await zapping(alice, ["send", "--back"]);
  assert.match(r.stderr, /1 link had already been claimed/);
  assert.match((await zapping(alice, ["balance"])).stdout, /You hold 3 test sats/);

  r = await zapping(alice, ["audit"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Everything adds up/);
  assert.match(r.stdout, /checked +Each proof checked +by two programs that share no code\n/);
  assert.ok(!r.stdout.includes("\x1b"));
  r = await zapping(alice, ["audit", "--json"]);
  const report = JSON.parse(r.stdout);
  assert.deepEqual([r.code, report.ok, report.finished, report.seal, report.proofs, report.disagreements], [0, true, true, mint.state().seal, mint.proofs.size, []]);
});

test("Ctrl-C while the mint is answering loses no note", { skip: process.platform === "win32" }, async () => {
  const home = folder();
  mint.pause = 600;
  const child = spawn(process.execPath, [CLI, "gift", "2", "--mint", origin], { env: envFor(home) });
  const n = mint.txs.length;
  while (mint.txs.length === n) await new Promise((r) => setTimeout(r, 10));
  child.kill("SIGINT");
  const code = await new Promise((r) => child.on("exit", r));
  mint.pause = 0;
  assert.equal(code, 130);
  assert.match((await zapping(home, ["balance"])).stdout, /You hold 2 test sats/);
});

test("an answer that gets lost loses no note, and spends none twice", async () => {
  const cleo = folder(), dora = folder(), holds = async (home, n) => { const r = await zapping(home, ["balance"]); assert.match(r.stdout, new RegExp("You hold " + n + " test sat"), r.stdout + r.stderr); return r; };
  const stored = (home) => JSON.parse(JSON.parse(readFileSync(join(home, "wallet.json"), "utf8"))[origin]["zapping.mutinynet-1.wallet"]).notes;
  const losing = async (how, ...args) => { mint.lose = how; try { const r = await zapping(...args); assert.equal(r.code, 1); return r; } finally { mint.lose = null; } };
  // a gift: the mint makes the note, and its answer never arrives
  let r = await losing("answer", cleo, ["gift", "8"]);
  assert.match(r.stderr, /your next command finds the notes/);
  assert.deepEqual(stored(cleo).map((n) => [n.d, n.state]), [[8, "asked"]]);
  r = await holds(cleo, 8);
  assert.match(r.stderr, /8 test sats arrived/);
  // a swap, to make change: the old note is gone and the new ones are found
  await losing("answer", cleo, ["send", "5"]);
  await holds(cleo, 8);
  assert.deepEqual(stored(cleo).map((n) => n.d), [4, 4]);
  r = await zapping(cleo, ["send", "5"]);
  assert.equal(r.code, 0, r.stderr);
  // a claim
  const link = r.stdout;
  await losing("answer", dora, ["claim"], link);
  await holds(dora, 5); await holds(cleo, 3);
  // a request that never reached the mint changes nothing, and works again
  await losing("request", dora, ["send", "3"]);
  await holds(dora, 5);
  assert.equal((await zapping(dora, ["send", "3"])).code, 0);
  await holds(dora, 2);
  // a refusal leaves nothing behind
  const before = stored(cleo);
  assert.equal((await zapping(cleo, ["claim"], link)).code, 1);
  assert.deepEqual(stored(cleo), before);
});

test("a payout whose answer gets lost is settled by the next look, either way", async () => {
  const eli = folder(), file = join(eli, "wallet.json"), key = "zapping.mutinynet-1.wallet";
  const read = () => JSON.parse(JSON.parse(readFileSync(file, "utf8"))[origin][key]);
  assert.equal((await zapping(eli, ["gift", "8"])).code, 0);
  // the mint paid, and its answer never arrives: the change must not be lost
  mint.lose = "answer";
  let r = await zapping(eli, ["withdraw", "lntbs5paid"]);
  mint.lose = null;
  assert.match(r.stdout, /Your notes are held/, r.stderr);
  assert.deepEqual(read().notes.map((n) => [n.d, n.state]).sort(), [[2, "pending"], [8, "held"]]);
  assert.match((await zapping(eli, ["balance"])).stdout, /You hold 2 test sats in 1 note\./);
  assert.deepEqual(read().notes.map((n) => [n.d, n.state]), [[2, "ok"]]);
  // the request never reached the mint: held at first, free again after a while
  assert.equal((await zapping(eli, ["gift", "8"])).code, 0);
  mint.lose = "request";
  await zapping(eli, ["withdraw", "lntbs5lost"]);
  mint.lose = null;
  assert.match((await zapping(eli, ["balance"])).stdout, /You hold 2 test sats/);
  const all = JSON.parse(readFileSync(file, "utf8")), w = JSON.parse(all[origin][key]);
  w.lnOut[0].sent -= 600000; all[origin][key] = JSON.stringify(w); writeFileSync(file, JSON.stringify(all));
  assert.match((await zapping(eli, ["balance"])).stdout, /You hold 10 test sats in 2 notes\./);
});

test("the audit refuses a tampered log", async () => {
  const claim = mint.state(), txs = clone(mint.txs);
  const run = (over = {}) => replay({ claim, txs, proofOf: async (tx, i) => mint.proofs.get(tx + ":" + i) || null, ...over });
  const failed = (r) => r.checks.filter((c) => !c.ok).map((c) => c.id);
  assert.deepEqual(failed(await run()), []);

  const swap = txs.findIndex((t) => t.kind === "swap"), change = (fn) => { const t = clone(txs); fn(t); return { txs: t }; };
  // one output swapped for the operator's own: the proof no longer fits
  let r = await run(change((t) => { t[swap].outputs[0].cm = commitment(4, "ab".repeat(32), "cd".repeat(32)); }));
  assert.ok(!r.ok); assert.ok(failed(r).includes("spends") && failed(r).includes("roots") && failed(r).includes("seal"));
  // a proof withheld, and a proof from another transaction
  assert.deepEqual(failed(await run({ proofOf: async () => null })), ["spends"]);
  r = await run({ proofOf: async () => mint.proofs.get(txs[swap].id + ":0") });
  assert.deepEqual(failed(r), ["spends"]);
  // the same note spent again
  assert.ok(failed(await run(change((t) => { t.push({ ...clone(t[swap]), id: 99 }); }))).includes("double"));
  // money from nowhere, honestly logged and counted: every root and the seal
  // agree with the mint, and only the value rule catches it
  for (const kind of ["bonus", "faucet", "deposit", "swap"]) {
    const extra = { id: 99, ts: 1, kind, inputs: [], outputs: [{ d: 1024, cm: "ef".repeat(32), index: 0 }] };
    const tree = new Tree(); tree.append(extra.outputs[0].cm);
    const trees = { ...claim.trees, 1024: { leaves: 1, spent: 0, root: tree.root() } };
    r = await run({ claim: { ...claim, trees, seal: seal(trees), supply: claim.supply + 1024, transactions: txs.length + 1 }, txs: [...txs, extra] });
    assert.deepEqual(failed(r), ["value"], kind);
  }
  // a mint that lies about its supply, or hides its last transaction
  assert.deepEqual(failed(await run({ claim: { ...claim, supply: claim.supply - 1 } })), ["supply"]);
  assert.ok(failed(await run({ txs: txs.slice(0, -1) })).includes("log"));

  // one of the two verifiers wrong about one spend, either way: its own failure, with the code,
  // and not one that blames the mint. A verifier that crashes has not accepted anything.
  const { nf } = txs[swap].inputs[0], first = verifier();
  for (const [both, words] of [
    [bothVerifiers({ second: (x) => x.nf !== nf }), "Plonky3 accepts its proof, the second verifier refuses it"],
    [bothVerifiers({ first: (json, proof) => !json.includes(nf) && first(json, proof) }), "Plonky3 refuses its proof, the second verifier accepts it"],
    [bothVerifiers({ first: (json, proof) => { if (json.includes(nf)) throw new Error("trap"); return first(json, proof); } }), "Plonky3 refuses its proof"],
  ]) {
    const lines = [];
    r = await run({ both, onTx: (line) => lines.push(line) });
    assert.deepEqual([r.ok, failed(r), r.disagreements.map((x) => x.code)], [false, ["verifiers"], [nf]]);
    const { note } = r.checks.find((c) => c.id === "verifiers");
    assert.ok(note.startsWith("THE TWO VERIFIERS DISAGREE about the spend with the code " + nf) && note.includes(words), note);
    assert.deepEqual(lines.filter((l) => l.faults.length).map((l) => [l.t.id, l.faults]), [[txs[swap].id, ["split"]]]);
  }
});

test("the audit's exit codes: 1 for a wrong mint, 2 when it cannot finish", async () => {
  const honest = mint.state;
  mint.state = () => ({ ...honest.call(mint), supply: 1 });
  let r = await zapping(folder(), ["audit"]);
  mint.state = honest;
  assert.equal(r.code, 1);
  assert.match(r.stdout, /The mint's numbers are wrong/);
  r = await new Promise((resolve) => execFile(process.execPath, [CLI, "audit", "--json", "--mint", "http://127.0.0.1:1"], (e, stdout) => resolve({ code: e.code, stdout })));
  assert.equal(r.code, 2);
  assert.equal(JSON.parse(r.stdout).finished, false);
});

// ---------------------------------------------------------------- polls
// Four people, three questions: three of them answered the first, nobody has
// finished the second.
const NAMES = ["Ay\u015fe", "Ben", "Chlo\u00e9", "Deniz"];
async function pollRoom() {
  verifier(); // sets up the prover too
  const secret = B.newSecret(), id = B.roomId(secret), joined = await Promise.all(NAMES.map((n) => B.join(secret, n)));
  const members = joined.map((j) => j.request), people = await B.readMembers(secret, members);
  const sealed = [await B.writePoll(secret, 0, "Move the launch to January?", ["Yes", "No", "Don't mind"]), await B.writePoll(secret, 1, "And the party?", ["Yes", "No"])];
  const votes = [], proofs = new Map();
  for (const [i, choice] of [0, 1, 0].entries()) {
    const v = await B.prepareVote(secret, 0, { people, ballot: joined[i].ballots[0], pollSealed: sealed[0], choice });
    votes.push({ code: v.code, box: v.box }); proofs.set(v.code, Buffer.from(prove(v.json)));
  }
  votes.sort((a, b) => (a.code < b.code ? -1 : 1));
  const state = { v: 9, size: null, started: true, members, polls: [{ sealed: sealed[0], votes: 3, ended: true, withheld: false }, { sealed: sealed[1], votes: 1, ended: false, withheld: false }], expires: 0 };
  return { secret, id, state, votes: [votes, []], proofs };
}
const linkOf = (secret) => origin + "/poll/#" + B.secretToText(secret);
const recountIt = (...args) => new Promise((resolve) => execFile(process.execPath, [CLI, "recount", ...args], { env: envFor("/nowhere") }, (e, stdout, stderr) => resolve({ code: e ? e.code : 0, stdout, stderr })));

test("poll links: any host, https except on this machine, and never repeated", () => {
  const text = B.secretToText(B.newSecret()), from = (l) => parsePollLink(l).origin;
  assert.equal(from("https://zapp.ing/poll/#" + text), "https://zapp.ing");
  assert.equal(from("zapp.ing/poll/#" + text), "https://zapp.ing");
  assert.equal(from("http://polls.example:8080/poll/#" + text), "https://polls.example:8080");
  assert.equal(from("http://localhost:8787/poll/#" + text), "http://localhost:8787");
  assert.equal(from("http://127.0.0.1:9/poll/#" + text), "http://127.0.0.1:9");
  assert.equal(from("http://localhost.evil.example/poll/#" + text), "https://localhost.evil.example");
  for (const bad of ["https://zapp.ing/poll/", "https://zapp.ing/poll/#" + text.slice(1), text, ""]) assert.throws(() => parsePollLink(bad), (e) => !text.slice(1) || !e.message.includes(text.slice(1)));
});

test("recount: an honest poll adds up, and the link stays here", async () => {
  const room = await pollRoom(), text = B.secretToText(room.secret);
  rooms.set(room.id, room); asked.length = 0;
  let r = await recountIt(linkOf(room.secret), "1");
  assert.equal(r.code, 0, r.stdout + r.stderr);
  for (const words of ["Move the launch to January?", "4 people on the list: " + NAMES.join(", ") + ".", "3 of 3 hold", "Each proof    checked by two programs that share no code\n", "none used twice", "3 votes from 4 people", "It adds up.", "3 of 4 voted"]) assert.ok(r.stdout.includes(words), words + "\n" + r.stdout);
  assert.match(r.stdout, /Result  ([0-9A-Z]{4} ){5}[0-9A-Z]{4}\n +Everyone in the poll should see the same\./);
  assert.ok(!r.stdout.includes("Look twice"));
  assert.match(r.stdout, /Yes +\u2588+.* 2\n +No +\u2588+.* 1\n +Don't mind +0\n/);
  for (const secret of [text, room.secret]) assert.ok(![r.stdout, r.stderr, ...asked].join().includes(secret), "the secret is neither printed nor sent");
  assert.ok(asked.length && asked.every((a) => a.startsWith("GET /api/room") && new URL(a.split(" ")[1], origin).searchParams.get("id") === room.id));

  // without a number: the finished question is counted, the open one named
  r = await recountIt(linkOf(room.secret), "--json");
  const report = JSON.parse(r.stdout);
  assert.deepEqual([r.code, report.ok, report.finished, report.people], [0, true, true, NAMES]);
  assert.deepEqual(report.polls.map((p) => [p.question, p.asked, p.votes, p.answers.map((a) => a.votes)]), [[1, "Move the launch to January?", 3, [2, 1, 0]]]);
  assert.match(report.polls[0].mark, /^([0-9A-Z]{4} ){5}[0-9A-Z]{4}$/);
  assert.deepEqual(report.open, [{ question: 2, votes: 1, people: 4, started: true }]);
  assert.ok(!r.stdout.includes(text) && !r.stdout.includes(room.secret));

  r = await recountIt(linkOf(room.secret), "2");
  assert.equal(r.code, 2);
  assert.match(r.stdout, /Still open\. 1 of 4 people have voted/);
  r = await recountIt(linkOf(room.secret), "3");
  assert.ok(r.code === 2 && /no question 3/.test(r.stderr));
  r = await recountIt(linkOf(B.newSecret()));
  assert.ok(r.code === 2 && /no poll at that link/.test(r.stderr));
  room.error = "Gone.\x1b[2J\x1b[32mIt adds up.";
  r = await recountIt(linkOf(room.secret));
  assert.ok(r.code === 2 && !r.stderr.includes("\x1b"), "a server cannot draw on the terminal");
});

test("recount: a poll with too few votes has no result, and look-alike names are pointed out", async () => {
  const room = await pollRoom(), like = await B.join(room.secret, "B\u0435n"); // a Cyrillic e
  const with_ = (over, members = room.state.members) => rooms.set(room.id, { ...room, state: { ...room.state, members, polls: [{ ...room.state.polls[0], ...over }] } });
  with_({ votes: 2, withheld: true }, [...room.state.members, like.request]);
  let r = await recountIt(linkOf(room.secret));
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /No result\.\n +The server says it ended after 2 votes from 5 people\./);
  assert.match(r.stdout, /Look twice: Ben and B\u0435n look alike/);
  r = await recountIt(linkOf(room.secret), "--json");
  const report = JSON.parse(r.stdout);
  assert.deepEqual([r.code, report.ok, report.withheld, report.lookAlikes], [0, true, [{ question: 1, votes: 2, people: 5, ok: true }], [["Ben", "B\u0435n"]]]);
  // a server may not use that rule to hide a poll that had enough votes
  with_({ votes: 3, withheld: true });
  r = await recountIt(linkOf(room.secret));
  assert.equal(r.code, 1);
  assert.match(r.stdout, /does not add up/);
});

test("recount: every way a server could cheat fails, and exits 1", async () => {
  const room = await pollRoom(), { state, votes: [votes], proofs, secret } = room;
  const failed = async (over = {}) => {
    const r = await recountPoll({ secret, slot: 0, members: state.members, sealed: state.polls[0].sealed, votes, claimed: 3, proofOf: async (c) => proofs.get(c) || null, ...over });
    assert.equal(r.ok, !r.checks.some((c) => !c.ok));
    return r.checks.filter((c) => !c.ok).map((c) => c.id);
  };
  assert.deepEqual(await failed(), []);
  const other = await B.join(B.newSecret(), "Mallory"), renamed = clone(state.members);
  [renamed[0].name, renamed[1].name] = [renamed[1].name, renamed[0].name];
  assert.deepEqual(await failed({ votes: [{ ...votes[0], box: votes[1].box }, votes[1], votes[2]] }), ["proofs", "count"], "an answer changed");
  assert.deepEqual(await failed({ votes: [...votes, votes[2]], claimed: 4 }), ["ballots"], "a vote repeated");
  assert.deepEqual(await failed({ votes: votes.slice(1) }), ["count"], "a vote hidden after it was counted");
  assert.deepEqual(await failed({ votes: votes.slice(1), claimed: 2 }), ["count"], "too few votes, not withheld");
  assert.deepEqual(await failed({ votes: [votes[1], votes[0], votes[2]] }), ["rest"], "votes in the order they came");
  assert.deepEqual(await failed({ proofOf: async () => null }), ["proofs", "count"], "a proof withheld");
  assert.deepEqual(await failed({ members: renamed }), ["list"], "names moved between ballots");
  assert.deepEqual(await failed({ members: [...state.members, other.request] }), ["list", "proofs", "count"], "a person invented");
  assert.deepEqual(await failed({ sealed: await B.writePoll(secret, 0, "Move the launch to January?", ["No", "Yes", "Don't mind"]) }), ["proofs", "count"], "the answers renamed");
  assert.deepEqual(await failed({ sealed: state.polls[1].sealed }), ["question"], "another question shown");
  // junk in place of data is a failed check, not a crash
  assert.deepEqual(await failed({ votes: [{ code: votes[0].code, box: "%%%" }, votes[1], votes[2]] }), ["proofs", "count"]);
  assert.ok((await failed({ votes: [null, "x", {}] })).includes("proofs"));
  assert.deepEqual(await failed({ members: [null, ...state.members.slice(1)] }), ["list"]);

  // the two verifiers differ about one vote: said by name, not counted, and not called a false vote
  const { code } = votes[1], first = verifier(), run = (both) => recountPoll({ secret, slot: 0, members: state.members, sealed: state.polls[0].sealed, votes, claimed: 3, proofOf: async (c) => proofs.get(c), both });
  for (const [both, words] of [
    [bothVerifiers({ second: (x) => x.nf !== code }), "Plonky3 accepts its proof, the second verifier refuses it"],
    [bothVerifiers({ first: (json, proof) => !json.includes(code) && first(json, proof) }), "Plonky3 refuses its proof, the second verifier accepts it"],
  ]) {
    const r = await run(both), check = (id) => r.checks.find((c) => c.id === id);
    assert.equal(r.ok, false);
    assert.deepEqual(r.disagreements.map((x) => x.code), [code]);
    assert.ok(!check("verifiers").ok && check("verifiers").note.startsWith("THE TWO VERIFIERS DISAGREE about the vote with the code " + code) && check("verifiers").note.includes(words));
    assert.deepEqual([check("proofs").ok, check("proofs").note.slice(0, 6), r.votes], [true, "2 of 3", 2]);
  }

  // and through the command itself
  rooms.set(room.id, { ...room, votes: [[{ ...votes[0], box: votes[1].box }, votes[1], votes[2]], []] });
  let r = await recountIt(linkOf(secret), "1");
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /FAILED +The proofs +1 of 3 do not hold/);
  assert.match(r.stdout, /This poll does not add up\./);
  r = await recountIt(linkOf(secret), "--json");
  assert.ok(r.code === 1 && JSON.parse(r.stdout).ok === false);
});
