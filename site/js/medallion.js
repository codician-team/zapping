// The mint's seal, engraved as a banknote medallion.
//
// Every line comes from the mint itself. The rosette, the braided cord and
// the lathe work in the centre are drawn from the 32 bytes of the seal hash,
// so one changed bit gives a different engraving. The dial around the edge
// has one sector per denomination tree, with one reed per note sealed in it
// (rose for the spent ones). The microprint ring carries the full seal hash.
// The numeral in the centre is the supply.
//
// Each part is engraved once into its own layer; the frame loop only turns
// the layers against each other, which is what makes the moiré move.
import { DENOMINATIONS } from "./core.js";
import { fmt } from "./ui.js";

const TAU = Math.PI * 2;
const INK = "27,19,64", SOFT = "86,76,133", VIOLET = "124,92,255", TEAL = "11,117,102", ROSE = "210,29,87", LIFT = "245,244,251";
const TOP = -Math.PI / 2;

function bytesOf(hex) {
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = parseInt((hex || "").substr(i * 2, 2), 16) || 0;
  return out;
}

function sheet(size) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const x = c.getContext("2d");
  x.translate(size / 2, size / 2);
  x.lineJoin = "round";
  return [c, x];
}

// a closed curve r(θ), in units of the half-size h
function curve(x, h, steps, r) {
  x.beginPath();
  for (let i = 0; i <= steps; i++) {
    const th = (i / steps) * TAU, rr = r(th) * h;
    if (i) x.lineTo(rr * Math.cos(th), rr * Math.sin(th)); else x.moveTo(rr * Math.cos(th), rr * Math.sin(th));
  }
  x.stroke();
}

function ring(x, h, r, width, color) {
  x.beginPath(); x.arc(0, 0, r * h, 0, TAU); x.lineWidth = width; x.strokeStyle = color; x.stroke();
}

