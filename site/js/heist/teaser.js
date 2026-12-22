// The home page's glimpse of the heist. When it scrolls into view, this
// browser cracks one small key for real, once, and the page says how long it
// took. No request is sent. Under reduced motion only the finished picture
// is drawn.
import { sha256, hex, utf8 } from "../core.js";
import { vault } from "./curves.js";
import { ToyMint } from "./toymint.js";
import { crack } from "./cracker.js";
import { Web } from "./web.js";

const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
const sleep = (ms) => new Promise((r) => setTimeout(r, still ? 0 : ms));

export function teaser(canvas, line) {
  const web = new Web(canvas), v = vault(40), mint = new ToyMint(v);
  web.reset("Public key K = " + mint.K.x.toString(16), hex(sha256(utf8(String(mint.K.x)))));
  const watch = new IntersectionObserver(async (e) => {
    if (!e[0].isIntersecting) return;
    watch.disconnect();
    try {
      web.start(3000);
      const found = await crack(v, mint.K, { onTrails: (list) => web.add(list) });
      await web.drained(2600);
      web.collide(found.collision);
      const k = found.k.toString(16);
      const b = document.createElement("b"); b.textContent = "0x" + k;
      line.textContent = "While you read this, your browser worked out a small mint's secret key: ";
      line.append(b, ". It took " + (found.ms / 1000).toFixed(2) + " seconds.");
      await sleep(2200);
      web.stamp(hex(sha256(utf8("stamp:" + k))));
    } catch { /* the text on the page stands on its own */ }
  }, { threshold: 0.45 });
  watch.observe(canvas);
}
