// What the mint, the poll rooms and "nobody goes first" share: how they read a
// request, answer and refuse, how open pages hear of a change, and the proof
// verifier (prover/zap-spend-worker), compiled once per isolate.
import { DurableObject } from "cloudflare:workers";
import { checkStamp } from "../site/js/core.js";
import zkModule from "./zk/zk_bg.wasm";
import { initSync as zkInit, verify as zkVerify } from "./zk/zk.js";
zkInit({ module: zkModule });
export { zkVerify };

export const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
export const fail = (status, error) => json({ ok: false, error }, status);

export class Refused extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// A request's body as text. Reading stops as soon as it is longer than `max`
// bytes, whatever its Content-Length says.
export async function readBody(request, max) {
  const decoder = new TextDecoder();
  let size = Number(request.headers.get("content-length")) || 0, text = "";
  if (size > max) throw new Refused(413, "Request too large.");
  size = 0;
  for await (const chunk of request.body || []) {
    size += chunk.length;
    if (size > max) throw new Refused(413, "Request too large.");
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

// ---------------------------------------------------------------- rooms
// The rest is for objects that hold one group each: polls (room.js) and
// "nobody goes first" (first.js).
export const MAX_BODY = 12288; // the largest is a question or statement with 100 invitations, about 10 KB
export const MAX_PROOF_BYTES = 200000; // proofs are about 145 KB
export const MAX_PROOF_TEXT = Math.ceil((MAX_PROOF_BYTES * 4) / 3) + 4;
const MAX_REQUEST = MAX_PROOF_TEXT + 2 * MAX_BODY + 1024;
const MAX_SOCKETS = 300; // per room
// A published proof never changes, so browsers may keep it as long as we do.
export const PROOF_HEADERS = { "content-type": "application/octet-stream", "cache-control": "public, max-age=1209600, immutable" };

// What went wrong, for whoever asked.
export function refusal(err) {
  if (err instanceof Refused) return fail(err.status, err.message);
  // A free account may do so much in a day; what Cloudflare says then names
  // the limit. Nothing was changed.
  if (/exceeded|limit|free tier/i.test(String(err && err.message))) return fail(503, "This server has used up its free allowance for today. It starts again at midnight UTC. Nothing you sent was counted.");
  // Where it broke, without the message, which could quote a request.
  console.error("room", String(err && err.stack).split("\n").filter((l) => /^\s+at /.test(l)).join("\n"));
  return fail(500, "The room hit an internal error.");
}

// Stop one network address from taking everything. Cloudflare counts, for a
// minute and in memory; we store and log nothing. Where there is no counter
// or no address (your own copy, a test), nothing is limited.
export async function limit(counter, request) {
  const who = network(request.headers.get("cf-connecting-ip") || "");
  if (!counter || !who) return;
  const { success } = await counter.limit({ key: who });
  if (!success) throw new Refused(429, "Too many requests from your network in one minute. Wait a little and try again.");
}
// One IPv6 customer has at least a /64, so its first half is the address.
function network(ip) {
  if (!ip.includes(":")) return ip;
  const [head, tail] = ip.split("::").map((part) => (part ? part.split(":") : []));
  const gap = tail ? Array(Math.max(0, 8 - head.length - tail.length)).fill("0") : [];
  return [...head, ...gap, ...(tail || [])].slice(0, 4).join(":");
}

// Read { body: <JSON text>, nonce, proof? } and check the stamp over the
// body. The proof is bound to the body by what it signs instead. `stampBits`
// has the bits of work each kind of action needs.
export async function readEnvelope(request, id, stampBits) {
  const raw = await readBody(request, MAX_REQUEST);
  let envelope, body;
  try { envelope = JSON.parse(raw); } catch { throw new Refused(400, "The request is not JSON."); }
  const text = envelope && envelope.body;
  if (typeof text !== "string") throw new Refused(400, "Send { body: <JSON string>, nonce: <number> }.");
  if (text.length > MAX_BODY) throw new Refused(413, "Request too large.");
  try { body = JSON.parse(text); } catch { throw new Refused(400, "The body is not JSON."); }
  if (!body || typeof body.kind !== "string" || !Object.hasOwn(stampBits, body.kind)) throw new Refused(400, "kind must be one of " + Object.keys(stampBits).join(", ") + ".");
  if (body.room !== id) throw new Refused(400, "The body names another room.");
  const bits = stampBits[body.kind];
  if (!checkStamp(text, envelope.nonce, bits)) throw new Refused(400, "The stamp is missing or too weak. This request needs " + bits + " bits of work.");
  return { body, proof: envelope.proof };
}

const hangUp = (socket, ...why) => { try { socket.close(...why); } catch { /* closed already */ } };

// An object whose open pages hear of every change, so they need not ask. The
// sockets hibernate: a room where nothing happens runs nothing.
export class LiveObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    // answered without waking the room
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }
  hasTable(name) { return this.sql.exec(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`, name).toArray().length > 0; }
  // Tables are made with the room, not with the object, so asking for a room
  // that does not exist stores nothing.
  exists() { return this.hasTable("room"); }

  // Only a room with invitations has this table: the hash of each one, and who
  // is on the list with it. What people send later never touches it, and it is
  // kept in the order of the hashes, not the one they were made in.
  addInvites(invites) {
    this.sql.exec(`CREATE TABLE invite (hash TEXT PRIMARY KEY, n INTEGER) WITHOUT ROWID`);
    for (const hash of invites) this.sql.exec(`INSERT INTO invite (hash, n) VALUES (?, NULL)`, hash);
  }
  // How many invitations there are and how many are used; never which.
  invited() { return this.hasTable("invite") ? this.sql.exec(`SELECT COUNT(*) AS total, COUNT(n) AS used FROM invite`).one() : null; }
  // One invitation, by the hash of its token.
  invite(hash) { return (this.hasTable("invite") && this.sql.exec(`SELECT n FROM invite WHERE hash = ?`, hash).toArray()[0]) || null; }

  getLive() {
    this.room();
    if (this.ctx.getWebSockets().length >= MAX_SOCKETS) throw new Refused(503, "Too many pages are watching this room.");
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }
  // Called once a change is made. The runtime sends nothing before the change
  // is safely stored. Nothing here may say more than reading the room does.
  tell(message) {
    const text = JSON.stringify(message);
    for (const socket of this.ctx.getWebSockets()) {
      try { socket.send(text); } catch { /* it has gone */ }
    }
  }
  // Pages only listen. "ping" is answered before it gets here.
  webSocketMessage(socket) { hangUp(socket, 1008, "This socket only sends."); }
  webSocketClose(socket) { hangUp(socket); }
  webSocketError(socket) { hangUp(socket); }
  async deleteRoom() {
    await this.ctx.storage.deleteAll();
    for (const socket of this.ctx.getWebSockets()) hangUp(socket, 1001, "This room has been deleted.");
  }
}
