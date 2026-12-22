// The picture of a key search.
//
// The search walks along the curve in many separate trails. A trail ends at a
// "distinguished" point, and two trails that end at the same point give the
// key away. Here the rim of the disc is the curve's x-coordinates bent into a
// circle, and every arc is one real trail: where it started, where it ended.
// Nothing is decorative. The web is what this device did, and it stops when
// two arcs land on the same place.
//
// When the key is out, the web gives way to the stamp: a rosette drawn from
// the hash of the key, so every stolen key looks different.

const TAU = Math.PI * 2;
const TOP = -Math.PI / 2;
const STOPS = [[255, 77, 157], [255, 178, 62], [31, 211, 166], [124, 92, 255], [255, 77, 157]];
const ROSE = "255,92,141", LIGHT = "240,238,250";

// the colour of the foil at t in [0, 1)
export function foil(t) {
  const x = (((t % 1) + 1) % 1) * (STOPS.length - 1), i = Math.floor(x), f = x - i;
  return STOPS[i].map((c, k) => Math.round(c + (STOPS[i + 1][k] - c) * f)).join(",");
}
const ease = (x) => 1 - Math.pow(1 - x, 3);
const clamp = (x) => Math.max(0, Math.min(1, x));
const bytesOf = (hex) => Uint8Array.from({ length: 32 }, (_, i) => parseInt(hex.substr(i * 2, 2), 16) || 0);

// The arc inside the unit disc that meets the rim at right angles at both
// ends (a straight line in the hyperbolic plane): short hops hug the rim,
// long ones cross the middle.
function geodesic(a, b) {
  let d = b - a;
  while (d > Math.PI) d -= TAU;
  while (d < -Math.PI) d += TAU;
  const half = Math.abs(d) / 2;
  if (Math.PI / 2 - half < 0.012) return { line: true, a, b };
  const mid = a + d / 2, far = 1 / Math.cos(half);
  const cx = far * Math.cos(mid), cy = far * Math.sin(mid), r = Math.tan(half);
  const from = Math.atan2(Math.sin(a) - cy, Math.cos(a) - cx);
  let turn = Math.atan2(Math.sin(b) - cy, Math.cos(b) - cx) - from;
  while (turn > Math.PI) turn -= TAU;
  while (turn < -Math.PI) turn += TAU;
  return { cx, cy, r, from, turn };
}
function trace(ctx, g, R, upto = 1) {
  ctx.beginPath();
  if (g.line) {
    const ax = Math.cos(g.a) * R, ay = Math.sin(g.a) * R;
    ctx.moveTo(ax, ay);
    ctx.lineTo(ax + (Math.cos(g.b) * R - ax) * upto, ay + (Math.sin(g.b) * R - ay) * upto);
  } else ctx.arc(g.cx * R, g.cy * R, g.r * R, g.from, g.from + g.turn * upto, g.turn < 0);
}

// The stamp: thick foil strands inside two fine bands, from 32 bytes.
export function drawStamp(ctx, h, hex, { turn = 0, alpha = 1, grow = 1 } = {}) {
  const b = bytesOf(hex);
  const petals = 5 + (b[0] % 6), fine = 15 + (b[1] % 14), inner = 7 + (b[2] % 9);
  const paint = ctx.createConicGradient ? ctx.createConicGradient(TOP + (b[3] / 255) * TAU, 0, 0) : null;
  if (paint) for (let i = 0; i <= 12; i++) paint.addColorStop(i / 12, "rgb(" + foil(i / 12) + ")");
  const band = (R, A, n, strands, width, phase, a, style) => {
    ctx.lineWidth = width; ctx.globalAlpha = a * alpha; ctx.strokeStyle = style || paint || "rgb(" + foil(0.1) + ")";
    for (let j = 0; j < strands; j++) {
      ctx.beginPath();
      for (let i = 0; i <= 540; i++) {
        const th = (i / 540) * TAU, r = (R + A * grow * Math.cos(n * th + phase + (j * Math.PI) / strands)) * h * (0.7 + 0.3 * grow);
        if (i) ctx.lineTo(r * Math.cos(th), r * Math.sin(th)); else ctx.moveTo(r * Math.cos(th), r * Math.sin(th));
      }
      ctx.closePath(); ctx.stroke();
    }
  };
  ctx.save(); ctx.rotate(turn);
  const phi = (b[4] / 255) * TAU, amp = 0.09 + (b[5] / 255) * 0.05;
  band(0.8, 0.035, fine, 9, h * 0.0026, phi, 0.6);
  band(0.565, amp, petals, 5, h * 0.022, phi, 1);
  band(0.565, amp, petals, 5, h * 0.0045, phi + 0.12, 0.3, "#fff");
  band(0.565, amp, petals, 22, h * 0.0018, phi + 0.06, 0.2, "rgb(" + LIGHT + ")");
  ctx.restore();
  ctx.save(); ctx.rotate(-turn * 1.6);
  band(0.3, 0.03, inner, 12, h * 0.0024, phi, 0.65);
  ctx.restore();
  ctx.globalAlpha = 1;
}

