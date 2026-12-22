// Reading from a mint or a poll server, for the commands that need no wallet.
// Reading is retried a few times, because a check should fail on what the
// server says, not on one lost packet.
import { plain } from "./term.js";

export const MINT = "https://zapp.ing";
export class Unreachable extends Error {}

export class Mint {
  constructor(origin, name = "mint") { this.origin = origin; this.name = "The " + name + " at " + origin; }

  async read(path, { tries = 4, timeout = 30000 } = {}) {
    for (let n = 1; ; n++) {
      let res = null;
      try {
        res = await fetch(this.origin + path, { signal: AbortSignal.timeout(timeout) });
        const body = new Uint8Array(await res.arrayBuffer());
        if (res.status < 500 && res.status !== 429) return { status: res.status, body };
      } catch { res = null; }
      if (n >= tries) throw new Unreachable(res ? this.name + " answered " + res.status + "." : this.name + " cannot be reached.");
      await new Promise((r) => setTimeout(r, 400 * 2 ** n));
    }
  }
  async json(path, opts) {
    const { status, body } = await this.read(path, opts);
    let data;
    try { data = JSON.parse(new TextDecoder().decode(body)); } catch { throw new Unreachable(this.name + " did not answer in JSON."); }
    if (status !== 200 || !data || !data.ok) throw Object.assign(new Unreachable(this.name + " said: " + plain((data && data.error) || status)), { status });
    return data;
  }
  // A proof, or null if the server has none to show.
  async bytes(path) {
    const { status, body } = await this.read(path);
    if (status === 404) return null;
    if (status !== 200) throw new Unreachable(this.name + " answered " + status + " when asked for a proof.");
    return body;
  }
  // The first `count` transactions of the log.
  async log(count, onPage = () => {}) {
    const txs = [];
    for (let from = 1; txs.length < count;) {
      const page = await this.json("/api/log?from=" + from);
      if (!page.txs.length) break;
      txs.push(...page.txs);
      onPage(Math.min(txs.length, count));
      from = page.txs[page.txs.length - 1].id + 1;
    }
    return txs.slice(0, count);
  }
}

// Fetch what `keys` name a few at a time, a little ahead of whoever asks for
// them in that order.
export function ahead(keys, fetchOne, width = 8) {
  const got = new Map();
  let next = 0;
  const fill = () => {
    while (got.size < width && next < keys.length) {
      const key = keys[next++];
      if (got.has(key)) continue;
      const p = fetchOne(key);
      p.catch(() => {}); // reported where it is awaited
      got.set(key, p);
    }
  };
  return async (key) => {
    fill();
    const value = await (got.get(key) || fetchOne(key));
    got.delete(key); fill();
    return value;
  };
}
