// The purse: everything a wallet in this browser owns and can do, with no
// page code. The wallet page, the payment page, the tip page and the
// use-case demos all share it, so they share the same notes.
//
// Notes live in this browser's storage. Clearing it destroys them.
//
// Spending is private: for each note the wallet downloads the whole tree of
// its denomination, works out the note's path to the root, and proves in
// zero knowledge that it knows a note under that root with this nullifier.
// The mint learns the nullifier and the denomination, never which note.
import {
  commitment, nullifier, split, hex, DENOMINATIONS, canonical, conditionHash, lockHash, ownerAddress, ZERO32,
  merklePath, txDigest, toB64, sha256, utf8,
} from "./core.js";
import { fmt, short, postTx, postBoard, postQuote, getJSON, pushState, onState } from "./ui.js";

const KEY = "zapping.mutinynet-1.wallet";
const blank = () => ({ notes: [], journal: [], jars: [], codes: [], deposits: [], charity: [], lnIn: [], lnOut: [], lucky: [], riddles: [], pockets: [] });
function load() {
  try { return Object.assign(blank(), JSON.parse(localStorage.getItem(KEY)) || {}); } catch { return blank(); }
}
export const purse = load();
const listeners = new Set();
export function onChange(fn) { listeners.add(fn); }
function changed(fresh = []) { save(); listeners.forEach((fn) => fn({ fresh })); }
function save() { localStorage.setItem(KEY, JSON.stringify(purse)); }
window.addEventListener("storage", (e) => { if (e.key === KEY) { Object.assign(purse, blank(), JSON.parse(e.newValue || "{}")); changed(); } });

let rules = { stampBits: { faucet: 18, swap: 14, burn: 14, deposit: 12, withdraw: 12, quote: 14, request: 14, jar: 14 }, faucetMax: 64, maxProofs: 4 };
let clock = { mint: Math.floor(Date.now() / 1000), local: Date.now() };
onState((s) => { rules = s.rules; if (s.now) clock = { mint: s.now, local: Date.now() }; });
export const mintNow = () => clock.mint + Math.floor((Date.now() - clock.local) / 1000);

export const rand32 = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const newNote = (d, extra = {}) => { const s = rand32(), rho = rand32(); return { d, s, rho, cm: commitment(d, s, rho), state: "pending", at: Date.now(), ...extra }; };
export const live = () => purse.notes.filter((n) => n.state === "ok");
export const balance = () => live().reduce((n, x) => n + x.d, 0);
export const charityBalance = () => purse.charity.filter((n) => n.state === "ok").reduce((n, x) => n + x.d, 0);
const b64 = (obj) => btoa(JSON.stringify(obj)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = (str) => JSON.parse(atob(str.replace(/-/g, "+").replace(/_/g, "/")));
const openOf = (n) => ({ d: n.d, index: n.index, s: n.s, rho: n.rho });
const outOf = (n) => ({ d: n.d, cm: n.cm });
const maxIn = () => rules.maxProofs || 4;
const chunks = (list, n) => { const out = []; for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n)); return out; };
const plural = (n, w) => n + " " + w + (n === 1 ? "" : "s");

// ---------------------------------------------------------------- journal
export function say(title, detail, bad) {
  purse.journal.unshift({ at: Date.now(), title, detail: detail || "", bad: !!bad });
  purse.journal.length = Math.min(purse.journal.length, 80);
  changed();
}
const workLine = (w) => "Stamp: " + fmt(w.tries) + " hashes in " + (w.ms / 1000).toFixed(2) + " s.";
let onProgress = null;
export function setProgress(fn) { onProgress = fn; }
const progress = () => (tries) => onProgress && onProgress(tries);
const tell = (text) => onProgress && onProgress(text);

// ---------------------------------------------------------------- proving
let prover = null, proverSeq = 0;
const waiting = new Map();
function proveIn(statement) {
  if (!prover) {
    prover = new Worker("/js/prove-worker.js", { type: "module" });
    prover.onmessage = (e) => { const w = waiting.get(e.data.id); if (!w) return; waiting.delete(e.data.id); e.data.error ? w.reject(new Error("Could not make the proof: " + e.data.error)) : w.resolve(e.data.proof); };
    prover.onerror = (e) => { for (const w of waiting.values()) w.reject(new Error("The prover stopped: " + (e.message || "unknown error"))); waiting.clear(); prover = null; };
  }
  const id = ++proverSeq;
  return new Promise((resolve, reject) => { waiting.set(id, { resolve, reject }); prover.postMessage({ id, json: JSON.stringify(statement) }); });
}

// Every leaf of tree d. Downloading the whole tree tells the mint only the
// denomination, not which note is about to be spent.
async function leavesOf(d) {
  const all = [];
  for (;;) {
    const r = await getJSON("/api/leaves?d=" + d + "&from=" + all.length);
    all.push(...r.leaves);
    if (!r.leaves.length || all.length >= r.total) return all;
  }
}

