// Makes spend proofs off the page's main thread. Each proof takes about a
// second and 170 MB of WebAssembly memory; the page stays responsive.
import init, { prove } from "/zk/zk.js";

const ready = init();

self.onmessage = async (e) => {
  const { id, json } = e.data;
  try {
    await ready;
    const proof = prove(json);
    self.postMessage({ id, proof }, [proof.buffer]);
  } catch (err) {
    self.postMessage({ id, error: String((err && err.message) || err) });
  }
};
