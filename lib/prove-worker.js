// The worker behind lib/browser.js. It answers { id, input } with
// { id, result } or { id, error }, one after the other.
//
// The listener is set before the library is loaded, and the library is loaded
// with import(), not with an import at the top: the library awaits its
// WebAssembly, a worker whose script waits at the top is not listening yet,
// and what is sent to it in the meantime is lost without a word.
const library = import("./index.js");

const plain = (e) => ({ name: e instanceof Error ? e.name : "Error", message: e instanceof Error ? e.message : String(e) });

globalThis.onmessage = async ({ data: { id, input } }) => {
  try {
    const result = (await library).prove(input);
    globalThis.postMessage({ id, result }, [result.proof.buffer]);
  } catch (e) { globalThis.postMessage({ id, error: plain(e) }); }
};

library.then(() => globalThis.postMessage({ ready: true }), (e) => globalThis.postMessage({ failed: plain(e) }));