// New notes are written down before the mint is asked for them, because its
// answer can get lost: a closed tab, a dropped connection. The answer makes
// them ours and a refusal removes them. With neither, watch() finds out what
// happened. `own` are our notes that the same transaction spends.
const inFlight = new Set();
async function askFor(fresh, send, own = [], where = "notes") {
  const cms = new Set(fresh.map((n) => n.cm)), from = own.map((n) => n.cm);
  // by commitment, because another tab may have replaced the list meanwhile
  const without = () => purse[where].filter((n) => !cms.has(n.cm));
  fresh.forEach((n) => { n.state = "asked"; n.from = from; inFlight.add(n.cm); });
  purse[where] = [...without(), ...fresh]; save();
  try {
    const res = await send();
    fresh.forEach((n, i) => { n.index = res.outputs[i].index; n.state = "ok"; delete n.from; });
    purse[where] = [...without(), ...fresh]; drop(from); save();
    return res;
  } catch (err) {
    if (err.status >= 400 && err.status < 500) { purse[where] = without(); save(); }
    throw err;
  } finally { cms.forEach((cm) => inFlight.delete(cm)); }
}
// These notes of ours are spent.
function drop(cms) { purse.notes.forEach((n) => { if (cms.includes(n.cm)) n.state = "gone"; }); tidy(); }

// Spend `ins` (our notes, or notes from a link: { d, s, rho, index, cond?, wit? })
// into `outs` ({ d, cm }), with one proof per input bound to the transaction.
// `opts.extra` binds more (a payout's invoice); `opts.body` adds fields.
// `opts.fresh` are the notes behind `outs` when they are ours to keep (see
// askFor), with `opts.own` and `opts.where`.
async function spend(kind, ins, outs, opts = {}) {
  if (ins.length > maxIn()) throw new Error("A transaction spends at most " + maxIn() + " notes.");
  tell("Downloading the trees…");
  const trees = {};
  for (const d of new Set(ins.map((n) => n.d))) trees[d] = await leavesOf(d);
  const pub = ins.map((n) => {
    if (!Number.isInteger(n.index) || trees[n.d][n.index] !== commitment(n.d, n.s, n.rho, n.cond ? conditionHash(n.cond) : ZERO32)) {
      throw new Error("A note is not on the mint's list. It may belong to an older version of the mint.");
    }
    const { root, siblings } = merklePath(trees[n.d], n.index);
    return { d: n.d, nf: nullifier(n.s), root, c: n.cond ? conditionHash(n.cond) : ZERO32, siblings };
  });
  const m = txDigest(kind, pub, outs, opts.extra || "");
  const proofs = [];
  const t0 = performance.now();
  for (let k = 0; k < ins.length; k++) {
    tell("Proving note " + (k + 1) + " of " + ins.length + " in zero knowledge…");
    const n = ins[k], p = pub[k];
    proofs.push(toB64(await proveIn({ s: n.s, rho: n.rho, c: p.c, d: n.d, siblings: p.siblings, index: n.index, root: p.root, m })));
  }
  const proving = performance.now() - t0;
  const inputs = pub.map((p, k) => {
    const x = { d: p.d, nf: p.nf, root: p.root };
    if (ins[k].cond) { x.cond = ins[k].cond; x.wit = ins[k].wit || {}; }
    return x;
  });
  const send = () => postTx({ kind, ...(opts.body || {}), inputs, outputs: outs }, rules.stampBits[kind], progress(), { proofs });
  if (opts.onSend) opts.onSend();
  const res = await (opts.fresh ? askFor(opts.fresh, send, opts.own, opts.where) : send());
  res.proving = { count: ins.length, ms: proving };
  return res;
}
const proofLine = (r) => r.proving && r.proving.count ? " Proved " + plural(r.proving.count, "note") + " in zero knowledge in " + (r.proving.ms / 1000).toFixed(1) + " s; the mint saw only the one-time codes." : "";

// Swap our notes `ins` for fresh notes of denominations `ds`.
async function swapNotes(ins, ds) {
  const outs = ds.map((d) => newNote(d));
  const res = await spend("swap", ins, outs.map(outOf), { fresh: outs, own: ins });
  pushState({ ...res.state, recent: [] });
  return { outs, res };
}

// Arrange our notes so that we hold notes of exactly the denominations in
// `want`, and return them. Each step is one swap of at most four notes:
// break a bigger note, or merge smaller ones.
async function holdExact(want) {
  for (let step = 0; step < 64; step++) {
    const pool = live();
    const used = new Set(), missing = [];
    for (const d of want) { const n = pool.find((x) => x.d === d && !used.has(x)); if (n) used.add(n); else missing.push(d); }
    if (!missing.length) return want.map((d) => { const n = [...used].find((x) => x.d === d); used.delete(n); return n; });
    const d = Math.max(...missing);
    const free = pool.filter((x) => !used.has(x));
    const bigger = free.filter((x) => x.d > d).sort((a, b) => a.d - b.d)[0];
    if (bigger) { await swapNotes([bigger], [d, ...split(bigger.d - d)]); say("Made change", "Broke a " + bigger.d + " into " + d + " and " + fmt(bigger.d - d) + "."); continue; }
    const smaller = free.filter((x) => x.d < d).sort((a, b) => b.d - a.d);
    if (smaller.reduce((n, x) => n + x.d, 0) < d) throw new Error("This needs more than you have. Pay in, or get a few free test sats, first.");
    const take = []; let sum = 0;
    for (const n of smaller) { if (take.length === maxIn() || sum >= d) break; take.push(n); sum += n.d; }
    if (sum >= d) { await swapNotes(take, [d, ...split(sum - d)]); say("Merged notes", "Merged " + plural(take.length, "note") + " into a " + d + "."); continue; }
    // no four notes reach d: merge equal pairs, which always shrinks the pile
    const pairs = [];
    const byD = {};
    for (const n of smaller) (byD[n.d] = byD[n.d] || []).push(n);
    for (const k of Object.keys(byD).map(Number).sort((a, b) => b - a)) while (byD[k].length >= 2 && pairs.length < maxIn() / 2) pairs.push(byD[k].splice(0, 2));
    if (!pairs.length) throw new Error("Could not arrange the notes.");
    await swapNotes(pairs.flat(), pairs.map((p) => p[0].d * 2));
    say("Merged notes", "Merged " + plural(pairs.length * 2, "small note") + " into larger ones.");
  }
  throw new Error("Could not arrange the notes.");
}

