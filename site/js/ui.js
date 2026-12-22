// Shared page chrome: the thread, the live pill, microprint, counters, and
// the calls to the mint.
import { solveStamp } from "./core.js";

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const fmt = (n) => Number(n).toLocaleString("en-US");
export const short = (h, a = 6, b = 4) => (h ? h.slice(0, a) + "…" + h.slice(-b) : "");
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Progress from the purse: a number is stamp work so far, text is a step.
export const progressText = (p) => (typeof p === "string" ? p : "Stamping: " + fmt(p) + " hashes…");

// ---------------------------------------------------------------- mint API
export async function getJSON(path) {
  const res = await fetch(path, { headers: { accept: "application/json" } });
  const data = await res.json().catch(() => ({ ok: false, error: "The mint did not answer in JSON." }));
  if (!res.ok || !data.ok) throw Object.assign(new Error(data.error || "The mint refused the request."), { status: res.status });
  return data;
}

// Solve the proof-of-work stamp in slices so the page keeps moving.
export async function stamp(text, bits, onProgress) {
  const started = performance.now();
  let nonce = 0, tries = 0;
  for (;;) {
    const found = solveStamp(text, bits, nonce, 12000);
    if (found >= 0) { tries += found - nonce + 1; return { nonce: found, tries, ms: performance.now() - started }; }
    nonce += 12000; tries += 12000;
    if (onProgress) onProgress(tries);
    await new Promise((r) => setTimeout(r, 0));
  }
}

// `extra` rides next to the stamped body: the spend proofs, which are bound
// to the body by the transaction digest instead of the stamp.
export async function postTx(body, bits, onProgress, extra) { return post("/api/tx", body, bits, onProgress, extra); }
export async function postBoard(body, bits, onProgress) { return post("/api/board", body, bits, onProgress); }
export async function postQuote(body, bits, onProgress) { return post("/api/quote", body, bits, onProgress); }

// A QR code as an SVG string, drawn in the page's ink.
let qrLib = null;
export async function qr(text, cell = 5) {
  if (!qrLib) qrLib = (await import("/vendor/qrcode.js")).default;
  const q = qrLib(0, "M");
  q.addData(text);
  q.make();
  return q.createSvgTag({ cellSize: cell, margin: 2, scalable: true }).replace(/fill="black"/g, 'fill="#1b1340"').replace(/fill="white"/g, 'fill="#f5f4fb"');
}

async function post(path, body, bits, onProgress, extra = {}) {
  const text = JSON.stringify(body);
  const work = await stamp(text, bits, onProgress);
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ body: text, nonce: work.nonce, ...extra }) });
  const data = await res.json().catch(() => ({ ok: false, error: "The mint did not answer in JSON." }));
  if (!res.ok || !data.ok) throw Object.assign(new Error(data.error || "The mint refused the request."), { status: res.status });
  return { ...data, work };
}

// ---------------------------------------------------------------- live state
let lastState = null;
const listeners = new Set();
export function onState(fn) { listeners.add(fn); if (lastState) fn(lastState); }
export function pushState(state) { lastState = state; listeners.forEach((fn) => fn(state)); }
export async function refresh() {
  try { pushState(await getJSON("/api/state")); return lastState; }
  catch (err) { $$(".live").forEach((el) => { el.classList.add("off"); el.lastChild.textContent = "Mint unreachable"; }); return null; }
}

const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// Large figures turn like the wheels of a meter; small ones just change.
function roll(el, to) {
  const text = fmt(to);
  const prev = el.dataset.v;
  el.dataset.v = to;
  if (still || !el.classList.contains("numeral")) { el.textContent = text; return; }
  el.setAttribute("aria-label", text);
  let wheels = el._wheels;
  if (!wheels || el._text === undefined || el._text.length !== text.length) {
    el.textContent = "";
    wheels = [];
    for (const ch of text) {
      if (ch >= "0" && ch <= "9") {
        const odo = document.createElement("span"); odo.className = "odo"; odo.setAttribute("aria-hidden", "true");
        const strip = document.createElement("span");
        for (let k = 0; k <= 9; k++) { const s = document.createElement("span"); s.textContent = k; strip.append(s); }
        odo.append(strip); el.append(odo); wheels.push(strip);
      } else {
        const sep = document.createElement("span"); sep.textContent = ch; sep.setAttribute("aria-hidden", "true"); el.append(sep); wheels.push(null);
      }
    }
    el._wheels = wheels;
  }
  el._text = text;
  const digits = [...text];
  requestAnimationFrame(() => {
    digits.forEach((ch, i) => {
      const strip = wheels[i];
      if (!strip) return;
      strip.style.transitionDelay = (digits.length - 1 - i) * 70 + "ms";
      strip.style.transform = "translateY(" + -Number(ch) * 1.04 + "em)";
    });
  });
  if (prev === undefined) return;
}

