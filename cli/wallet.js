// The wallet commands. All the spending is done by site/js/purse.js, the
// browser wallet's own code, on the browser shim in shim.js.
import { FileStorage, installBrowser } from "./shim.js";
import { out, err, self, fmt, plural, pad, padLeft } from "./term.js";

const LINKS = "zapping.cli.links"; // links made here, kept until they are claimed
const sats = (n) => fmt(n) + " test sat" + (n === 1 ? "" : "s");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Open the wallet for one mint. With `read`, a wallet that another command is
// using is only looked at.
async function open(origin, { read = false } = {}) {
  const storage = new FileStorage(origin), lock = storage.lock;
  process.on("exit", () => lock.release());
  if (read) lock.tryTake();
  else await lock.take({ onWait: () => err.progress("  Waiting for another zapping command to finish…") });
  err.settle();
  storage.reload(); // another command may have written while we waited
  const page = installBrowser(origin, storage);
  const purse = await import("../site/js/purse.js"), ui = await import("../site/js/ui.js");
  purse.setProgress((p) => err.progress("  " + ui.progressText(p)));

  // Ctrl-C while the mint is being asked to move notes: stop only once the
  // answer is written down, or the notes in it would be lost.
  const interrupted = process.listeners("SIGINT").pop();
  let stopping = false;
  process.removeAllListeners("SIGINT");
  process.on("SIGINT", () => {
    if (!page.unsaved || stopping) return interrupted();
    stopping = true;
    err.line("  Finishing the transaction first, so that no note is lost. Press Ctrl-C again to quit anyway.");
  });
  const written = storage.onWrite;
  storage.onWrite = () => { written(); if (stopping) interrupted(); };

  const w = { origin, storage, lock, page, purse, ui, writable: !!lock.token };
  w.connect = async () => ui.pushState(await ui.getJSON("/api/state"));
  return w;
}

// Finish what an earlier command left open: a deposit paid since, a payout
// still on its way, notes the mint made although its answer got lost.
async function settle({ purse, connect }) {
  const now = Date.now() / 1000;
  const deposits = purse.purse.lnIn.filter((e) => e.state === "paid" || (e.state === "open" && now < e.expires + 600));
  const waiting = purse.purse.notes.some((n) => ["pending", "jar", "asked"].includes(n.state));
  if (!deposits.length && !waiting && !purse.purse.lnOut.some((e) => e.state === "sending")) return;
  const before = purse.balance();
  err.progress("  Looking for payments that have arrived…");
  await connect();
  await purse.watch();
  for (const e of deposits) await purse.checkPayIn(e.id).catch(() => {});
  await purse.checkPayouts();
  err.settle();
  if (purse.balance() > before) err.line("  " + err.teal(sats(purse.balance() - before)) + " arrived since you last looked.");
}

const holding = (s, purse) => {
  const n = purse.live().length;
  return "You hold " + s.bold(sats(purse.balance())) + (n ? " in " + plural(n, "note") : "") + ".";
};

async function gift(w, { amount }) {
  await w.connect(); await settle(w);
  const had = new Set(w.purse.live().map((n) => n.cm));
  await w.purse.faucet(amount);
  const sizes = w.purse.live().filter((n) => !had.has(n.cm)).map((n) => n.d);
  out.line();
  out.line("  " + out.teal("+" + sats(amount)) + ", a gift from the mint, in notes of " + sizes.join(", ") + ".");
  out.line("  " + holding(out, w.purse));
  out.para("Test sats have no value. The notes are secrets kept in " + w.storage.path + ": whoever has that file has the notes.", { ink: (t) => out.dim(t) });
  out.line();
}

async function balance(w) {
  let offline = false;
  if (w.writable) await settle(w).catch(() => { err.settle(); offline = true; });
  out.line("  " + holding(out, w.purse));
  const held = w.purse.purse.notes.filter((n) => n.state === "held").reduce((n, x) => n + x.d, 0);
  if (held) out.line("  " + sats(held) + " more are held for a payout that is still on its way.");
  if (offline) err.line("  " + err.dim("The mint did not answer, so a payment that has just arrived may be missing."));
  if (!w.purse.live().length) out.line("  " + out.dim("Get some, free: " + self + " gift"));
}