// ---------------------------------------------------------------- choosing notes
function need(amount) {
  if (!Number.isInteger(amount) || amount < 1) throw new Error("Choose a whole amount of at least 1.");
  if (amount > balance()) throw new Error("This needs " + fmt(amount) + " and you have " + fmt(balance()) + ". Pay in, or get a few free test sats, first.");
}
const spentCodes = (ns) => ns.map((n) => short(nullifier(n.s), 8, 4)).join(", ");

// Fill `theirs` (envelopes someone else sealed) with notes of exactly their
// sizes, four at a time. Returns the last answer from the mint, with the
// outputs of every batch.
async function payInto(theirs, why) {
  const amount = theirs.reduce((n, o) => n + o.d, 0);
  need(amount);
  const mine = await holdExact(theirs.map((o) => o.d));
  const outputs = [];
  let res = null, proved = 0, ms = 0;
  const batches = chunks(theirs.map((o, i) => [o, mine[i]]), maxIn());
  for (const batch of batches) {
    res = await spend("swap", batch.map((x) => x[1]), batch.map((x) => outOf(x[0])));
    batch.forEach((x) => { x[1].state = "gone"; });
    outputs.push(...res.outputs);
    proved += res.proving.count; ms += res.proving.ms;
    tidy(); pushState({ ...res.state, recent: [] });
  }
  res = { ...res, outputs, proving: { count: proved, ms } };
  say(why, "Filled " + plural(theirs.length, "envelope") + " sealed by the receiver, in " + plural(batches.length, "transaction") +
    ", with one-time codes " + spentCodes(mine) + ". You never saw the receiver's secrets, so you cannot take it back." + proofLine(res) + " " + workLine(res.work));
  changed();
  return res;
}
function tidy() { purse.notes = purse.notes.filter((n) => n.state !== "gone"); }

// ---------------------------------------------------------------- Lightning
// Pay in: the mint makes an invoice on its node. Once it is paid, this
// browser seals notes for the amount that arrived. The notes are saved before
// they are sent, so a closed tab loses nothing: they are found later.
export async function payIn(amount) {
  if (!Number.isInteger(amount) || amount < 1) throw new Error("Choose a whole number of sats.");
  const q = await postQuote({ kind: "quote", amount }, rules.stampBits.quote, progress());
  purse.lnIn.unshift({ id: q.id, amount, bolt11: q.bolt11, expires: q.expires_at, state: "open", at: Date.now() });
  purse.lnIn.length = Math.min(purse.lnIn.length, 20);
  changed();
  return q;
}
export async function checkPayIn(id) {
  const entry = purse.lnIn.find((e) => e.id === id);
  if (!entry || entry.state === "issued") return entry;
  const st = await getJSON("/api/quote?id=" + id);
  entry.state = st.state;
  if (st.state === "paid") {
    const notes = split(st.credited).map((d) => newNote(d, { via: "lightning", quote: id }));
    purse.notes.push(...notes); save();
    const res = await postTx({ kind: "deposit", quote: id, outputs: notes.map(outOf) }, rules.stampBits.deposit, progress());
    res.outputs.forEach((o, i) => { notes[i].index = o.index; notes[i].state = "ok"; });
    entry.state = "issued"; entry.credited = st.credited;
    pushState({ ...res.state, recent: [] });
    say("Paid in " + fmt(st.credited) + " sats over Lightning", "The mint's node received the payment. Your browser sealed " + plural(notes.length, "note") +
      " for it, and the mint added them to its trees. From here on, spending them is private." + (st.credited < entry.amount ? " The channel provider kept " + fmt(entry.amount - st.credited) + " sats for opening a channel." : ""));
    changed(notes.map((n) => n.cm));
  } else changed();
  return entry;
}

// Pay out: what an invoice costs, fee reserve included.
export const payoutQuote = (bolt11) => getJSON("/api/payout?bolt11=" + encodeURIComponent(bolt11.trim()));

