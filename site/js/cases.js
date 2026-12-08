// The use-case demos. Each runs against the live mint with this browser's
// wallet (purse.js).
import { $, $$, fmt, qr, initChrome, progressText } from "./ui.js";
import {
  purse, onChange, balance, charityBalance, faucet, setProgress, say, mintNow,
  createJar, getJar, makeCode, getCode, watch, lockDeposit, release, spendDeposit,
  makeLucky, luckyLeft, lockRiddle, makeAllowance, handOver,
} from "./purse.js";
import { engrave } from "./guilloche.js";
import { sha256, utf8, hex, nullifier } from "./core.js";

const copyBtn = (btn, text) => btn.addEventListener("click", async () => { try { await navigator.clipboard.writeText(text()); const t = btn.textContent; btn.textContent = "Copied"; setTimeout(() => (btn.textContent = t), 1400); } catch { /* ignore */ } });

let busy = false;
async function run(btn, fn) {
  if (busy) return;
  busy = true; if (btn) btn.disabled = true;
  try { return await fn(); }
  catch (err) { $("#status").textContent = err.message; say("Refused", err.message, true); }
  finally { busy = false; if (btn) btn.disabled = false; setTimeout(() => { if (!busy) $("#status").textContent = ""; }, 4000); }
}
function inked(el, text, cls) {
  el.textContent = text;
  el.className = "verdict " + (cls || "");
  void el.offsetWidth;
  el.classList.add("show");
}

