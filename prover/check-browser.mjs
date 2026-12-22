// Runs the package in a real browser: a headless Chrome of its own, with a
// throwaway profile, first from a plain folder and then, given a copy of Vite,
// through Vite's development server and a Vite build. What is served is the
// package as npm would pack it, unpacked into node_modules of an empty project.
//
//   node prover/check-browser.mjs                              plain folder
//   node prover/check-browser.mjs --vite path/to/node_modules/vite [more ...]
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, extname, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const BROWSERS = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome", "/usr/bin/chromium",
];
const vites = process.argv.includes("--vite") ? process.argv.slice(process.argv.indexOf("--vite") + 1).map((p) => resolve(p)) : [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- the page
const HTML = (head = "") => `<!doctype html><meta charset="utf-8"><title>check</title>${head}<script type="module" src="/main.js"></script>`;
const MAIN = `
import { proveInWorker, closeWorker } from "zapping/browser";
const say = (r) => { globalThis.outcome = r; };
try {
  // two calls at once, before anything has been loaded
  const { identity, rootOf, verify, codeFor } = await (async () => {
    globalThis.early = null; return import("zapping");
  })();
  const me = identity(), list = [identity().commitment, me.commitment], root = rootOf(list);
  let ticks = 0; const clock = setInterval(() => ticks++, 10), t = performance.now();
  const rs = await Promise.all(["a", "ö"].map((scope) => proveInWorker({ list, identity: me, scope, message: "m" })));
  const ms = performance.now() - t; clearInterval(clock);
  const good = rs.map((r, i) => verify({ root, scope: ["a", "ö"][i], message: "m", ...r }) && r.code === codeFor(me, ["a", "ö"][i]));
  const crossed = verify({ root, scope: "a", message: "m", ...rs[1] });
  const why = (p) => p.then(() => "no error", (e) => e.name + ": " + e.message);
  const stranger = await why(proveInWorker({ list, identity: identity(), scope: "a", message: "m" }));
  const cut = why(proveInWorker({ list, identity: me, scope: "a", message: "m" })); closeWorker();
  const again = verify({ root, scope: "c", message: "m", ...(await proveInWorker({ list, identity: me, scope: "c", message: "m" })) });
  closeWorker();
  say({ good, crossed, stranger, cut: await cut, again, ms: Math.round(ms), ticks, bytes: rs[0].proof.length });
} catch (e) { say({ failed: String(e && e.stack || e) }); }
`;
function judge(where, r) {
  assert.ok(r && !r.failed, `${where}: ${r ? r.failed : "no answer: the page never finished"}`);
  assert.deepEqual([r.good, r.crossed, r.again], [[true, true], false, true], where);
  assert.match(r.stranger, /^Error: This identity is not on the list/, where);
  assert.match(r.cut, /closed/, where);
  assert.ok(r.ticks > r.ms / 40, `${where}: the page stood still (${r.ticks} ticks in ${r.ms} ms)`);
  console.log(`ok   ${where}: two proofs in ${r.ms} ms, ${r.bytes} bytes, page stayed responsive`);
}

// ---------------------------------------------------------------- an empty project with the package in it
const work = mkdtempSync(join(tmpdir(), "zap-lib-"));
function project(name) {
  const dir = join(work, name), into = join(dir, "node_modules/zapping");
  mkdirSync(into, { recursive: true });
  const [{ filename }] = JSON.parse(execFileSync("npm", ["pack", "--json", "--pack-destination", work], { cwd: ROOT, stdio: ["ignore", "pipe", "ignore"] }));
  execFileSync("tar", ["-xzf", join(work, filename), "--strip-components=1", "-C", into]);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ private: true, type: "module", dependencies: { zapping: "*" } }));
  writeFileSync(join(dir, "index.html"), HTML());
  writeFileSync(join(dir, "main.js"), MAIN);
  // What a project that uses the package with Vite has to set; see lib/README.md.
  writeFileSync(join(dir, "vite.config.js"), `export default {
    worker: { format: "es" }, build: { target: "es2022" }, optimizeDeps: { exclude: ["zapping"] }, server: { host: "127.0.0.1" }, clearScreen: false,
  };`);
  return dir;
}
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm", ".json": "application/json" };
function serve(dir, html) {
  const server = createServer((req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)), file = join(dir, path);
    if (path === "/" && html) return res.writeHead(200, { "content-type": "text/html" }).end(html);
    if (path.includes("..") || !existsSync(file) || !extname(file)) return res.writeHead(404).end();
    res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r({ url: `http://127.0.0.1:${server.address().port}/`, close: () => server.close() })));
}

