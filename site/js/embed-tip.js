// A tip widget for other people's websites, shown in an iframe from
// zapp.ing. Visitors tip from any Lightning wallet: the mint makes an
// invoice, holds envelopes from the owner's jar for it, and fills them the
// moment it is paid. Only the jar's owner can open those envelopes.
//
//   /embed/tip/?jar=<id>&style=button|card|note&theme=paper|ink&amounts=21,100,500,1000&label=…
import { qr, fmt, postQuote, getJSON } from "./ui.js";
import { sha256, utf8, hex, DENOMINATIONS } from "./core.js";
import { bands, engrave } from "./guilloche.js";

const P = new URLSearchParams(location.search);
const jarId = (P.get("jar") || "").replace(/[^0-9a-f]/g, "").slice(0, 20) || (P.get("demo") === "1" ? "5a4b3c2d1e0f9a8b7c6d" : "");
const style = ["button", "card", "note"].includes(P.get("style")) ? P.get("style") : "card";
const theme = P.get("theme") === "ink" ? "ink" : "paper";
const amounts = (P.get("amounts") || "21,100,500,1000").split(",").map((x) => Math.floor(Number(x))).filter((x) => x >= 1 && x <= 100000).slice(0, 5);
const label = (P.get("label") || "Tip in sats").slice(0, 32);
const frameId = P.get("fid") || "";
// A preview with no jar behind it, for showing the styles.
const demo = P.get("demo") === "1";
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
const art = hex(sha256(utf8("zap/jar|" + jarId)));
const W = document.getElementById("w");
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const short = (n) => (n >= 1000 && n % 1000 === 0 ? n / 1000 + "k" : fmt(n));

let jar = null, open = style !== "button", view = "home", quote = null, poll = null, paid = 0;

// Tell the page around us how big we want to be. The width asked for never
// depends on the frame's own width: the host may give us less (the frame
// has max-width:100%) and the widget then shrinks to fit, but asking for
// the width we were given would shrink the frame a little on every round.
// The height is what we really take at the width we got.
const GAP = 12; // room for the drop shadow
function want() {
  if (style === "note") return 460;
  if (style === "card") return 320;
  const pill = W.querySelector(".pill");
  return Math.max(pill ? pill.offsetWidth : 200, open ? 280 : 0);
}
function size() {
  const r = W.getBoundingClientRect();
  parent.postMessage({ zapping: "size", fid: frameId, width: want() + GAP, height: Math.ceil(r.height) + GAP }, "*");
}
new ResizeObserver(size).observe(W);

// Can the jar take this amount right now? (Same rule as the mint.)
function fillable(amount) {
  if (!jar) return false;
  const pool = {};
  for (const e of jar.free) pool[e.d] = (pool[e.d] || 0) + 1;
  const take = (d) => { if (pool[d] > 0) { pool[d]--; return true; } return d > 1 && take(d / 2) && take(d / 2); };
  let rest = amount;
  for (let i = DENOMINATIONS.length - 1; i >= 0; i--) { const d = DENOMINATIONS[i]; while (rest >= d) { if (!take(d)) return false; rest -= d; } }
  return true;
}