async function notes(w) {
  if (w.writable) await settle(w).catch(() => err.settle());
  const list = w.purse.live().sort((a, b) => b.d - a.d || a.at - b.at);
  out.line();
  if (list.length) {
    out.line(out.dim("  " + padLeft("sats", 7) + "   " + pad("serial", 12) + pad("place on the public list", 28) + "sealed"));
    for (const n of list) {
      out.line("  " + out.bold(padLeft(fmt(n.d), 7)) + "   " + pad(n.cm.slice(0, 10).toUpperCase(), 12) +
        pad("tree " + n.d + ", leaf " + fmt(n.index), 28) + out.dim(new Date(n.at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })));
    }
    out.line();
  }
  out.line("  " + holding(out, w.purse));
  if (!list.length) out.line("  " + out.dim("Get some, free: " + self + " gift"));
  out.line();
}

// ---------------------------------------------------------------- links
const readLinks = (w) => { try { return JSON.parse(w.storage.getItem(LINKS)) || []; } catch { return []; } };
const notesIn = (token) => JSON.parse(Buffer.from(token, "base64url").toString());
const tokenOf = (list) => Buffer.from(JSON.stringify(list)).toString("base64url");

// Only the link goes to stdout, so that `send` can be piped into `claim`.
// Everything for people goes to stderr.
async function send(w, { amount }) {
  await w.connect(); await settle(w);
  const link = await w.purse.handOver(amount);
  // The notes have left the wallet and are now only in the link. Keep a copy
  // until it is claimed: a broken pipe must not burn them.
  w.storage.setItem(LINKS, JSON.stringify([{ at: Date.now(), amount, token: link.split("#take=")[1] }, ...readLinks(w)].slice(0, 50)));
  w.lock.release();
  err.settle();
  try { await new Promise((done, failed) => process.stdout.write(link + "\n", (e) => (e ? failed(e) : done()))); }
  catch { throw new Error("The link could not be delivered: nothing was reading it. The notes are safe. Take them back with: " + self + " send --back"); }
  err.line();
  err.line("  " + err.bold(sats(amount)) + (process.stdout.isTTY ? " are in that link." : " sent, as a link.") + " Whoever claims it first has them.");
  err.line("  " + err.dim("Claim it:      " + self + " claim <link>"));
  err.line("  " + err.dim("Take it back:  " + self + " send --back   (while nobody has claimed it)"));
  err.line();
}

async function takeBack(w) {
  await w.connect(); await settle(w);
  const links = readLinks(w);
  let got = 0, gone = 0;
  for (const link of links) {
    // what is left of it: all of it, nothing, or some if a claim broke off
    const left = await w.purse.luckyLeft(notesIn(link.token));
    if (left.length) { await w.purse.claim(tokenOf(left)); got += left.reduce((n, x) => n + x.d, 0); } else gone++;
    w.storage.setItem(LINKS, JSON.stringify(readLinks(w).filter((l) => l.token !== link.token)));
  }
  err.settle();
  err.line();
  if (!links.length) err.line("  There is no unclaimed link from this wallet.");
  if (gone) err.line("  " + plural(gone, "link") + " had already been claimed.");
  if (got) err.line("  " + err.teal("+" + sats(got)) + " taken back. Those links are now worthless.");
  err.line("  " + holding(err, w.purse));
  err.line();
}

