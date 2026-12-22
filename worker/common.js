// What the mint and the poll rooms share: how they read a request, answer and
// refuse, and the proof verifier (prover/zap-spend-worker), compiled once per isolate.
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
