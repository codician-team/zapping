// Zapping mint, on Cloudflare Workers.
//
// One Durable Object holds the whole mint: an append-only Merkle tree of
// commitments per denomination, the set of spent nullifiers, every root each
// tree has had, and the ordered transaction log. It follows the construction
// in the whitepaper, on Bitcoin's Mutinynet test network, with one stated
// difference: one operator, not a federation.
//
// Value is in test sats. It enters when someone pays a Lightning invoice
// (a deposit), or as a small gift from the operator's own channels, which the
// mint gives only while the node holds more than every note can claim. It
// leaves when the mint pays a Lightning invoice for a holder (a payout), or
// when notes are burned.
//
// A spend is a zero-knowledge proof: the note is under some root the tree
// has had, its nullifier is nf, and the proof is bound to this exact
// transaction. The mint never learns which note was spent. (Transactions
// from before proofs were switched on reveal their openings; they stay in
// the log as they were accepted.)
//
// Everything else is the real rule set: hash commitments, nullifiers, the
// turnstile, a supply cap, proof-of-work stamps, and a public log that lets
// anyone replay the mint and check its roots, its proofs and its supply.

import { DurableObject } from "cloudflare:workers";
import {
  Tree, DENOMINATIONS, is32, checkStamp, seal, ZERO32,
  canonical, conditionHash, satisfied, sha256, hex, utf8, txDigest, fromB64,
} from "../site/js/core.js";
// The spend-proof verifier (prover/zap-spend-worker), compiled once per isolate.
import zkModule from "./zk/zk_bg.wasm";
import { initSync as zkInit, verify as zkVerify } from "./zk/zk.js";
zkInit({ module: zkModule });

const EPOCH = "mutinynet-1";
const SUPPLY_CAP = 2 ** 24; // most sats that may be outstanding
const GIFT_MAX = 64; // most sats per gift
const GIFT_PER_DAY = 20000; // most sats given away per day, in total
const DEPOSIT_MAX = 100000; // most sats per Lightning deposit
const WITHDRAW_MAX = 100000; // most sats per Lightning payout
const FEE_BASE = 2, FEE_PPM = 5000; // payout fee reserve: 2 sats + 0.5%
const QUOTE_SECONDS = 900; // a deposit invoice is good for 15 minutes
const MAX_ITEMS = 16; // inputs or outputs per transaction
const STAMP_BITS = { faucet: 18, swap: 14, burn: 14, deposit: 12, withdraw: 12, quote: 14, request: 14, jar: 14 };
const BOARD_KINDS = new Set(["request", "jar"]);
const TX_KINDS = new Set(["faucet", "swap", "burn", "deposit", "withdraw"]);
const FAUCET_PER_HOUR = 30; // per network address, kept in memory only
const MAX_BODY = 32768;
// Proofs are about 145 KB each. Verifying one takes about 2 ms of CPU, and
// a request gets 10 ms on the plan this runs on, so a transaction spends at
// most four notes; the wallet merges notes first when it needs more.
const MAX_PROOFS = 4;
const MAX_PROOF_BYTES = 200000;
const MAX_TX_BODY = MAX_BODY + MAX_PROOFS * Math.ceil((MAX_PROOF_BYTES * 4) / 3) + 1024;

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
const fail = (status, error) => json({ ok: false, error }, status);