export function start() {
  initChrome();
  const bal = () => { $("#bal").textContent = fmt(balance()); $("#charbal").textContent = fmt(charityBalance()); };
  onChange(bal); bal();
  setProgress((p) => { $("#status").textContent = progressText(p); });
  $("#faucet").addEventListener("click", (e) => run(e.currentTarget, () => faucet(21)));

  // ------------------------------------------------------------ 1. tip jar
  let jar = null, jarSeen = 0;
  $("#mkjar").addEventListener("click", (e) => run(e.currentTarget, async () => {
    jar = await createJar($("#jartitle").value);
    const f = document.createElement("iframe");
    f.src = "/embed/tip/?jar=" + jar.id + "&style=card&fid=casejar"; f.title = "Tip widget"; f.dataset.fid = "casejar";
    f.style.cssText = "border:0;width:340px;max-width:100%;height:300px;background:transparent";
    $("#jarframe").innerHTML = ""; $("#jarframe").append(f);
    $("#jarlink").href = jar.link;
    $("#jarout").hidden = false;
    jarSeen = 0; $("#jarrecv").textContent = "0";
  }));
  window.addEventListener("message", (e) => {
    if (e.origin !== location.origin || !e.data || e.data.zapping !== "size") return;
    const f = document.querySelector('iframe[data-fid="' + e.data.fid + '"]');
    if (f) { f.style.width = Math.min(560, e.data.width) + "px"; f.style.height = Math.min(900, e.data.height) + "px"; }
  });
  setInterval(async () => {
    if (!jar || document.hidden) return;
    try {
      const j = await getJar(jar.id);
      if (j.received.amount !== jarSeen) {
        jarSeen = j.received.amount;
        $("#jarrecv").textContent = fmt(jarSeen);
        $("#jarrecv").classList.remove("bump"); void $("#jarrecv").offsetWidth; $("#jarrecv").classList.add("bump");
        watch();
      }
    } catch { /* next time */ }
  }, 2500);

  // ------------------------------------------------------------ 2. café
  let cafe = null;
  $("#mkcoffee").addEventListener("click", (e) => run(e.currentTarget, async () => {
    const price = Math.floor(Number($("#price").value));
    const item = $("#item").value.trim() || "Coffee";
    cafe = await makeCode(price, item);
    $("#coffeeqr").innerHTML = await qr(cafe.link);
    $("#coffeelink").href = cafe.link;
    $("#coffeememo").textContent = item + " · " + fmt(price);
    $("#coffeestate").textContent = "Waiting…"; $("#coffeestate").className = "verdict";
    $("#coffeehelp").textContent = "Code " + cafe.id + ". Scan it with your phone to pay.";
    $("#coffeeout").hidden = false;
  }));
  setInterval(async () => {
    if (!cafe || cafe.done || document.hidden) return;
    try {
      const q = await getCode(cafe.id);
      if (q.complete) { cafe.done = true; inked($("#coffeestate"), "Paid.", "pass"); $("#coffeehelp").textContent = "The notes are already in this browser's wallet. Nobody can take them back."; watch(); }
      else if (q.paid) $("#coffeestate").textContent = q.paid + " of " + q.outs.length + " filled…";
    } catch { /* next time */ }
  }, 1500);

  // ------------------------------------------------------------ 3. friend
  const share = () => {
    const bill = Math.max(2, Math.floor(Number($("#bill").value) || 0)), people = Math.max(2, Math.floor(Number($("#people").value) || 0));
    const each = Math.max(1, Math.round(bill / people));
    $("#share").textContent = "Each pays " + fmt(each);
    return each;
  };
  $("#bill").addEventListener("input", share); $("#people").addEventListener("input", share); share();
  let friend = null;
  $("#mkshare").addEventListener("click", (e) => run(e.currentTarget, async () => {
    friend = await makeCode(share(), "your share of lunch");
    $("#friendlink").value = friend.link; $("#friendopen").href = friend.link;
    $("#friendstate").textContent = "Not paid yet."; $("#friendstate").className = "verdict";
    $("#friendout").hidden = false;
  }));
  $("#friendcopy").addEventListener("click", async () => { try { await navigator.clipboard.writeText($("#friendlink").value); $("#friendcopy").textContent = "Copied"; setTimeout(() => ($("#friendcopy").textContent = "Copy link"), 1400); } catch { $("#friendlink").select(); } });
  setInterval(async () => {
    if (!friend || friend.done || document.hidden) return;
    try { const q = await getCode(friend.id); if (q.complete) { friend.done = true; inked($("#friendstate"), "Paid back.", "pass"); watch(); } } catch { /* next time */ }
  }, 2000);

  // ------------------------------------------------------------ 2. lucky envelope
  let lucky = null;
  $("#mklucky").addEventListener("click", (e) => run(e.currentTarget, async () => {
    lucky = await makeLucky(Math.floor(Number($("#luckytotal").value)), Math.floor(Number($("#luckyshares").value)), $("#luckymemo").value);
    $("#luckyqr").innerHTML = await qr(lucky.link);
    $("#luckyopen").href = lucky.link;
    $("#luckyout").hidden = false;
    drawLucky(lucky.notes);
  }));
  copyBtn($("#luckycopy"), () => (lucky ? lucky.link : ""));
  function drawLucky(left) {
    const g = $("#luckygrid"); g.innerHTML = "";
    const keep = new Set(left.map((n) => n.s));
    for (const n of lucky.notes) { const s = document.createElement("span"); s.className = "env" + (keep.has(n.s) ? "" : " taken"); g.append(s); }
    $("#luckyleft").textContent = left.length + " of " + lucky.notes.length + " shares left · " + lucky.notes.map((n) => n.d).join(" · ") + " sats";
  }
  setInterval(async () => { if (!lucky || document.hidden) return; try { drawLucky(await luckyLeft(lucky.notes)); } catch { /* later */ } }, 3000);

  // ------------------------------------------------------------ 3. riddle
  let riddle = null;
  $("#mkriddle").addEventListener("click", (e) => run(e.currentTarget, async () => {
    riddle = await lockRiddle(Math.floor(Number($("#ramt").value)), $("#rq").value, $("#ra").value);
    $("#riddleqr").innerHTML = await qr(riddle.link);
    $("#riddleopen").href = riddle.link;
    $("#riddlestate").textContent = "Locked."; $("#riddlestate").className = "verdict";
    $("#riddleout").hidden = false;
  }));
  copyBtn($("#riddlecopy"), () => (riddle ? riddle.link : ""));
  setInterval(async () => {
    if (!riddle || riddle.done || document.hidden) return;
    try {
      const r = await (await fetch("/api/spent?nf=" + riddle.notes.map((n) => nullifier(n.s)).join(","))).json();
      if (r.spent && r.spent.length) { riddle.done = true; inked($("#riddlestate"), "Solved.", "pass"); }
    } catch { /* later */ }
  }, 3000);

  // ------------------------------------------------------------ 5. pocket money
  let pocketLink = "";
  $("#mkpocket").addEventListener("click", (e) => run(e.currentTarget, async () => {
    const each = Number($("#peach").value), weeks = Number($("#pweeks").value), every = Number($("#pevery").value);
    const a = await makeAllowance(each, weeks, every);
    pocketLink = a.link;
    $("#pocketqr").innerHTML = await qr(a.link);
    $("#pocketopen").href = a.link;
    $("#pockettext").textContent = weeks + " notes of " + fmt(each) + " sats, one opening every " + $("#pevery").selectedOptions[0].textContent + ". Open the link: the first is locked until its time comes, and the mint refuses it until then.";
    $("#pocketout").hidden = false;
  }));
  copyBtn($("#pocketcopy"), () => pocketLink);

  // ------------------------------------------------------------ 6. paper cash
  $("#mkpaper").addEventListener("click", (e) => run(e.currentTarget, async () => {
    const amount = Math.floor(Number($("#pnamt").value));
    const link = await handOver(amount);
    $("#pnd").textContent = fmt(amount);
    $("#pnfortext").textContent = $("#pnfor").value || "Cash on paper";
    $("#pnqr").innerHTML = await qr(link, 4);
    $("#pnopen").href = link;
    $("#paperout").hidden = false;
    requestAnimationFrame(() => engrave($("#papernote canvas"), hex(sha256(utf8(link)))));
  }));
  $("#pnprint").addEventListener("click", () => window.print());

  // ------------------------------------------------------------ 8. deposit
  let dep = purse.deposits.find((d) => d.state === "locked") || null;
  const roles = () => {
    $("#roles").hidden = !dep;
    if (!dep) return;
    $("#condtext").textContent = JSON.stringify(JSON.parse(dep.cond), null, 2);
    const left = dep.after - mintNow();
    const over = dep.state !== "locked";
    $("#sendstate").textContent = dep.state === "refunded" ? "Refunded." : over ? "Gone to the charity." : left > 0 ? "Refund possible in " + left + " s." : "Refund time has passed.";
    $("#hoststate").textContent = dep.released ? "Released to the charity. Still cannot keep it." : "Can release it to the charity. Cannot keep it.";
    $("#charstate").textContent = dep.state === "slashed" ? "Collected." : dep.released ? "Released: the charity can collect now." : "Can collect only once the host releases it.";
    $("#release").disabled = over || dep.released;
    $$("[data-role]").forEach((b) => { b.disabled = over; });
  };
  $("#mkdep").addEventListener("click", (e) => run(e.currentTarget, async () => {
    dep = await lockDeposit(Number($("#depamt").value), Number($("#depwait").value));
    $("#depverdict").textContent = ""; roles();
  }));
  $("#release").addEventListener("click", () => { if (dep) { release(dep); roles(); } });
  $$("[data-role]").forEach((b) => b.addEventListener("click", (e) => run(e.currentTarget, async () => {
    const role = b.dataset.role;
    const r = await spendDeposit(dep, role);
    const who = { host: "Host", charity: "Charity", sender: "Sender" }[role];
    if (r.ok) inked($("#depverdict"), who + ": accepted.", "pass");
    else inked($("#depverdict"), who + ": refused by the mint.", "fail");
    roles();
  })));
  setInterval(roles, 1000); roles();
}
