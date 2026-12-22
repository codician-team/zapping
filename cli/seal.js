// The mint's seal, engraved in braille.
//
// The rosette is the one on the site (rosetteBands in site/js/medallion.js):
// four woven bands whose every number comes from the 32 bytes of the seal
// hash, inside a braided cord, so one changed bit gives a different
// engraving. The rim has one sector per denomination, with one reed per note
// sealed in it. A braille character holds 2 × 4 dots, which makes a fine
// enough plate for all this.
//
// The seal of a poll's list is drawn as the poll page's picture draws it
// (site/js/poll/picture.js): five bands from the hash of the list.
import { bands } from "../site/js/guilloche.js";
import { fmt, foilAt, widthOf, pad } from "./term.js";

const TAU = Math.PI * 2, TOP = -Math.PI / 2;
const bytesOf = (hex) => Uint8Array.from({ length: 32 }, (_, i) => parseInt(hex.substr(i * 2, 2), 16) || 0);

export function rosetteBands(b) {
  const radii = [0.355, 0.462, 0.568, 0.672];
  return radii.map((R, k) => {
    const o = k * 7;
    return {
      R: R + (b[o] / 255 - 0.5) * 0.02,
      A: 0.034 + (b[o + 1] / 255) * 0.03,
      n: 5 + (b[o + 2] % 14),
      B: 0.008 + (b[o + 3] / 255) * 0.014,
      m: 2 + (b[o + 4] % 9),
      phi: (b[o + 5] / 255) * TAU,
      strands: 22 + (b[o + 6] % 14),
    };
  });
}

// A sheet of dots, two across and four down in every character.
const DOT = [[0x01, 0x08], [0x02, 0x10], [0x04, 0x20], [0x40, 0x80]];
export class Plate {
  constructor(cols, rows) { this.cols = cols; this.rows = rows; this.cells = new Uint8Array(cols * rows); }
  dot(x, y) {
    if (x < 0 || y < 0 || x >= this.cols * 2 || y >= this.rows * 4) return;
    this.cells[(y >> 2) * this.cols + (x >> 1)] |= DOT[y & 3][x & 1];
  }
  char(col, row) { const c = this.cells[row * this.cols + col]; return c ? String.fromCharCode(0x2800 + c) : " "; }
}

// A tool that cuts closed lines r(θ) into a plate `cols` characters wide and
// half as many high (a character is twice as tall as it is wide). `sweep`
// from 0 to 1 cuts them like a needle going round once. A line is a single dot
// thick: a dot that only rounds a corner between two others is left out,
// which keeps the crossings open.
function cutter(cols, sweep) {
  const plate = new Plate(cols, Math.ceil(cols / 2)), half = cols - 0.5;
  const at = (a, r) => [Math.floor(cols + r * half * Math.cos(a)), Math.floor(cols + r * half * Math.sin(a))];
  const line = (r) => {
    const steps = Math.ceil(half * 9);
    let before = null, last = null;
    for (let i = 0; i <= steps * sweep; i++) {
      const a = TOP + (i / steps) * TAU, p = at(a, r(a));
      if (last && p[0] === last[0] && p[1] === last[1]) continue;
      if (before && Math.abs(p[0] - before[0]) === 1 && Math.abs(p[1] - before[1]) === 1) { last = p; continue; }
      if (last) plate.dot(...last);
      before = last; last = p;
    }
    if (last) plate.dot(...last);
  };
  // Strands closer together than the dots would only make a solid ring, so
  // the plate gets as many of them as it can show. Their shape is unchanged.
  const weave = (band, scale = 1) => {
    const strands = Math.max(2, Math.round((band.strands * cols) / 560)), delta = Math.PI / strands;
    for (let j = 0; j < strands; j++) {
      const p1 = band.phi + j * delta, p2 = -2 * j * delta;
      line((a) => scale * (band.R + band.A * Math.cos(band.n * a + p1) + band.B * Math.cos(band.m * a + p2)));
    }
  };
  return { plate, at, line, weave };
}

