// The widget builder: pick or open a tip jar, choose a style, copy one line.
import { $, $$, fmt, initChrome, progressText } from "./ui.js";
import { purse, onChange, createJar, getJar, topUpJar, watch, setProgress } from "./purse.js";

const ORIGIN = location.origin;
const opts = { style: "card", theme: "paper" };
let jarId = null;

function frame(params, fid) {
  const q = new URLSearchParams({ ...params, fid });
  const f = document.createElement("iframe");
  f.src = "/embed/tip/?" + q.toString();
  f.title = "Tip widget preview";
  f.style.cssText = "border:0;background:transparent;width:" + (params.style === "note" ? 480 : params.style === "button" ? 220 : 340) + "px;height:" + (params.style === "button" ? 70 : 300) + "px;max-width:100%;transition:height .25s ease,width .25s ease";
  f.dataset.fid = fid;
  return f;
}
// iframes tell us their size
window.addEventListener("message", (e) => {
  if (e.origin !== ORIGIN || !e.data || e.data.zapping !== "size") return;
  const f = document.querySelector('iframe[data-fid="' + e.data.fid + '"]');
  if (f) { f.style.width = Math.min(560, e.data.width) + "px"; f.style.height = Math.min(900, e.data.height) + "px"; }
  if (e.data.zapping === "tipped") watch();
});

const amounts = () => $("#amounts").value.split(",").map((x) => Math.floor(Number(x.trim()))).filter((x) => x >= 1 && x <= 100000).slice(0, 5).join(",") || "21,100,500,1000";
const params = () => ({ jar: jarId || "", style: opts.style, theme: opts.theme, amounts: amounts(), label: $("#label").value.trim() || "Tip in sats" });

function code() {
  const p = params();
  const attrs = ['src="' + ORIGIN + '/embed.js"', 'data-jar="' + p.jar + '"', 'data-style="' + p.style + '"'];
  if (p.theme !== "paper") attrs.push('data-theme="' + p.theme + '"');
  if (p.amounts !== "21,100,500,1000") attrs.push('data-amounts="' + p.amounts + '"');
  if (p.style === "button" && p.label !== "Tip in sats") attrs.push('data-label="' + p.label.replace(/"/g, "&quot;") + '"');
  return "<script " + attrs.join(" ") + " async></script>";
}
function frameCode() {
  const p = params();
  const q = new URLSearchParams({ jar: p.jar, style: p.style, theme: p.theme, amounts: p.amounts, label: p.label });
  const w = p.style === "note" ? 480 : p.style === "button" ? 300 : 340, h = p.style === "button" ? 460 : p.style === "note" ? 380 : 470;
  return '<iframe src="' + ORIGIN + "/embed/tip/?" + q.toString() + '" title="Tip with Lightning" width="' + w + '" height="' + h + '" style="border:0;max-width:100%" loading="lazy"></iframe>';
}

let previewTimer = null;
function preview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => {
    const box = $("#preview");
    box.innerHTML = "";
    if (!jarId) { box.innerHTML = '<p class="muted">Open a jar to see your widget here.</p>'; $("#code").value = ""; return; }
    box.classList.toggle("dark", opts.theme === "ink");
    box.append(frame(params(), "preview"));
    $("#code").value = code();
  }, 250);
}

function jars() {
  const sel = $("#jarpick");
  sel.innerHTML = "";
  for (const j of purse.jars) { const o = document.createElement("option"); o.value = j.id; o.textContent = j.title + " · " + j.id.slice(0, 8); sel.append(o); }
  const o = document.createElement("option"); o.value = ""; o.textContent = "A new jar…"; sel.append(o);
  sel.value = jarId || (purse.jars[0] ? purse.jars[0].id : "");
  jarId = sel.value || null;
  $("#newjar").hidden = !!jarId; $("#mkjar").hidden = !!jarId;
}

async function received() {
  if (!jarId) { $("#received").textContent = ""; return; }
  try {
    const j = await getJar(jarId);
    $("#received").textContent = "Tipped into this jar so far: " + fmt(j.received.amount) + " sats, in " + j.received.count + (j.received.count === 1 ? " envelope" : " envelopes") + ". " + j.free.length + " envelopes ready for the next tips.";
    const mine = purse.jars.find((x) => x.id === jarId);
    if (mine) topUpJar(mine).catch(() => {});
  } catch { /* next time */ }
}

export function start() {
  initChrome();
  setProgress((p) => { $("#status").textContent = progressText(p); });

  // the hero: all three styles, in preview mode
  const stage = $("#stage");
  [["note", "paper"], ["card", "ink"], ["button", "paper"]].forEach(([style, theme], i) => {
    const f = frame({ demo: "1", style, theme, title: "Buy me a coffee" }, "stage" + i);
    f.className = "stage-" + style;
    stage.append(f);
  });

  jars();
  $("#jarpick").addEventListener("change", () => { jarId = $("#jarpick").value || null; $("#newjar").hidden = !!jarId; $("#mkjar").hidden = !!jarId; preview(); received(); });
  $("#mkjar").addEventListener("click", async () => {
    $("#mkjar").disabled = true;
    try { const j = await createJar($("#jartitle").value); jarId = j.id; jars(); preview(); received(); $("#status").textContent = "Jar open."; }
    catch (err) { $("#status").textContent = err.message; }
    $("#mkjar").disabled = false;
  });
  $$("[data-style]").forEach((b) => b.addEventListener("click", () => { opts.style = b.dataset.style; $$("[data-style]").forEach((x) => { x.classList.toggle("on", x === b); x.setAttribute("aria-checked", String(x === b)); }); preview(); }));
  $$("[data-theme]").forEach((b) => b.addEventListener("click", () => { opts.theme = b.dataset.theme; $$("[data-theme]").forEach((x) => { x.classList.toggle("on", x === b); x.setAttribute("aria-checked", String(x === b)); }); preview(); }));
  $("#amounts").addEventListener("input", preview);
  $("#label").addEventListener("input", preview);
  const copier = (btn, text) => btn.addEventListener("click", async () => { try { await navigator.clipboard.writeText(text()); const t = btn.textContent; btn.textContent = "Copied"; setTimeout(() => (btn.textContent = t), 1400); } catch { $("#code").select(); } });
  copier($("#copy"), code); copier($("#copyframe"), frameCode);
  onChange(() => received());
  preview(); received();
  setInterval(() => { if (!document.hidden) { received(); watch(); } }, 8000);
}
