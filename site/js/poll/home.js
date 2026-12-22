// The home page: the form that makes a poll, and a small example that runs
// by itself. The example only moves pictures; /poll/#practice runs the real
// thing.
import { $, initChrome } from "../ui.js";
import { askForm } from "./ask.js";
import { makePoll } from "./page.js";
import { Ring } from "./ring.js";
import { sha256, hex, utf8 } from "../core.js";

const NAMES = ["Ayşe", "Ben", "Chloé", "Deniz", "Emeka", "Freya", "Goran", "Hana"];
const ASKED = [["Do we cancel the Monday meeting?", [7, 1]], ["Is the new logo any good?", [3, 5]], ["Lisbon this summer?", [6, 2]], ["Was my speech too long?", [8, 0]]];

export function start() {
  initChrome({ mint: false });
  askForm($("#ask"), { onAsk: async (q, options, size) => { location.href = "/poll/#" + (await makePoll(q, options, size)); } });
  example(new Ring($("#ring"))).catch(() => {});
}

async function example(ring) {
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const wait = async (ms) => { await new Promise((r) => setTimeout(r, ms)); while (document.hidden) await new Promise((r) => setTimeout(r, 400)); };
  const core = (n, words) => { $("#corenum").textContent = n; $("#corewords").textContent = words; };
  const seal = (n, i) => (n ? hex(sha256(utf8("example " + i + " " + n))) : null);
  const n = NAMES.length;
  for (let i = 0; ; i = (i + 1) % ASKED.length) {
    const [question, tally] = ASKED[i];
    $("#demoq").textContent = question;
    if (still) { ring.set({ names: NAMES, phase: "result", voted: n, tally, seal: seal(n, i) }); core(n, "votes"); return; }
    for (let k = 1; k <= n; k++) { ring.set({ names: NAMES.slice(0, k), phase: "gather", seal: seal(k, i) }); core(k, "here"); await wait(k === 1 ? 700 : 380); }
    await wait(1300);
    ring.set({ names: NAMES, phase: "vote", voted: 0, seal: seal(n, i) }); core("0/" + n, "have voted");
    await wait(2300);
    for (let k = 1; k <= n; k++) { ring.set({ names: NAMES, phase: "vote", voted: k, seal: seal(n, i) }); core(k + "/" + n, "have voted"); await wait(260 + Math.random() * 420); }
    await wait(600);
    ring.set({ names: NAMES, phase: "result", voted: n, tally, seal: seal(n, i) }); core(tally[0] + "–" + tally[1], "yes to no");
    await wait(5200);
    ring.set({ names: [], phase: "gather" }); core("0", "here"); await wait(500);
  }
}
