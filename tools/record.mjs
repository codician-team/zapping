#!/usr/bin/env node
// Four people, four browsers, one poll: a test, and a film of it.
//
// Drives a headless Chromium-based browser with four separate profiles, each
// shaped like a phone, through a whole poll against a running server: ask,
// join, choose, close, vote, count, and a second question to the same group.
// Fails if anything on the way is not as it should be.
//
// Usage: node tools/record.mjs [base_url] [--sign] [--film [out_folder]]
//
// With --sign they sign a statement together instead: three of four, and
// nothing may show until the third.
//
// With --film (needs ffmpeg) it keeps every frame each browser paints, with
// its own time stamp, and sets the four phones side by side: polls.mp4 (or
// first.mp4) for posts and the same as .webp for the README.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2), film = args.indexOf("--film");
const BASE = (args[0] && !args[0].startsWith("--") ? args[0] : "http://localhost:8787").replace(/\/$/, "");
const NAME = args.includes("--sign") ? "first" : "polls";
const OUT = film >= 0 && args[film + 1] ? args[film + 1] : join(ROOT, "docs/images");
const BROWSERS = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  "/usr/bin/google-chrome", "/usr/bin/chromium",
];
const W = 390, H = 780, NAMES = ["Ayşe", "Ben", "Chloé", "Deniz"], PICKS = [0, 1, 0, 1];
const SIGN = args.includes("--sign"), STATEMENT = "The March deadline is not realistic. We should move it.";
const QUESTION = "Do we cancel the Monday meeting?";
const started = Date.now(), at = (what) => console.log(((Date.now() - started) / 1000).toFixed(1).padStart(6) + " s  " + what);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const exe = BROWSERS.find(existsSync);
  if (!exe) throw new Error("No Chromium-based browser found.");
  const work = mkdtempSync(join(tmpdir(), "zap-poll-"));
  const port = 9300 + Math.floor(Math.random() * 500);
  const chrome = spawn(exe, ["--headless=new", "--no-first-run", "--hide-scrollbars", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "--user-data-dir=" + join(work, "profile"), "--remote-debugging-port=" + port, "about:blank"], { stdio: "ignore" });
  try {
    let version;
    for (let i = 0; i < 50 && !version; i++) { try { version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); } catch { await sleep(200); } }
    const ws = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener("open", r, { once: true }));
    let seq = 0;
    const pending = new Map(), bySession = new Map(), troubles = [];
    const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, (m) => (m.error ? reject(new Error(method + ": " + m.error.message)) : resolve(m.result)));
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data), who = bySession.get(msg.sessionId);
      if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
      if (msg.method === "Runtime.exceptionThrown") troubles.push(who.name + ": " + (msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text));
      if (msg.method === "Page.javascriptDialogOpening") send("Page.handleJavaScriptDialog", { accept: true }, msg.sessionId).catch(() => {});
      if (msg.method === "Page.screencastFrame") {
        const file = who.n + "-" + String(who.count++).padStart(5, "0") + ".jpg";
        writeFileSync(join(work, file), Buffer.from(msg.params.data, "base64"));
        who.frames.push({ file, at: msg.params.metadata.timestamp });
        send("Page.screencastFrameAck", { sessionId: msg.params.sessionId }, msg.sessionId).catch(() => {});
      }
    });

    const phones = [];
    for (const [n, name] of NAMES.entries()) {
      const { browserContextId } = await send("Target.createBrowserContext"); // its own storage: another person
      const { targetId } = await send("Target.createTarget", { url: "about:blank", browserContextId, newWindow: true, width: W, height: H });
      const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
      const phone = { n, name, sessionId, frames: [], count: 0 };
      bySession.set(sessionId, phone); phones.push(phone);
      phone.js = async (expression) => {
        const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
        if (r.exceptionDetails) throw new Error(name + ": " + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
        return r.result.value;
      };
      phone.go = (url) => send("Page.navigate", { url }, sessionId);
      phone.until = async (expression, seconds = 30) => {
        for (let i = 0; i < seconds * 10; i++) { if (await phone.js(expression).catch(() => false)) return; await sleep(100); }
        throw new Error(name + " waited " + seconds + " s for " + expression + ". The page says: " + (await phone.js("document.body.dataset.stage + ' / ' + (document.querySelector('#status')||{}).textContent")));
      };
      phone.stage = (s, seconds) => phone.until(`document.body.dataset.stage === "${s}"`, seconds);
      phone.type = async (sel, text) => { await phone.js(`document.querySelector(${JSON.stringify(sel)}).focus()`); for (const ch of text) { await send("Input.insertText", { text: ch }, sessionId); if (film >= 0) await sleep(26); } };
      phone.click = (sel) => phone.js(`document.querySelector(${JSON.stringify(sel)}).click()`);
      await send("Runtime.enable", {}, sessionId); await send("Page.enable", {}, sessionId);
      await send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: 1, mobile: true }, sessionId);
      await send("Emulation.setFocusEmulationEnabled", { enabled: true }, sessionId);
      if (film >= 0) await send("Page.startScreencast", { format: "jpeg", quality: 92, everyNthFrame: 2 }, sessionId);
    }
    const [host, ...others] = phones, pause = (ms) => (film >= 0 ? sleep(ms) : Promise.resolve());
    const top = (p, sel = "body") => (film >= 0 ? p.js(`document.querySelector("${sel}").scrollIntoView({ behavior: "smooth", block: "${sel === "body" ? "start" : "center"}" })`) : null);

    at("four browsers open");
    // A second question: nobody joins again. Not part of the film.
    async function second() {
      await host.type("#nextform [name=q]", "Lunch instead?"); await host.click("#nextform [type=submit]");
      for (const p of phones) { await p.until("document.querySelector('#question').textContent === 'Lunch instead?'"); await p.stage("voting"); }
      for (const p of phones.slice(0, 3)) { await p.click("#answers .answer:nth-child(1)"); await p.click("#send"); await p.stage("sent"); }
      await host.until("!document.querySelector('#endvote').hidden"); await host.click("#endvote");
      for (const p of phones) await p.until("/3 of 4 voted/.test(document.querySelector('#lead').textContent)");
      // someone who arrives late can look but not vote, and a reload remembers
      await phones[1].js("location.reload()"); await phones[1].until("/3 of 4 voted/.test((document.querySelector('#lead') || {}).textContent)");
    }

    // By personal invitation: each link works once, and a stranger with only
    // the shared part cannot join.
    async function invited() {
      await host.go(BASE + "/poll/"); await host.until("(document.querySelector('#freshform [type=submit]') || { disabled: true }).disabled === false");
      await host.type("#freshform [name=q]", "Who chairs next year?");
      await host.js("document.querySelector('.byname').open = true"); await host.type("#freshform [name=others]", "Ben\nChloé");
      await host.click("#freshform [type=submit]"); await host.stage("joining");
      const id = await host.js("location.href.split('#')[1]");
      const links = await host.js("JSON.parse(localStorage.getItem('zapping.polls.v1'))").then((all) => Object.values(all).find((x) => x.invites && x.invites.length === 3 && x.invites[1].name === "Ben" && !x.name).invites);
      const own = (i) => host.js(`import("/js/poll/ballot.js").then((B) => location.origin + "/poll/#" + B.inviteText(B.secretFromLink(location.href), "${links[i].code}", "${links[i].name}"))`);
      const ben = await own(1), chloe = await own(2);
      await host.type("#name", "Ayşe"); await host.click("#joinform button"); await host.stage("waiting");
      const [, b, c, stranger] = phones;
      await stranger.go("about:blank"); await stranger.go(BASE + "/poll/#" + id); await stranger.stage("joining");
      assert.match(await stranger.js("document.querySelector('#lead').textContent"), /by invitation/); assert.equal(await stranger.js("document.querySelector('#joinform').hidden"), true);
      for (const [p, link] of [[b, ben], [c, chloe]]) { await p.go("about:blank"); await p.go(link); await p.stage("joining"); assert.equal(await p.js("document.querySelector('#name').readOnly"), true); await p.click("#joinform button"); await p.until("['waiting', 'voting'].includes(document.body.dataset.stage)"); }
      await stranger.go("about:blank"); await stranger.go(ben); await stranger.stage("outside"); // Ben's link, a second time
      for (const p of [host, b, c]) { await p.stage("voting"); await p.click("#answers .answer:nth-child(" + (p === host ? 1 : 2) + ")"); await p.click("#send"); }
      for (const p of [host, b, c]) { await p.stage("result", 40); await p.until("[...document.querySelectorAll('#answers .many')].map((x) => x.textContent).join() === '1,2'"); }
      at("by invitation: three links, three votes, and a used link lets nobody in");
    }

    async function polling() {
      // Ayşe asks
      await host.go(BASE + "/");
      await host.until("(document.querySelector('#ask [type=submit]') || { disabled: true }).disabled === false"); // the page's code has arrived
      await pause(1200);
      await host.type("#ask [name=q]", QUESTION);
      await pause(500); await host.click("#ask [type=submit]");
      await host.stage("joining");
      const link = await host.js("location.href");
      assert.match(link, /\/poll\/#[A-Za-z0-9_-]{22}$/);
      await host.type("#name", host.name); await host.click("#joinform button"); await host.stage("waiting");

      at("asked");
      // the others open the link and take a ballot
      for (const p of others) { p.frames.length = 0; await p.go(link); await p.stage("joining"); await p.type("#name", p.name); await p.click("#joinform button"); await p.stage("waiting"); await pause(300); }
      await host.until("document.querySelector('#corenum').textContent === '4'");
      assert.equal(await host.js("document.querySelector('#question').textContent"), QUESTION);

      at("everyone has a ballot");
      // three choose early, Deniz only once voting is open; nobody's answer
      // leaves before its owner sends it
      for (const p of phones.slice(0, 3)) await p.click(`#answers .answer:nth-child(${PICKS[p.n] + 1})`);
      await pause(900);
      for (const p of phones) await top(p, "#ring");
      await pause(1400);
      await host.click("#startvote");
      for (const p of phones) await p.stage("voting");
      await phones[3].click(`#answers .answer:nth-child(${PICKS[3] + 1})`); await pause(1600);
      for (const p of phones) assert.match(await p.js("document.querySelector('#corenum').textContent"), /^0/, "nothing is sent by itself");
      for (const p of phones) { await p.click("#send"); await pause(500); }
      at("voting");
      for (const p of phones) await p.stage("result", 40);
      for (const p of phones) await p.until("document.querySelectorAll('#prooflist .pass').length === 4 && !document.querySelector('#after').hidden", 30);
      for (const p of phones) {
        assert.deepEqual(await p.js("[...document.querySelectorAll('#answers .many')].map((x) => x.textContent)"), ["2", "2"], p.name + " counts 2 to 2");
        assert.equal(await p.js("document.querySelector('#lead').textContent + ' ' + document.querySelector('#say').textContent"), "All 4 voted. Nobody can tell who said what.");
        assert.match(await p.js("document.querySelector('#aloud').textContent"), /Yes 2, No 2/, "said aloud with the numbers");
      }
      const seals = await Promise.all(phones.map((p) => p.js("document.querySelector('#rawrows').textContent")));
      assert.equal(new Set(seals).size, 1, "everyone sees the same votes");
      const marks = await Promise.all(phones.map((p) => p.js("document.querySelector('#mark').textContent")));
      assert.match(marks[0], /^(\w{4} ){5}\w{4}$/); assert.equal(new Set(marks).size, 1, "everyone sees the same mark");
      for (const p of phones) await top(p); await pause(2600);
      for (const p of phones) await top(p, "#prooflist"); await pause(3000);
    }

    // Three of four sign. What everybody can see must not change until the
    // third has, and signing must look like not signing.
    async function signing() {
      const seen = (p) => p.js("document.querySelector('#room').innerText.replace(/\\s+/g, ' ')"), chosen = "/Your choice is in/.test(document.querySelector('#lead').textContent)", choose = async (p, what) => { await p.click('#' + what); await p.until("!document.querySelector('#sure').hidden"); await pause(700); await p.click('#yes'); };
      await host.go(BASE + "/first/"); await host.until("!!document.querySelector('#write [type=submit]')"); await pause(1200);
      await host.type("#write [name=text]", STATEMENT); await host.js("document.querySelector('#write [name=k]').value = '3'");
      await pause(700); await host.click("#write [type=submit]"); await host.stage("joining");
      const link = await host.js("location.href"); assert.match(link, /\/first\/#[A-Za-z0-9_-]{22}$/);
      await host.type("#name", host.name); await host.click("#joinform button"); await host.stage("waiting");
      for (const p of others) { p.frames.length = 0; await p.go(link); await p.stage("joining"); assert.equal(await p.js("document.querySelector('#statement').textContent"), STATEMENT); await p.type("#name", p.name); await p.click("#joinform button"); await p.stage("waiting"); await pause(300); }
      await host.until("document.querySelector('#corenum').textContent === '4'"); await pause(900);
      const close = async () => { await host.click("#closelist"); await host.until("!document.querySelector('#closefinal').hidden"); await pause(1200); await host.click("#closefinal"); };
      await close(); for (const p of phones) await p.stage("signing"); await pause(2200);
      at("four on the list, closed");
      const [a, b, c, d] = phones, before = await seen(d), state = () => d.js("fetch(location.pathname && '/api/first/' + performance.getEntriesByType('resource').map((x) => (x.name.match(/api\\/first\\/([0-9a-f]+)/) || [])[1]).find(Boolean)).then((x) => x.text())"), held = await state();
      await choose(a, "sign"); await a.until(chosen); await pause(700);
      await choose(c, "decline"); await c.until(chosen); await pause(700);
      const [signed, declined] = [await seen(a), await seen(c)].map((x) => x.replace(/Tell your group.*Copy a reminder ?/, "")); // only the host has that box
      assert.equal(signed, declined, "having signed looks like having declined");
      await choose(b, "sign"); await b.until(chosen); await sleep(600); await pause(1500);
      assert.equal(await seen(d), before, "two signatures, and nothing shows"); assert.equal(await state(), held, "nor does the server's answer change");
      at("two have signed, and nobody can see it");
      await choose(d, "sign");
      for (const p of phones) { await p.stage("open", 40); await p.until("document.querySelectorAll('#signers li').length === 3 && !document.querySelector('#prooflist .run, #prooflist .fail')"); }
      for (const p of phones) assert.deepEqual(await p.js("[...document.querySelectorAll('#signers li')].map((x) => x.textContent)"), ["Ayşe", "Ben", "Deniz"], p.name + " sees the same three names");
      at("the third signs, and all three names open on every device"); await pause(4200);
      if (film >= 0) return;
      await c.until("!document.querySelector('#addrow').hidden"); assert.equal(await a.js("document.querySelector('#addrow').hidden"), true);
      await choose(c, "add");
      for (const p of phones) await p.until("[...document.querySelectorAll('#signers li')].map((x) => x.textContent).join() === 'Ayşe,Ben,Chloéadded afterwards,Deniz'");
      await b.js("location.reload()"); await b.until("document.querySelectorAll('#signers li').length === 4");
      at("the fourth adds a name afterwards, openly");

      // Whoever wrote it takes Ben off and joins again as Ben: everybody who
      // is asked to sign is warned, and the real Ben is told.
      await host.go("about:blank"); await host.go(BASE + "/first/"); await host.until("!!document.querySelector('#write [type=submit]')");
      await host.type("#write [name=text]", "We want the rota back."); await host.js("document.querySelector('#write [name=k]').value = '3'"); await host.click("#write [type=submit]"); await host.stage("joining");
      const trap = await host.js("location.href"); await host.type("#name", "Ayşe"); await host.click("#joinform button"); await host.stage("waiting");
      for (const p of [b, c]) { await p.go("about:blank"); await p.go(trap); await p.stage("joining"); await p.type("#name", p.name); await p.click("#joinform button"); await p.stage("waiting"); }
      await host.until("document.querySelector('#corenum').textContent === '3'");
      await host.click("#people li:nth-child(2) button"); await b.until("/taken off/.test(document.querySelector('#lead').textContent)");
      await d.go("about:blank"); await d.go(trap); await d.stage("joining"); await d.type("#name", "Ben"); await d.click("#joinform button"); await d.stage("waiting");
      await host.until("document.querySelector('#corenum').textContent === '3'"); await close(); await c.stage("signing");
      assert.match(await c.js("document.querySelector('#changes').textContent"), /took Ben off the list\. Somebody is on it again as Ben\. Ask Ben yourself/);
      assert.equal(await c.js("document.querySelector('#changes').hidden"), false);
      await b.stage("outside"); assert.match(await b.js("document.querySelector('#say').textContent"), /that is not you: tell the others/);
      at("a second Ben: the others are warned, and the real one is told");
    }

    await (SIGN ? signing() : polling());
    if (film >= 0) for (const p of phones) await send("Page.stopScreencast", {}, p.sessionId);

    if (!SIGN) at("counted 2 to 2 on every device, same code");
    if (film < 0 && !SIGN) { await second(); await invited(); }
    assert.deepEqual(troubles, []);
    ws.close();
    if (SIGN) console.log("four people, one statement: nothing shows before the third signature, and then the same names everywhere"); else console.log("four people, " + (film < 0 ? "three questions" : "one question") + ": every count is right on every device");
    if (film < 0) return;

    // one film per phone at the speed it really ran, then side by side
    const begin = host.frames[0].at, end = Math.max(...phones.map((p) => p.frames.at(-1).at)) + 0.6;
    // until someone opens the link, their phone is dark
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", `color=c=0x271d55:s=${W}x${H}`, "-frames:v", "1", join(work, "dark.jpg")]);
    for (const p of phones) if (p.frames[0].at > begin + 0.05) p.frames.unshift({ file: "dark.jpg", at: begin });
    for (const p of phones) {
      const kept = p.frames.filter((f, i) => !p.frames[i + 1] || p.frames[i + 1].at > begin);
      const text = kept.map((f, i) => `file '${f.file}'\nduration ${Math.max(0.005, (kept[i + 1] ? kept[i + 1].at : end) - Math.max(begin, f.at)).toFixed(4)}`).join("\n");
      writeFileSync(join(work, p.n + ".txt"), text + `\nfile '${kept.at(-1).file}'\n`);
    }
    const inputs = phones.flatMap((p) => ["-f", "concat", "-i", join(work, p.n + ".txt")]);
    const lay = phones.map((p) => `[${p.n}:v]fps=30,scale=${W}:${H},pad=${W + 24}:${H + 48}:12:24:color=0x1b1340[p${p.n}]`).join(";") + ";" + phones.map((p) => `[p${p.n}]`).join("") + "hstack=inputs=4";
    mkdirSync(OUT, { recursive: true });
    const ff = (graph, ...rest) => execFileSync("ffmpeg", ["-y", "-loglevel", "error", ...inputs, "-filter_complex", graph, "-t", (end - begin).toFixed(2), ...rest]);
    ff(lay + ",format=yuv420p", "-c:v", "libx264", "-crf", "20", "-movflags", "+faststart", join(OUT, NAME + ".mp4"));
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", join(OUT, NAME + ".mp4"), "-vf", "setpts=PTS/1.35,fps=12,scale=1200:-1:flags=lanczos", "-c:v", "libwebp_anim", "-quality", "60", "-loop", "0", join(OUT, NAME + ".webp")]);
    console.log("wrote " + NAME + ".mp4 and " + NAME + ".webp, " + (end - begin).toFixed(1) + " s");
  } finally {
    chrome.kill();
    await sleep(300);
    try { rmSync(work, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}
main().catch((err) => { console.error(err.message); process.exit(1); });