// At most four of our notes that cover `total`, merging equal notes when
// four are not enough. Fewest sats of change.
async function holdCover(total) {
  for (let step = 0; step < 64; step++) {
    const pool = live().sort((a, b) => b.d - a.d);
    if (pool.reduce((n, x) => n + x.d, 0) < total) throw new Error("This needs " + fmt(total) + " sats and you have " + fmt(balance()) + ".");
    const single = [...pool].reverse().find((n) => n.d >= total);
    if (single) return [single];
    const take = []; let sum = 0;
    for (const n of pool) { if (take.length === maxIn() || sum >= total) break; take.push(n); sum += n.d; }
    if (sum >= total) return take;
    const byD = {}, pairs = [];
    for (const n of pool) (byD[n.d] = byD[n.d] || []).push(n);
    for (const k of Object.keys(byD).map(Number).sort((a, b) => b - a)) while (byD[k].length >= 2 && pairs.length < maxIn() / 2) pairs.push(byD[k].splice(0, 2));
    if (!pairs.length) throw new Error("Your notes can pay out at most " + fmt(take.reduce((n, x) => n + x.d, 0)) + " sats in one payment. Pay out less, then the rest.");
    await swapNotes(pairs.flat(), pairs.map((p) => p[0].d * 2));
    say("Merged notes", "Merged " + plural(pairs.length * 2, "note") + " so that four can cover the payout.");
  }
  throw new Error("Could not arrange the notes.");
}

export async function payOut(bolt11) {
  const q = await payoutQuote(bolt11);
  need(q.total);
  const ins = await holdCover(q.total);
  const sum = ins.reduce((n, x) => n + x.d, 0);
  const change = split(sum - q.total).map((d) => newNote(d, { via: "change" }));
  if (change.length > 16) throw new Error("Too much change for one payout. Pay out a larger amount.");
  purse.notes.push(...change);
  ins.forEach((n) => { n.state = "held"; });
  const entry = { id: q.payment_hash, amount: q.amount, fee_reserve: q.fee_reserve, state: "sending", at: Date.now(), ins: ins.map((n) => n.cm), change: change.map((n) => n.cm) };
  purse.lnOut.unshift(entry); purse.lnOut.length = Math.min(purse.lnOut.length, 20);
  save();
  let res;
  try {
    tell("Paying " + fmt(q.amount) + " sats over Lightning…");
    res = await spend("withdraw", ins, change.map(outOf), { extra: q.extra, body: { bolt11: bolt11.trim() }, onSend: () => { entry.sent = Date.now(); save(); } });
  } catch (err) {
    // No clear refusal: the mint may have paid although its answer got lost.
    // Keep the notes held and the change written down; checkPayouts asks.
    if (!(err.status >= 400 && err.status < 500) && entry.sent) {
      say("Payout not confirmed", "The connection was lost before the mint answered. Your notes are held until it says whether it paid; this page asks again.");
      changed();
      return { pending: true, id: entry.id };
    }
    freePayout(entry, err.message);
    say("Payout failed", err.message, true);
    throw err;
  }
  if (res.pending) { say("Payout on its way", "The node is still sending " + fmt(q.amount) + " sats. Your notes are held until it succeeds or fails; this page checks again."); changed(); return { pending: true, id: entry.id }; }
  finishPayout(entry, res.outputs, res.payout.fee_paid);
  pushState({ ...res.state, recent: [] });
  say("Paid out " + fmt(q.amount) + " sats over Lightning", "The mint checked " + plural(ins.length, "proof") + ", held the notes while its node paid the invoice, and spent them only when the payment succeeded. Routing cost " +
    fmt(res.payout.fee_paid) + " sats of the " + fmt(q.fee_reserve) + " reserved." + (change.length ? " " + fmt(sum - q.total) + " came back as change." : "") + proofLine(res));
  changed(change.map((n) => n.cm));
  return { ok: true, fee: res.payout.fee_paid };
}
function finishPayout(entry, outputs, fee) {
  entry.state = "done"; entry.fee = fee;
  purse.notes.forEach((n) => { if (entry.ins.includes(n.cm)) n.state = "gone"; });
  (outputs || []).forEach((o) => { const n = purse.notes.find((x) => x.cm === o.cm); if (n) { n.index = o.index; n.state = "ok"; } });
  tidy();
}
// The mint did not pay: the notes are ours to spend again.
function freePayout(entry, reason) {
  entry.state = "failed"; entry.reason = reason;
  purse.notes.forEach((n) => { if (entry.ins.includes(n.cm) && n.state === "held") n.state = "ok"; });
  purse.notes = purse.notes.filter((n) => !entry.change.includes(n.cm));
}
// Payouts left in flight (a closed tab, a slow route) are settled here.
export async function checkPayouts() {
  for (const e of purse.lnOut.filter((x) => x.state === "sending")) {
    try {
      const st = await getJSON("/api/withdrawal?id=" + e.id);
      if (st.state === "done") { finishPayout(e, st.outputs, st.fee_paid); say("Paid out " + fmt(e.amount) + " sats over Lightning", "The payment went through; the held notes are now spent."); changed(); }
      else if (st.state === "failed") {
        freePayout(e, st.reason);
        say("Payout failed", "The node could not pay the invoice. Your notes were not spent.", true); changed();
      }
    } catch (err) {
      // The mint has never heard of it, and a request still on its way would
      // have arrived by now: it was not paid.
      if (err.status === 404 && Date.now() - (e.sent || e.at) > 300000) {
        freePayout(e, "the request never reached the mint");
        say("Payout failed", "The request never reached the mint. Your notes were not spent.", true); changed();
      } // otherwise try again later
    }
  }
}