// The mint's seal, from its /api/state.
export function engrave(state, cols, sweep = 1) {
  const { plate, at, line, weave } = cutter(cols, sweep), b = bytesOf(state.seal);
  rosetteBands(b).forEach((band) => weave(band));
  const crossings = (42 + (b[28] % 6) * 6) / (cols >= 56 ? 1 : 2);
  for (const shift of [0, Math.PI]) line((a) => 0.835 + 0.028 * Math.sin(crossings * a + shift));
  line(() => 0.99);
  if (cols >= 40) line(() => 0.905);
  if (cols >= 56) {
    line(() => 0.262);
    const trees = Object.values(state.trees || {}), slots = 12;
    trees.forEach((t, k) => {
      for (let p = 0; p < Math.min(slots, t.leaves); p++) {
        const turn = (k + (p + 1.5) / (slots + 2)) / trees.length;
        if (turn < sweep) for (const r of [0.935, 0.955]) plate.dot(...at(TOP + turn * TAU, r));
      }
    });
  }
  return plate;
}

// The seal of a poll's list, from its hash.
export function engraveList(hash, cols) {
  const { plate, line, weave } = cutter(cols, 1);
  bands(hash, 5).forEach((band) => weave(band, 0.96));
  line(() => 0.99);
  return plate;
}

// The mint's seal as lines of text, with the supply in the middle.
export function sealLines(screen, state, cols, { sweep = 1, ink = null } = {}) {
  const wide = cols >= 56, centre = { 0: screen.bold(fmt(state.supply)), 1: "test sats" };
  if (wide) { centre[-2] = screen.dim("MINT'S SEAL"); centre[3] = screen.dim(state.seal.slice(0, 6) + "…" + state.seal.slice(-4)); }
  return printed(screen, engrave(state, cols, sweep), centre, ink);
}
export const listSealLines = (screen, hash, cols, { ink = null, centre: [number, word] }) =>
  printed(screen, engraveList(hash, cols), { 0: screen.bold(number), 1: word }, ink);

// A plate in foil, or in one ink, with words around its middle row.
function printed(screen, plate, words, flat) {
  const { cols, rows } = plate, mid = Math.floor((rows - 1) / 2), lines = [];
  for (let r = 0; r < rows; r++) {
    const label = words[r - mid] ? " " + words[r - mid] + " " : "", n = widthOf(label), from = Math.floor((cols - n) / 2);
    let text = "", run = "", ink = -1;
    const flush = () => { if (run) text += ink < 0 ? run : flat ? screen[flat](run) : screen.rgb(foilAt(ink / 64), run); run = ""; };
    for (let c = 0; c < cols; c++) {
      if (n && c === from) { flush(); text += label; }
      if (n && c >= from && c < from + n) continue;
      const ch = plate.char(c, r);
      const next = ch === " " ? ink : Math.round(((Math.atan2(r * 2 + 1 - cols / 2, c + 0.5 - cols / 2) - TOP) / TAU + 1) * 64) % 64;
      if (next !== ink) { flush(); ink = next; }
      run += ch;
    }
    flush();
    lines.push(text);
  }
  return lines;
}

// The seal with text to its right, centred on it.
export function beside(seal, cols, text) {
  const top = Math.max(0, Math.floor((seal.length - text.length) / 2)), lines = [];
  for (let r = 0; r < Math.max(seal.length, text.length); r++) {
    const right = text[r - top] || "";
    lines.push(right ? pad(seal[r] || "", cols) + "   " + right : (seal[r] || "").trimEnd());
  }
  return lines;
}

// Print the seal. In a terminal tall enough for it, it is engraved in front of you.
export async function printSeal(screen, state, cols, { indent = 0, ms = 1100, ...opts } = {}) {
  const put = (lines) => lines.map((l) => " ".repeat(indent) + l + "\n").join("");
  const rows = Math.ceil(cols / 2);
  screen.settle();
  if (screen.tty && ms > 0 && (screen.stream.rows || 0) > rows + 1) {
    screen.stream.write("\x1b[?25l");
    const start = performance.now();
    for (let first = true; ; first = false) {
      const p = Math.min(1, (performance.now() - start) / ms), sweep = p * p * (3 - 2 * p);
      if (p >= 1) { if (!first) screen.stream.write("\x1b[" + rows + "A"); break; }
      screen.stream.write((first ? "" : "\x1b[" + rows + "A") + put(sealLines(screen, state, cols, { ...opts, sweep })));
      await new Promise((r) => setTimeout(r, 40));
    }
    screen.stream.write(put(sealLines(screen, state, cols, opts)) + "\x1b[?25h");
  } else screen.stream.write(put(sealLines(screen, state, cols, opts)));
}
