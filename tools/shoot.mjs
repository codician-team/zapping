#!/usr/bin/env node
// Take the screenshots used in the README, the app manifest and social cards.
//
// Drives a headless Chromium-based browser over the DevTools protocol, so
// phone shots use real device emulation (a 390-pixel-wide phone, touch, and
// a phone user agent) instead of a narrow desktop window.
//
// Usage: node tools/shoot.mjs [base_url] [name,name,...]
//
// With names, only those shots are taken. SHOOT_OUT=<dir> writes them there
// instead of into the repository, and SHOOT_SCALE=<n> overrides the pixel
// ratio (handy for looking closely at a page while working on it).
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = (process.argv[2] || "http://localhost:8787").replace(/\/$/, "");
const BROWSERS = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  "/usr/bin/google-chrome", "/usr/bin/chromium",
];
const PHONE_UA = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";

// name, path, width, height, scale, phone?, wait ms, folder, reduced motion?
const SHOTS = [
  ["banner", "/press/banner.html", 1280, 640, 1, false, 1500, "site/press", false],
  ["polls", "/press/polls.html", 1280, 640, 1, false, 2500, "site/press", false],
  ["first", "/press/first.html", 1280, 640, 1, false, 2500, "site/press", false],
  ["heist", "/press/heist.html", 1280, 640, 1, false, 9000, "site/press", false],
  ["polls-desktop", "/", 1440, 900, 1, false, 2500, "docs/images", true],
  ["first-desktop", "/first/", 1440, 900, 1, false, 2500, "docs/images", true],
  ["home-desktop", "/cash/", 1440, 900, 1, false, 2500, "docs/images", true],
  ["wallet-desktop", "/play/", 1440, 900, 1, false, 2500, "docs/images", true],
  ["use-cases-desktop", "/use-cases/", 1440, 900, 1, false, 2500, "docs/images", true],
  ["audit-desktop", "/audit/?run", 1440, 900, 1, false, 9000, "docs/images", false],
  ["app-desktop", "/app/", 1440, 900, 1, false, 2500, "docs/images", true],
  ["widgets-desktop", "/widgets/", 1440, 900, 1, false, 4000, "docs/images", false],
  ["paper-desktop", "/paper/", 1440, 900, 1, false, 2000, "docs/images", true],
  ["home-phone", "/cash/", 390, 844, 2, true, 2500, "docs/images", true],
  ["wallet-phone", "/play/", 390, 844, 2, true, 2500, "docs/images", true],
  ["use-cases-phone", "/use-cases/", 390, 844, 2, true, 2500, "docs/images", true],
  ["app-phone", "/app/", 390, 844, 2, true, 2500, "docs/images", true],
  ["widgets-phone", "/widgets/", 390, 844, 2, true, 4000, "docs/images", false],
  ["audit-phone", "/audit/?run", 390, 844, 2, true, 9000, "docs/images", false],
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const exe = BROWSERS.find(existsSync);
  if (!exe) throw new Error("No Chromium-based browser found.");
  const profile = mkdtempSync(join(tmpdir(), "zap-shoot-"));
  const port = 9300 + Math.floor(Math.random() * 500);
  const chrome = spawn(exe, ["--headless=new", "--disable-gpu", "--no-first-run", "--hide-scrollbars", "--user-data-dir=" + profile, "--remote-debugging-port=" + port, "about:blank"], { stdio: "ignore" });
  try {
    let version;
    for (let i = 0; i < 50 && !version; i++) { try { version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); } catch { await sleep(200); } }
    const ws = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener("open", r, { once: true }));
    let seq = 0;
    const pending = new Map();
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    });
    const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, (m) => (m.error ? reject(new Error(method + ": " + m.error.message)) : resolve(m.result)));
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });

    const only = process.argv[3] ? process.argv[3].split(",") : null;
    for (const [name, path, width, height, baseScale, phone, wait, baseFolder, still] of SHOTS) {
      if (only && !only.includes(name)) continue;
      const scale = Number(process.env.SHOOT_SCALE) || baseScale;
      const folder = process.env.SHOOT_OUT || baseFolder;
      // a fresh browser context per shot, so every wallet starts empty
      const { browserContextId } = await send("Target.createBrowserContext");
      const { targetId } = await send("Target.createTarget", { url: "about:blank", browserContextId });
      const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
      await send("Page.enable", {}, sessionId);
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: scale, mobile: phone }, sessionId);
      if (phone) {
        await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }, sessionId);
        await send("Emulation.setUserAgentOverride", { userAgent: PHONE_UA }, sessionId);
      }
      await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: still ? "reduce" : "no-preference" }] }, sessionId);
      await send("Page.navigate", { url: BASE + path }, sessionId);
      await sleep(wait);
      const shot = await send("Page.captureScreenshot", { format: "png" }, sessionId);
      const dir = folder.startsWith("/") ? folder : join(ROOT, folder);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, name + ".png"), Buffer.from(shot.data, "base64"));
      console.log("wrote", join(folder, name + ".png"));
      await send("Target.closeTarget", { targetId });
      await send("Target.disposeBrowserContext", { browserContextId });
    }
    ws.close();
  } finally {
    chrome.kill();
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}
main().catch((err) => { console.error(err.message); process.exit(1); });
