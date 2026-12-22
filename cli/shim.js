// The small part of a browser that site/js/purse.js needs, so that the
// terminal wallet and the browser wallet run the very same spending code.
//
//   localStorage   one JSON file, ~/.zapping/wallet.json (mode 0600), kept
//                  per mint, as a browser keeps it per site
//   window         addEventListener for "storage" events, and matchMedia
//   location       the mint's address
//   fetch          paths such as /api/state go to the mint
//   Worker         the prover, on a Node worker thread
//
// The file holds the secrets of notes, which are money. It is replaced whole
// (written beside itself, then renamed), so a crash leaves the old one or the
// new one and never half of one. It is written only while this process holds
// the lock, so two commands can neither lose each other's notes nor spend the
// same one.
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { Worker as Thread } from "node:worker_threads";
import {
  mkdirSync, readFileSync, writeFileSync, renameSync, unlinkSync, openSync, fsyncSync, closeSync, statSync, chmodSync,
} from "node:fs";

export const walletDir = (env = process.env) => env.ZAPPING_HOME || join(homedir(), ".zapping");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const drop = (path) => { try { unlinkSync(path); } catch { /* already gone */ } };

// ---------------------------------------------------------------- the lock
// A file that only one process can create. It names its owner, so a lock left
// behind by a crash is recognised and removed.
export class Lock {
  constructor(path) { this.path = path; this.token = null; }

  tryTake() {
    if (this.token) return true;
    const token = randomBytes(8).toString("hex");
    try {
      writeFileSync(this.path, JSON.stringify({ pid: process.pid, host: hostname(), token }), { flag: "wx", mode: 0o600 });
      this.token = token;
      return true;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      this.clearStale();
      return false;
    }
  }
  async take({ patience = 60000, onWait } = {}) {
    const started = Date.now();
    for (let told = false; !this.tryTake(); await sleep(80)) {
      const waited = Date.now() - started;
      if (waited > patience) {
        const o = this.owner();
        throw new Error("Another zapping command" + (o ? " (process " + o.pid + ")" : "") + " is using this wallet. Try again when it has finished. If nothing is running, delete " + this.path + ".");
      }
      if (!told && waited > 400 && onWait) { told = true; onWait(); }
    }
  }
  release() {
    if (!this.token) return;
    const o = this.owner();
    if (o && o.token === this.token) drop(this.path);
    this.token = null;
  }
  owner() { try { return JSON.parse(readFileSync(this.path, "utf8")); } catch { return null; } }

  // Remove the lock of a process that no longer exists. A second file lets
  // only one process do this at a time, and the check is repeated inside it:
  // without that, two could both see the dead lock and the slower one would
  // delete the lock the faster one had just taken.
  clearStale() {
    if (!this.isStale()) return;
    const guard = this.path + ".clearing";
    try { closeSync(openSync(guard, "wx", 0o600)); }
    catch { try { if (Date.now() - statSync(guard).mtimeMs > 30000) drop(guard); } catch { /* just released */ } return; }
    try { if (this.isStale()) drop(this.path); } finally { drop(guard); }
  }
  isStale() {
    const o = this.owner();
    if (!o) { // being written this instant, or left empty by a crash
      try { return Date.now() - statSync(this.path).mtimeMs > 10000; } catch { return false; }
    }
    if (o.host !== hostname()) return false; // a shared home directory: cannot tell
    try { process.kill(o.pid, 0); return false; } catch (err) { return err.code === "ESRCH"; }
  }
}

// ---------------------------------------------------------------- localStorage
export class FileStorage {
  constructor(origin, dir = walletDir()) {
    this.origin = origin; this.dir = dir;
    this.path = join(dir, "wallet.json");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.lock = new Lock(join(dir, "wallet.lock"));
    this.onWrite = null;
    this.reload();
  }
  // Read the file again. Renaming makes this safe without the lock.
  reload() {
    let text = null;
    try { text = readFileSync(this.path, "utf8"); } catch (err) { if (err.code !== "ENOENT") throw err; }
    if (text === null) { this.all = {}; return; }
    try { this.all = JSON.parse(text); } catch { this.all = null; }
    if (!this.all || typeof this.all !== "object" || Array.isArray(this.all)) {
      throw new Error("The wallet file " + this.path + " is damaged. It is left as it is; move it away to start a new wallet.");
    }
    if (statSync(this.path).mode & 0o077) chmodSync(this.path, 0o600);
  }
  getItem(key) { const v = (this.all[this.origin] || {})[key]; return v === undefined ? null : v; }
  setItem(key, value) { this.write({ ...this.all[this.origin], [key]: String(value) }); }
  removeItem(key) { const { [key]: _, ...rest } = this.all[this.origin] || {}; this.write(rest); }
  write(mine) {
    if (!this.lock.token) throw new Error("The wallet file is written only while it is locked.");
    const next = { ...this.all, [this.origin]: mine };
    const temp = this.path + "." + process.pid + ".tmp";
    const fd = openSync(temp, "w", 0o600);
    try { writeFileSync(fd, JSON.stringify(next, null, 1) + "\n"); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(temp, this.path);
    this.all = next;
    if (this.onWrite) this.onWrite();
  }
}

// ---------------------------------------------------------------- Worker
// purse.js asks for "/js/prove-worker.js"; its twin for Node is beside this
// file. The thread keeps the process alive only while it is proving.
class ProverThread {
  constructor() {
    this.busy = 0;
    this.thread = new Thread(new URL("./prove-worker.js", import.meta.url));
    this.thread.on("message", (data) => { if (--this.busy === 0) this.thread.unref(); this.onmessage({ data }); });
    this.thread.on("error", (err) => this.onerror(err));
    this.thread.unref();
  }
  postMessage(data) { this.busy++; this.thread.ref(); this.thread.postMessage(data); }
}

// ---------------------------------------------------------------- the page
// Install the globals. Call this before importing purse.js, which reads its
// notes the moment it loads. Returns what the commands need beside it.
export function installBrowser(origin, storage) {
  const heard = [];
  const page = {
    // True from the moment a request that may change the mint is sent until
    // the purse has written down what came of it. Stopping in between would
    // lose notes, so Ctrl-C waits for it.
    unsaved: false,
    // What another process wrote reaches the purse as it would reach a
    // second tab: as a "storage" event. Call it only with the lock held.
    refresh() {
      storage.reload();
      for (const [key, newValue] of Object.entries(storage.all[origin] || {})) for (const fn of heard) fn({ key, newValue });
    },
  };
  storage.onWrite = () => { page.unsaved = false; };
  globalThis.localStorage = storage;
  globalThis.location = { origin };
  globalThis.window = {
    addEventListener: (type, fn) => { if (type === "storage") heard.push(fn); },
    matchMedia: () => ({ matches: true }), // no animation
  };
  globalThis.Worker = ProverThread;
  const network = globalThis.fetch;
  globalThis.fetch = async (path, options = {}) => {
    const changes = options.method === "POST";
    if (changes) page.unsaved = true;
    try {
      // a payout may take the mint most of a minute
      return await network(new URL(path, origin), { ...options, signal: AbortSignal.timeout(changes ? 120000 : 30000) });
    } catch {
      throw new Error("Could not reach the mint at " + origin + ".");
    }
  };
  return page;
}