export class Web {
  constructor(canvas) {
    this.canvas = canvas; this.ctx = canvas.getContext("2d");
    this.still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.layer = document.createElement("canvas"); this.lctx = this.layer.getContext("2d");
    this.visible = true;
    this.reset();
    new IntersectionObserver((e) => { this.visible = e[0].isIntersecting; }).observe(canvas);
    new ResizeObserver(() => this.fit()).observe(canvas);
    this.fit();
    const loop = (now) => { if (this.visible && !document.hidden) this.draw(now); requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  }

  // `label` runs around the rim: the mint's public key
  reset(label = "", hash = "0".repeat(64)) {
    this.label = label; this.idleHash = hash;
    this.queue = []; this.kept = []; this.fresh = []; this.bins = new Float32Array(180);
    this.mode = "idle"; this.modeAt = performance.now(); this.hit = null; this.stampHash = null;
    this.alpha = 0.2; this.perFrame = 1; this.waiter = null;
    if (this.layer.width) this.lctx.clearRect(-this.h, -this.h, this.size, this.size);
  }
  fit() {
    const dpr = Math.min(devicePixelRatio || 1, 2), size = Math.max(64, Math.round(this.canvas.clientWidth * dpr));
    if (size === this.size) return;
    this.size = size; this.h = size / 2; this.dpr = dpr;
    this.canvas.width = this.canvas.height = this.layer.width = this.layer.height = size;
    this.lctx.setTransform(1, 0, 0, 1, this.h, this.h);
    for (const t of this.kept) this.engrave(t);
  }
  get R() { return this.h * 0.8; }

  start(expectedTrails) {
    this.mode = "search"; this.modeAt = performance.now();
    this.alpha = Math.max(0.05, Math.min(0.5, 260 / Math.max(400, expectedTrails)));
  }
  add(trails) { for (const t of trails) this.queue.push(t); }

  // Resolves once every trail handed over has been drawn. Small keys fall
  // faster than an eye can follow, so the drawing may run behind the search;
  // the clock on the page shows the search's own time.
  drained(ms) {
    this.perFrame = Math.max(1, Math.ceil(this.queue.length / Math.max(1, ms / 16)));
    this.draining = true;
    if (!this.queue.length || document.hidden || !this.visible) { this.flush(); return Promise.resolve(); }
    return new Promise((r) => { this.waiter = r; });
  }
  flush() { for (const t of this.queue.splice(0)) { this.kept.push(t); this.engrave(t); } if (this.waiter) { this.waiter(); this.waiter = null; } }

  engrave(t) {
    const g = t.g || (t.g = geodesic(t.from * TAU + TOP, t.to * TAU + TOP)), x = this.lctx;
    x.globalCompositeOperation = "lighter"; x.lineWidth = 0.8 * this.dpr;
    x.strokeStyle = "rgba(" + foil(t.from) + "," + this.alpha + ")";
    trace(x, g, this.R); x.stroke();
  }
  collide(c) { this.hit = c; this.mode = "hit"; this.modeAt = performance.now(); }
  stamp(hash) { this.stampHash = hash; this.mode = "stamp"; this.modeAt = performance.now(); }

  draw(now) {
    if (!this.size) return;
    const { ctx, h, R, dpr } = this, since = now - this.modeAt, t = this.still ? 0 : now / 1000;
    ctx.setTransform(1, 0, 0, 1, h, h);
    ctx.clearRect(-h, -h, this.size, this.size);

    // new trails: into the kept layer, and bright for a moment on top
    const take = this.draining ? this.perFrame : Math.max(1, Math.ceil(this.queue.length / 8));
    for (const x of this.queue.splice(0, take)) {
      this.kept.push(x); this.engrave(x);
      const bin = Math.floor(x.to * this.bins.length) % this.bins.length;
      this.bins[bin] += 1;
      x.born = now; this.fresh.push(x);
    }
    if (this.kept.length > 14000) this.kept.splice(0, this.kept.length - 14000);
    if (this.fresh.length > 90) this.fresh.splice(0, this.fresh.length - 90);
    if (!this.queue.length && this.waiter) { this.waiter(); this.waiter = null; this.draining = false; }

    const stamped = this.mode === "stamp" ? ease(clamp(since / (this.still ? 1 : 1500))) : 0;
    const dim = this.mode === "hit" ? 1 - 0.78 * clamp(since / 300) : this.mode === "stamp" ? 0.22 * (1 - stamped) : 1;

    this.rim(t, dim, stamped);
    if (this.mode === "idle") {
      ctx.save(); ctx.globalAlpha = 1;
      this.lathe(t);
      ctx.restore();
    }
    ctx.globalAlpha = dim; ctx.drawImage(this.layer, -h, -h); ctx.globalAlpha = 1;

    if (!this.still) {
      ctx.globalCompositeOperation = "lighter";
      this.fresh = this.fresh.filter((x) => now - x.born < 620);
      for (const x of this.fresh) {
        const age = (now - x.born) / 620;
        ctx.strokeStyle = "rgba(" + foil(x.from) + "," + (0.9 * (1 - age) * dim).toFixed(3) + ")";
        ctx.lineWidth = 1.5 * dpr;
        trace(ctx, x.g, R, ease(clamp(age * 2))); ctx.stroke();
      }
      ctx.globalCompositeOperation = "source-over";
    }
    if (this.hit && this.mode === "hit") this.collision(since);
    if (this.mode === "stamp") {
      drawStamp(ctx, h, this.stampHash, { turn: t * 0.05 + (1 - stamped) * 1.4, alpha: clamp(stamped * 1.6), grow: stamped });
    }
    this.core(t);
  }

  // the rim: the public key as microprint, and a reed for every arrival
  rim(t, dim, stamped) {
    const { ctx, h, R, dpr } = this;
    ctx.strokeStyle = "rgba(" + LIGHT + ",0.5)"; ctx.lineWidth = dpr;
    ctx.beginPath(); ctx.arc(0, 0, R, 0, TAU); ctx.globalAlpha = 1 - 0.7 * stamped; ctx.stroke();
    ctx.beginPath(); ctx.arc(0, 0, h * 0.985, 0, TAU); ctx.stroke(); ctx.globalAlpha = 1;
    const max = Math.max(4, ...this.bins), n = this.bins.length;
    ctx.lineWidth = 1.6 * dpr;
    for (let i = 0; i < n; i++) {
      const a = ((i + 0.5) / n) * TAU + TOP, len = (0.006 + 0.055 * (this.bins[i] / max)) * h;
      ctx.strokeStyle = "rgba(" + (this.bins[i] ? foil(i / n) : LIGHT) + "," + (this.bins[i] ? 0.85 : 0.3) * (0.4 + 0.6 * dim) + ")";
      ctx.beginPath(); ctx.moveTo(Math.cos(a) * (R + 3 * dpr), Math.sin(a) * (R + 3 * dpr)); ctx.lineTo(Math.cos(a) * (R + 3 * dpr + len), Math.sin(a) * (R + 3 * dpr + len)); ctx.stroke();
    }
    if (!this.label) return;
    const size = Math.max(7 * dpr, h * 0.03), r = h * 0.925;
    ctx.font = "500 " + size + 'px "Martian Mono", monospace'; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillStyle = "rgba(" + LIGHT + ",0.72)";
    const step = (size * 0.84) / r, room = Math.floor(TAU / step);
    const text = (this.label + " · ").repeat(Math.max(1, Math.ceil(room / (this.label.length + 3)))).slice(0, room);
    for (let i = 0; i < text.length; i++) {
      ctx.save(); ctx.rotate((i / text.length) * TAU + t * 0.02); ctx.translate(0, -r); ctx.fillText(text[i], 0, 0); ctx.restore();
    }
  }

  // before the search: quiet lathe work from the public key's own hash
  lathe(t) {
    const { ctx, h, dpr } = this, b = bytesOf(this.idleHash);
    ctx.lineWidth = 0.8 * dpr;
    for (let k = 0; k < 3; k++) {
      const n = 6 + (b[k * 4] % 13), A = 0.035 + (b[k * 4 + 1] / 255) * 0.04, R0 = 0.4 + k * 0.15, strands = 14 + (b[k * 4 + 2] % 8);
      ctx.strokeStyle = "rgba(" + foil(b[k * 4 + 3] / 255) + ",0.34)";
      for (let j = 0; j < strands; j++) {
        ctx.beginPath();
        for (let i = 0; i <= 260; i++) {
          const th = (i / 260) * TAU, r = (R0 + A * Math.cos(n * th + (j * Math.PI) / strands + t * (k % 2 ? -0.09 : 0.07)) + 0.012 * Math.cos(3 * th - (j * TAU) / strands)) * h;
          if (i) ctx.lineTo(r * Math.cos(th), r * Math.sin(th)); else ctx.moveTo(r * Math.cos(th), r * Math.sin(th));
        }
        ctx.stroke();
      }
    }
  }

  // two trails that ended at one point
  collision(since) {
    const { ctx, R, dpr } = this, p = this.still ? 1 : ease(clamp(since / 700));
    for (const s of [this.hit.a, this.hit.b]) {
      const g = geodesic(s.from * TAU + TOP, s.to * TAU + TOP);
      ctx.strokeStyle = "rgba(" + ROSE + ",0.25)"; ctx.lineWidth = 9 * dpr; trace(ctx, g, R, p); ctx.stroke();
      ctx.strokeStyle = "rgb(" + ROSE + ")"; ctx.lineWidth = 2.6 * dpr; trace(ctx, g, R, p); ctx.stroke();
    }
    if (p < 0.98) return;
    const a = this.hit.a.to * TAU + TOP, x = Math.cos(a) * R, y = Math.sin(a) * R;
    ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.arc(x, y, 4 * dpr, 0, TAU); ctx.fill();
    for (let k = 0; k < 3; k++) {
      const q = clamp((since - 700 - k * 160) / 900);
      if (!q || q >= 1) continue;
      ctx.strokeStyle = "rgba(" + ROSE + "," + (1 - q) + ")"; ctx.lineWidth = 2 * dpr;
      ctx.beginPath(); ctx.arc(x, y, (6 + 70 * ease(q)) * dpr, 0, TAU); ctx.stroke();
    }
  }

  // a dark medallion under the figures in the middle of the disc
  core() {
    const { ctx, h, dpr } = this;
    ctx.fillStyle = "#1b1340"; ctx.beginPath(); ctx.arc(0, 0, h * 0.225, 0, TAU); ctx.fill();
    ctx.strokeStyle = "rgba(" + LIGHT + ",0.75)"; ctx.lineWidth = dpr; ctx.stroke();
    ctx.strokeStyle = "rgba(" + LIGHT + ",0.3)"; ctx.beginPath(); ctx.arc(0, 0, h * 0.24, 0, TAU); ctx.stroke();
  }
}