// ------------------------------------------------------------ engravings
function rosette(canvas, spin) {
  const dpr = Math.min(2, devicePixelRatio || 1);
  const draw = (t) => {
    const w = canvas.clientWidth * dpr, h = canvas.clientHeight * dpr;
    if (!w) return;
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext("2d");
    const g = ctx.createLinearGradient(0, 0, w, h);
    [["#ff4d9d", 0], ["#ffb23e", 0.3], ["#1fd3a6", 0.55], ["#7c5cff", 0.8], ["#ff4d9d", 1]].forEach(([c, a]) => g.addColorStop(a, c));
    ctx.strokeStyle = g; ctx.lineWidth = Math.max(1, w / 26);
    const R = w * 0.3, A = w * 0.07, n = 7, strands = 3, cx = w / 2, cy = h / 2;
    for (let j = 0; j < strands; j++) {
      ctx.beginPath();
      for (let i = 0; i <= 240; i++) {
        const th = (i / 240) * Math.PI * 2, r = R + A * Math.cos(n * th + j * (Math.PI / strands) + t);
        const x = cx + r * Math.cos(th), y = cy + r * Math.sin(th);
        if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      }
      ctx.stroke();
    }
  };
  if (!spin || still) { requestAnimationFrame(() => draw(0)); return; }
  const loop = (now) => { if (!canvas.isConnected) return; draw(now / 1600); requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
}
// a band of foil guilloché drawn from the jar's hash
function band(canvas) {
  const dpr = Math.min(2, devicePixelRatio || 1);
  const draw = (t) => {
    const w = canvas.clientWidth * dpr, h = canvas.clientHeight * dpr;
    if (!w) return;
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext("2d");
    const g = ctx.createLinearGradient(0, 0, w, 0);
    [["#ff4d9d", 0], ["#ffb23e", 0.3], ["#1fd3a6", 0.55], ["#7c5cff", 0.8], ["#ff4d9d", 1]].forEach(([c, a]) => g.addColorStop(a, c));
    ctx.lineWidth = 0.8 * dpr;
    bands(art, 3).forEach((b, k) => {
      ctx.strokeStyle = g; ctx.globalAlpha = 0.5 - k * 0.1;
      for (let j = 0; j < b.strands; j++) {
        ctx.beginPath();
        for (let x = 0; x <= w; x += 3 * dpr) {
          const th = (x / w) * Math.PI * 2;
          const y = h * (0.28 + k * 0.17) + h * 0.12 * Math.sin(b.n * th * 0.5 + b.phi + j * (Math.PI / b.strands) + t) + h * 0.04 * Math.cos(b.m * th + t * 0.6);
          if (x) ctx.lineTo(x, y); else ctx.moveTo(x, y);
        }
        ctx.stroke();
      }
    });
    ctx.globalAlpha = 1;
  };
  if (still) { requestAnimationFrame(() => draw(0)); return; }
  let last = 0;
  const loop = (now) => { if (!canvas.isConnected) return; if (now - last > 40) { last = now; draw(now / 3000); } requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
}

// ------------------------------------------------------------ the parts every variant shares
function amountRow() {
  const row = el("div", "amounts");
  for (const a of amounts) {
    const b = el("button", "amt");
    b.type = "button";
    b.innerHTML = "<b></b>sats";
    b.querySelector("b").textContent = short(a);
    b.disabled = !fillable(a);
    b.title = b.disabled ? "The jar has no envelopes for this amount right now" : "Tip " + fmt(a) + " sats with Lightning";
    b.addEventListener("click", () => tip(a));
    row.append(b);
  }
  return row;
}
function zappingLink() {
  const a = el("a", "link", "or tip from a Zapping wallet");
  a.href = "https://zapp.ing/tip/#" + jarId; a.target = "_blank"; a.rel = "noopener";
  return a;
}
function payView() {
  const box = el("div", "pay");
  if (!quote) { box.append(el("p", "state wait", "Making the invoice…")); return box; }
  const q = el("div", "qr");
  qr("lightning:" + quote.bolt11.toUpperCase(), 3).then((svg) => { q.innerHTML = svg; });
  const state = el("p", "state wait", "Waiting for " + fmt(quote.amount) + " sats");
  state.id = "paystate";
  const row = el("div", "row");
  const openW = el("a", "primary", "Open wallet"); openW.href = "lightning:" + quote.bolt11; openW.target = "_top";
  const copy = el("button", "amt", "Copy"); copy.type = "button";
  copy.addEventListener("click", async () => { try { await navigator.clipboard.writeText(quote.bolt11); copy.textContent = "Copied"; } catch { copy.textContent = "Select it"; } setTimeout(() => (copy.textContent = "Copy"), 1400); });
  const back = el("button", "link", "Back"); back.type = "button";
  back.addEventListener("click", () => { stop(); view = "home"; quote = null; render(); });
  row.append(openW, copy);
  box.append(q, state, row, el("p", "serial", "Any Lightning wallet on Mutinynet · test sats"), back);
  return box;
}
function thanksView() {
  const box = el("div", "thanks");
  box.append(el("span", "burst"));
  const big = el("div", "big"); big.textContent = fmt(paid); big.append(el("small", "", "sats"));
  const again = el("button", "link", "Tip again"); again.type = "button";
  again.addEventListener("click", () => { view = "home"; quote = null; load().then(render); });
  box.append(big, el("p", "", "Thank you. Your tip is sealed into envelopes only " + (jar ? "“" + jar.title + "”" : "the owner") + " can open."), again);
  return box;
}
function errorView(text) {
  const box = el("div", "pay");
  box.append(el("p", "state", text));
  const back = el("button", "link", "Back"); back.type = "button";
  back.addEventListener("click", () => { view = "home"; quote = null; render(); });
  box.append(back);
  return box;
}
function inner() {
  if (view === "pay") return payView();
  if (view === "thanks") return thanksView();
  if (view.startsWith("error:")) return errorView(view.slice(6));
  return null;
}

// ------------------------------------------------------------ the three variants
function renderButton() {
  const wrap = el("div", "v-button");
  const pill = el("button", "pill"); pill.type = "button";
  const c = el("canvas"); pill.append(c, el("b", "", label), el("span", "", "Lightning"));
  pill.addEventListener("click", () => { open = !open; if (!open) { stop(); view = "home"; quote = null; } render(); });
  wrap.append(pill);
  requestAnimationFrame(() => rosette(c, true));
  if (open) {
    const panel = el("div", "panel");
    panel.append(el("i", "thread"));
    const body = inner();
    if (body) panel.append(body);
    else panel.append(el("p", "serial", jar ? "Tip “" + jar.title + "”" : "Tip jar"), amountRow(), zappingLink());
    wrap.append(panel);
  }
  return wrap;
}
function renderCard() {
  const wrap = el("div", "v-card");
  const card = el("div", "card");
  const top = el("div", "art"); const c = el("canvas"); top.append(c);
  const who = el("div", "who"); who.append(el("p", "serial", "Tip jar · Lightning"), el("h1", "", jar ? jar.title : "Tip jar"));
  top.append(who); card.append(el("i", "thread"), top);
  const body = el("div", "body");
  const inside = inner();
  if (inside) body.append(inside);
  else {
    body.append(amountRow());
    const foot = el("div", "foot"); foot.append(zappingLink(), el("span", "serial", "zapp.ing"));
    body.append(foot);
  }
  card.append(body); wrap.append(card);
  requestAnimationFrame(() => band(c));
  return wrap;
}
function renderNote() {
  const wrap = el("div", "v-note");
  const note = el("div", "note");
  const c = el("canvas"); note.append(c, el("i", "thread"));
  const face = el("div", "face");
  const inside = inner();
  if (inside) face.append(inside);
  else {
    const head = el("div");
    head.append(el("p", "sn", "№ " + jarId.slice(0, 10).toUpperCase()), el("h1", "", jar ? jar.title : "Tip jar"));
    face.append(head, amountRow(), zappingLink());
  }
  const seal = el("div", "seal");
  const mark = el("canvas", "mark");
  seal.append(mark, el("span", "u", label), el("span", "serial", "Lightning"));
  requestAnimationFrame(() => rosette(mark, true));
  note.append(face, seal);
  const micro = el("div", "micro", ("zapping · keyless · hash-only · " + jarId + " · ").repeat(6));
  note.append(micro);
  wrap.append(note);
  requestAnimationFrame(() => engrave(c, art));
  return wrap;
}

function render() {
  W.className = "w " + theme;
  W.innerHTML = "";
  if (!jarId && !demo) { W.append(errorView("This widget needs a jar id.")); return; }
  W.append(style === "button" ? renderButton() : style === "note" ? renderNote() : renderCard());
  size();
}

// ------------------------------------------------------------ tipping
function stop() { clearInterval(poll); poll = null; }
async function tip(amount) {
  if (demo) { view = "error:This is a preview. Open a jar below to make it real."; render(); return; }
  view = "pay"; quote = null; render();
  try {
    const q = await postQuote({ kind: "quote", amount, jar: jarId }, 14, null);
    quote = { id: q.id, bolt11: q.bolt11, amount };
    render();
    stop();
    poll = setInterval(async () => {
      try {
        const st = await getJSON("/api/quote?id=" + quote.id);
        if (st.state === "issued") { stop(); paid = st.credited || amount; view = "thanks"; render(); parent.postMessage({ zapping: "tipped", fid: frameId, amount: paid }, "*"); }
        else if (st.state === "paid") { const s = document.getElementById("paystate"); if (s) s.textContent = "Paid · sealing…"; }
        else if (st.state === "expired") { stop(); view = "error:The invoice expired. Try again."; render(); }
      } catch { /* next time */ }
    }, 2000);
  } catch (err) { view = "error:" + err.message; render(); }
}

async function load() {
  if (demo) { jar = { title: P.get("title") || "Buy me a coffee", free: DENOMINATIONS.slice(0, 12).flatMap((d) => [{ d }, { d }, { d }]) }; return; }
  try { jar = await getJSON("/api/jar?id=" + jarId); } catch { jar = null; }
}

export async function start() {
  render();
  await load();
  if (!jar && jarId) { view = "error:There is no tip jar with this id."; }
  render();
  setInterval(() => { if (view === "home" && !document.hidden) load().then(() => { if (view === "home") render(); }); }, 30000);
}
