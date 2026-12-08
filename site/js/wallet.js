// The wallet page. The notes and the operations live in purse.js.
import { $, $$, fmt, short, qr, onState, initChrome, initInstall, progressText } from "./ui.js";
import { engrave } from "./guilloche.js";
import { purse, onChange, say, setProgress, balance, live, faucet, handOver, claim, burn, makeCode, payCode, watch, forget, payIn, checkPayIn, payoutQuote, payOut, checkPayouts } from "./purse.js";

let busy = false;

function renderJournal() {
  const box = $("#journal");
  if (!purse.journal.length) { box.innerHTML = '<div><span class="muted">Nothing yet. Pay in over Lightning, or get a few free test sats, to begin.</span></div>'; return; }
  box.innerHTML = "";
  for (const j of purse.journal.slice(0, 40)) {
    const row = document.createElement("div");
    const time = document.createElement("time"); time.textContent = new Date(j.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const b = document.createElement("b"); b.textContent = j.title; if (j.bad) b.className = "bad";
    const p = document.createElement("span"); p.className = "muted"; p.textContent = j.detail;
    row.append(time, b, p); box.append(row);
  }
}

export function noteCard(n, fresh) {
  const el = document.createElement("div");
  el.className = "note" + (n.state === "pending" ? " pending" : "") + (fresh ? " fresh" : "");
  el.title = "Commitment " + n.cm;
  el.innerHTML = '<canvas></canvas><span class="unit">Test · Zapping</span><span class="sn"></span><span class="denom"></span><span class="patch"></span><span class="pos"></span>';
  $(".sn", el).textContent = "№ " + n.cm.slice(0, 10).toUpperCase();
  $(".denom", el).textContent = n.d;
  $(".pos", el).innerHTML = n.state === "pending" ? "Awaiting<br>payment" : "Tree " + n.d + "<br>Leaf #" + n.index;
  requestAnimationFrame(() => engrave($("canvas", el), n.cm));
  return el;
}

function renderNotes(fresh = []) {
  const box = $("#notes");
  const shown = purse.notes.filter((n) => n.state === "ok" || n.state === "pending")
    .sort((a, b) => (a.state === b.state ? b.d - a.d || b.at - a.at : a.state === "ok" ? -1 : 1));
  $("#balance").textContent = fmt(balance());
  $("#count").textContent = live().length + (live().length === 1 ? " note" : " notes");
  $("#empty").hidden = shown.length > 0;
  box.innerHTML = "";
  for (const n of shown.slice(0, 60)) box.append(noteCard(n, fresh.includes(n.cm)));
}

async function run(label, fn) {
  if (busy) return;
  busy = true; $$("[data-act]").forEach((b) => (b.disabled = true)); $("#status").textContent = label;
  try { return await fn(); }
  catch (err) { say("Refused", err.message, true); }
  finally { busy = false; $$("[data-act]").forEach((b) => (b.disabled = false)); $("#status").textContent = ""; }
}

async function showLink(title, text, link, withQr) {
  $("#linktitle").textContent = title; $("#linktext").textContent = text; $("#link").value = link;
  $("#linkqr").innerHTML = withQr ? await qr(link) : "";
  $("#linkqr").hidden = !withQr;
  $("#linkdialog").showModal(); $("#link").select();
}
function ask(title, text, max, cta) {
  return new Promise((resolve) => {
    const dlg = $("#askdialog");
    $("#asktitle").textContent = title; $("#asktext").textContent = text; $("#askgo").textContent = cta;
    const input = $("#amount"); input.max = max; input.value = Math.min(5, max) || 1;
    dlg.returnValue = ""; dlg.showModal(); input.select();
    dlg.addEventListener("close", () => resolve(dlg.returnValue === "go" ? Math.floor(Number(input.value)) : null), { once: true });
  });
}

async function fromHash() {
  const h = location.hash;
  if (h.startsWith("#take=")) { history.replaceState(null, "", location.pathname); await run("Claiming…", () => claim(h.slice(6))); }
}

export function start() {
  initChrome();
  initInstall();
  setProgress((p) => { $("#status").textContent = progressText(p); });
  onState((state) => {
    $("#mintstate").innerHTML = state.rules.denominations.map((d) => {
      const t = state.trees[d];
      return "<tr><td><b>" + d + "</b></td><td>" + fmt(t.leaves) + "</td><td>" + fmt(t.spent) + "</td><td class=\"hash\" title=\"" + t.root + "\">" + short(t.root, 8, 4) + "</td></tr>";
    }).join("");
  });
  onChange(({ fresh }) => { renderNotes(fresh); renderJournal(); });
  renderNotes(); renderJournal();

  $("[data-act=faucet]").addEventListener("click", () => run("Asking for a gift…", () => faucet(21)));

  // ---- Lightning in: an invoice, watched until the notes are sealed
  let watching = null;
  $("[data-act=payin]").addEventListener("click", async () => {
    const amount = await ask("Pay in over Lightning", "How many test sats? The mint's node makes an invoice for it.", 100000, "Make the invoice");
    if (!amount) return;
    const q = await run("Asking the node for an invoice…", () => payIn(amount));
    if (!q) return;
    $("#inv").value = q.bolt11;
    $("#inqr").innerHTML = await qr("lightning:" + q.bolt11.toUpperCase(), 4);
    $("#instate").textContent = "Waiting for " + fmt(amount) + " sats…";
    $("#indialog").showModal();
    clearInterval(watching);
    watching = setInterval(async () => {
      try {
        const e = await checkPayIn(q.id);
        if (e.state === "issued") { $("#instate").textContent = "Paid. " + fmt(e.credited) + " sats are now notes in this browser."; clearInterval(watching); setTimeout(() => $("#indialog").close(), 1600); }
        else if (e.state === "expired") { $("#instate").textContent = "The invoice expired. Make a new one."; clearInterval(watching); }
      } catch (err) { $("#instate").textContent = err.message; }
    }, 2000);
  });
  $("#incopy").addEventListener("click", async () => { try { await navigator.clipboard.writeText($("#inv").value); $("#incopy").textContent = "Copied"; setTimeout(() => ($("#incopy").textContent = "Copy invoice"), 1400); } catch { $("#inv").select(); } });

  // ---- Lightning out: paste, see the cost, pay
  let quoted = null;
  $("#outinv").addEventListener("input", async () => {
    const text = $("#outinv").value.trim().replace(/^lightning:/i, "");
    quoted = null; $("#outgo").disabled = true; $("#outquote").textContent = "";
    if (text.length < 20) return;
    try {
      const q = await payoutQuote(text);
      quoted = text;
      $("#outquote").textContent = "Pays " + fmt(q.amount) + " sats, with up to " + fmt(q.fee_reserve) + " for routing: " + fmt(q.total) + " in all. You have " + fmt(balance()) + ".";
      $("#outgo").disabled = q.total > balance();
    } catch (err) { $("#outquote").textContent = err.message; }
  });
  $("[data-act=payout]").addEventListener("click", () => {
    if (!balance()) return say("Nothing to pay out", "Pay in first, or get a few free test sats.", true);
    const dlg = $("#outdialog"); $("#outinv").value = ""; $("#outquote").textContent = ""; $("#outgo").disabled = true; dlg.returnValue = ""; dlg.showModal();
    dlg.addEventListener("close", () => { if (dlg.returnValue === "go" && quoted) run("Paying out…", () => payOut(quoted)); }, { once: true });
  });
  $("[data-act=send]").addEventListener("click", async () => {
    if (!balance()) return say("Nothing to send", "Pay in first, or get a few free test sats.", true);
    const amount = await ask("Hand over notes", "Makes a link that carries the notes themselves, like handing someone cash.", balance(), "Make the link");
    if (amount === null) return;
    const link = await run("Preparing…", () => handOver(amount));
    if (link) showLink("Give this link to the receiver", "It holds " + fmt(amount) + " test sats. Open it in another browser, a private window or on a phone to claim it.", link, false);
  });
  $("[data-act=request]").addEventListener("click", async () => {
    const amount = await ask("Ask to be paid", "Makes a payment code: envelopes only you can open, stored on the mint. The payer fills them.", 4096, "Make the code");
    if (amount === null) return;
    const code = await run("Making the code…", () => makeCode(amount));
    if (code) showLink("Show or send this payment code", "It asks for " + fmt(amount) + " sats. Scan it with a phone or open the link elsewhere. When it is paid, the notes appear here with no further step.", code.link, true);
  });
  $("[data-act=burn]").addEventListener("click", async () => {
    if (!balance()) return say("Nothing to burn", "You have no notes.", true);
    const amount = await ask("Burn notes", "Destroys notes for good: nobody gets the sats. To cash out, use Pay out.", balance(), "Burn");
    if (amount !== null) run("Burning…", () => burn(amount));
  });
  $("[data-act=paste]").addEventListener("click", async () => {
    const dlg = $("#pastedialog"); $("#pasted").value = ""; dlg.returnValue = ""; dlg.showModal();
    dlg.addEventListener("close", async () => {
      if (dlg.returnValue !== "go") return;
      const text = $("#pasted").value.trim();
      const pay = text.match(/\/pay\/#([0-9a-f]{20})/);
      if (pay) { await run("Paying…", () => payCode(pay[1])); return; }
      const i = text.indexOf("#take=");
      if (i < 0) return say("Refused", "That is not a Zapping hand-over link or payment code.", true);
      location.hash = text.slice(i); await fromHash();
    }, { once: true });
  });
  $("#copy").addEventListener("click", async () => { try { await navigator.clipboard.writeText($("#link").value); $("#copy").textContent = "Copied"; setTimeout(() => ($("#copy").textContent = "Copy link"), 1400); } catch { $("#link").select(); } });
  $("#reset").addEventListener("click", () => {
    if (!confirm("Forget this wallet? Its notes will be lost for good.")) return;
    forget();
  });

  window.addEventListener("hashchange", fromHash);
  fromHash();
  // envelopes filled by others, pay-ins paid while the tab was closed, payouts in flight
  const sweep = () => {
    watch();
    for (const e of purse.lnIn.filter((x) => x.state === "open" || x.state === "paid")) if (Date.now() / 1000 < e.expires + 600 || e.state === "paid") checkPayIn(e.id).catch(() => {});
    checkPayouts();
  };
  setInterval(() => { if (!document.hidden && !busy) sweep(); }, 4000);
  sweep();
}
