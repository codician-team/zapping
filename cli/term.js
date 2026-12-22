// What the commands share to talk to a terminal: colour that degrades, text
// that fits, and one line of progress that rewrites itself.
//
// Colour is used only when the stream is a terminal that has it, and never
// when NO_COLOR is set. Everything the colour says is also said in words.
import { WriteStream } from "node:tty";

// ---------------------------------------------------------------- inks
// The foil of the banknote, as a loop: the last colour runs back into the first.
export const FOIL = [[255, 77, 157], [255, 178, 62], [31, 211, 166], [124, 92, 255]];

// Few terminals say what their background is. When one does (COLORFGBG), use
// inks made for it; otherwise use middle tones that read on both.
function background(env = process.env) {
  const bg = Number((env.COLORFGBG || "").split(";").pop() || NaN);
  if (!env.COLORFGBG || !Number.isInteger(bg)) return "unknown";
  return bg === 7 || bg > 8 ? "light" : "dark";
}
const INKS = {
  light: { teal: [11, 117, 102], rose: [210, 29, 87], violet: [98, 66, 226], caution: [168, 92, 0] },
  dark: { teal: [47, 208, 176], rose: [255, 84, 133], violet: [157, 133, 255], caution: [255, 178, 62] },
  unknown: { teal: [18, 148, 130], rose: [232, 51, 109], violet: [129, 98, 255], caution: [208, 124, 22] },
}[background()];

// One ink per answer of a poll: those of the poll page (INKS in
// site/js/poll/ring.js) on a light ground, and lighter kin of them elsewhere.
const ANSWERS = background() === "light"
  ? [[27, 19, 64], [11, 117, 102], [210, 29, 87], [106, 72, 242], [168, 92, 0], [76, 106, 146]]
  : [[152, 146, 200], INKS.teal, INKS.rose, INKS.violet, INKS.caution, [104, 146, 200]];

export function foilAt(t) {
  const x = (((t % 1) + 1) % 1) * FOIL.length, i = Math.floor(x), f = x - i;
  const a = FOIL[i], b = FOIL[(i + 1) % FOIL.length];
  return a.map((v, k) => Math.round(v + (b[k] - v) * f));
}

function depthOf(stream, env = process.env) {
  if (env.NO_COLOR) return 1;
  if (!stream.isTTY && !env.FORCE_COLOR) return 1;
  return WriteStream.prototype.getColorDepth.call(stream, env);
}
const BASIC = [[205, 0, 0, 31], [0, 170, 60, 32], [200, 170, 0, 33], [40, 60, 230, 34], [200, 30, 200, 35], [0, 170, 170, 36]];
function sgr([r, g, b], depth, ground = 38) {
  if (depth >= 24) return ground + ";2;" + r + ";" + g + ";" + b;
  if (depth >= 8) {
    const q = (v) => (v < 48 ? 0 : v < 115 ? 1 : Math.min(5, Math.floor((v - 35) / 40)));
    return ground + ";5;" + (16 + 36 * q(r) + 6 * q(g) + q(b));
  }
  let best = BASIC[0], near = Infinity;
  for (const c of BASIC) { const d = (c[0] - r) ** 2 + (c[1] - g) ** 2 + (c[2] - b) ** 2; if (d < near) { near = d; best = c; } }
  return String(best[3] + (ground === 48 ? 10 : 0));
}

// ---------------------------------------------------------------- a stream to print on
export class Screen {
  constructor(stream) {
    this.stream = stream;
    this.tty = !!stream.isTTY && process.env.TERM !== "dumb";
    this.depth = depthOf(stream);
    this.live = false; // is a progress line showing?
  }
  // Lines are set for 80 columns, and for fewer when the terminal is narrower.
  get width() { return Math.max(24, Math.min(this.stream.columns || 80, 100)); }

  paint(code, text) { return this.depth > 1 && text !== "" ? "\x1b[" + code + "m" + text + "\x1b[0m" : String(text); }
  rgb(color, text) { return this.paint(sgr(color, this.depth), text); }
  on(back, color, text) { return this.paint(sgr(back, this.depth, 48) + ";" + sgr(color, this.depth), text); }
  bold(text) { return this.paint("1", text); }
  dim(text) { return this.paint("2", text); }
  teal(text) { return this.rgb(INKS.teal, text); }
  rose(text) { return this.rgb(INKS.rose, text); }
  caution(text) { return this.rgb(INKS.caution, text); }
  answer(i, text) { return this.rgb(ANSWERS[i % ANSWERS.length], text); }
  // A heading printed in foil, letter by letter.
  foil(text) {
    const chars = [...text];
    return chars.map((ch, i) => (ch === " " ? ch : this.paint("1;" + sgr(foilAt((i / chars.length) * 0.8), this.depth), ch))).join("");
  }

  line(text = "") { this.settle(); this.stream.write(text + "\n"); }
  // Prose, wrapped to the terminal and indented.
  para(text, { indent = 2, ink = (t) => t } = {}) {
    for (const l of wrap(text, Math.min(this.width - indent - 1, 76))) this.line(" ".repeat(indent) + ink(l));
  }
  // A line that is rewritten in place; only a terminal shows it.
  progress(text) {
    if (!this.tty) return;
    this.stream.write("\r\x1b[2K" + clip(text, this.width - 1));
    this.live = true;
  }
  settle() { if (this.live) { this.stream.write("\r\x1b[2K"); this.live = false; } }
}

// ---------------------------------------------------------------- text
const ANSI = /\x1b\[[0-9;]*m/g;
// Text from a server, without the control characters that could move the
// cursor or colour a line: what it says must not look like what we say.
export const plain = (text) => String(text).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ");
// How many columns text takes: names and questions come in every script.
const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}/u;
const columns = (ch) => (/\p{M}/u.test(ch) ? 0 : WIDE.test(ch) ? 2 : 1);
export const widthOf = (text) => { let n = 0; for (const ch of text.replace(ANSI, "")) n += columns(ch); return n; };
export const pad = (text, n) => text + " ".repeat(Math.max(0, n - widthOf(text)));
export const padLeft = (text, n) => " ".repeat(Math.max(0, n - widthOf(text))) + text;
// Cut a line that may hold colour codes to n visible characters.
export function clip(text, n) {
  if (widthOf(text) <= n) return text;
  let seen = 0, out = "";
  for (const part of text.split(/(\x1b\[[0-9;]*m)/)) {
    if (part.startsWith("\x1b[")) { out += part; continue; }
    for (const ch of part) if (seen + columns(ch) <= n) { out += ch; seen += columns(ch); } else seen = n;
  }
  return out;
}
export function wrap(text, n) {
  const lines = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    if (line && widthOf(line) + 1 + widthOf(word) > n) { lines.push(line); line = word; }
    else line = line ? line + " " + word : word;
  }
  if (line) lines.push(line);
  return lines;
}
export const fmt = (n) => Number(n).toLocaleString("en-GB");
export const plural = (n, word) => fmt(n) + " " + word + (Number(n) === 1 ? "" : "s");
export const seconds = (ms) => (ms < 995 ? Math.max(1, Math.round(ms)) + " ms" : (ms / 1000).toFixed(ms < 9950 ? 1 : 0) + " s");

export const out = new Screen(process.stdout);
export const err = new Screen(process.stderr);

// How this copy was started, so that hints can be pasted back as they are.
export const self = process.env.npm_command === "exec" ? "npx github:codician-team/zapping" : "zapping";