// One short line of microprint: the seal and the totals.
function microText(state) {
  return "seal " + state.seal + " · notes " + state.leaves + " · spent " + state.spent + " · supply " + state.supply + " · epoch " + state.epoch + " · ";
}

// The service worker lets the installed app open without a connection.
function registerWorker() {
  if (!("serviceWorker" in navigator)) return;
  window.addEventListener("load", () => { navigator.serviceWorker.register("/sw.js").catch(() => {}); });
}

// How to install the app in the browser this page is open in. Chrome, Edge
// and Android browsers can hand us an install prompt; Safari and Firefox
// never do, so for those we say where their own menu item is, or, for
// Firefox on a computer (which cannot install sites at all), which browser to
// use instead.
export function installGuide() {
  const ua = navigator.userAgent;
  const ios = /iPad|iPhone|iPod/.test(ua) || (ua.includes("Macintosh") && navigator.maxTouchPoints > 1);
  const android = /Android/.test(ua);
  const firefox = /Firefox\//.test(ua) && !/Seamonkey/.test(ua);
  const edge = /Edg\//.test(ua);
  const chromium = /Chrome\/|Chromium\//.test(ua);
  const mac = ua.includes("Macintosh");
  if (ios) return { key: "ios", text: "On iPhone and iPad, open zapp.ing/play in Safari, tap Share, then Add to Home Screen." };
  if (android && firefox) return { key: "android", text: "In Firefox, open the ⋮ menu and choose Install, or Add to Home screen." };
  if (android) return { key: "android", text: "Open your browser's ⋮ menu and choose Install app, or Add to Home screen." };
  if (firefox) return { key: "firefox", text: "Firefox cannot install sites as apps on a computer. To install Zapping, open zapp.ing/app in Chrome, Edge or Safari. The wallet works the same here in Firefox." };
  if (mac && !chromium) return { key: "safari", text: "In Safari on a Mac, open the File menu and choose Add to Dock." };
  if (edge) return { key: "desktop", text: "In Edge, open the ··· menu, then Apps, then Install this site as an app. If Zapping is installed already, open it from your apps." };
  if (chromium) return { key: "desktop", text: "In Chrome, open the ⋮ menu, then Cast, save and share, then Install page as app. If Zapping is installed already, open it from your apps." };
  return { key: "desktop", text: "Use your browser's menu to install this site as an app, or open zapp.ing/app in Chrome, Edge or Safari." };
}

export function isStandalone() {
  return window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
}

// The wallet's install row. With a prompt the button installs at once;
// without one it says how to install in this browser.
export function initInstall() {
  const row = $("#installrow"), btn = $("#install"), hint = $("#installhint");
  if (!row || isStandalone()) return;
  row.hidden = false; btn.hidden = false;
  let prompt = null;
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); prompt = e; hint.textContent = ""; });
  btn.addEventListener("click", async () => {
    if (!prompt) { hint.textContent = installGuide().text; return; }
    prompt.prompt();
    const choice = await prompt.userChoice.catch(() => null);
    prompt = null;
    if (choice && choice.outcome === "accepted") row.hidden = true;
  });
  window.addEventListener("appinstalled", () => { row.hidden = true; });
}