// ---------------------------------------------------------------- basic operations
export async function faucet(amount = 21) {
  const notes = split(amount).map((d) => newNote(d));
  const res = await askFor(notes, () => postTx({ kind: "faucet", outputs: notes.map(outOf) }, rules.stampBits.faucet, progress()));
  pushState({ ...res.state, recent: [] });
  say("Got " + fmt(amount) + " free test sats",
    "A gift from the sats the mint's node holds beyond what notes already claim. Your browser made " + plural(notes.length, "secret") + ", hashed each into a commitment, and the mint added them to its trees at " +
    notes.map((n) => "tree " + n.d + " leaf #" + n.index).join(", ") + ". " + workLine(res.work));
  changed(notes.map((n) => n.cm));
}

export async function handOver(amount) {
  need(amount);
  const give = await holdExact(split(amount));
  give.forEach((n) => { n.state = "gone"; }); tidy();
  say("Handed over " + fmt(amount), "The link carries the notes' secrets, like cash in an envelope. The receiver claims them by swapping, which cancels your copy. Until then you could still spend them too, so a handed-over note is final only once claimed.");
  changed();
  return location.origin + "/play/#take=" + b64(give.map(openOf));
}

export async function claim(token) {
  let notes;
  try { notes = unb64(token); } catch { throw new Error("That link is damaged."); }
  if (!Array.isArray(notes) || !notes.length || notes.some((n) => !DENOMINATIONS.includes(n.d))) throw new Error("That link does not contain notes.");
  const total = notes.reduce((n, x) => n + x.d, 0);
  const mine = [];
  let res = null;
  for (const batch of chunks(notes, maxIn())) {
    const fresh = split(batch.reduce((n, x) => n + x.d, 0)).map((d) => newNote(d));
    res = await spend("swap", batch, fresh.map(outOf), { fresh });
    mine.push(...fresh); pushState({ ...res.state, recent: [] });
  }
  say("Claimed " + fmt(total), "Swapped the received notes for fresh ones only this browser can open. The sender's copies are now worthless: their one-time codes are on the mint's list." + proofLine(res) + " " + workLine(res.work));
  changed(mine.map((n) => n.cm));
}

export async function burn(amount) {
  need(amount);
  const gone = await holdExact(split(amount));
  let res = null;
  for (const batch of chunks(gone, maxIn())) {
    res = await spend("burn", batch, []);
    batch.forEach((n) => { n.state = "gone"; }); tidy(); pushState({ ...res.state, recent: [] });
  }
  say("Burned " + fmt(amount), "The notes' one-time codes are recorded and nothing new was sealed, so the outstanding supply fell by " + fmt(amount) + "." + proofLine(res) + " " + workLine(res.work));
}

// ---------------------------------------------------------------- payment codes
// A payment code is a stored set of envelopes only this browser can open.
// Anyone who pays it fills them; the payment is final when the mint records it.
export async function makeCode(amount, memo = "") {
  if (!Number.isInteger(amount) || amount < 1 || amount > 4096) throw new Error("Ask for between 1 and 4,096.");
  const notes = split(amount).map((d) => newNote(d, { via: "code" }));
  const res = await postBoard({ kind: "request", outs: notes.map(outOf), memo: String(memo).slice(0, 80) }, rules.stampBits.request, progress());
  notes.forEach((n) => { n.code = res.id; });
  purse.notes.push(...notes);
  purse.codes.unshift({ id: res.id, amount, memo, at: Date.now() });
  purse.codes.length = Math.min(purse.codes.length, 30);
  say("Made a payment code for " + fmt(amount), "Your browser sealed " + plural(notes.length, "empty envelope") + " and stored them on the mint under the code " + res.id + ". Whoever pays fills them; only you can open them.");
  return { id: res.id, amount, link: location.origin + "/pay/#" + res.id };
}
export const getCode = (id) => getJSON("/api/request?id=" + encodeURIComponent(id));
export const isMine = (outs) => purse.notes.some((n) => outs.some((o) => o.cm === n.cm)) || purse.charity.some((n) => outs.some((o) => o.cm === n.cm));
export async function payCode(id) {
  const q = await getCode(id);
  if (q.complete) throw new Error("This code has already been paid.");
  if (isMine(q.outs)) throw new Error("This is your own payment code. Open it in another browser, a private window or on your phone to pay it.");
  await payInto(q.outs, "Paid " + fmt(q.amount) + (q.memo ? " for " + q.memo : ""));
  return q;
}