async function readLink() {
  if (process.stdin.isTTY) {
    const { createInterface } = await import("node:readline/promises");
    const ask = createInterface({ input: process.stdin, output: process.stderr });
    try { return await ask.question("  Paste the link: "); } finally { ask.close(); }
  }
  let text = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) text += chunk;
  if (!text.trim()) throw new Error("No link arrived. If it was piped from send, look at what send said.");
  return text;
}
// The mint and the notes a link names.
export function parseLink(text) {
  const m = text.match(/(https?:\/\/[^/\s]+)?(?:\/play\/?)?#take=([A-Za-z0-9_-]+)/);
  if (!m) throw new Error("That is not a Zapping link. One looks like https://zapp.ing/play/#take=…");
  return { origin: m[1] ? new URL(m[1]).origin : null, token: m[2] };
}
// If the mint's answer got lost, say that the notes are not.
async function keeping(w, work) {
  try { return await work(); }
  catch (e) {
    if (w.purse.purse.notes.some((n) => n.state === "asked")) e.message += " If it had already done its part, your next command finds the notes: nothing is lost.";
    throw e;
  }
}
async function claim({ origin, link }) {
  const { origin: from, token } = parseLink(link || (await readLink()));
  if (from && from !== origin) throw new Error("That link is for the mint at " + from + ". To claim it there, add: --mint " + from);
  const w = await open(origin);
  await w.connect(); await settle(w);
  const before = w.purse.balance();
  try { await keeping(w, () => w.purse.claim(token)); }
  catch (e) { throw e.status === 409 ? new Error("That link has already been claimed.") : e; }
  err.settle();
  out.line();
  out.line("  " + out.teal("+" + sats(w.purse.balance() - before)) + ", swapped for fresh notes that only this wallet can open.");
  out.para("The copy in the link is now worthless, and the mint cannot tell which notes these were.", { ink: (t) => out.dim(t) });
  out.line("  " + holding(out, w.purse));
  out.line();
}

// ---------------------------------------------------------------- Lightning
// A QR code in half blocks: two modules to a character, dark on light with
// its quiet zone, whatever the terminal's own colours are.
export async function qrLines(screen, text, room) {
  const qrcode = (await import("../site/vendor/qrcode.js")).default;
  const q = qrcode(0, "L");
  q.addData(text.toUpperCase(), "Alphanumeric");
  q.make();
  const n = q.getModuleCount(), quiet = 2, size = n + quiet * 2;
  if (size > room) return null;
  const dark = (r, c) => r >= quiet && c >= quiet && r < n + quiet && c < n + quiet && q.isDark(r - quiet, c - quiet);
  const lines = [];
  for (let r = 0; r < size; r += 2) {
    let line = "";
    for (let c = 0; c < size; c++) {
      const a = dark(r, c), b = r + 1 < size && dark(r + 1, c);
      // without colour the light modules are drawn, for a dark terminal
      line += screen.depth > 1 ? (a ? (b ? "█" : "▀") : b ? "▄" : " ") : a ? (b ? " " : "▄") : b ? "▀" : "█";
    }
    lines.push(screen.on([255, 255, 255], [27, 19, 64], line));
  }
  return lines;
}

async function deposit(w, { amount }) {
  await w.connect(); await settle(w);
  const q = await w.purse.payIn(amount);
  w.lock.release(); // others may use the wallet while this one waits
  err.settle();
  out.line();
  const code = out.tty ? await qrLines(out, "lightning:" + q.bolt11, out.width - 3) : null;
  if (code) { for (const l of code) out.line("  " + l); out.line(); }
  out.line("  Pay " + out.bold(sats(amount)) + " from a Lightning wallet on Mutinynet, Bitcoin's test network:");
  out.line();
  out.line(q.bolt11);
  out.line();
  const until = new Date(q.expires_at * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  out.line("  " + out.dim("Good until " + until + ". You may stop waiting: if it is paid, your next command adds the notes."));
  for (;;) {
    const left = Math.max(0, Math.round(q.expires_at - Date.now() / 1000));
    err.progress("  Waiting for the payment, " + Math.floor(left / 60) + ":" + String(left % 60).padStart(2, "0") + " left");
    const st = await w.ui.getJSON("/api/quote?id=" + q.id).catch(() => null);
    if (st && st.state === "expired") { err.settle(); throw new Error("The invoice expired before it was paid. Make a new one."); }
    if (st && st.state !== "open") break;
    await sleep(2000);
  }
  await w.lock.take();
  w.page.refresh(); // pick up what other commands did meanwhile
  const entry = await w.purse.checkPayIn(q.id);
  err.settle();
  out.line();
  out.line("  " + out.teal("+" + sats(entry.credited || amount)) + ", paid in over Lightning. From here on, spending them is private.");
  if (entry.credited < amount) out.line("  " + out.dim("The channel provider kept " + sats(amount - entry.credited) + " for opening a channel."));
  out.line("  " + holding(out, w.purse));
  out.line();
}

async function withdraw(w, { invoice }) {
  await w.connect(); await settle(w);
  const bolt11 = invoice.trim().replace(/^lightning:/i, "");
  const q = await w.purse.payoutQuote(bolt11);
  out.line();
  out.line("  Paying " + out.bold(sats(q.amount)) + ", with up to " + fmt(q.fee_reserve) + " kept for routing.");
  const paid = await w.purse.payOut(bolt11);
  err.settle();
  if (paid.pending) out.para("The payment is on its way. Your notes are held until it succeeds or fails; your next command looks again.");
  else {
    out.line("  " + out.teal("Paid.") + " Routing cost " + sats(paid.fee) + ". The mint saw proofs, not which notes were yours.");
    out.line("  " + holding(out, w.purse));
  }
  out.line();
}

export async function wallet(spec) {
  if (spec.command === "claim") { await claim(spec); return 0; } // opens the wallet once it has a link
  const run = { gift, balance, notes, deposit, withdraw, send: spec.back ? takeBack : send }[spec.command];
  const w = await open(spec.origin, { read: spec.command === "balance" || spec.command === "notes" });
  await keeping(w, () => run(w, spec));
  return 0;
}
