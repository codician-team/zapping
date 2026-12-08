// Guilloché engraving drawn from hashes.
// Banknotes carry woven rosettes because they are hard to copy by hand.
// Here every rosette is a picture of a hash: the same 32 bytes always give
// the same engraving, and one changed bit gives a different one.

const INKS = ["27,19,64", "11,117,102", "86,76,133", "210,29,87", "124,92,255"];
const TAU = Math.PI * 2;

function bytesOf(hashHex) {
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = parseInt(hashHex.substr(i * 2, 2), 16) || 0;
  return out;
}

// Five bands, inner to outer. Each band is a family of curves
//   r(θ) = R + A·cos(nθ + φ + j·δ) + B·cos(mθ − 2j·δ)
// whose phases are spread so that the strands weave.
export function bands(hashHex, count = 5) {
  const b = bytesOf(hashHex);
  const out = [];
  for (let k = 0; k < count; k++) {
    const o = k * 6;
    out.push({
      n: 3 + (b[o] % 17),
      m: 2 + (b[o + 1] % 11),
      R: 0.2 + (k / (count - 1 || 1)) * 0.62 + (b[o + 2] / 255 - 0.5) * 0.05,
      A: 0.03 + (b[o + 3] / 255) * 0.065,
      B: 0.006 + (b[o + 4] / 255) * 0.03,
      phi: (b[o + 5] / 255) * TAU,
      strands: 7 + (b[o] % 6),
      ink: INKS[(b[31 - k] + k) % INKS.length],
      spin: (k % 2 ? -1 : 1) * (0.05 + (b[30 - k] / 255) * 0.07),
    });
  }
  return out;
}

function strokeBand(ctx, band, cx, cy, scale, t, alpha, steps) {
  ctx.strokeStyle = "rgba(" + band.ink + "," + alpha + ")";
  const delta = Math.PI / band.strands;
  for (let j = 0; j < band.strands; j++) {
    const p1 = band.phi + j * delta + t * band.spin;
    const p2 = -2 * j * delta - t * band.spin * 0.6;
    ctx.beginPath();
    for (let i = 0; i <= steps; i++) {
      const th = (i / steps) * TAU;
      const r = (band.R + band.A * Math.cos(band.n * th + p1) + band.B * Math.cos(band.m * th + p2)) * scale;
      const x = cx + r * Math.cos(th), y = cy + r * Math.sin(th);
      if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
    }
    ctx.stroke();
  }
}

function fit(canvas) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  return dpr;
}

// The living seal: redraws slowly, and cross-fades when its hash changes.
export class Seal {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.cur = null; this.prev = null; this.mix = 1;
    this.visible = true; this.last = 0;
    this.still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    new IntersectionObserver((e) => { this.visible = e[0].isIntersecting; }).observe(canvas);
    new ResizeObserver(() => this.draw(performance.now())).observe(canvas);
    const loop = (now) => {
      if (this.visible && !document.hidden && now - this.last > 41) { this.last = now; this.draw(now); }
      if (!this.still) requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }
  set(hashHex) {
    if (this.hash === hashHex) return;
    this.hash = hashHex;
    this.prev = this.cur; this.cur = bands(hashHex);
    this.mix = this.prev ? 0 : 1; this.changed = performance.now();
    if (this.still) { this.mix = 1; this.draw(0); }
  }
  draw(now) {
    if (!this.cur) return;
    const dpr = fit(this.canvas);
    const { ctx, canvas } = this;
    const w = canvas.width, h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    const scale = Math.min(w, h) / 2;
    const t = this.still ? 0 : now / 1000;
    if (this.mix < 1) this.mix = Math.min(1, (now - this.changed) / 1600);
    const ease = this.mix * this.mix * (3 - 2 * this.mix);
    ctx.lineWidth = 0.75 * dpr;
    const steps = Math.round(Math.min(520, 220 + scale * 0.5));
    if (this.prev && ease < 1) for (const b of this.prev) strokeBand(ctx, b, w / 2, h / 2, scale * (1 + ease * 0.06), t, 0.5 * (1 - ease), steps);
    for (const b of this.cur) strokeBand(ctx, b, w / 2, h / 2, scale * (0.94 + ease * 0.06), t, 0.5 * ease, steps);
  }
}

// A still engraving for one note, drawn once from its commitment.
export function engrave(canvas, hashHex) {
  const dpr = fit(canvas);
  const ctx = canvas.getContext("2d");
  const w = canvas.width, h = canvas.height;
  const b = bytesOf(hashHex);
  ctx.clearRect(0, 0, w, h);
  ctx.lineWidth = 0.6 * dpr;

  // background wave field, as on the open areas of a banknote
  const lines = 16 + (b[6] % 9);
  const k1 = (2 + (b[7] % 5)) * TAU / w, k2 = (5 + (b[8] % 7)) * TAU / w;
  const amp = h * (0.03 + (b[9] / 255) * 0.05);
  ctx.strokeStyle = "rgba(" + INKS[b[10] % 3] + ",0.2)";
  for (let l = 0; l < lines; l++) {
    const y0 = (h * (l + 0.5)) / lines, ph = (l / lines) * TAU * (1 + (b[11] % 3));
    ctx.beginPath();
    for (let x = 0; x <= w; x += 3 * dpr) {
      const y = y0 + amp * Math.sin(k1 * x + ph) + amp * 0.4 * Math.sin(k2 * x - ph * 2 + b[12]);
      if (x) ctx.lineTo(x, y); else ctx.moveTo(x, y);
    }
    ctx.stroke();
  }
  // one rosette under the foil patch
  const rs = bands(hashHex, 3);
  const cx = w * 0.845, cy = h * 0.5, scale = h * 0.62;
  for (const band of rs) strokeBand(ctx, band, cx, cy, scale, 0, 0.42, 200);
}
