// A finished poll as a picture to post: the question, the bars and the seal.
import { bands } from "../guilloche.js";
import { INKS } from "./ring.js";
import { hidesWords } from "./ballot.js";

export async function picture(canvas, { question, options, tally, votes, people, seal, mark }) {
  if (document.fonts) await Promise.all(['500 60px "Bodoni Moda"', 'italic 400 28px "Newsreader"', '600 20px "Martian Mono"'].map((f) => document.fonts.load(f))).catch(() => {});
  const W = 1200, H = 630, x = canvas.getContext("2d");
  canvas.width = W; canvas.height = H;
  x.fillStyle = "#e9e7f2"; x.fillRect(0, 0, W, H);
  x.fillStyle = "rgba(27,19,64,0.022)"; for (let y = 0; y < H; y += 4) x.fillRect(0, y, W, 1);
  const foil = x.createLinearGradient(0, 0, 0, H); ["#ff4d9d", "#ffb23e", "#1fd3a6", "#7c5cff", "#ff4d9d"].forEach((c, i) => foil.addColorStop(i / 4, c));
  x.fillStyle = foil; x.fillRect(0, 0, 20, H);

  // the seal of this list, large and cut by the edge
  x.save(); x.translate(1010, 330);
  for (const b of bands(seal, 5)) {
    x.strokeStyle = "rgba(" + b.ink + ",0.34)"; x.lineWidth = 1;
    for (let j = 0; j < b.strands; j++) {
      x.beginPath();
      for (let i = 0; i <= 500; i++) { const t = (i / 500) * Math.PI * 2, r = (b.R + b.A * Math.cos(b.n * t + b.phi + (j * Math.PI) / b.strands) + b.B * Math.cos(b.m * t - (2 * j * Math.PI) / b.strands)) * 330; if (i) x.lineTo(r * Math.cos(t), r * Math.sin(t)); else x.moveTo(r * Math.cos(t), r * Math.sin(t)); }
      x.stroke();
    }
  }
  x.restore();
  const veil = x.createLinearGradient(560, 0, 900, 0); veil.addColorStop(0, "rgba(233,231,242,1)"); veil.addColorStop(1, "rgba(233,231,242,0)");
  x.fillStyle = veil; x.fillRect(20, 0, 900, H);

  // the question, in the largest size that fits two lines
  x.fillStyle = "#1b1340"; x.textBaseline = "alphabetic";
  let size = 66, lines;
  for (;; size -= 4) {
    x.font = "500 " + size + 'px "Bodoni Moda", serif'; lines = [""];
    for (const w of question.split(" ")) { const next = (lines[lines.length - 1] + " " + w).trim(); if (x.measureText(next).width > 800 && lines[lines.length - 1]) lines.push(w); else lines[lines.length - 1] = next; }
    if (lines.length <= 2 || size <= 34) break;
  }
  lines.slice(0, 4).forEach((l, i) => x.fillText(l, 72, 104 + i * size * 1.04));
  const top = 104 + (Math.min(4, lines.length) - 1) * size * 1.04 + 48, room = 530 - top, step = Math.min(74, room / options.length), best = Math.max(...tally);
  options.forEach((o, i) => {
    const y = top + i * step, h = step * 0.76, w = votes ? (tally[i] / votes) * 700 : 0;
    x.fillStyle = "rgba(27,19,64,0.07)"; x.fillRect(72, y, 700, h);
    x.fillStyle = INKS[i % INKS.length]; x.globalAlpha = 0.24; x.fillRect(72, y, w, h); x.globalAlpha = 1; x.fillRect(72, y, 6, h);
    x.fillStyle = "#1b1340"; x.font = (tally[i] === best ? "600 " : "400 ") + Math.min(30, h * 0.56) + 'px "Newsreader", serif'; x.fillText(o, 96, y + h * 0.67);
    x.textAlign = "right"; x.font = "600 " + Math.min(26, h * 0.48) + 'px "Martian Mono", monospace'; x.fillText(String(tally[i]), 754, y + h * 0.67); x.textAlign = "left";
  });
  x.fillStyle = "#564c85"; x.font = 'italic 400 27px "Newsreader", serif'; x.fillText(votes + " of " + people + " voted. " + hidesWords(tally, votes), 72, 574);
  if (mark) { x.font = '500 15px "Martian Mono", monospace'; x.fillText("RESULT CODE  " + mark, 72, 602); }
  x.fillStyle = "#1b1340"; x.font = '600 18px "Martian Mono", monospace'; x.fillStyle = "#e9e7f2"; x.fillRect(1026, 562, 146, 36); x.fillStyle = "#1b1340"; x.textAlign = "right"; x.fillText("zapp.ing", 1156, 586); x.textAlign = "left";
}