// Ask the Lightning node. It listens on 127.0.0.1:3010 on our server and is
// reached only through the private VPC binding, with a bearer token.
export async function ln(env, path, body) {
  if (!env.LN || !env.ZAPLN_TOKEN) throw new Error("The Lightning node is not connected.");
  const res = await env.LN.fetch("http://127.0.0.1:3010" + path, {
    method: body ? "POST" : "GET",
    headers: { authorization: "Bearer " + env.ZAPLN_TOKEN, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({ ok: false, error: "The Lightning node did not answer in JSON." }));
  if (!res.ok || !data.ok) throw new Error(data.error || "The Lightning node refused the request.");
  return data;
}

// What anyone may know about the node: who it is and what it holds, next
// to what the notes claim. This is the node's own report; its channels can
// be looked up on a Mutinynet explorer by its node id.
async function lnStatus(env) {
  let supply = null;
  try { supply = (await (await env.MINT.get(env.MINT.idFromName(EPOCH)).fetch("https://mint/api/state")).json()).supply; } catch { /* reported as null */ }
  try {
    const i = await ln(env, "/info");
    const outbound = Math.floor(i.outbound_msat / 1000);
    return json({
      ok: true, connected: true, network: i.network, node_id: i.node_id, block_height: i.block_height,
      onchain_sat: i.onchain_sat, lightning_sat: i.lightning_sat,
      channels: i.channels.length, usable_channels: i.channels.filter((c) => c.usable).length,
      inbound_sat: Math.floor(i.inbound_msat / 1000), outbound_sat: outbound,
      supply, covered: supply !== null && outbound >= supply,
    });
  } catch (err) {
    return json({ ok: true, connected: false, reason: err.message, supply, covered: false });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/ln" && request.method === "GET") return lnStatus(env);
    if (url.pathname.startsWith("/api/")) {
      const stub = env.MINT.get(env.MINT.idFromName(EPOCH));
      return stub.fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
};

class Refused extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export class Mint extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.faucetHits = new Map();
    this.frozen = false;
    ctx.blockConcurrencyWhile(async () => this.load());
  }

  load() {
    this.sql.exec(`CREATE TABLE IF NOT EXISTS leaf (d INTEGER NOT NULL, idx INTEGER NOT NULL, cm TEXT NOT NULL, PRIMARY KEY (d, idx))`);
    this.sql.exec(`CREATE UNIQUE INDEX IF NOT EXISTS leaf_cm ON leaf (cm)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS spent (d INTEGER NOT NULL, nf TEXT NOT NULL, PRIMARY KEY (d, nf))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS tree (d INTEGER PRIMARY KEY, leaves INTEGER NOT NULL, spent INTEGER NOT NULL, frontier TEXT NOT NULL)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS tx (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, kind TEXT NOT NULL, amount INTEGER NOT NULL, body TEXT NOT NULL)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)`);
    // payment codes: a stored list of envelopes to fill, so a QR code only
    // needs a short id. Envelopes are commitments and reveal nothing.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS request (id TEXT PRIMARY KEY, ts INTEGER NOT NULL, memo TEXT NOT NULL, amount INTEGER NOT NULL, outs TEXT NOT NULL)`);
    // tip jars: a stack of envelopes the owner keeps topped up
    this.sql.exec(`CREATE TABLE IF NOT EXISTS jar (id TEXT PRIMARY KEY, owner TEXT NOT NULL, title TEXT NOT NULL, ts INTEGER NOT NULL)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS jar_env (cm TEXT PRIMARY KEY, jar TEXT NOT NULL, d INTEGER NOT NULL, ts INTEGER NOT NULL, quote TEXT, held INTEGER NOT NULL DEFAULT 0)`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS jar_env_jar ON jar_env (jar)`);
    // every root each tree has had: a spend may prove against any of them,
    // so a wallet never races new leaves
    this.sql.exec(`CREATE TABLE IF NOT EXISTS root (d INTEGER NOT NULL, root TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (d, root))`);
    // the proof of each private spend, kept apart from the log so the log stays light
    this.sql.exec(`CREATE TABLE IF NOT EXISTS proof (tx INTEGER NOT NULL, i INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (tx, i))`);
    // Lightning: deposit invoices, payouts in flight, and the notes they hold
    this.sql.exec(`CREATE TABLE IF NOT EXISTS quote (id TEXT PRIMARY KEY, ts INTEGER NOT NULL, amount INTEGER NOT NULL, bolt11 TEXT NOT NULL, expires INTEGER NOT NULL, state TEXT NOT NULL, credited INTEGER NOT NULL, jar TEXT, outs TEXT, memo TEXT)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS withdrawal (id TEXT PRIMARY KEY, ts INTEGER NOT NULL, state TEXT NOT NULL, amount INTEGER NOT NULL, pid TEXT NOT NULL, body TEXT NOT NULL, fee INTEGER, tx INTEGER, outputs TEXT, reason TEXT)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS pending_nf (d INTEGER NOT NULL, nf TEXT NOT NULL, wid TEXT NOT NULL, PRIMARY KEY (d, nf))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS pending_proof (wid TEXT NOT NULL, i INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (wid, i))`);
    // columns added after a table was first made
    const addColumn = (table, column, type) => {
      const have = this.sql.exec(`PRAGMA table_info(${table})`).toArray().some((c) => c.name === column);
      if (!have) this.sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    };
    addColumn("quote", "jar", "TEXT"); addColumn("quote", "outs", "TEXT"); addColumn("quote", "memo", "TEXT");
    addColumn("jar_env", "quote", "TEXT"); addColumn("jar_env", "held", "INTEGER NOT NULL DEFAULT 0");
    this.trees = {};
    for (const d of DENOMINATIONS) this.trees[d] = { tree: new Tree(), spent: 0 };
    for (const row of this.sql.exec(`SELECT d, leaves, spent, frontier FROM tree`).toArray()) {
      this.trees[row.d] = { tree: new Tree(row.leaves, JSON.parse(row.frontier)), spent: row.spent };
    }
    this.backfillRoots();
    const frozen = this.sql.exec(`SELECT v FROM meta WHERE k = 'frozen'`).toArray();
    this.frozen = frozen.length > 0;
    this.txCount = this.sql.exec(`SELECT COUNT(*) AS n FROM tx`).one().n;
  }

  // Trees filled before roots were recorded get their history rebuilt once
  // from the leaves.
  backfillRoots() {
    for (const d of DENOMINATIONS) {
      const have = this.sql.exec(`SELECT COUNT(*) AS n FROM root WHERE d = ?`, d).one().n;
      const count = this.trees[d].tree.count;
      if (have >= count) continue;
      const t = new Tree();
      this.ctx.storage.transactionSync(() => {
        for (const row of this.sql.exec(`SELECT cm FROM leaf WHERE d = ? ORDER BY idx`, d).toArray()) {
          t.append(row.cm);
          this.sql.exec(`INSERT OR IGNORE INTO root (d, root, n) VALUES (?, ?, ?)`, d, t.root(), t.count);
        }
      });
    }
  }

  // ------------------------------------------------------------ reading
  summary() {
    const trees = {};
    let supply = 0, leaves = 0, spent = 0;
    for (const d of DENOMINATIONS) {
      const t = this.trees[d];
      trees[d] = { leaves: t.tree.count, spent: t.spent, root: t.tree.root() };
      supply += d * (t.tree.count - t.spent);
      leaves += t.tree.count;
      spent += t.spent;
    }
    return {
      epoch: EPOCH,
      network: "mutinynet",
      unit: "sat",
      testNotes: true,
      zeroKnowledge: true,
      guardians: 1,
      cap: SUPPLY_CAP,
      supply, leaves, spent,
      transactions: this.txCount,
      frozen: this.frozen,
      seal: seal(trees),
      trees,
      now: Math.floor(Date.now() / 1000),
      rules: {
        denominations: DENOMINATIONS, faucetMax: GIFT_MAX, giftPerDay: GIFT_PER_DAY, depositMax: DEPOSIT_MAX, withdrawMax: WITHDRAW_MAX,
        feeBase: FEE_BASE, feePpm: FEE_PPM, maxItems: MAX_ITEMS, maxProofs: MAX_PROOFS, stampBits: STAMP_BITS, feePerInput: 0, conditions: true, proof: "zap-spend/v1",
      },
    };
  }

  recent(limit = 12) {
    return this.sql
      .exec(`SELECT id, ts, kind, amount FROM tx ORDER BY id DESC LIMIT ?`, limit)
      .toArray();
  }

  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    try {
      if (request.method === "GET") {
        if (path === "/api/state") return json({ ok: true, ...this.summary(), recent: this.recent() });
        if (path === "/api/leaves") return this.getLeaves(url);
        if (path === "/api/log") return this.getLog(url);
        if (path === "/api/proof") return this.getProof(url);
        if (path === "/api/quote") return await this.getQuote(url);
        if (path === "/api/payout") return await this.getPayout(url);
        if (path === "/api/withdrawal") return await this.getWithdrawal(url);
        if (path === "/api/spent") return this.getSpent(url);
        if (path === "/api/find") return this.getFind(url);
        if (path === "/api/found") return this.getFound(url);
        if (path === "/api/request") return this.getRequest(url);
        if (path === "/api/jar") return await this.getJar(url);
        return fail(404, "No such endpoint.");
      }
      if (request.method === "POST" && path === "/api/tx") return await this.postTx(request);
      if (request.method === "POST" && path === "/api/board") return await this.postBoard(request);
      if (request.method === "POST" && path === "/api/quote") return await this.postQuote(request);
      return fail(405, "Use GET, or POST to /api/tx, /api/board or /api/quote.");
    } catch (err) {
      if (err instanceof Refused) return fail(err.status, err.message);
      console.error(err);
      return fail(500, "The mint hit an internal error.");
    }
  }

  getLeaves(url) {
    const d = Number(url.searchParams.get("d"));
    if (!DENOMINATIONS.includes(d)) throw new Refused(400, "Give a denomination d from " + DENOMINATIONS.join(", ") + ".");
    const from = Math.max(0, Number(url.searchParams.get("from")) || 0);
    const limit = Math.min(5000, Math.max(1, Number(url.searchParams.get("limit")) || 5000));
    const rows = this.sql.exec(`SELECT cm FROM leaf WHERE d = ? AND idx >= ? ORDER BY idx LIMIT ?`, d, from, limit).toArray();
    return json({ ok: true, d, from, total: this.trees[d].tree.count, leaves: rows.map((r) => r.cm) });
  }

  getLog(url) {
    const from = Math.max(1, Number(url.searchParams.get("from")) || 1);
    const limit = Math.min(500, Math.max(1, Number(url.searchParams.get("limit")) || 500));
    const rows = this.sql.exec(`SELECT id, ts, kind, amount, body FROM tx WHERE id >= ? ORDER BY id LIMIT ?`, from, limit).toArray();
    return json({
      ok: true, from, total: this.txCount,
      txs: rows.map((r) => ({ id: r.id, ts: r.ts, kind: r.kind, amount: r.amount, ...JSON.parse(r.body) })),
    });
  }

  // A proof never changes once accepted, so browsers may keep it for good.
  getProof(url) {
    const tx = Number(url.searchParams.get("tx")), i = Number(url.searchParams.get("i"));
    if (!Number.isInteger(tx) || !Number.isInteger(i)) throw new Refused(400, "Give a transaction tx and an input i.");
    const rows = this.sql.exec(`SELECT data FROM proof WHERE tx = ? AND i = ?`, tx, i).toArray();
    if (!rows.length) throw new Refused(404, "There is no proof for that input.");
    return new Response(rows[0].data, { headers: { "content-type": "application/octet-stream", "cache-control": "public, max-age=31536000, immutable" } });
  }

  // Which of these one-time codes are used? (They are all in the public log
  // anyway; this saves a wallet from downloading it.)
  getSpent(url) {
    const nfs = (url.searchParams.get("nf") || "").split(",").filter(Boolean);
    if (!nfs.length || nfs.length > 64 || !nfs.every(is32)) throw new Refused(400, "Give 1 to 64 one-time codes, comma separated.");
    const spent = nfs.filter((nf) => this.sql.exec(`SELECT 1 FROM spent WHERE nf = ? UNION SELECT 1 FROM pending_nf WHERE nf = ?`, nf, nf).toArray().length);
    return json({ ok: true, spent });
  }

  getFind(url) {
    const cm = url.searchParams.get("cm");
    if (!is32(cm)) throw new Refused(400, "Give a commitment cm as 64 hex characters.");
    const rows = this.sql.exec(`SELECT d, idx FROM leaf WHERE cm = ?`, cm).toArray();
    if (!rows.length) return json({ ok: true, found: false });
    return json({ ok: true, found: true, d: rows[0].d, index: rows[0].idx });
  }

  inTree(cm) {
    const r = this.sql.exec(`SELECT d, idx FROM leaf WHERE cm = ?`, cm).toArray();
    return r.length ? { d: r[0].d, index: r[0].idx } : null;
  }

  getFound(url) {
    const cms = (url.searchParams.get("cm") || "").split(",").filter(Boolean);
    if (!cms.length || cms.length > 64 || !cms.every(is32)) throw new Refused(400, "Give 1 to 64 commitments, comma separated.");
    const found = {};
    for (const cm of cms) { const f = this.inTree(cm); if (f) found[cm] = f; }
    return json({ ok: true, found });
  }

  getRequest(url) {
    const id = url.searchParams.get("id") || "";
    const rows = this.sql.exec(`SELECT id, ts, memo, amount, outs FROM request WHERE id = ?`, id).toArray();
    if (!rows.length) throw new Refused(404, "There is no payment code with that id.");
    const outs = JSON.parse(rows[0].outs);
    const paid = outs.filter((o) => this.inTree(o.cm)).length;
    return json({ ok: true, id, ts: rows[0].ts, memo: rows[0].memo, amount: rows[0].amount, outs, paid, complete: paid === outs.length });
  }

  async getJar(url) {
    const id = url.searchParams.get("id") || "";
    const jar = this.sql.exec(`SELECT id, title, ts FROM jar WHERE id = ?`, id).toArray();
    if (!jar.length) throw new Refused(404, "There is no tip jar with that id.");
    // Lightning tips in flight for this jar: settle them first
    for (const q of this.sql.exec(`SELECT id FROM quote WHERE jar = ? AND state = 'open'`, id).toArray()) await this.refreshQuote(q.id);
    const now = Math.floor(Date.now() / 1000);
    const envs = this.sql.exec(`SELECT cm, d, held FROM jar_env WHERE jar = ? ORDER BY ts`, id).toArray();
    const free = [], perD = {};
    let receivedCount = 0, receivedAmount = 0;
    for (const e of envs) {
      if (this.inTree(e.cm)) { receivedCount++; receivedAmount += e.d; continue; }
      if (e.held > now) continue;
      perD[e.d] = (perD[e.d] || 0) + 1;
      if (perD[e.d] <= 6) free.push({ d: e.d, cm: e.cm });
    }
    return json({ ok: true, id, title: jar[0].title, free, received: { count: receivedCount, amount: receivedAmount }, lightning: true });
  }

  // Free envelopes of a jar that add up to `amount` exactly, smallest
  // envelopes broken down from larger needs when a size is missing.
  jarEnvelopes(jar, amount) {
    const now = Math.floor(Date.now() / 1000);
    const pool = {};
    for (const e of this.sql.exec(`SELECT cm, d, held FROM jar_env WHERE jar = ? ORDER BY ts`, jar).toArray()) {
      if (e.held > now || this.inTree(e.cm)) continue;
      (pool[e.d] = pool[e.d] || []).push({ d: e.d, cm: e.cm });
    }
    const out = [];
    const take = (d) => {
      if (pool[d] && pool[d].length) { out.push(pool[d].shift()); return true; }
      if (d === 1) return false;
      return take(d / 2) && take(d / 2);
    };
    for (let i = DENOMINATIONS.length - 1, rest = amount; i >= 0; i--) {
      const d = DENOMINATIONS[i];
      while (rest >= d) { if (!take(d)) return null; rest -= d; }
    }
    return out.length <= MAX_ITEMS ? out : null;
  }

  async postBoard(request) {
    const { body } = await this.readEnvelope(request, BOARD_KINDS);
    const outs = Array.isArray(body.outs) ? body.outs : [];
    for (const o of outs) {
      if (!o || !DENOMINATIONS.includes(o.d) || !is32(o.cm)) throw new Refused(400, "Each envelope needs a denomination d and a commitment cm.");
      if (this.inTree(o.cm)) throw new Refused(409, "An envelope is already filled.");
    }
    if (new Set(outs.map((o) => o.cm)).size !== outs.length) throw new Refused(400, "The same envelope appears twice.");
    const ts = Date.now();
    if (body.kind === "request") {
      if (outs.length < 1 || outs.length > MAX_ITEMS) throw new Refused(400, "A payment code holds 1 to " + MAX_ITEMS + " envelopes.");
      const memo = typeof body.memo === "string" ? body.memo.slice(0, 80) : "";
      const clean = outs.map((o) => ({ d: o.d, cm: o.cm }));
      const id = hex(sha256(utf8("zap/req|" + JSON.stringify(clean) + "|" + memo))).slice(0, 20);
      const amount = clean.reduce((n, o) => n + o.d, 0);
      this.sql.exec(`INSERT OR IGNORE INTO request (id, ts, memo, amount, outs) VALUES (?, ?, ?, ?, ?)`, id, ts, memo, amount, JSON.stringify(clean));
      return json({ ok: true, id, amount });
    }
    // a tip jar: the id is derived from the owner's secret key, so only the
    // owner can add envelopes to it
    if (!is32(body.key)) throw new Refused(400, "A tip jar needs the owner's key.");
    if (outs.length > 32) throw new Refused(400, "Add at most 32 envelopes at a time.");
    const owner = hex(sha256(utf8("zap/jar|" + body.key)));
    const id = owner.slice(0, 20);
    const title = typeof body.title === "string" && body.title.trim() ? body.title.trim().slice(0, 60) : "Tip jar";
    const existing = this.sql.exec(`SELECT owner FROM jar WHERE id = ?`, id).toArray();
    if (existing.length && existing[0].owner !== owner) throw new Refused(403, "That key does not own this jar.");
    const unused = this.sql.exec(`SELECT COUNT(*) AS n FROM jar_env WHERE jar = ?`, id).one().n;
    if (unused + outs.length > 400) throw new Refused(409, "This jar already holds the most envelopes it can.");
    this.ctx.storage.transactionSync(() => {
      if (existing.length) this.sql.exec(`UPDATE jar SET title = ? WHERE id = ?`, title, id);
      else this.sql.exec(`INSERT INTO jar (id, owner, title, ts) VALUES (?, ?, ?, ?)`, id, owner, title, ts);
      for (const o of outs) this.sql.exec(`INSERT OR IGNORE INTO jar_env (cm, jar, d, ts) VALUES (?, ?, ?, ?)`, o.cm, id, o.d, ts);
    });
    return json({ ok: true, id, title, added: outs.length });
  }

  // Read { body: <JSON text>, nonce, proofs? } and check its proof-of-work
  // stamp. The stamp covers the body; the proofs are bound to the body by
  // the transaction digest instead.
  async readEnvelope(request, kinds, maxBody = MAX_BODY) {
    const raw = await request.text();
    if (raw.length > maxBody) throw new Refused(413, "Request too large.");
    let envelope;
    try { envelope = JSON.parse(raw); } catch { throw new Refused(400, "The request is not JSON."); }
    const bodyText = envelope && envelope.body;
    const nonce = envelope && envelope.nonce;
    if (typeof bodyText !== "string") throw new Refused(400, "Send { body: <JSON string>, nonce: <number> }.");
    let body;
    try { body = JSON.parse(bodyText); } catch { throw new Refused(400, "The body is not JSON."); }
    const kind = body && body.kind;
    if (!kinds.has(kind)) throw new Refused(400, "kind must be one of " + [...kinds].join(", ") + ".");
    if (!checkStamp(bodyText, nonce, STAMP_BITS[kind])) {
      throw new Refused(400, "The stamp is missing or too weak. This request needs " + STAMP_BITS[kind] + " bits of work.");
    }
    return { body, kind, proofs: Array.isArray(envelope.proofs) ? envelope.proofs : [] };
  }

  // ------------------------------------------------------------ writing
  async postTx(request) {
    // Cheapest check first: the proof-of-work stamp over the exact body.
    const { body, kind, proofs } = await this.readEnvelope(request, TX_KINDS, MAX_TX_BODY);
    if (this.frozen) throw new Refused(503, "The turnstile has frozen this mint.");
    const inputs = Array.isArray(body.inputs) ? body.inputs : [];
    const outputs = Array.isArray(body.outputs) ? body.outputs : [];
    if (inputs.length > MAX_ITEMS || outputs.length > MAX_ITEMS) throw new Refused(400, "At most " + MAX_ITEMS + " inputs and " + MAX_ITEMS + " outputs.");

    if (kind === "withdraw") return json(await this.withdraw(body, inputs, outputs, proofs));

    let hook = null, log = {}, amount;
    if (kind === "faucet") {
      // A gift: sats from the operator's own channels. The mint never gives
      // away more than the node holds beyond what notes already claim.
      this.limitFaucet(request);
      const want = outputs.reduce((n, o) => n + (o && o.d > 0 ? o.d : 0), 0);
      await this.checkReserve(want);
      const day = "gift:" + new Date().toISOString().slice(0, 10);
      const given = Number((this.sql.exec(`SELECT v FROM meta WHERE k = ?`, day).toArray()[0] || {}).v || 0);
      if (given + want > GIFT_PER_DAY) throw new Refused(429, "Today's gifts are used up. Pay in over Lightning instead, or come back tomorrow.");
      hook = () => this.sql.exec(`INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)`, day, String(given + want));
    }
    if (kind === "deposit") {
      // Notes for a paid Lightning invoice, once.
      const q = await this.refreshQuote(String(body.quote || ""));
      if (!q) throw new Refused(404, "There is no deposit with that id.");
      if (q.state === "issued") throw new Refused(409, "The notes for this deposit were already issued.");
      if (q.state !== "paid") throw new Refused(402, "This deposit has not been paid yet.");
      amount = q.credited;
      log = { ln: { hash: q.id, sat: q.credited } };
      hook = () => {
        const now = this.sql.exec(`SELECT state FROM quote WHERE id = ?`, q.id).one().state;
        if (now !== "paid") throw new Refused(409, "The notes for this deposit were already issued.");
        this.sql.exec(`UPDATE quote SET state = 'issued' WHERE id = ?`, q.id);
      };
      if (outputs.reduce((n, o) => n + (o && o.d > 0 ? o.d : 0), 0) !== q.credited) throw new Refused(400, "The notes must add up to the " + q.credited + " sats received.");
    }

    const v = this.validate(kind, inputs, outputs, proofs, "");
    const result = this.commit(kind, v, outputs, amount === undefined ? (kind === "faucet" ? v.valueOut : v.valueIn) : amount, log, hook);
    return json({ ok: true, ...result, state: this.summary() });
  }

  limitFaucet(request) {
    const who = request.headers.get("cf-connecting-ip") || "local";
    const hour = Math.floor(Date.now() / 3600000);
    const key = who + "|" + hour;
    const n = (this.faucetHits.get(key) || 0) + 1;
    if (this.faucetHits.size > 5000) this.faucetHits.clear();
    this.faucetHits.set(key, n);
    if (n > FAUCET_PER_HOUR) throw new Refused(429, "This address has used the faucet " + FAUCET_PER_HOUR + " times this hour. Try again later.");
  }

  supply() { return DENOMINATIONS.reduce((n, d) => n + d * (this.trees[d].tree.count - this.trees[d].spent), 0); }
  pendingOut() { return this.sql.exec(`SELECT COALESCE(SUM(amount), 0) AS n FROM withdrawal WHERE state = 'sending'`).one().n; }

  // The node must hold enough to pay out every note, plus `more`.
  async checkReserve(more) {
    let reserve;
    if (!this.env.LN && this.env.TEST_RESERVE) {
      // Continuous integration runs the mint with no Lightning node bound at
      // all. There, and only there, TEST_RESERVE stands in for the node's
      // balance (set with `wrangler dev --var TEST_RESERVE:…`). The deployed
      // mint always has its node bound, so this line never applies to it.
      reserve = Number(this.env.TEST_RESERVE);
    } else {
      let info;
      try { info = await ln(this.env, "/info"); } catch (err) { throw new Refused(503, "The Lightning node is not reachable, so the mint cannot check its reserve: " + err.message); }
      reserve = Math.floor(info.outbound_msat / 1000);
    }
    if (this.supply() + this.pendingOut() + more > reserve) throw new Refused(409, "The node's reserve is fully used: " + reserve + " sats back " + this.supply() + " sats of notes. Pay in over Lightning instead.");
    return reserve;
  }

  // Check a transaction without changing anything. Returns what commit needs.
  validate(kind, inputs, outputs, proofs = [], extra = "") {
    // ---- outputs: well formed and new
    let valueOut = 0;
    const seenCm = new Set();
    for (const o of outputs) {
      if (!o || !DENOMINATIONS.includes(o.d) || !is32(o.cm)) throw new Refused(400, "Each output needs a denomination d and a commitment cm.");
      if (seenCm.has(o.cm)) throw new Refused(400, "The same commitment appears twice.");
      seenCm.add(o.cm);
      if (this.sql.exec(`SELECT 1 FROM leaf WHERE cm = ?`, o.cm).toArray().length) throw new Refused(409, "A commitment is already in the tree.");
      valueOut += o.d;
    }

    // ---- inputs: each names a denomination, a nullifier and a root the
    // tree has had, and carries a proof; cheap checks first, proofs last
    if (inputs.length > MAX_PROOFS) throw new Refused(400, "A transaction spends at most " + MAX_PROOFS + " notes. Merge notes first.");
    if (proofs.length !== inputs.length) throw new Refused(400, "Every input needs exactly one proof.");
    let valueIn = 0;
    const spends = [];
    const seenNf = new Set();
    for (const i of inputs) {
      if (i && (i.s !== undefined || i.rho !== undefined || i.index !== undefined)) {
        throw new Refused(400, "This mint takes spends only with a zero-knowledge proof, never a note's secrets. Reload the page to update the wallet.");
      }
      if (!i || !DENOMINATIONS.includes(i.d) || !is32(i.nf) || !is32(i.root)) {
        throw new Refused(400, "Each input needs d, nf and root, and a proof.");
      }
      // A note with a spending condition is opened with the condition's
      // canonical text, and spent only with a witness that satisfies it now.
      let c = ZERO32;
      if (i.cond !== undefined) {
        if (typeof i.cond !== "string" || i.cond.length > 2048) throw new Refused(400, "A condition is sent as its canonical text.");
        let parsed;
        try { parsed = JSON.parse(i.cond); if (canonical(parsed) !== i.cond) throw new Error("not canonical"); }
        catch (err) { throw new Refused(400, "A condition is malformed: " + err.message + "."); }
        const w = i.wit || {};
        for (const k of ["pre", "own"]) {
          if (w[k] !== undefined && (!Array.isArray(w[k]) || w[k].length > 8 || !w[k].every(is32))) throw new Refused(400, "A witness holds at most 8 secrets of each kind, as 64 hex characters.");
        }
        c = conditionHash(i.cond);
        if (!satisfied(parsed, i.wit, Math.floor(Date.now() / 1000))) throw new Refused(403, "A note's spending condition is not met.");
      }
      if (!this.sql.exec(`SELECT 1 FROM root WHERE d = ? AND root = ?`, i.d, i.root).toArray().length) {
        throw new Refused(400, "An input proves against a root tree " + i.d + " has never had.");
      }
      const nf = i.nf;
      const tag = i.d + ":" + nf;
      if (seenNf.has(tag) || this.sql.exec(`SELECT 1 FROM spent WHERE d = ? AND nf = ?`, i.d, nf).toArray().length ||
          this.sql.exec(`SELECT 1 FROM pending_nf WHERE d = ? AND nf = ?`, i.d, nf).toArray().length) {
        throw new Refused(409, "A note has already been spent.");
      }
      seenNf.add(tag);
      const spend = { d: i.d, nf, root: i.root, c, zk: 1 };
      if (i.cond !== undefined) { spend.cond = i.cond; spend.wit = { pre: (i.wit && i.wit.pre) || [], own: (i.wit && i.wit.own) || [] }; }
      spends.push(spend);
      valueIn += i.d;
    }

    // ---- value rules
    if (kind === "faucet" || kind === "deposit") {
      if (inputs.length) throw new Refused(400, "A " + kind + " has no inputs.");
      if (kind === "faucet" && (valueOut < 1 || valueOut > GIFT_MAX)) throw new Refused(400, "A gift is between 1 and " + GIFT_MAX + " sats.");
      if (valueOut < 1) throw new Refused(400, "Nothing to issue.");
      if (this.supply() + valueOut > SUPPLY_CAP) throw new Refused(409, "The mint is at its supply cap of " + SUPPLY_CAP + ".");
    } else if (kind === "swap") {
      if (!inputs.length || !outputs.length) throw new Refused(400, "A swap needs inputs and outputs.");
      if (valueIn !== valueOut) throw new Refused(400, "Inputs are worth " + valueIn + " and outputs " + valueOut + ". They must be equal.");
    } else if (kind === "burn") {
      if (!inputs.length || outputs.length) throw new Refused(400, "A burn has inputs and no outputs.");
    } else if (kind === "withdraw") {
      if (!inputs.length) throw new Refused(400, "A payout spends notes.");
    }

    // ---- the proofs, bound to this exact transaction
    const proofBytes = [];
    if (spends.length) {
      const m = txDigest(kind, spends, outputs, extra);
      spends.forEach((sp, k) => {
        let bytes;
        try { bytes = typeof proofs[k] === "string" && proofs[k].length <= Math.ceil((MAX_PROOF_BYTES * 4) / 3) ? fromB64(proofs[k]) : null; } catch { bytes = null; }
        if (!bytes || !bytes.length) throw new Refused(400, "Proof " + (k + 1) + " is not base64 of a proof.");
        let ok = false;
        try { ok = zkVerify(JSON.stringify({ root: sp.root, nf: sp.nf, d: sp.d, c: sp.c, m }), bytes); } catch { ok = false; }
        if (!ok) throw new Refused(403, "Proof " + (k + 1) + " does not verify.");
        proofBytes.push(bytes);
      });
    }
    // ---- the turnstile: no tree may ever have more nullifiers than leaves.
    // It comes after the proofs, because only a proof that verifies shows
    // that something is broken: checked earlier, anyone could freeze the mint
    // with a made-up code and a junk proof.
    const adding = {};
    for (const sp of spends) adding[sp.d] = (adding[sp.d] || 0) + 1;
    for (const d of Object.keys(adding)) {
      const t = this.trees[d];
      if (t.spent + adding[d] > t.tree.count) {
        this.sql.exec(`INSERT OR REPLACE INTO meta (k, v) VALUES ('frozen', ?)`, String(Date.now()));
        this.frozen = true;
        throw new Refused(503, "Turnstile: more spends than leaves in tree " + d + ". The mint is frozen.");
      }
    }
    return { spends, proofBytes, valueIn, valueOut };
  }

  // Apply a checked transaction atomically: nullifiers, new leaves and
  // roots, the log entry and its proofs. `hook` runs inside the same
  // storage transaction.
  commit(kind, v, outputs, amount, log = {}, hook = null) {
    const placed = [];
    const ts = Date.now();
    let id;
    try {
      this.ctx.storage.transactionSync(() => {
        if (hook) hook();
        for (const sp of v.spends) {
          this.sql.exec(`INSERT INTO spent (d, nf) VALUES (?, ?)`, sp.d, sp.nf);
          this.trees[sp.d].spent += 1;
        }
        for (const o of outputs) {
          const t = this.trees[o.d].tree;
          const index = t.append(o.cm);
          this.sql.exec(`INSERT INTO leaf (d, idx, cm) VALUES (?, ?, ?)`, o.d, index, o.cm);
          this.sql.exec(`INSERT OR IGNORE INTO root (d, root, n) VALUES (?, ?, ?)`, o.d, t.root(), t.count);
          placed.push({ d: o.d, cm: o.cm, index });
        }
        const touched = new Set([...v.spends.map((sp) => sp.d), ...outputs.map((o) => o.d)]);
        for (const d of touched) {
          const t = this.trees[d];
          this.sql.exec(`INSERT OR REPLACE INTO tree (d, leaves, spent, frontier) VALUES (?, ?, ?, ?)`, d, t.tree.count, t.spent, JSON.stringify(t.tree.frontier()));
        }
        this.sql.exec(`INSERT INTO tx (ts, kind, amount, body) VALUES (?, ?, ?, ?)`, ts, kind, amount, JSON.stringify({ inputs: v.spends, outputs: placed, ...log }));
        id = this.sql.exec(`SELECT last_insert_rowid() AS id`).one().id;
        v.proofBytes.forEach((b, k) => this.sql.exec(`INSERT INTO proof (tx, i, data) VALUES (?, ?, ?)`, id, k, b));
      });
    } catch (err) {
      this.load(); // memory must match storage again
      throw err;
    }
    this.txCount += 1;
    return { tx: id, ts, outputs: placed };
  }

  // ------------------------------------------------------------ Lightning in
  async postQuote(request) {
    const { body } = await this.readEnvelope(request, new Set(["quote"]));
    if (this.frozen) throw new Refused(503, "The turnstile has frozen this mint.");
    const amount = body.amount;
    if (!Number.isInteger(amount) || amount < 1 || amount > DEPOSIT_MAX) throw new Refused(400, "Pay in between 1 and " + DEPOSIT_MAX + " sats.");
    if (this.supply() + amount > SUPPLY_CAP) throw new Refused(409, "The mint is at its supply cap.");
    // A tip into a jar: hold envelopes that add up to it, so the mint can
    // fill them itself the moment the invoice is paid.
    let envs = null, jar = null, memo = "";
    if (body.jar !== undefined) {
      jar = String(body.jar);
      if (!this.sql.exec(`SELECT 1 FROM jar WHERE id = ?`, jar).toArray().length) throw new Refused(404, "There is no tip jar with that id.");
      envs = this.jarEnvelopes(jar, amount);
      if (!envs) throw new Refused(409, "This jar has no envelopes for " + amount + " sats right now. Its owner's wallet refills it when it is open; try a smaller tip.");
      memo = typeof body.memo === "string" ? body.memo.slice(0, 140) : "";
      let info;
      try { info = await ln(this.env, "/info"); } catch (err) { throw new Refused(503, "The Lightning node is not reachable: " + err.message); }
      if (info.inbound_msat < amount * 1000) throw new Refused(503, "The mint's node cannot receive " + amount + " sats right now. Try a smaller tip.");
    }
    let inv;
    const what = jar ? "Zapping: tip " + amount + " test sats" : "Zapping: pay in " + amount + " test sats";
    try { inv = await ln(this.env, "/invoice", { amount_msat: amount * 1000, description: what, expiry_secs: QUOTE_SECONDS }); }
    catch (err) { throw new Refused(503, "The Lightning node could not make an invoice: " + err.message); }
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(`INSERT INTO quote (id, ts, amount, bolt11, expires, state, credited, jar, outs, memo) VALUES (?, ?, ?, ?, ?, 'open', 0, ?, ?, ?)`,
        inv.payment_hash, Date.now(), amount, inv.bolt11, inv.expires_at, jar, envs ? JSON.stringify(envs) : null, memo);
      if (envs) for (const e of envs) this.sql.exec(`UPDATE jar_env SET quote = ?, held = ? WHERE cm = ?`, inv.payment_hash, inv.expires_at + 120, e.cm);
    });
    return json({ ok: true, id: inv.payment_hash, bolt11: inv.bolt11, amount, expires_at: inv.expires_at, jit: !!inv.just_in_time_channel });
  }

  // Ask the node whether an invoice was paid; record it once.
  async refreshQuote(id) {
    if (!is32(id)) return null;
    const rows = this.sql.exec(`SELECT id, ts, amount, expires, state, credited FROM quote WHERE id = ?`, id).toArray();
    if (!rows.length) return null;
    const q = rows[0];
    if (q.state !== "open") return q;
    let p = null;
    try { p = (await ln(this.env, "/payment/" + id)).payment; } catch { p = null; }
    if (p && p.direction === "in" && p.status === "succeeded" && p.amount_msat) {
      const credited = Math.floor(p.amount_msat / 1000);
      this.sql.exec(`UPDATE quote SET state = 'paid', credited = ? WHERE id = ? AND state = 'open'`, credited, id);
      this.fillJar(id);
    } else if (Date.now() / 1000 > q.expires + 120) {
      this.ctx.storage.transactionSync(() => {
        this.sql.exec(`UPDATE quote SET state = 'expired' WHERE id = ? AND state = 'open'`, id);
        this.sql.exec(`UPDATE jar_env SET quote = NULL, held = 0 WHERE quote = ?`, id);
      });
    }
    return this.sql.exec(`SELECT id, ts, amount, expires, state, credited FROM quote WHERE id = ?`, id).one();
  }

  // A paid tip goes straight into the jar's envelopes: only the jar's owner
  // can open them.
  fillJar(id) {
    const q = this.sql.exec(`SELECT id, state, credited, jar, outs FROM quote WHERE id = ?`, id).one();
    if (q.state !== "paid" || !q.jar || !q.outs) return;
    const outs = JSON.parse(q.outs);
    if (outs.reduce((n, o) => n + o.d, 0) !== q.credited) return; // left for the operator to look at
    try {
      const v = this.validate("deposit", [], outs, [], "");
      this.commit("deposit", v, outs, q.credited, { ln: { hash: id, sat: q.credited }, jar: q.jar }, () => {
        const now = this.sql.exec(`SELECT state FROM quote WHERE id = ?`, id).one().state;
        if (now !== "paid") throw new Refused(409, "already issued");
        this.sql.exec(`UPDATE quote SET state = 'issued' WHERE id = ?`, id);
        this.sql.exec(`UPDATE jar_env SET held = 0 WHERE quote = ?`, id);
      });
    } catch (err) { console.error("fillJar", id, err.message); }
  }

  async getQuote(url) {
    const q = await this.refreshQuote(url.searchParams.get("id") || "");
    if (!q) throw new Refused(404, "There is no deposit with that id.");
    return json({ ok: true, id: q.id, amount: q.amount, state: q.state, credited: q.credited, expires_at: q.expires });
  }

  // ------------------------------------------------------------ Lightning out
  feeReserve(amount) { return FEE_BASE + Math.ceil((amount * FEE_PPM) / 1e6); }

  async decodePayout(bolt11) {
    if (typeof bolt11 !== "string" || bolt11.length < 20 || bolt11.length > 2000) throw new Refused(400, "Paste a Lightning invoice.");
    let inv;
    try { inv = await ln(this.env, "/decode", { bolt11: bolt11.trim() }); }
    catch (err) { throw new Refused(400, "That is not a Lightning invoice: " + err.message); }
    if (!inv.amount_msat) throw new Refused(400, "The invoice must name an amount.");
    if (inv.amount_msat % 1000) throw new Refused(400, "Use an invoice for a whole number of sats.");
    if (inv.expired) throw new Refused(400, "That invoice has expired.");
    if (!/signet|testnet/i.test(inv.network || "")) throw new Refused(400, "This mint pays only invoices on Bitcoin's test network (Mutinynet). That invoice is for " + inv.network + ".");
    if (!this.nodeId) { try { this.nodeId = (await ln(this.env, "/info")).node_id; } catch { /* checked again when paying */ } }
    if (inv.payee === this.nodeId) throw new Refused(400, "That is one of this mint's own invoices. Use it to pay in instead.");
    const amount = inv.amount_msat / 1000;
    if (amount > WITHDRAW_MAX) throw new Refused(400, "Pay out at most " + WITHDRAW_MAX + " sats at a time.");
    return { amount, msat: inv.amount_msat, hash: inv.payment_hash, fee: this.feeReserve(amount) };
  }

  async getPayout(url) {
    const d = await this.decodePayout(url.searchParams.get("bolt11") || "");
    return json({ ok: true, amount: d.amount, fee_reserve: d.fee, total: d.amount + d.fee, payment_hash: d.hash, extra: "ln:" + d.hash + ":" + d.msat });
  }

  // Spend notes into a Lightning payment. The notes are held while the node
  // pays; they are spent only if the payment succeeds, and freed if it fails.
  async withdraw(body, inputs, outputs, proofs) {
    const inv = await this.decodePayout(body.bolt11);
    const busy = this.sql.exec(`SELECT state FROM withdrawal WHERE id = ?`, inv.hash).toArray();
    if (busy.length && busy[0].state !== "failed") throw new Refused(409, "That invoice is already being paid, or was paid.");
    const v = this.validate("withdraw", inputs, outputs, proofs, "ln:" + inv.hash + ":" + inv.msat);
    if (v.valueIn !== inv.amount + inv.fee + v.valueOut) {
      throw new Refused(400, "The notes are worth " + v.valueIn + ". Paying " + inv.amount + " sats with a fee reserve of " + inv.fee + " needs " + (inv.amount + inv.fee) + ", plus " + v.valueOut + " in change.");
    }
    const record = { spends: v.spends, outputs, ln: { hash: inv.hash, msat: inv.msat, reserve: inv.fee } };
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(`INSERT OR REPLACE INTO withdrawal (id, ts, state, amount, pid, body) VALUES (?, ?, 'sending', ?, '', ?)`, inv.hash, Date.now(), v.valueIn, JSON.stringify(record));
      for (const sp of v.spends) this.sql.exec(`INSERT INTO pending_nf (d, nf, wid) VALUES (?, ?, ?)`, sp.d, sp.nf, inv.hash);
      v.proofBytes.forEach((b, k) => this.sql.exec(`INSERT OR REPLACE INTO pending_proof (wid, i, data) VALUES (?, ?, ?)`, inv.hash, k, b));
    });
    let pid;
    try {
      pid = (await ln(this.env, "/pay", { bolt11: body.bolt11.trim(), max_fee_msat: inv.fee * 1000 })).payment_id;
      this.sql.exec(`UPDATE withdrawal SET pid = ? WHERE id = ?`, pid, inv.hash);
    } catch (err) {
      this.release(inv.hash, "could not start: " + err.message);
      throw new Refused(402, "The Lightning payment could not start: " + err.message + ". Your notes were not spent.");
    }
    await this.ctx.storage.setAlarm(Date.now() + 30000);
    for (let i = 0; i < 45; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      const st = await this.settle(inv.hash);
      if (st.state === "done") return { ok: true, payout: st, ...st.result, state: this.summary() };
      if (st.state === "failed") throw new Refused(402, "The Lightning payment failed: " + (st.reason || "no route") + ". Your notes were not spent.");
    }
    return { ok: true, pending: true, id: inv.hash, state: this.summary() };
  }

  release(id, reason) {
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(`DELETE FROM pending_nf WHERE wid = ?`, id);
      this.sql.exec(`DELETE FROM pending_proof WHERE wid = ?`, id);
      this.sql.exec(`UPDATE withdrawal SET state = 'failed', reason = ? WHERE id = ?`, String(reason).slice(0, 200), id);
    });
  }

  // Look at a payout's payment and finish it: spent on success, freed on failure.
  async settle(id) {
    const rows = this.sql.exec(`SELECT id, state, pid, body, fee, tx, reason FROM withdrawal WHERE id = ?`, id).toArray();
    if (!rows.length) return { state: "unknown" };
    const w = rows[0];
    if (w.state === "done") return { state: "done", fee_paid: w.fee, tx: w.tx };
    if (w.state === "failed") return { state: "failed", reason: w.reason };
    if (!w.pid) return { state: "sending" };
    let p;
    try { p = (await ln(this.env, "/payment/" + w.pid)).payment; } catch { return { state: "sending" }; }
    const again = this.sql.exec(`SELECT state FROM withdrawal WHERE id = ?`, id).one().state;
    if (again !== "sending") return this.settle(id);
    if (p.status === "failed") { this.release(id, "failed"); return { state: "failed", reason: "no route was found within the fee reserve" }; }
    if (p.status !== "succeeded") return { state: "sending" };
    const rec = JSON.parse(w.body);
    const proofBytes = this.sql.exec(`SELECT data FROM pending_proof WHERE wid = ? ORDER BY i`, id).toArray().map((r) => new Uint8Array(r.data));
    const fee = Math.ceil((p.fee_paid_msat || 0) / 1000);
    const result = this.commit("withdraw", { spends: rec.spends, proofBytes, valueIn: 0, valueOut: 0 }, rec.outputs,
      rec.spends.reduce((n, sp) => n + sp.d, 0), { ln: { ...rec.ln, fee_msat: p.fee_paid_msat || 0 } }, () => {
        this.sql.exec(`DELETE FROM pending_nf WHERE wid = ?`, id);
        this.sql.exec(`DELETE FROM pending_proof WHERE wid = ?`, id);
      });
    this.sql.exec(`UPDATE withdrawal SET state = 'done', fee = ?, tx = ?, outputs = ? WHERE id = ?`, fee, result.tx, JSON.stringify(result.outputs), id);
    return { state: "done", fee_paid: fee, tx: result.tx, result };
  }

  async getWithdrawal(url) {
    const id = url.searchParams.get("id") || "";
    const st = await this.settle(id);
    if (st.state === "unknown") throw new Refused(404, "There is no payout with that id.");
    const row = this.sql.exec(`SELECT outputs FROM withdrawal WHERE id = ?`, id).one();
    return json({ ok: true, id, ...st, outputs: row.outputs ? JSON.parse(row.outputs) : null, state: st.state, mint: this.summary() });
  }

  // Payouts still in flight are settled even if nobody is waiting for them.
  async alarm() {
    const open = this.sql.exec(`SELECT id FROM withdrawal WHERE state = 'sending'`).toArray();
    for (const w of open) await this.settle(w.id);
    if (this.sql.exec(`SELECT COUNT(*) AS n FROM withdrawal WHERE state = 'sending'`).one().n) await this.ctx.storage.setAlarm(Date.now() + 30000);
  }
}