// Four woven bands between radius 0.27 and 0.76, from the seal hash.
function rosetteBands(b) {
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

function engraveBand(x, h, band, steps) {
  const delta = Math.PI / band.strands;
  for (let j = 0; j < band.strands; j++) {
    const p1 = band.phi + j * delta, p2 = -2 * j * delta;
    curve(x, h, steps, (th) => band.R + band.A * Math.cos(band.n * th + p1) + band.B * Math.cos(band.m * th + p2));
  }
}

export class Medallion {
  constructor(canvas) {
    this.canvas = canvas;
    this.box = canvas.parentElement;
    this.ctx = canvas.getContext("2d");
    this.still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.state = null; this.status = {}; this.shown = null; this.caption = "in circulation";
    this.plateOpts = null; this.pulse = null; this.prev = null; this.mix = 1;
    this.numerals = new Map();
    this.visible = true; this.last = 0; this.size = 0;
    this.fonts = document.fonts
      ? Promise.all([document.fonts.load('italic 500 40px "Bodoni Moda"'), document.fonts.load('500 20px "Martian Mono"'), document.fonts.load('italic 400 20px "Newsreader"')]).catch(() => {})
      : Promise.resolve();
    this.fonts.then(() => { this.numerals.clear(); this.layers && this.rebuild(true); });

    // the foil under the braided cord, which follows the pointer like a hologram
    this.foil = document.createElement("i");
    this.foil.className = "foil"; this.foil.setAttribute("aria-hidden", "true");
    this.box.append(this.foil);
    this.box.addEventListener("pointermove", (e) => {
      const r = this.box.getBoundingClientRect();
      const dx = (e.clientX - r.left) / r.width - 0.5, dy = (e.clientY - r.top) / r.height - 0.5;
      this.pointer = Math.atan2(dy, dx);
      if (!this.still) { this.box.style.setProperty("--ry", (dx * 7).toFixed(2) + "deg"); this.box.style.setProperty("--rx", (-dy * 7).toFixed(2) + "deg"); }
    });
    this.box.addEventListener("pointerleave", () => { this.pointer = null; this.box.style.setProperty("--ry", "0deg"); this.box.style.setProperty("--rx", "0deg"); });

    new IntersectionObserver((e) => { this.visible = e[0].isIntersecting; }).observe(canvas);
    new ResizeObserver(() => { if (this.fit()) this.rebuild(false); this.draw(performance.now()); }).observe(canvas);
    const loop = (now) => {
      if (this.visible && !document.hidden && now - this.last > 30) { this.last = now; this.draw(now); }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  // ---------------------------------------------------------------- input
  set(state) {
    const sealChanged = !this.state || this.state.seal !== state.seal;
    this.state = state;
    if (this.shown === null || this.following) { this.shown = state.supply; this.following = true; }
    this.rebuild(sealChanged);
  }
  // the centre numeral; null follows the mint's supply again
  count(n) { this.following = n === null; this.shown = n === null ? (this.state ? this.state.supply : null) : n; }
  say(text) { this.caption = text; }
  tree(d, status) { this.status[d] = status; this.buildDial(); }
  clearTrees() { this.status = {}; this.buildDial(); }
  plate(opts) { this.plateOpts = opts; }
  flash(ok) { this.pulse = { t0: performance.now(), ok }; this.box.classList.remove("flash"); void this.box.offsetWidth; this.box.classList.add("flash"); }

  // ---------------------------------------------------------------- layers
  fit() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const size = Math.max(64, Math.round(this.canvas.clientWidth * dpr));
    this.dpr = dpr;
    if (size === this.size) return false;
    this.size = size; this.canvas.width = this.canvas.height = size;
    return true;
  }

  rebuild(fade) {
    if (!this.state) return;
    if (!this.size) this.fit();
    const S = this.size, h = S / 2, d = this.dpr, b = bytesOf(this.state.seal);
    if (fade && this.layers && !this.still) { this.prev = this.layers; this.mix = 0; this.changed = performance.now(); }
    const L = {};
    const steps = Math.round(Math.min(1100, 420 + S * 0.55));

    // rim: a reeded coin edge
    {
      const [c, x] = sheet(S); L.rim = c;
      ring(x, h, 0.992, 1.3 * d, "rgba(" + INK + ",0.9)");
      ring(x, h, 0.957, 0.7 * d, "rgba(" + INK + ",0.7)");
      x.strokeStyle = "rgba(" + INK + ",0.5)"; x.lineWidth = 0.6 * d;
      x.beginPath();
      for (let i = 0; i < 360; i++) {
        const a = (i / 360) * TAU;
        x.moveTo(Math.cos(a) * 0.962 * h, Math.sin(a) * 0.962 * h);
        x.lineTo(Math.cos(a) * 0.986 * h, Math.sin(a) * 0.986 * h);
      }
      x.stroke();
    }

    // the rosette, in two inks that turn against each other
    const bands = rosetteBands(b);
    const draw2 = (inkA, inkB, alpha, width) => {
      const [a, xa] = sheet(S), [bb, xb] = sheet(S);
      xa.lineWidth = xb.lineWidth = width * d;
      xa.strokeStyle = "rgba(" + inkA + "," + alpha + ")"; xb.strokeStyle = "rgba(" + inkB + "," + alpha + ")";
      bands.forEach((band, k) => engraveBand(k % 2 ? xb : xa, h, band, steps));
      return [a, bb];
    };
    [L.rosA, L.rosB] = draw2(INK, VIOLET, 0.3, 0.55);
    [L.plateA, L.plateB] = draw2(TEAL, TEAL, 0.42, 0.6);

    // the braided cord: two bundles of four lines that cross twice a cycle
    {
      const N = 42 + (b[28] % 6) * 6, mid = 0.818, amp = 0.021;
      const cord = (shift, ink) => {
        const [c, x] = sheet(S);
        x.strokeStyle = "rgba(" + ink + ",0.62)"; x.lineWidth = 0.6 * d;
        for (let j = 0; j < 4; j++) curve(x, h, N * 22, (th) => mid + amp * Math.sin(N * th + shift + j * 0.3));
        return c;
      };
      L.cordA = cord(0, INK); L.cordB = cord(Math.PI, SOFT);
      const [c, x] = sheet(S); L.cordRim = c;
      ring(x, h, mid + amp + 0.016, 0.7 * d, "rgba(" + INK + ",0.75)");
      ring(x, h, mid - amp - 0.016, 0.7 * d, "rgba(" + INK + ",0.75)");
    }

    // lathe work in the centre: wavy rings whose phase spirals, in two
    // directions, so they weave like engine turning
    {
      const [c, x] = sheet(S); L.lathe = c;
      const m = 6 + (b[29] % 7), rings = 46;
      x.lineWidth = 0.55 * d;
      for (const dir of [1, -1]) {
        x.strokeStyle = "rgba(" + (dir > 0 ? INK : VIOLET) + ",0.2)";
        for (let i = 1; i <= rings; i++) {
          const r0 = (0.268 * i) / rings;
          curve(x, h, 360, (th) => r0 * (1 + 0.075 * Math.cos(m * th + dir * i * 0.42)));
        }
      }
    }

    // microprint: the whole seal hash, the epoch and the counts, round the dial
    {
      const [c, x] = sheet(S); L.micro = c;
      const st = this.state;
      const text = ("mint seal " + st.seal + " · epoch " + st.epoch + " · notes " + st.leaves + " · spent " + st.spent + " · supply " + st.supply + " · ").toUpperCase();
      x.font = "500 " + (0.0172 * S).toFixed(1) + 'px "Martian Mono", ui-monospace, monospace';
      x.fillStyle = "rgba(" + SOFT + ",0.95)"; x.textAlign = "center"; x.textBaseline = "middle";
      const r = 0.876 * h, w = x.measureText("0").width * 1.08, n = Math.floor((TAU * r) / w);
      for (let i = 0; i < n; i++) {
        x.save(); x.rotate(TOP + (i / n) * TAU + Math.PI / 2); x.translate(0, -r); x.fillText(text[i % text.length], 0, 0); x.restore();
      }
    }

    this.layers = L;
    this.buildDial();
  }

  // one sector per denomination tree, one reed per note sealed in it
  buildDial() {
    if (!this.state || !this.size) return;
    const S = this.size, h = S / 2, d = this.dpr;
    const [c, x] = sheet(S);
    const k7 = DENOMINATIONS.length, gap = k7 > 10 ? 0.045 : 0.07, span = TAU / k7 - gap, slots = k7 > 10 ? 14 : 30, keep = k7 > 10 ? 6 : 6;
    const label = (d) => (d >= 1024 ? d / 1024 + "k" : String(d));
    const fs = (k7 > 10 ? 0.024 : 0.032) * S, ground = (k7 > 10 ? 0.036 : 0.04) * h;
    DENOMINATIONS.forEach((den, k) => {
      const tr = this.state.trees[den] || { leaves: 0, spent: 0 };
      const a0 = TOP + (k * TAU) / k7 + gap / 2, mid = a0 + span / 2;
      const status = this.status[den];
      // status rule under the sector
      x.beginPath(); x.arc(0, 0, 0.898 * h, a0, a0 + span);
      x.lineWidth = (status ? 2.2 : 1) * d;
      x.strokeStyle = status === "ok" ? "rgba(" + TEAL + ",1)" : status === "bad" ? "rgba(" + ROSE + ",1)" : "rgba(" + INK + ",0.45)";
      x.stroke();
      // reeds: spent ones in cancellation ink, live ones in ink, empty slots faint
      let idx = 0;
      for (let p = 0; p < slots; p++) {
        if (p >= (slots - keep) / 2 && p < (slots + keep) / 2) continue;
        const a = a0 + ((p + 0.5) / slots) * span;
        const color = idx < tr.spent ? "rgba(" + ROSE + ",0.9)" : idx < tr.leaves ? "rgba(" + INK + ",0.92)" : "rgba(" + INK + ",0.16)";
        const r1 = idx < tr.leaves ? 0.95 : 0.935;
        x.beginPath(); x.moveTo(Math.cos(a) * 0.907 * h, Math.sin(a) * 0.907 * h); x.lineTo(Math.cos(a) * r1 * h, Math.sin(a) * r1 * h);
        x.lineWidth = (idx < tr.leaves ? 1.5 : 0.8) * d; x.strokeStyle = color; x.stroke();
        idx++;
      }
      // the denomination, upright like the numerals of a clock face, on a
      // small paper ground so the reeds and the microprint never cross it
      x.save(); x.translate(Math.cos(mid) * 0.926 * h, Math.sin(mid) * 0.926 * h);
      x.fillStyle = "rgb(" + LIFT + ")"; x.beginPath(); x.arc(0, 0, ground, 0, TAU); x.fill();
      x.font = "italic 600 " + fs.toFixed(1) + 'px "Bodoni Moda", Didot, serif';
      x.fillStyle = status === "bad" ? "rgb(" + ROSE + ")" : status === "ok" ? "rgb(" + TEAL + ")" : "rgb(" + INK + ")";
      x.textAlign = "center"; x.textBaseline = "middle"; x.fillText(label(den), 0, 0.004 * h);
      x.restore();
      // a lozenge between sectors
      const ab = a0 - gap / 2;
      x.save(); x.rotate(ab); x.translate(0.926 * h, 0); x.rotate(Math.PI / 4);
      x.fillStyle = "rgba(" + INK + ",0.85)"; const q = 0.009 * h; x.fillRect(-q, -q, 2 * q, 2 * q); x.restore();
    });
    this.dial = c;
  }

  // the centre numeral, filled with engraved hatching
  numeral(text) {
    const key = text + "@" + this.size;
    if (this.numerals.has(key)) return this.numerals.get(key);
    const S = this.size, d = this.dpr;
    const c = document.createElement("canvas");
    const w = Math.round(0.2 * S), hh = Math.round(0.11 * S);
    c.width = w; c.height = hh;
    const x = c.getContext("2d");
    let fs = 0.078 * S;
    x.font = "italic 500 " + fs + 'px "Bodoni Moda", Didot, serif';
    const tw = x.measureText(text).width;
    if (tw > w * 0.92) { fs *= (w * 0.92) / tw; x.font = "italic 500 " + fs + 'px "Bodoni Moda", Didot, serif'; }
    x.textAlign = "center"; x.textBaseline = "alphabetic";
    x.fillStyle = "#000"; x.fillText(text, w / 2, hh * 0.78);
    x.globalCompositeOperation = "source-in";
    x.fillStyle = "rgb(" + INK + ")"; x.fillRect(0, 0, w, hh);
    x.globalCompositeOperation = "destination-out";
    x.fillStyle = "rgba(0,0,0,0.62)";
    const gapPx = Math.max(1, 0.9 * d);
    for (let y = 0; y < hh; y += gapPx * 2.4) x.fillRect(0, y, w, gapPx);
    x.globalCompositeOperation = "source-over";
    if (this.numerals.size > 80) this.numerals.clear();
    this.numerals.set(key, c);
    return c;
  }

  // ---------------------------------------------------------------- frame
  draw(now) {
    const L = this.layers;
    if (!L) return;
    const { ctx } = this, S = this.size, h = S / 2, d = this.dpr;
    const t = this.still ? 0 : now / 1000;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, S, S);
    ctx.imageSmoothingQuality = "high";
    const put = (img, rot, alpha, scale = 1) => {
      if (!img || alpha <= 0) return;
      ctx.save(); ctx.globalAlpha = alpha; ctx.translate(h, h); if (rot) ctx.rotate(rot); if (scale !== 1) ctx.scale(scale, scale);
      ctx.drawImage(img, -h, -h); ctx.restore();
    };
    if (this.mix < 1) this.mix = Math.min(1, (now - this.changed) / 1400);
    const e = this.mix * this.mix * (3 - 2 * this.mix);
    const tracing = !!(this.plateOpts && this.plateOpts.sweep < 1);
    const dim = tracing ? 0.26 : 1;
    const rA = t * 0.028, rB = -t * 0.021;

    put(L.rim, 0, 1);
    const turnSet = (set, alpha) => {
      put(set.cordA, t * 0.018, alpha); put(set.cordB, -t * 0.014, alpha); put(set.cordRim, 0, alpha);
      put(set.rosA, rA, alpha * dim); put(set.rosB, rB, alpha * dim);
      put(set.micro, -t * 0.009, alpha);
      put(set.lathe, t * 0.012, alpha);
    };
    if (this.prev && e < 1) turnSet(this.prev, 1 - e);
    turnSet(L, e < 1 ? e : 1);
    put(this.dial, 0, 1);

    // the audit's plate: traced over the seal, then brought into register
    const p = this.plateOpts;
    if (p) {
      const sweep = Math.min(1, p.sweep == null ? 1 : p.sweep);
      ctx.save(); ctx.translate(h, h);
      if (sweep < 1) {
        ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, 0.78 * h, TOP, TOP + sweep * TAU); ctx.closePath(); ctx.clip();
      }
      ctx.translate(-h, -h);
      const img = p.ink === "rose" ? this.roseLayers() : [L.plateA, L.plateB];
      put(img[0], rA + (p.rot || 0), p.alpha == null ? 0.85 : p.alpha, p.scale || 1);
      put(img[1], rB + (p.rot || 0), p.alpha == null ? 0.85 : p.alpha, p.scale || 1);
      ctx.restore();
      if (sweep < 1) {
        const a = TOP + sweep * TAU;
        ctx.save(); ctx.translate(h, h);
        if (ctx.createConicGradient) {
          const g = ctx.createConicGradient(a - 0.5, 0, 0);
          g.addColorStop(0, "rgba(" + TEAL + ",0)"); g.addColorStop(0.5 / TAU, "rgba(" + TEAL + ",0.16)"); g.addColorStop(0.5 / TAU + 0.0001, "rgba(" + TEAL + ",0)");
          ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, 0.78 * h, 0, TAU); ctx.arc(0, 0, 0.25 * h, TAU, 0, true); ctx.fill();
        }
        ctx.strokeStyle = "rgba(" + ROSE + ",0.9)"; ctx.lineWidth = 1.4 * d;
        ctx.beginPath(); ctx.moveTo(Math.cos(a) * 0.25 * h, Math.sin(a) * 0.25 * h); ctx.lineTo(Math.cos(a) * 0.79 * h, Math.sin(a) * 0.79 * h); ctx.stroke();
        ctx.fillStyle = "rgb(" + ROSE + ")"; ctx.beginPath(); ctx.arc(Math.cos(a) * 0.79 * h, Math.sin(a) * 0.79 * h, 3 * d, 0, TAU); ctx.fill();
        ctx.restore();
      }
    }

    // the registration pulse: one ring of the second ink running outwards
    if (this.pulse) {
      const q = (now - this.pulse.t0) / 1100;
      if (q >= 1 || this.still) this.pulse = null;
      else {
        const ease = 1 - Math.pow(1 - q, 3);
        ctx.save(); ctx.translate(h, h);
        ctx.strokeStyle = "rgba(" + (this.pulse.ok ? TEAL : ROSE) + "," + (0.85 * (1 - q)).toFixed(3) + ")";
        ctx.lineWidth = (1 + 5 * (1 - q)) * d;
        ctx.beginPath(); ctx.arc(0, 0, (0.22 + ease * 0.74) * h, 0, TAU); ctx.stroke();
        ctx.restore();
      }
    }

    // the medallion: paper, a beaded frame, the numeral and its caption
    ctx.save(); ctx.translate(h, h);
    ctx.fillStyle = "rgba(" + LIFT + ",0.86)";
    ctx.beginPath(); ctx.arc(0, 0, 0.236 * h, 0, TAU); ctx.fill();
    ring(ctx, h, 0.236, 1.2 * d, "rgba(" + INK + ",0.95)");
    ring(ctx, h, 0.268, 0.6 * d, "rgba(" + INK + ",0.6)");
    ctx.fillStyle = "rgba(" + INK + ",0.85)";
    const beads = 72;
    for (let i = 0; i < beads; i++) {
      const a = (i / beads) * TAU + t * 0.02;
      ctx.beginPath(); ctx.arc(Math.cos(a) * 0.252 * h, Math.sin(a) * 0.252 * h, 0.0042 * h, 0, TAU); ctx.fill();
    }
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.font = "600 " + (0.0168 * S).toFixed(1) + 'px "Martian Mono", ui-monospace, monospace';
    ctx.fillStyle = "rgb(" + SOFT + ")";
    spaced(ctx, "MINT'S SEAL", 0, -0.135 * h, 0.14);
    if (this.shown !== null && this.shown !== undefined) {
      const img = this.numeral(fmt(this.shown));
      ctx.drawImage(img, -img.width / 2, 0.035 * h - img.height * 0.78);
    }
    ctx.font = "italic 400 " + (0.03 * S).toFixed(1) + 'px "Newsreader", Georgia, serif';
    ctx.fillStyle = this.caption.startsWith("out") ? "rgb(" + ROSE + ")" : this.caption.startsWith("in reg") ? "rgb(" + TEAL + ")" : "rgb(" + INK + ")";
    ctx.fillText(this.caption, 0, 0.088 * h);
    ctx.font = "500 " + (0.0135 * S).toFixed(1) + 'px "Martian Mono", ui-monospace, monospace';
    ctx.fillStyle = "rgba(" + SOFT + ",0.9)";
    if (this.state) spaced(ctx, this.state.seal.slice(0, 6) + "…" + this.state.seal.slice(-4), 0, 0.148 * h, 0.08);
    ctx.restore();

    // the foil follows the pointer, or turns slowly by itself
    const fa = this.pointer != null ? (this.pointer * 180) / Math.PI : (t * 14) % 360;
    this.box.style.setProperty("--fa", fa.toFixed(1) + "deg");
  }

  roseLayers() {
    if (this.roseFor !== this.layers) {
      const tint = (img) => {
        const c = document.createElement("canvas"); c.width = c.height = this.size;
        const x = c.getContext("2d"); x.drawImage(img, 0, 0);
        x.globalCompositeOperation = "source-in"; x.fillStyle = "rgb(" + ROSE + ")"; x.fillRect(0, 0, this.size, this.size);
        return c;
      };
      this.rose = [tint(this.layers.plateA), tint(this.layers.plateB)];
      this.roseFor = this.layers;
    }
    return this.rose;
  }
}

// letter-spaced text, centred on (x, y)
function spaced(ctx, text, x, y, em) {
  const size = parseFloat(ctx.font.match(/([\d.]+)px/)[1]);
  const gap = size * em;
  const widths = [...text].map((ch) => ctx.measureText(ch).width);
  const total = widths.reduce((a, b) => a + b, 0) + gap * (text.length - 1);
  let at = x - total / 2;
  const align = ctx.textAlign; ctx.textAlign = "left";
  [...text].forEach((ch, i) => { ctx.fillText(ch, at, y); at += widths[i] + gap; });
  ctx.textAlign = align;
}