// ---------------------------------------------------------------- tip jars
// A tip jar is a stack of envelopes on the mint. Tippers fill some; this
// browser sees them filled and tops the stack up.
// Envelope sizes a jar keeps ready: enough for tips from 1 to a few thousand sats.
const JAR_STOCK = { 1: 4, 2: 4, 4: 4, 8: 4, 16: 4, 32: 3, 64: 3, 128: 3, 256: 2, 512: 2, 1024: 2, 2048: 1 };
async function stockJar(jar, have = {}) {
  const add = [];
  for (const [d, want] of Object.entries(JAR_STOCK)) for (let k = have[d] || 0; k < want; k++) add.push(newNote(Number(d), { via: "jar", jar: jar.id || null }));
  if (!add.length) return 0;
  // the mint takes at most 32 envelopes per request
  for (let i = 0; i < add.length; i += 32) {
    const part = add.slice(i, i + 32);
    const res = await postBoard({ kind: "jar", key: jar.key, title: jar.title, outs: part.map(outOf) }, rules.stampBits.jar, progress());
    jar.id = res.id;
    part.forEach((n) => { n.jar = res.id; n.state = "jar"; });
    purse.notes.push(...part); save();
  }
  return add.length;
}
export async function createJar(title) {
  const jar = { key: rand32(), title: (title || "Tip jar").slice(0, 60), at: Date.now() };
  const added = await stockJar(jar);
  purse.jars.unshift(jar);
  say("Opened a tip jar", "Your browser sealed " + plural(added, "empty envelope") + " of different sizes and placed them on the mint as \"" + jar.title + "\". Tippers fill them; nobody but you can open them.");
  return { ...jar, link: location.origin + "/tip/#" + jar.id };
}
export const getJar = (id) => getJSON("/api/jar?id=" + encodeURIComponent(id));
export async function topUpJar(jar) {
  const j = await getJar(jar.id);
  const have = {};
  for (const e of j.free) have[e.d] = (have[e.d] || 0) + 1;
  const added = await stockJar(jar, have);
  if (added) changed();
  return added;
}
// Choose envelopes from a jar that add up to the tip exactly.
function chooseEnvelopes(free, amount) {
  const pool = {};
  for (const e of free) (pool[e.d] = pool[e.d] || []).push(e);
  const out = [];
  const take = (d) => {
    if (pool[d] && pool[d].length) { out.push(pool[d].shift()); return true; }
    if (d === 1) return false;
    return take(d / 2) && take(d / 2);
  };
  for (const d of split(amount)) if (!take(d)) return null;
  return out;
}
export async function tipJar(id, amount) {
  need(amount);
  for (let attempt = 0; attempt < 3; attempt++) {
    const j = await getJar(id);
    const envs = chooseEnvelopes(j.free, amount);
    if (!envs) throw new Error("This jar is out of envelopes for that amount. The owner's browser refills it when it is open.");
    if (isMine(envs)) throw new Error("This is your own tip jar. Tip it from another browser, a private window or your phone.");
    try { return await payInto(envs, "Tipped " + fmt(amount) + " into \"" + j.title + "\""); }
    catch (err) { if (err.status !== 409) throw err; }
  }
  throw new Error("Other tippers took those envelopes first. Try again.");
}

// ---------------------------------------------------------------- watching
// Envelopes we sealed (payment codes, tip jars) become ours when someone fills
// them. So do notes we asked for whose answer got lost, if the mint made them;
// if it still has not after a day, it never will. Ask the mint in batches.
export async function watch() {
  const waiting = [...purse.notes, ...purse.charity].filter((n) => n.state === "pending" || n.state === "jar" || (n.state === "asked" && !inFlight.has(n.cm)));
  const got = [], late = [];
  let never = false;
  for (let i = 0; i < waiting.length; i += 64) {
    const batch = waiting.slice(i, i + 64);
    try {
      const r = await getJSON("/api/found?cm=" + batch.map((n) => n.cm).join(","));
      for (const n of batch) {
        if (r.found[n.cm]) { if (n.state === "asked") { late.push(n); drop(n.from || []); delete n.from; } else got.push(n); n.index = r.found[n.cm].index; n.state = "ok"; }
        else if (n.state === "asked" && Date.now() - n.at > 86400000) { n.state = "gone"; never = true; }
      }
    } catch { /* try again next time */ }
  }
  if (never) { tidy(); purse.charity = purse.charity.filter((n) => n.state !== "gone"); save(); }
  if (late.length) {
    say("Found " + fmt(late.reduce((n, x) => n + x.d, 0)) + " sats", "The mint had made " + plural(late.length, "note") + " for you, but its answer never arrived here. Nothing was lost.");
    changed(late.map((n) => n.cm));
  }
  if (got.length) {
    const tips = got.filter((n) => n.via === "jar"), paid = got.filter((n) => n.via !== "jar");
    if (tips.length) say("Tips arrived: " + fmt(tips.reduce((n, x) => n + x.d, 0)), "Tippers filled " + plural(tips.length, "envelope") + " in your jar. They are now ordinary notes that only you can open.");
    if (paid.length) say("Received " + fmt(paid.reduce((n, x) => n + x.d, 0)), "A payer filled your envelopes. The mint has them at " + paid.map((n) => "tree " + n.d + " leaf #" + n.index).join(", ") + ". Nothing more to do.");
    changed(got.map((n) => n.cm));
    for (const jar of purse.jars) if (tips.some((n) => n.jar === jar.id)) topUpJar(jar).catch(() => {});
  }
  return [...got, ...late];
}

