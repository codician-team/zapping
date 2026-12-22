// The package: prove that you are on a list without saying which entry is
// yours. This loads the prover and hands out the functions of
// site/js/member.js, which explains them.
//
//   import { entry, prove, verify } from "zapping";
import * as zk from "../site/zk/zk.js";
import * as member from "../site/js/member.js";

const wasm = new URL("../site/zk/zk_bg.wasm", import.meta.url);
if (wasm.protocol === "file:") {
  const { readFileSync } = await import("node:fs");
  zk.initSync({ module: readFileSync(wasm) });
} else await zk.default({ module_or_path: wasm });

export const { entry, rootOf } = member;
export const prove = (args) => member.prove(zk, args);
export const verify = (args) => member.verify(zk, args);
