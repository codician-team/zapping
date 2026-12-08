// The public auditor. It trusts nothing the mint says: it downloads the whole
// transaction log, replays it here, and compares the result with the mint's
// own claims.
//
// The page shows the replay as a print run: a needle traces the seal's
// rosette while the history replays and the numeral in the medallion counts
// the money as it goes, each transaction prints on the tape, each check is
// marked, each tree's sector on the dial turns green as its root matches,
// and finally the traced plate is brought into register with the mint's
// seal, or left visibly out of register.
import { commitment, nullifier, Tree, DENOMINATIONS, seal, conditionHash, satisfied, canonical, ZERO32, txDigest } from "./core.js";
import { $, fmt, short, getJSON, initChrome, onState, sleep } from "./ui.js";
import { Medallion } from "./medallion.js";

const STEPS = [
  ["state", "Ask the mint what it claims"],
  ["log", "Download every transaction and every proof"],
  ["open", "Check every spend's zero-knowledge proof"],
  ["double", "Check that no note was spent twice"],
  ["value", "Check that no transaction created value"],
  ["roots", "Rebuild every tree and compare the roots"],
  ["turnstile", "Check the turnstile: never more spends than entries"],
  ["supply", "Count the money and compare"],
];
const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const LAST = "zapping.audit.last", GAP = 15 * 60 * 1000, AUTO_MAX = 5000;
const frame = () => new Promise((r) => (still ? setTimeout(r, 0) : requestAnimationFrame(r)));
const ease = (x) => 1 - Math.pow(1 - x, 3);

function row(id) { return $('[data-step="' + id + '"]'); }
function set(id, state, note) {
  const el = row(id); el.className = state;
  if (note !== undefined) $("small", el).textContent = note;
  if (state === "pass" || state === "fail") stamp(el, state === "pass");
}
// An upright mark on a finished check.
function stamp(el, ok) {
  const old = $(".stamp", el);
  if (old) old.remove();
  const s = document.createElement("b");
  s.className = "stamp " + (ok ? "ok" : "no");
  s.textContent = ok ? "Checked" : "Failed";
  el.append(s);
}

// Hex that resolves from noise, one character after another.
function decode(el, text, delay = 0) {
  if (still) { el.textContent = text; return; }
  const glyphs = "0123456789abcdef";
  const t0 = performance.now() + delay;
  const step = (now) => {
    let out = "";
    for (let i = 0; i < text.length; i++) {
      const at = t0 + i * 22;
      out += now >= at + 140 || text[i] === "…" ? text[i] : now < t0 ? "·" : glyphs[(Math.random() * 16) | 0];
    }
    el.textContent = out;
    if (now < t0 + text.length * 22 + 160) requestAnimationFrame(step);
    else el.textContent = text;
  };
  requestAnimationFrame(step);
}

// The tape: one printed line per replayed transaction.
function tapeLine(t, ok) {
  const ins = t.inputs.reduce((n, i) => n + i.d, 0), outs = t.outputs.reduce((n, o) => n + o.d, 0);
  const nf = t.inputs.length ? t.inputs[0].nf.slice(0, 8) : "--------";
  const how = t.inputs.some((i) => i.zk) ? "zk  " : t.inputs.length ? "open" : "    ";
  return "#" + String(t.id).padStart(5, "0") + "  " + t.kind.padEnd(6) + "  in " + String(ins).padStart(3) + "  out " + String(outs).padStart(3) + "  nf " + nf + "  " + how + "  " + (ok ? "ok" : "REFUSED");
}

