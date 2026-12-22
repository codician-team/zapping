// site/js/prove-worker.js for Node: makes spend proofs on their own thread,
// with the same prover the browser wallet uses.
import { readFileSync } from "node:fs";
import { parentPort } from "node:worker_threads";
import { initSync, prove } from "../site/zk/zk.js";

initSync({ module: readFileSync(new URL("../site/zk/zk_bg.wasm", import.meta.url)) });

parentPort.on("message", ({ id, json }) => {
  try {
    const proof = prove(json);
    parentPort.postMessage({ id, proof }, [proof.buffer]);
  } catch (err) {
    parentPort.postMessage({ id, error: String((err && err.message) || err) });
  }
});