// ---------------------------------------------------------------- the browser
async function browser() {
  const exe = BROWSERS.find(existsSync);
  if (!exe) throw new Error("No Chrome or Chromium found.");
  const port = 9300 + Math.floor(Math.random() * 500);
  const chrome = spawn(exe, ["--headless=new", "--no-first-run", "--user-data-dir=" + join(work, "profile"), "--remote-debugging-port=" + port, "about:blank"], { stdio: "ignore" });
  let version;
  for (let i = 0; i < 100 && !version; i++) { try { version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); } catch { await sleep(100); } }
  if (!version) { chrome.kill(); throw new Error("Chrome did not start."); }
  const ws = new WebSocket(version.webSocketDebuggerUrl), pending = new Map();
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  ws.addEventListener("message", (ev) => { const m = JSON.parse(ev.data); if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
  let seq = 0;
  const send = (method, params = {}, sessionId) => new Promise((ok, no) => {
    const id = ++seq;
    pending.set(id, (m) => (m.error ? no(new Error(method + ": " + m.error.message)) : ok(m.result)));
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
  return {
    name: version.Browser,
    async outcome(url) {
      const { targetId } = await send("Target.createTarget", { url }), { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
      let value;
      for (let i = 0; i < 300 && !value; i++) {
        await sleep(100);
        value = (await send("Runtime.evaluate", { expression: "globalThis.outcome", returnByValue: true }, sessionId).catch(() => ({}))).result?.value;
      }
      await send("Target.closeTarget", { targetId });
      return value;
    },
    close() { ws.close(); chrome.kill(); return new Promise((r) => chrome.once("exit", r)); },
  };
}

// ---------------------------------------------------------------- run
let chrome;
try {
  chrome = await browser();
  console.log(chrome.name);
  const plain = project("plain");
  const map = { imports: { zapping: "/node_modules/zapping/lib/index.js", "zapping/browser": "/node_modules/zapping/lib/browser.js" } };
  const site = await serve(plain, HTML(`<script type="importmap">${JSON.stringify(map)}</script>`));
  judge("plain folder", await chrome.outcome(site.url));
  site.close();

  for (const vite of vites) {
    const version = JSON.parse(readFileSync(join(vite, "package.json"))).version, dir = project("vite-" + version), cli = join(vite, "bin/vite.js");
    const dev = spawn(process.execPath, [cli, "--port", String(5200 + Math.floor(Math.random() * 700)), "--strictPort"], { cwd: dir, env: { ...process.env, NO_COLOR: "1" } });
    try {
      let log = "", url;
      for (const s of [dev.stdout, dev.stderr]) s.on("data", (d) => { log += d; });
      for (let i = 0; i < 150 && !url; i++) { await sleep(100); url = log.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0]; }
      assert.ok(url, "Vite did not start:\n" + log);
      judge(`Vite ${version}, development`, await chrome.outcome(url));
    } finally { dev.kill(); }
    execFileSync(process.execPath, [cli, "build"], { cwd: dir, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, NO_COLOR: "1" } });
    const built = await serve(join(dir, "dist"));
    built.url += "index.html";
    judge(`Vite ${version}, build`, await chrome.outcome(built.url));
    built.close();
  }
} finally {
  if (chrome) await chrome.close();
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