// ---------------------------------------------------------------- refundable deposits
// A deposit note is locked two ways:
//   slash:  the host's preimage AND the beneficiary's key
//   refund: the sender's key, after a time
// The host can slash but not collect, the beneficiary can collect but not
// slash, and the sender gets it back by default.
export async function lockDeposit(amount, seconds) {
  if (!DENOMINATIONS.includes(amount)) throw new Error("A deposit is one note: choose " + DENOMINATIONS.join(", ") + ".");
  need(amount);
  const p = rand32(), wb = rand32(), ws = rand32();
  const after = mintNow() + seconds;
  const cond = canonical({ any: [{ all: [{ hash: lockHash(p) }, { owner: ownerAddress(wb) }] }, { all: [{ owner: ownerAddress(ws) }, { after }] }] });
  const s = rand32(), rho = rand32();
  const dep = { id: rand32().slice(0, 12), amount, s, rho, cond, c: conditionHash(cond), p, wb, ws, after, released: false, state: "locking", at: Date.now() };
  dep.cm = commitment(amount, s, rho, dep.c);
  const res = await payInto([{ d: amount, cm: dep.cm }], "Locked a deposit of " + fmt(amount));
  dep.index = res.outputs[0].index;
  dep.state = "locked";
  purse.deposits.unshift(dep);
  purse.deposits.length = Math.min(purse.deposits.length, 10);
  changed();
  return dep;
}
export function release(dep) {
  dep.released = true;
  say("The host released the deposit to the charity", "The host revealed its secret to the beneficiary. The host still cannot collect: the mint also needs the beneficiary's key.");
  changed();
}
// Try to spend the deposit as `role`. The mint decides; a refusal is reported.
export async function spendDeposit(dep, role) {
  const wit = role === "host" ? { pre: [dep.p] } : role === "charity" ? { pre: dep.released ? [dep.p] : [], own: [dep.wb] } : { own: [dep.ws] };
  const out = newNote(dep.amount);
  try {
    const res = await spend("swap", [{ d: dep.amount, index: dep.index, s: dep.s, rho: dep.rho, cond: dep.cond, wit }], [outOf(out)], { fresh: [out], where: role === "charity" ? "charity" : "notes" });
    if (role === "charity") { dep.state = "slashed"; say("The charity collected " + fmt(dep.amount), "The mint checked the host's secret and the charity's key against the note's condition and let it through. " + workLine(res.work)); }
    else if (role === "sender") { dep.state = "refunded"; say("Deposit refunded: " + fmt(dep.amount), "The refund time has passed, so the sender's key alone was enough. " + workLine(res.work)); }
    else { dep.state = "taken"; say("The host collected " + fmt(dep.amount), "This should not happen."); }
    pushState({ ...res.state, recent: [] });
    changed([out.cm]);
    return { ok: true };
  } catch (err) {
    const who = { host: "The host", charity: "The charity", sender: "The sender" }[role];
    say(who + " was refused", "The mint said: " + err.message, true);
    return { ok: false, error: err.message };
  }
}

// ---------------------------------------------------------------- lucky envelopes
// A red envelope for a group chat: the total is cut into notes of uneven
// sizes, and whoever opens the link first takes one of the ones left.
function luckySizes(total, shares) {
  const sizes = split(total);
  while (sizes.length < shares) {
    const breakable = sizes.map((d, i) => [d, i]).filter(([d]) => d > 1);
    if (!breakable.length) break;
    const [d, i] = breakable[Math.floor(Math.random() * breakable.length)];
    sizes.splice(i, 1, d / 2, d / 2);
  }
  for (let i = sizes.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [sizes[i], sizes[j]] = [sizes[j], sizes[i]]; }
  return sizes;
}
export async function makeLucky(total, shares, memo = "") {
  if (!Number.isInteger(shares) || shares < 2 || shares > 16) throw new Error("Choose 2 to 16 envelopes.");
  if (total < shares) throw new Error("Put in at least one sat per envelope.");
  need(total);
  const sizes = luckySizes(total, shares);
  const notes = await holdExact(sizes);
  notes.forEach((n) => { n.state = "gone"; }); tidy();
  const env = { id: rand32().slice(0, 12), total, memo: String(memo).slice(0, 60), notes: notes.map(openOf), at: Date.now() };
  purse.lucky.unshift(env); purse.lucky.length = Math.min(purse.lucky.length, 20);
  say("Made a lucky envelope of " + fmt(total) + " sats", "Cut into " + plural(notes.length, "share") + " of " + sizes.join(", ") + " sats. The first " + notes.length + " people to open the link each take one.");
  changed();
  return { ...env, link: location.origin + "/gift/#lucky=" + b64({ m: env.memo, t: total, n: env.notes }) };
}
// Which shares of an envelope are still there?
export async function luckyLeft(notes) {
  const r = await getJSON("/api/spent?nf=" + notes.map((n) => nullifier(n.s)).join(","));
  const gone = new Set(r.spent);
  return notes.filter((n) => !gone.has(nullifier(n.s)));
}
export async function openLucky(notes) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const left = await luckyLeft(notes);
    if (!left.length) throw new Error("Every share has been taken. You were too late this time.");
    const pickOne = left[Math.floor(Math.random() * left.length)];
    const mine = split(pickOne.d).map((d) => newNote(d));
    try {
      const res = await spend("swap", [pickOne], mine.map(outOf), { fresh: mine });
      pushState({ ...res.state, recent: [] });
      say("Caught " + fmt(pickOne.d) + " sats from a lucky envelope", "Swapped the share for a fresh note only this browser can open." + proofLine(res));
      changed(mine.map((n) => n.cm));
      return { got: pickOne.d, left: left.length - 1, of: notes.length };
    } catch (err) { if (err.status !== 409) throw err; }
  }
  throw new Error("Others were faster. Try again.");
}