// On phones the links sit behind a Menu button, added here so every page
// gets it without repeating markup.
function initMenu() {
  const top = $(".top"), nav = $(".top nav");
  if (!top || !nav || $(".menu-btn", top)) return;
  nav.id = nav.id || "mainnav";
  const btn = document.createElement("button");
  btn.type = "button"; btn.className = "menu-btn";
  btn.setAttribute("aria-controls", nav.id); btn.setAttribute("aria-expanded", "false");
  btn.textContent = "Menu";
  const set = (open) => {
    top.classList.toggle("open", open);
    btn.setAttribute("aria-expanded", String(open));
    btn.textContent = open ? "Close" : "Menu";
  };
  btn.addEventListener("click", () => set(!top.classList.contains("open")));
  nav.addEventListener("click", (e) => { if (e.target.closest("a")) set(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") set(false); });
  document.addEventListener("click", (e) => { if (!top.contains(e.target)) set(false); });
  top.append(btn);
}

// `mint: false` is for pages that show nothing of the mint: no polling.
export function initChrome({ mint = true } = {}) {
  // Show the last known count at once, so the menu has nothing to settle.
  try {
    const last = localStorage.getItem("zapping.last-count");
    if (last !== null) $$(".live").forEach((el) => { el.lastChild.textContent = "Mint · " + fmt(Number(last)) + " notes"; });
  } catch { /* private mode */ }
  registerWorker();
  initMenu();
  // The thread shifts with scrolling and with the pointer. The values are set
  // on the thread itself, never on the page root: a custom property changed on
  // the root makes the browser restyle every element on every frame.
  const thread = $(".thread");
  if (thread) {
    let scrollTick = false, tiltTick = false, tilt = 0;
    const setScroll = () => { thread.style.setProperty("--scroll", String(Math.round(window.scrollY))); scrollTick = false; };
    const setTilt = () => { thread.style.setProperty("--tilt-y", tilt.toFixed(2)); tiltTick = false; };
    window.addEventListener("scroll", () => { if (!scrollTick) { scrollTick = true; requestAnimationFrame(setScroll); } }, { passive: true });
    window.addEventListener("pointermove", (e) => {
      tilt = (e.clientY / window.innerHeight) * 2 - 1;
      if (!tiltTick) { tiltTick = true; requestAnimationFrame(setTilt); }
    }, { passive: true });
  }

  // notes lean toward the pointer
  document.addEventListener("pointermove", (e) => {
    const note = e.target.closest && e.target.closest(".note");
    if (!note) return;
    const r = note.getBoundingClientRect();
    note.style.setProperty("--rx", (((e.clientX - r.left) / r.width) * 2 - 1).toFixed(2) * 7);
    note.style.setProperty("--ry", (((e.clientY - r.top) / r.height) * 2 - 1).toFixed(2) * -7);
  }, { passive: true });
  document.addEventListener("pointerout", (e) => {
    const note = e.target.closest && e.target.closest(".note");
    if (note && !note.contains(e.relatedTarget)) { note.style.setProperty("--rx", 0); note.style.setProperty("--ry", 0); }
  });

  onState((state) => {
    $$(".live").forEach((el) => { el.classList.remove("off"); el.lastChild.textContent = "Mint · " + fmt(state.leaves) + " notes"; });
    try { localStorage.setItem("zapping.last-count", String(state.leaves)); } catch { /* private mode */ }
    $$("[data-live]").forEach((el) => {
      const v = state[el.dataset.live];
      if (typeof v === "number") roll(el, v); else if (v !== undefined) el.textContent = v;
    });
    $$("[data-short]").forEach((el) => { el.textContent = short(state[el.dataset.short], 10, 8); el.title = state[el.dataset.short]; });
    const text = microText(state);
    $$(".micro").forEach((el) => {
      if (el.dataset.seal === state.seal) return;
      el.dataset.seal = state.seal;
      // enough copies to cover the strip twice, in an even number so that a
      // slide of half the width loops without a jump
      const approx = text.length * 5.7;
      let copies = Math.ceil((el.clientWidth * 2) / approx);
      copies += copies % 2; copies = Math.max(2, Math.min(copies, 12));
      el.innerHTML = "<span></span>";
      el.firstChild.textContent = text.repeat(copies);
      el.style.setProperty("--lap", Math.round((copies / 2) * 38) + "s");
      el.classList.add("run");
    });
  });
  if (!mint) return;
  refresh();
  setInterval(() => { if (!document.hidden) refresh(); }, 20000);
}
