// The gift page: /gift/#lucky=…, #riddle=… or #pocket=…. Each link carries
// notes; opening one swaps them into fresh notes only this browser can open.
import { $, fmt, initChrome, progressText } from "./ui.js";
import { onChange, balance, setProgress, readGift, luckyLeft, openLucky, solveRiddle, openPocket, mintNow, watch } from "./purse.js";
import { engrave } from "./guilloche.js";
import { sha256, utf8, hex } from "./core.js";

let busy = false;
function inked(text, cls) {
  const v = $("#verdict");
  v.textContent = text; v.className = "verdict " + (cls || ""); void v.offsetWidth; v.classList.add("show");
}
async function run(fn) {
  if (busy) return;
  busy = true;
  try { return await fn(); }
  catch (err) { inked(err.message, "fail"); }
  finally { busy = false; $("#status").textContent = ""; }
}
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

// ------------------------------------------------------------ lucky envelope
async function lucky(t) {
  $("#kind").textContent = "A lucky envelope · " + fmt(t.t) + " sats in " + t.n.length + " shares";
  $("#title").innerHTML = "Someone left you <em>an envelope.</em>";
  const body = $("#body");
  if (t.m) body.append(el("p", "lede", "“" + t.m + "”"));
  const grid = el("div", "envelopes-grid"); body.append(grid);
  const draw = (left) => {
    grid.innerHTML = "";
    const leftSet = new Set(left.map((n) => n.s));
    for (const n of t.n) { const e = el("span", "env" + (leftSet.has(n.s) ? "" : " taken")); e.title = leftSet.has(n.s) ? "Still sealed" : "Taken"; grid.append(e); }
    $("#count").textContent = left.length + " of " + t.n.length + " left";
  };
  const count = el("p", "serial", ""); count.id = "count"; body.append(count);
  const btn = el("button", "btn", "Open one"); btn.type = "button";
  body.append(btn);
  const refresh = async () => { try { const left = await luckyLeft(t.n); draw(left); btn.disabled = !left.length; } catch { /* later */ } };
  btn.addEventListener("click", () => run(async () => {
    const r = await openLucky(t.n);
    inked("You caught " + fmt(r.got) + " sats.", "pass");
    refresh();
  }));
  refresh(); setInterval(() => { if (!document.hidden) refresh(); }, 4000);
}

// ------------------------------------------------------------ riddle
function riddle(t) {
  const total = t.n.reduce((n, x) => n + x.d, 0);
  $("#kind").textContent = "A riddle · " + fmt(total) + " sats behind it";
  $("#title").innerHTML = "Answer it, <em>take it.</em>";
  const q = el("blockquote", "riddle", t.q); $("#body").append(q);
  const form = el("form", "stack");
  form.innerHTML = '<div class="field"><label for="answer">Your answer</label><input id="answer" autocomplete="off" required maxlength="120"></div><div class="row"><button class="btn">Try it</button></div>';
  form.append(el("p", "muted", "The answer is checked by the mint against a hash sealed into the notes. A wrong answer costs nothing; the first right one takes everything."));
  $("#body").append(form);
  form.addEventListener("submit", (e) => { e.preventDefault(); run(async () => { const got = await solveRiddle(t, $("#answer").value); inked("Right. " + fmt(got) + " sats are yours.", "pass"); form.querySelector("button").disabled = true; }); });
}

// ------------------------------------------------------------ pocket money
function pocket(t) {
  const each = t.n[0].d;
  $("#kind").textContent = "Pocket money · " + fmt(each) + " sats a week, " + t.n.length + " weeks";
  $("#title").innerHTML = "One opens <em>each week.</em>";
  const cal = el("div", "pocket-cal"); $("#body").append(cal);
  const opened = new Set(JSON.parse(localStorage.getItem("zapping.pocket.opened") || "[]"));
  const draw = () => {
    cal.innerHTML = "";
    t.n.forEach((n, k) => {
      const left = n.after - mintNow();
      const cell = el("button", "week" + (opened.has(n.s) ? " done" : left > 0 ? " locked" : " ready"));
      cell.type = "button";
      cell.append(el("b", "", "Week " + (k + 1)), el("span", "", opened.has(n.s) ? "Opened" : left > 0 ? countdown(left) : "Open it"), el("i", "", fmt(n.d) + " sats"));
      cell.addEventListener("click", () => run(async () => {
        const got = await openPocket(t, k);
        opened.add(n.s); localStorage.setItem("zapping.pocket.opened", JSON.stringify([...opened]));
        inked("+" + fmt(got) + " sats.", "pass"); draw();
      }));
      cal.append(cell);
    });
  };
  draw(); setInterval(draw, 1000);
  $("#body").append(el("p", "muted", "Each note was sealed with a condition: this link's key, and a date. The mint refuses it before the date, whoever asks."));
}
function countdown(s) {
  if (s > 86400) return "in " + Math.ceil(s / 86400) + " days";
  if (s > 3600) return "in " + Math.ceil(s / 3600) + " h";
  if (s > 60) return "in " + Math.ceil(s / 60) + " min";
  return "in " + s + " s";
}

export function start() {
  initChrome();
  const bal = () => { $("#bal").textContent = fmt(balance()); };
  onChange(bal); bal();
  setProgress((p) => { $("#status").textContent = progressText(p); });
  const h = location.hash;
  const m = h.match(/^#(lucky|riddle|pocket)=(.+)$/);
  if (!m) { $("#title").textContent = "There is no gift in this link."; return; }
  let t;
  try { t = readGift(m[2]); } catch { $("#title").textContent = "This link is damaged."; return; }
  requestAnimationFrame(() => engrave($("#art"), hex(sha256(utf8(m[2].slice(0, 64))))));
  if (m[1] === "lucky") lucky(t);
  else if (m[1] === "riddle") riddle(t);
  else pocket(t);
  setInterval(() => { if (!document.hidden && !busy) watch(); }, 6000);
}