// ---------------------------------------------------------------- riddle locks
// Sats locked behind a riddle: the note opens with the hash of the answer.
// Whoever knows the answer can take them; after `days` the maker can take
// them back. Short answers can be guessed by trying many: it is a game.
export const answerKey = (answer) => hex(sha256(utf8("zap/answer|" + String(answer).trim().toLowerCase().replace(/\s+/g, " "))));
export async function lockRiddle(amount, question, answer, days = 7) {
  if (!String(question).trim() || !String(answer).trim()) throw new Error("Write a riddle and its answer.");
  need(amount);
  const w = rand32(), after = mintNow() + days * 86400;
  const cond = canonical({ any: [{ hash: lockHash(answerKey(answer)) }, { all: [{ owner: ownerAddress(w) }, { after }] }] });
  const c = conditionHash(cond);
  const env = split(amount).map((d) => { const s = rand32(), rho = rand32(); return { d, s, rho, cm: commitment(d, s, rho, c) }; });
  const res = await payInto(env.map(outOf), "Locked " + fmt(amount) + " sats behind a riddle");
  env.forEach((n, i) => { n.index = res.outputs[i].index; });
  const r = { id: rand32().slice(0, 12), question: String(question).slice(0, 200), amount, cond, w, after, notes: env.map((n) => ({ d: n.d, s: n.s, rho: n.rho, index: n.index })), at: Date.now() };
  purse.riddles.unshift(r); purse.riddles.length = Math.min(purse.riddles.length, 20);
  changed();
  return { ...r, link: location.origin + "/gift/#riddle=" + b64({ q: r.question, c: cond, n: r.notes }) };
}
export async function solveRiddle(token, answer) {
  const p = answerKey(answer);
  const mine = [];
  let res = null;
  for (const batch of chunks(token.n, maxIn())) {
    const fresh = split(batch.reduce((n, x) => n + x.d, 0)).map((d) => newNote(d));
    try { res = await spend("swap", batch.map((n) => ({ ...n, cond: token.c, wit: { pre: [p] } })), fresh.map(outOf), { fresh }); }
    catch (err) {
      if (err.status === 403) throw Object.assign(new Error("Not the answer. The mint checked it and kept the sats locked."), { wrong: true });
      if (err.status === 409) throw new Error("Someone solved it first.");
      throw err;
    }
    mine.push(...fresh); pushState({ ...res.state, recent: [] });
  }
  const got = mine.reduce((n, x) => n + x.d, 0);
  say("Solved a riddle: " + fmt(got) + " sats", "The answer's hash opened the lock; the mint never saw the answer itself, only a hash of it." + proofLine(res));
  changed(mine.map((n) => n.cm));
  return got;
}

// ---------------------------------------------------------------- pocket money
// Weekly pocket money, sealed in advance: note k opens for the child's key
// from week k on. The parent can take back what is left after 30 days.
export async function makeAllowance(each, weeks, every) {
  if (!DENOMINATIONS.includes(each)) throw new Error("Choose one note size per week.");
  if (!Number.isInteger(weeks) || weeks < 2 || weeks > 12) throw new Error("Choose 2 to 12 weeks.");
  need(each * weeks);
  const wc = rand32(), wp = rand32(), start = mintNow();
  const env = [];
  for (let k = 1; k <= weeks; k++) {
    const after = start + k * every;
    const cond = canonical({ any: [{ all: [{ owner: ownerAddress(wc) }, { after }] }, { all: [{ owner: ownerAddress(wp) }, { after: start + 30 * 86400 }] }] });
    const s = rand32(), rho = rand32();
    env.push({ d: each, s, rho, cond, after, cm: commitment(each, s, rho, conditionHash(cond)) });
  }
  const res = await payInto(env.map(outOf), "Sealed " + weeks + " weeks of pocket money");
  env.forEach((n, i) => { n.index = res.outputs[i].index; });
  const a = { id: rand32().slice(0, 12), each, weeks, every, wc, wp, start, notes: env.map(({ d, s, rho, index, cond, after }) => ({ d, s, rho, index, cond, after })), at: Date.now() };
  purse.pockets.unshift(a); purse.pockets.length = Math.min(purse.pockets.length, 10);
  changed();
  return { ...a, link: location.origin + "/gift/#pocket=" + b64({ k: wc, n: a.notes }) };
}
export async function openPocket(token, k) {
  const n = token.n[k];
  const fresh = newNote(n.d);
  let res;
  try { res = await spend("swap", [{ d: n.d, s: n.s, rho: n.rho, index: n.index, cond: n.cond, wit: { own: [token.k] } }], [outOf(fresh)], { fresh: [fresh] }); }
  catch (err) {
    if (err.status === 403) throw new Error("Not yet. This one opens " + new Date(n.after * 1000).toLocaleString() + ".");
    if (err.status === 409) throw new Error("Already opened.");
    throw err;
  }
  pushState({ ...res.state, recent: [] });
  say("Opened pocket money: " + fmt(n.d) + " sats", "The mint checked the child's key and the date, both sealed into the note." + proofLine(res));
  changed([fresh.cm]);
  return n.d;
}
export const readGift = (token) => unb64(token);

export function forget() {
  localStorage.removeItem(KEY);
  Object.assign(purse, blank());
  changed();
}