export function start() {
  initChrome();
  const med = new Medallion($("#seal"));
  const box = $(".sealbox");
  let audited = false;
  onState((state) => { if (!audited) med.set(state); });
  $("#checks").innerHTML = STEPS.map(([id, label]) => '<div data-step="' + id + '"><span class="dot"></span><span>' + label + "</span><small></small></div>").join("");
  $("#run").addEventListener("click", () => run(false));

  const tape = $("#tape");
  let pending = [];
  function print(line, bad) { pending.push([line, bad]); }
  function flush() {
    if (!pending.length) return;
    for (const [line, bad] of pending.slice(-6)) {
      const p = document.createElement("div");
      p.textContent = line;
      if (bad) p.className = "bad";
      tape.append(p);
    }
    pending = [];
    while (tape.children.length > 40) tape.firstChild.remove();
    tape.scrollTop = tape.scrollHeight;
  }

  // The traced plate comes into register with the seal, or visibly fails to.
  async function register(ok) {
    if (still) { med.plate(ok ? null : { sweep: 1, rot: 0.11, ink: "rose", alpha: 0.9 }); return; }
    const t0 = performance.now(), dur = ok ? 1300 : 900;
    for (;;) {
      const p = Math.min(1, (performance.now() - t0) / dur), e = ease(p);
      if (ok) med.plate({ sweep: 1, rot: 0.16 * (1 - e), scale: 1.05 - 0.05 * e, alpha: 0.85 * (1 - e) });
      else med.plate({ sweep: 1, rot: 0.11 + Math.sin(p * 12) * 0.012 * (1 - p), scale: 1.02, alpha: 0.9, ink: "rose" });
      if (p >= 1) break;
      await frame();
    }
    if (ok) med.plate(null);
  }

  async function run(auto) {
    const btn = $("#run"); btn.disabled = true;
    STEPS.forEach(([id]) => { set(id, "", ""); const s = $(".stamp", row(id)); if (s) s.remove(); });
    $("#verdict").textContent = ""; $("#verdict").className = "verdict"; $("#detail").textContent = "";
    tape.textContent = ""; box.classList.remove("registered", "misregistered"); box.classList.add("tracing");
    med.clearTrees(); med.plate({ sweep: 0 }); med.count(0); med.say("counted so far");
    let work = 0; // milliseconds of real checking, excluding the paced display
    const timed = (fn) => { const a = performance.now(); const r = fn(); work += performance.now() - a; return r; };
    const problems = [];
    const pause = () => sleep(still ? 0 : 150);
    try {
      set("state", "run");
      const claim = await getJSON("/api/state");
      med.set(claim); med.count(0);
      if (auto && claim.transactions > AUTO_MAX) {
        set("state", "pass", fmt(claim.transactions) + " transactions, supply " + fmt(claim.supply));
        box.classList.remove("tracing"); med.plate(null); med.count(null); med.say("in circulation");
        $("#detail").textContent = "The log holds " + fmt(claim.transactions) + " transactions, too many to replay without asking. Press Run the audit to replay all of them.";
        btn.disabled = false; return;
      }
      set("state", "pass", fmt(claim.transactions) + " transactions, supply " + fmt(claim.supply));
      await pause();

      set("log", "run");
      const txs = [];
      for (let from = 1; ;) {
        const page = await getJSON("/api/log?from=" + from);
        txs.push(...page.txs);
        set("log", "run", fmt(txs.length) + " of " + fmt(page.total));
        if (!page.txs.length || txs.length >= page.total) break;
        from = page.txs[page.txs.length - 1].id + 1;
      }
      // the proof of every private spend, a few at a time
      const wanted = [];
      for (const t of txs) t.inputs.forEach((i, k) => { if (i.zk) wanted.push([t, k]); });
      const proofs = new Map();
      let zk = null;
      if (wanted.length) {
        const mod = await import("/zk/zk.js");
        await mod.default();
        zk = mod.verify;
        let next = 0, done = 0;
        const worker = async () => {
          while (next < wanted.length) {
            const [t, k] = wanted[next++];
            const res = await fetch("/api/proof?tx=" + t.id + "&i=" + k);
            if (!res.ok) throw new Error("The mint did not give the proof of transaction " + t.id + ".");
            proofs.set(t.id + ":" + k, new Uint8Array(await res.arrayBuffer()));
            if (++done % 4 === 0 || done === wanted.length) set("log", "run", fmt(txs.length) + " transactions, " + fmt(done) + " of " + fmt(wanted.length) + " proofs");
          }
        };
        await Promise.all(Array.from({ length: Math.min(6, wanted.length) }, worker));
      }
      set("log", "pass", fmt(txs.length) + " transactions, " + fmt(wanted.length) + " proofs");
      await pause();

      // Replay, paced so the needle takes at least ~1.8 seconds round.
      const trees = {}, spent = {}, leaves = {}, roots = {};
      for (const d of DENOMINATIONS) { trees[d] = new Tree(); spent[d] = new Set(); leaves[d] = []; roots[d] = new Set(); }
      let badOpen = 0, badDouble = 0, badValue = 0, badPlace = 0, badCond = 0, inputs = 0, outputs = 0, running = 0, privateSpends = 0;
      ["open", "double", "value"].forEach((s) => set(s, "run"));
      const minMs = still ? 0 : 1800, start = performance.now();
      let n = 0;
      const replayOne = (t) => {
        let vin = 0, vout = 0, ok = true;
        const m = t.inputs.some((i) => i.zk) ? txDigest(t.kind, t.inputs, t.outputs, t.kind === "withdraw" && t.ln ? "ln:" + t.ln.hash + ":" + t.ln.msat : "") : null;
        t.inputs.forEach((i, k) => {
          inputs++;
          let c = ZERO32;
          if (i.cond !== undefined) {
            try {
              c = conditionHash(i.cond);
              if (canonical(JSON.parse(i.cond)) !== i.cond || !satisfied(JSON.parse(i.cond), i.wit, Math.floor(t.ts / 1000))) { badCond++; ok = false; }
            } catch { badCond++; ok = false; }
          }
          if (i.zk) {
            // a private spend: the root must be one this tree really had
            // before this transaction, and the proof must verify for exactly
            // this transaction
            privateSpends++;
            let good = roots[i.d] && roots[i.d].has(i.root) && i.c === c;
            if (good) { try { good = zk(JSON.stringify({ root: i.root, nf: i.nf, d: i.d, c, m }), proofs.get(t.id + ":" + k)); } catch { good = false; } }
            if (!good) { badOpen++; ok = false; }
          } else if (commitment(i.d, i.s, i.rho, c) !== leaves[i.d][i.index] || nullifier(i.s) !== i.nf) { badOpen++; ok = false; }
          if (spent[i.d].has(i.nf)) { badDouble++; ok = false; }
          spent[i.d].add(i.nf); vin += i.d;
        });
        for (const o of t.outputs) {
          outputs++;
          if (trees[o.d].append(o.cm) !== o.index) { badPlace++; ok = false; }
          roots[o.d].add(trees[o.d].root());
          leaves[o.d].push(o.cm); vout += o.d;
        }
        if (t.kind === "swap" && vin !== vout) { badValue++; ok = false; }
        if (t.kind === "faucet" && (vin !== 0 || vout > claim.rules.faucetMax)) { badValue++; ok = false; }
        if (t.kind === "burn" && vout !== 0) { badValue++; ok = false; }
        if (t.kind === "deposit" && (vin !== 0 || !t.ln || vout !== t.ln.sat)) { badValue++; ok = false; }
        if (t.kind === "withdraw" && (!t.ln || vin !== t.ln.msat / 1000 + t.ln.reserve + vout)) { badValue++; ok = false; }
        running += vout - vin;
        print(tapeLine(t, ok), !ok);
      };
      for (;;) {
        const elapsed = performance.now() - start;
        const target = txs.length === 0 ? 0 : Math.min(txs.length, Math.ceil(txs.length * Math.min(1, elapsed / Math.max(1, minMs))));
        timed(() => { while (n < target) replayOne(txs[n++]); });
        const sweep = Math.min(minMs ? elapsed / minMs : 1, txs.length ? n / txs.length : 1);
        med.plate({ sweep, alpha: 0.85 }); med.count(running);
        flush();
        set("open", "run", fmt(n) + " of " + fmt(txs.length) + " replayed");
        if (n >= txs.length && sweep >= 1) break;
        await frame();
      }
      set("open", badOpen || badPlace || badCond ? "fail" : "pass", fmt(inputs) + " spends checked, " + fmt(privateSpends) + " by proof");
      if (badOpen || badPlace) problems.push(badOpen + badPlace + " spends did not prove or open a real entry");
      if (badCond) problems.push(badCond + " spends did not meet their condition");
      await pause();
      set("double", badDouble ? "fail" : "pass", badDouble ? badDouble + " double spends" : "none found"); if (badDouble) problems.push(badDouble + " double spends");
      await pause();
      set("value", badValue ? "fail" : "pass", badValue ? badValue + " broke the rule" : fmt(txs.length) + " balanced"); if (badValue) problems.push(badValue + " transactions created value");
      await pause();

      set("roots", "run");
      const mine = {}; let badRoots = 0, supply = 0, turn = 0;
      timed(() => {
        for (const d of DENOMINATIONS) {
          mine[d] = { leaves: trees[d].count, spent: spent[d].size, root: trees[d].root() };
          supply += d * (mine[d].leaves - mine[d].spent);
          if (mine[d].spent > mine[d].leaves) turn++;
        }
      });
      $("#table").innerHTML = DENOMINATIONS.map((d) =>
        '<tr><td><b>' + d + "</b></td><td>" + fmt(mine[d].leaves) + "</td><td>" + fmt(mine[d].spent) +
        '</td><td class="hash" title="' + mine[d].root + '"></td><td class="hash" title="' + claim.trees[d].root + '"></td><td></td></tr>').join("");
      const trs = [...$("#table").children];
      DENOMINATIONS.forEach((d, k) => {
        decode(trs[k].children[3], short(mine[d].root, 10, 6), k * 90);
        decode(trs[k].children[4], short(claim.trees[d].root, 10, 6), k * 90 + 40);
      });
      await sleep(still ? 0 : DENOMINATIONS.length * 90 + 520);
      for (const [k, d] of DENOMINATIONS.entries()) {
        const ok = mine[d].root === claim.trees[d].root && mine[d].leaves === claim.trees[d].leaves && mine[d].spent === claim.trees[d].spent;
        if (!ok) badRoots++;
        trs[k].children[5].innerHTML = '<span class="tag ' + (ok ? "ok" : "no") + ' pressed">' + (ok ? "Match" : "Differs") + "</span>";
        med.tree(d, ok ? "ok" : "bad");
        await sleep(still ? 0 : 110);
      }
      set("roots", badRoots ? "fail" : "pass", badRoots ? badRoots + " trees differ" : DENOMINATIONS.length + " of " + DENOMINATIONS.length + " match"); if (badRoots) problems.push(badRoots + " tree roots differ");
      await pause();
      set("turnstile", turn ? "fail" : "pass", turn ? turn + " trees over" : "holds in every tree"); if (turn) problems.push("the turnstile is broken");
      await pause();
      const mySeal = seal(mine);
      const sealOk = mySeal === claim.seal;
      set("supply", supply === claim.supply && sealOk ? "pass" : "fail", "we count " + fmt(supply) + ", mint says " + fmt(claim.supply));
      if (supply !== claim.supply) problems.push("supply differs"); else if (!sealOk) problems.push("the seal differs");

      // Bring the traced plate into register with the mint's seal.
      audited = true;
      box.classList.remove("tracing");
      med.count(supply);
      await register(!problems.length);
      box.classList.add(problems.length ? "misregistered" : "registered");
      med.say(problems.length ? "out of register" : "in register");
      med.flash(!problems.length);
      $("#seal").setAttribute("aria-label", "The mint's seal, " + (problems.length ? "out of register with" : "in register with") + " the audit");

      const v = $("#verdict");
      if (problems.length) {
        v.textContent = "The mint's numbers are wrong."; v.classList.add("fail", "show");
        $("#detail").textContent = problems.join("; ") + ".";
      } else {
        v.textContent = "Everything adds up."; v.classList.add("pass", "show");
        $("#detail").textContent = "Your browser replayed " + fmt(txs.length) + " transactions, " + fmt(outputs) + " sealed notes and " + fmt(inputs) +
          " spends (" + fmt(privateSpends) + " verified by zero-knowledge proof) in " + (work < 10 ? "under 0.01" : (work / 1000).toFixed(2)) + " seconds of checking, and reached the same seal as the mint: " + mySeal + ".";
      }
    } catch (err) {
      box.classList.remove("tracing"); med.plate(null); med.count(null); med.say("in circulation");
      $("#verdict").textContent = "The audit could not finish."; $("#verdict").classList.add("fail", "show");
      $("#detail").textContent = err.message;
    }
    btn.disabled = false; btn.textContent = "Run it again";
    try { localStorage.setItem(LAST, JSON.stringify({ at: Date.now(), ok: !$("#verdict").classList.contains("fail") })); } catch {}
  }

  // Run by itself on a first visit, and after that at most once every 15
  // minutes, so reloading the page does not download the whole log again.
  // It starts only once the page is in front, and a very long log waits for
  // a press of the button.
  let last = null;
  try { last = JSON.parse(localStorage.getItem(LAST) || "null"); } catch {}
  const forced = new URLSearchParams(location.search).has("run");
  if (forced || !last || Date.now() - last.at > GAP) {
    const go = () => setTimeout(() => run(true), still ? 0 : 650);
    if (document.visibilityState === "visible") go();
    else document.addEventListener("visibilitychange", function once() {
      if (document.visibilityState !== "visible") return;
      document.removeEventListener("visibilitychange", once); go();
    });
  } else {
    const mins = Math.max(1, Math.round((Date.now() - last.at) / 60000));
    $("#detail").textContent = "This browser audited the mint " + mins + (mins === 1 ? " minute" : " minutes") + " ago" +
      (last.ok ? " and everything added up." : " and found a problem.") + " Run it again to check the newest transactions.";
  }
}
