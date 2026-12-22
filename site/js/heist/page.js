// The heist page: crack a toy mint's key, print money with it, then try the
// same on the live Zapping mint.
//
// Everything up to the live mint happens in this tab, against a ToyMint
// object that really checks what it is given. Each forged note on the page
// was accepted by that check before it was drawn. The attempts on zapp.ing
// are real requests, and the answers shown are the mint's own words.
import { $, $$, getJSON, stamp as solve, initChrome, onState, short, fmt } from "../ui.js";
import { sha256, hex, utf8, commitment, toB64, ZERO32, DENOMINATIONS } from "../core.js";
import { engrave } from "../guilloche.js";
import { Medallion } from "../medallion.js";
import { VAULTS, vault } from "./curves.js";
import { ToyMint, blind, unblind, forge } from "./toymint.js";
import { crack, measure, expectedSteps } from "./cracker.js";
import { Web, drawStamp, foil } from "./web.js";

const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
const sleep = (ms) => new Promise((r) => setTimeout(r, still ? Math.min(ms, 60) : ms));
const rand32 = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const hashOf = (text) => hex(sha256(utf8(text)));
const SUPPLY_OF_BITCOIN = 21e6 * 1e8; // sats that will ever exist

// ---------------------------------------------------------------- words
function human(s) {
  if (s < 0.095) return "under 0.1 s";
  if (s < 10) return s.toFixed(1) + " s";
  if (s < 90) return Math.round(s) + " s";
  if (s < 5400) return Math.round(s / 60) + " min";
  return Math.round(s / 3600) + " h";
}
const SUP = { "-": "⁻", 0: "⁰", 1: "¹", 2: "²", 3: "³", 4: "⁴", 5: "⁵", 6: "⁶", 7: "⁷", 8: "⁸", 9: "⁹" };
const tenTo = (log10) => "10" + String(Math.round(log10)).replace(/./g, (c) => SUP[c]);
const big = (n) => (n >= 1e9 ? (n / 1e9).toFixed(2) + " bn" : n >= 1e6 ? (n / 1e6).toFixed(1) + " m" : fmt(Math.round(n)));
const money = (sats) => (sats >= 1e8 ? { n: fmt(Math.floor(sats / 1e8)), unit: "BTC printed" } : { n: fmt(sats), unit: "sats printed" });
const plainMoney = (sats) => (sats >= 1e8 ? fmt(Math.floor(sats / 1e8)) + " BTC" : fmt(sats) + " sats");
const sizeOfNote = (sats) => (sats >= 1e8 ? { n: Math.round(sats / 1e8).toLocaleString("en-US"), unit: "BTC" } : sats >= 1e6 ? { n: Math.round(sats / 1e6) + "m", unit: "sats" } : sats >= 1e4 ? { n: Math.round(sats / 1e3) + "k", unit: "sats" } : { n: String(sats), unit: "sats" });

// ---------------------------------------------------------------- a note of the toy mint
function noteEl(token, value, tag = "div") {
  const size = sizeOfNote(value), el = document.createElement(tag);
  el.className = "note";
  el.innerHTML = "<canvas></canvas><span class=\"unit\">" + size.unit + "</span><span class=\"sn\"></span><span class=\"denom\"></span><span class=\"pos\">signed<br>by the mint</span>";
  $(".denom", el).textContent = size.n;
  if (size.n.length > 3) $(".denom", el).style.fontSize = Math.max(8, 62 / size.n.length) + "cqw";
  $(".sn", el).textContent = short(token.secret, 6, 4);
  el.hash = hashOf(token.secret + ":" + token.C.x);
  return el;
}

export function start() {
  initChrome();
  const web = new Web($("#web"));
  let v = vault(48), mint = null, honest = [], rate = 0, running = null, loot = null;

  // -------------------------------------------------------------- the vault
  function newMint() {
    mint = new ToyMint(v);
    honest = [];
    for (let i = 0; i < 3; i++) { // three customers, served the honest way
      const b = blind(v, rand32());
      const C = unblind(v, mint.issue(b.B, 1024), b.r, mint.K);
      honest.push({ secret: b.secret, C });
    }
    const K = mint.K.x.toString(16);
    web.reset("Public key K = " + K, hashOf(K));
    core("Secret key", "?", v.bits + " bits");
    $("#m-steps").textContent = "0"; $("#m-time").textContent = "0.0 s";
  }
  function core(top, num, bottom) {
    $("#coretop").textContent = top; $("#corebottom").textContent = bottom;
    const el = $("#corenum"); el.textContent = num; el.classList.toggle("long", num.length > 8);
  }
  function drawSizes() {
    $("#sizes").innerHTML = VAULTS.filter((x) => x.bits >= 40).map((x) =>
      '<button class="chip' + (x.bits === v.bits ? " on" : "") + '" data-bits="' + x.bits + '" aria-pressed="' + (x.bits === v.bits) + '"' + (running ? " disabled" : "") + ">" + x.bits + " bits<small>" +
      (rate ? human(expectedSteps(x) / rate).replace(/^(?!under)/, "about ") : "measuring") + "</small></button>").join("");
  }
  function pick(bits) { v = vault(bits); newMint(); drawSizes(); }
  $("#sizes").addEventListener("click", (e) => { const b = e.target.closest("[data-bits]"); if (b && !running) pick(Number(b.dataset.bits)); });
  pick(v.bits);

  // Time this device, then suggest the biggest key it can crack while
  // someone watches.
  const wanted = Number(new URLSearchParams(location.search).get("bits"));
  const measured = measure().then((r) => {
    rate = r; $("#m-rate").textContent = big(r);
    if (running) return;
    const fits = VAULTS.filter((x) => x.bits >= 40 && expectedSteps(x) / r < 13);
    pick(VAULTS.some((x) => x.bits === wanted) ? wanted : fits.length ? fits[fits.length - 1].bits : 40);
    realSize();
  }).catch((err) => { $("#gonote").textContent = "This browser could not start the search: " + err.message; });
  function realSize() {
    const log = Math.log10(Math.sqrt(Math.PI / 4)) + 128 * Math.log10(2) - Math.log10(rate) - Math.log10(31557600);
    $("#years").textContent = tenTo(log) + " years";
    $("#speedline").textContent = "your device (" + big(rate) + " steps a second)";
  }

  // -------------------------------------------------------------- the search
  $("#go").addEventListener("click", async () => {
    if (running) return;
    for (const id of ["stolen", "press", "spot", "zapping", "loot"]) $("#" + id).hidden = true;
    newMint();
    running = new AbortController();
    drawSizes();
    $("#go").disabled = true; $("#go").textContent = "Searching"; $("#stop").hidden = false;
    const expected = expectedSteps(v), t0 = performance.now();
    let steps = 0, seen = 0, over = false;
    web.start(4000);
    // the chance that two trails have met after this many steps
    const chance = () => 1 - Math.exp((-Math.PI / 4) * (steps / expected) ** 2);
    const clock = () => {
      if (over) return;
      $("#m-time").textContent = ((performance.now() - t0) / 1000).toFixed(1) + " s";
      core("Found by now", Math.min(99, Math.floor(chance() * 100)) + "%", "chance");
      requestAnimationFrame(clock);
    };
    if (matchMedia("(max-width: 860px)").matches) $("#disc").scrollIntoView({ behavior: still ? "auto" : "smooth", block: "center" });
    clock();
    let found;
    try {
      found = await crack(v, mint.K, {
        signal: running.signal,
        onTrails: (list) => { seen += list.length; web.add(list); },
        onProgress: (p) => { steps = p.steps; $("#m-steps").textContent = big(p.steps); $("#m-rate").textContent = big(p.rate); },
      });
    } catch (err) {
      over = true; reset();
      newMint();
      if (err.name !== "AbortError") $("#gonote").textContent = "The search stopped: " + err.message;
      return;
    }
    over = true;
    $("#stop").hidden = true;
    $("#m-time").textContent = (found.ms / 1000).toFixed(found.ms < 1000 ? 2 : 1) + " s";
    $("#m-steps").textContent = big(found.steps); $("#m-rate").textContent = big(found.rate); $("#m-cores").textContent = found.threads;
    core("Drawing", big(seen), "trails");
    await web.drained(Math.max(0, 2200 - found.ms));
    web.collide(found.collision);
    core("Two trails", "One point", "solving for k");
    await sleep(1900);
    const k = found.k.toString(16);
    loot = { k, ms: found.ms, bits: v.bits, threads: found.threads, steps: found.steps, hash: hashOf("stamp:" + k), key: found.k, printed: 0 };
    web.stamp(loot.hash);
    core("The key", k, "stolen");
    await sleep(1500);
    $("#k").textContent = "0x" + k;
    $("#stolenline").textContent = "It took " + (found.ms / 1000).toFixed(found.ms < 1000 ? 2 : 1) + " seconds and " + big(found.steps) + " steps on " + found.threads + (found.threads === 1 ? " core" : " cores") + " of this device. Whoever holds this number is the mint.";
    const next = VAULTS.find((x) => x.bits > v.bits);
    $("#again").hidden = !next; if (next) $("#again").textContent = "Try " + next.bits + " bits";
    reset();
    reveal("stolen");
  });
  function reset() { running = null; $("#go").disabled = false; $("#go").textContent = "Crack another"; $("#stop").hidden = true; drawSizes(); }
  $("#stop").addEventListener("click", () => running && running.abort());
  $("#again").addEventListener("click", () => {
    const next = VAULTS.find((x) => x.bits > v.bits);
    if (next) pick(next.bits);
    $("#crack").scrollIntoView({ behavior: still ? "auto" : "smooth" });
    $("#go").focus({ preventScroll: true });
  });
  function reveal(id) {
    const el = $("#" + id); el.hidden = false;
    el.scrollIntoView({ behavior: still ? "auto" : "smooth", block: "start" });
  }

  // -------------------------------------------------------------- the press
  function mintSees(last, ok) {
    $("#v-issued").textContent = plainMoney(mint.issued);
    $("#v-redeemed").textContent = plainMoney(mint.redeemed);
    $("#v-refused").textContent = "0";
    $("#v-last").textContent = last; $("#v-last").className = ok ? "ok" : "";
  }
  $("#print").addEventListener("click", async () => {
    const btn = $("#print"); btn.disabled = true;
    $("#pile").textContent = ""; $("#printed").textContent = "0"; $("#printverdict").textContent = ""; $("#spot").hidden = true;
    mintSees("none yet", false);
    reveal("press");
    await sleep(900);
    // Notes double in size, as a mint's note sizes do. Each one is forged with
    // the stolen key and handed to the mint, which checks and accepts it.
    let total = 0, value = 1024, pace = 420;
    for (let i = 0; total < SUPPLY_OF_BITCOIN; i++, value *= 2) {
      const token = forge(v, loot.key, rand32());
      const answer = mint.redeem(token, value);
      if (!answer.ok) { $("#v-refused").textContent = "1"; $("#printverdict").textContent = "The mint refused a note: " + answer.reason; btn.disabled = false; return; }
      total += value; loot.printed = total;
      drop(token, value, i);
      const shown = money(total); $("#printed").textContent = shown.n; $("#printedunit").textContent = shown.unit;
      mintSees("valid", true);
      pace = Math.max(85, pace * 0.9);
      await sleep(pace);
    }
    $("#printverdict").textContent = "That is more bitcoin than will ever exist. The mint says every note is valid.";
    await sleep(1400);
    lineUp();
    btn.disabled = false;
  });
  function drop(token, value, i) {
    const pile = $("#pile"), el = noteEl(token, value);
    pile.append(el); engrave($("canvas", el), el.hash);
    while (pile.children.length > 26) pile.firstChild.remove();
    const b = sha256(utf8(token.secret)), a = i * 2.4, far = 6 + (b[0] / 255) * 24;
    const x = Math.cos(a) * far, y = Math.sin(a) * far * 1.15, turn = (b[1] / 255 - 0.5) * 50;
    const rest = "translate(" + x * 1.6 + "%, " + y * 2.4 + "%) rotate(" + turn + "deg)";
    el.style.transform = rest;
    if (!still) el.animate([{ transform: "translate(" + x + "%, -190%) rotate(" + turn * 2.4 + "deg) scale(1.25)", opacity: 0 }, { transform: rest, opacity: 1 }], { duration: 420, easing: "cubic-bezier(0.2, 0.9, 0.2, 1)" });
  }

  // -------------------------------------------------------------- spot the forgery
  function lineUp() {
    const six = [...honest.map((t) => ({ t, forged: false })), ...[0, 1, 2].map(() => ({ t: forge(v, loot.key, rand32()), forged: true }))];
    for (let i = six.length - 1; i > 0; i--) { const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1); [six[i], six[j]] = [six[j], six[i]]; }
    const box = $("#lineup"); box.textContent = ""; $("#spotline").textContent = ""; $("#onward").hidden = true;
    $("#spot").hidden = false;
    const els = six.map((s, i) => {
      const el = noteEl(s.t, 1024, "button"); el.type = "button"; el.setAttribute("aria-label", "Note " + (i + 1) + ", number " + short(s.t.secret, 6, 4));
      box.append(el); engrave($("canvas", el), el.hash);
      el.addEventListener("click", () => {
        if (box.dataset.done) return;
        box.dataset.done = "1"; el.classList.add("picked");
        const verdicts = six.map((x) => mint.check(x.t));
        els.forEach((e, k) => {
          e.disabled = true; e.classList.add("known"); if (six[k].forged) e.classList.add("forged");
          const m = document.createElement("span"); m.className = "truth"; m.textContent = six[k].forged ? "Forged" : "Genuine"; e.append(m);
        });
        $("#spotline").textContent = (s.forged ? "Forged, yes, and you got there by luck. " : "That one was genuine. ") +
          "We asked the mint about all six, and it answered: " + verdicts.map((x) => (x ? "valid" : "refused")).join(", ") + ". The same key makes the same stamp, so no test tells them apart.";
        $("#onward").hidden = false;
      });
      return el;
    });
    delete box.dataset.done;
    $("#spot").scrollIntoView({ behavior: still ? "auto" : "smooth", block: "center" });
  }
  let med = null;
  $("#onward").addEventListener("click", () => {
    reveal("zapping");
    if (!med) { med = new Medallion($("#seal")); onState((s) => med.set(s)); }
  });

  // -------------------------------------------------------------- the live mint
  $("#rob").addEventListener("click", async () => {
    const btn = $("#rob"); btn.disabled = true; btn.textContent = "Trying";
    const list = $("#attempts"); list.textContent = "";
    $("#robverdict").textContent = ""; $("#robdetail").textContent = "";
    const row = (label) => {
      const el = document.createElement("div"); el.className = "run";
      el.innerHTML = '<span class="dot"></span><span></span><small></small>'; el.children[1].textContent = label; list.append(el);
      return { say: (text) => { el.children[2].textContent = text; }, end: (kind, text, quote) => { el.className = kind; el.children[2].textContent = text; if (quote) { const q = document.createElement("q"); q.textContent = quote; el.children[2].append(" ", q); } } };
    };
    let refused = 0, tried = 0;
    try {
      let r = row("Find the public key and crack it");
      const state = await getJSON("/api/state");
      await sleep(900);
      r.end("fail", "The mint publishes " + DENOMINATIONS.length + " lists, their fingerprints and a count: " + Object.keys(state).filter((k) => ["epoch", "supply", "leaves", "spent", "seal", "trees"].includes(k)).join(", ") + ". There is no key among them, because the mint does not have one.");
      tried++; refused++;

      const loan = await borrow(state.transactions);
      if (loan) {
        const { tx, i, input, proof } = loan, bits = state.rules.stampBits.swap;
        const mine = () => ({ d: input.d, cm: commitment(input.d, rand32(), rand32()) });
        r = row("Steal a real proof from the public log and point it at ourselves");
        r.say("Borrowing the proof of transaction " + tx.id + "…");
        await sleep(700);
        let a = await attempt({ kind: "swap", inputs: [{ d: input.d, nf: rand32(), root: input.root }], outputs: [mine()] }, bits, [toB64(proof)]);
        tried++; if (!a.ok) refused++;
        r.end(a.ok ? "pass" : "fail", "Sent a payment of " + input.d + " to ourselves with the proof of transaction " + tx.id + ". The mint answered, " + a.status + ":", a.error || "accepted");
        await sleep(500);
        r = row("Spend a note that somebody already spent");
        a = await attempt({ kind: "swap", inputs: [{ d: input.d, nf: input.nf, root: input.root }], outputs: [mine()] }, bits, [toB64(proof)]);
        tried++; if (!a.ok) refused++;
        r.end(a.ok ? "pass" : "fail", "Showed its one-time code, " + short(input.nf, 8, 4) + ", a second time. The mint answered, " + a.status + ":", a.error || "accepted");
        await sleep(500);
      }

      r = row("Guess what is inside a sealed note");
      const d = DENOMINATIONS.reduce((best, x) => (state.trees[x].leaves > state.trees[best].leaves ? x : best), DENOMINATIONS[0]);
      const leaves = new Set((await getJSON("/api/leaves?d=" + d)).leaves);
      const t0 = performance.now(); let guesses = 0, opened = 0;
      while (performance.now() - t0 < 3000) {
        const slice = performance.now();
        while (performance.now() - slice < 24) for (let i = 0; i < 40; i++, guesses++) if (leaves.has(commitment(d, rand32(), rand32()))) opened++;
        r.say(fmt(guesses) + " guesses against " + fmt(leaves.size) + " sealed notes");
        await new Promise((f) => setTimeout(f, 0));
      }
      const perSecond = guesses / ((performance.now() - t0) / 1000);
      const years = 256 * Math.log10(2) - Math.log10(Math.max(1, leaves.size)) - Math.log10(perSecond) - Math.log10(31557600);
      tried++; if (!opened) refused++;
      r.end(opened ? "pass" : "fail", fmt(guesses) + " guesses opened " + opened + " of " + fmt(leaves.size) + " notes. At this speed the first one should open in about " + tenTo(years) + " years.");
      await sleep(500);

      const lost = tried - refused;
      $("#robverdict").innerHTML = lost ? "Something got through." : "Nothing <em>to steal.</em>";
      $("#robverdict").classList.add("show");
      $("#robdetail").textContent = lost ? "That should not happen. Please report it privately through the repository's Security tab." :
        "The first mint kept one secret that could make money, and you took it. This one keeps none. What exists is on the list, and anyone can count it: " + fmt(state.supply) + " test sats in " + fmt(state.leaves - state.spent) + " unspent notes." + (loan ? "" : " The log holds no private payment to borrow from yet, so two of the attempts were skipped.");
      if (med && !lost) med.flash(true);
      btn.textContent = "Try again";
      drawCard();
      $("#loot").hidden = false;
    } catch (err) {
      $("#robverdict").textContent = "The mint did not answer.";
      $("#robdetail").textContent = err.message;
      btn.textContent = "Try again";
    }
    btn.disabled = false;
  });
  // The newest private spend in the public log, with its proof.
  async function borrow(total) {
    for (let from = Math.max(1, total - 59), tries = 0; tries < 6; tries++) {
      const { txs } = await getJSON("/api/log?from=" + from);
      for (const tx of txs.reverse()) {
        const i = tx.inputs.findIndex((x) => x.zk && (!x.c || x.c === ZERO32));
        if (i < 0) continue;
        const res = await fetch("/api/proof?tx=" + tx.id + "&i=" + i);
        if (res.ok) return { tx, i, input: tx.inputs[i], proof: new Uint8Array(await res.arrayBuffer()) };
      }
      if (from === 1) return null;
      from = Math.max(1, from - 60);
    }
    return null;
  }
  async function attempt(body, bits, proofs) {
    const text = JSON.stringify(body), work = await solve(text, bits);
    const res = await fetch("/api/tx", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ body: text, nonce: work.nonce, proofs }) });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, ok: res.ok && data.ok, error: data.error };
  }

  // -------------------------------------------------------------- the picture
  function drawCard() {
    if (!loot) return;
    const c = $("#card"), x = c.getContext("2d"), W = 1200, H = 630;
    x.setTransform(1, 0, 0, 1, 0, 0); x.globalAlpha = 1;
    x.fillStyle = "#1b1340"; x.fillRect(0, 0, W, H);
    const glow = x.createRadialGradient(880, 315, 0, 880, 315, 560); glow.addColorStop(0, "rgba(124,92,255,0.30)"); glow.addColorStop(1, "rgba(124,92,255,0)");
    x.fillStyle = glow; x.fillRect(0, 0, W, H);
    x.fillStyle = "rgba(233,231,242,0.03)"; for (let y = 0; y < H; y += 4) x.fillRect(0, y, W, 1);
    const thread = x.createLinearGradient(0, 0, 0, H); for (let i = 0; i <= 8; i++) thread.addColorStop(i / 8, "rgb(" + foil(i / 8) + ")");
    x.fillStyle = thread; x.fillRect(0, 0, 22, H);
    x.save(); x.translate(890, 315); drawStamp(x, 300, loot.hash); x.restore();
    x.textAlign = "center"; x.fillStyle = "#f0eefa"; x.font = "700 " + Math.min(30, 360 / loot.k.length) + 'px "Martian Mono", monospace'; x.fillText(loot.k, 890, 322);
    x.fillStyle = "rgba(181,171,221,1)"; x.font = '500 12px "Martian Mono", monospace'; x.fillText("THE KEY", 890, 292); x.fillText(loot.bits + " BITS", 890, 350);
    x.textAlign = "left"; x.fillStyle = "#b5abdd"; x.font = '500 17px "Martian Mono", monospace'; x.fillText("ROB A MINT · TOY KEY, REAL MATHEMATICS", 78, 92);
    x.fillStyle = "#f5f4fb"; x.font = '500 88px "Bodoni Moda", serif'; x.fillText("I robbed", 74, 206); x.fillText("a mint in", 74, 292);
    const ink = x.createLinearGradient(74, 0, 540, 0); [["#ff9cc8", 0], ["#ffcf7a", 0.35], ["#7debc6", 0.7], ["#b4a4ff", 1]].forEach(([col, at]) => ink.addColorStop(at, col));
    x.fillStyle = ink; x.font = 'italic 600 88px "Bodoni Moda", serif'; x.fillText(timeWords(), 74, 378);
    x.fillStyle = "rgba(240,238,250,0.88)"; x.font = '400 27px "Newsreader", serif';
    x.fillText("My browser cracked its key and printed", 78, 446); x.fillText(plainMoney(loot.printed || 0) + ". Then I tried the mint", 78, 482); x.fillText("with no key. Nothing to steal.", 78, 518);
    x.fillStyle = "#f5f4fb"; x.font = '600 22px "Martian Mono", monospace'; x.fillText("zapp.ing/heist", 78, 578);
  }
  const timeWords = () => (loot.ms < 60000 ? (loot.ms / 1000).toFixed(loot.ms < 10000 ? 1 : 0) + " seconds" : Math.round(loot.ms / 60000) + " minutes");
  const picture = () => new Promise((r) => $("#card").toBlob(r, "image/png"));
  function download(blob) { const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "robbed-a-mint.png"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }
  $("#save").addEventListener("click", async () => download(await picture()));
  $("#share").addEventListener("click", async () => {
    const text = "I robbed a (toy) Bitcoin mint in " + timeWords() + ": my browser cracked its secret key and printed " + plainMoney(loot.printed || 0) + ". Then I tried the mint with no key.";
    const url = "https://zapp.ing/heist/", note = $("#sharenote");
    const file = new File([await picture()], "robbed-a-mint.png", { type: "image/png" });
    try {
      if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ text: text + " " + url, files: [file] }); return; }
      if (navigator.share) { await navigator.share({ text, url }); return; }
    } catch (err) { if (err.name === "AbortError") return; }
    try { await navigator.clipboard.writeText(text + " " + url); note.textContent = "Copied a line and the link. Save the picture to post with it."; }
    catch { note.textContent = text + " " + url; }
  });

  // one address starts by itself: /heist/?go (used to record the demo)
  if (new URLSearchParams(location.search).has("go")) measured.then(() => setTimeout(() => $("#go").click(), 900));
}
