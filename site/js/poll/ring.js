// The picture of a poll: a ring of people, each holding one sealed ballot.
//
// While people join, every ballot sits next to a name. When the list closes
// the ballots leave the names and change places until nothing says which is
// whose, which is what the proof does. The order is drawn at random on this
// device and means nothing: when a vote arrives, some ballot fills in, not
// "the" ballot. In the end they line up by answer. The rosette in the
// middle is drawn from the hash of the list, so it is the same on every
// screen that shows the same list.
import { bands } from "../guilloche.js";

const TAU = Math.PI * 2, TOP = -Math.PI / 2;
const INK = "#1b1340", LIFT = "#f5f4fb", SOFT = "86,76,133";
export const INKS = ["#1b1340", "#0b7566", "#d21d57", "#6a48f2", "#a85c00", "#4c6a92"]; // one per answer
const clamp = (x) => Math.max(0, Math.min(1, x));
const smooth = (x) => { const t = clamp(x); return t * t * (3 - 2 * t); };
const near = (a, b) => { let d = (b - a) % TAU; if (d > Math.PI) d -= TAU; if (d < -Math.PI) d += TAU; return d; };

export class Ring {
  constructor(canvas) {
    this.canvas = canvas; this.ctx = canvas.getContext("2d");
    this.still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.names = []; this.slips = []; this.phase = "gather"; this.voted = 0; this.seal = null; this.mixed = 0; this.from = 0;
    this.visible = true; this.last = 0;
    new IntersectionObserver((e) => { this.visible = e[0].isIntersecting; }).observe(canvas);
    new ResizeObserver(() => { this.fit(); this.draw(performance.now(), 0); }).observe(canvas);
    if (document.fonts) document.fonts.ready.then(() => this.draw(performance.now(), 0));
    this.fit();
    const loop = (now) => {
      if (this.visible && !document.hidden && now - this.last > 15) { const dt = Math.min(0.05, (now - this.last) / 1000); this.last = now; this.draw(now, dt); }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }
  fit() {
    const dpr = Math.min(devicePixelRatio || 1, 2), size = Math.max(64, Math.round(this.canvas.clientWidth * dpr));
    this.dpr = dpr; this.size = size; this.h = size / 2;
    if (this.canvas.width !== size) this.canvas.width = this.canvas.height = size;
  }

  // phase: "gather" (names hold ballots), "vote" (mixed), "result" (sorted),
  // "open" (ballots stay with their names; `signed` says which of them fill)
  set({ names, phase, voted = 0, tally = null, seal = null, me = -1, signed = [], bare = false }) {
    this.bare = bare; // nobody holds an envelope yet
    const n = names.length, first = !this.slips.length && !this.names.length;
    this.names = names; this.me = me; this.voted = voted;
    if (seal && seal !== this.seal) { this.seal = seal; this.rosette = bands(seal, 4); }
    if (!seal) { this.seal = null; this.rosette = null; }
    while (this.slips.length > n) this.slips.pop();
    while (this.slips.length < n) {
      const a = this.angle(this.slips.length, n);
      this.slips.push({ a, r: this.still || (first && phase !== "gather") ? 0.5 : 1.5, spin: 0, fill: 0, ink: INK, seat: this.slips.length, born: performance.now() });
    }
    const home = (x) => x === "gather" || x === "open";
    if (phase !== this.phase || (!home(phase) && this.slips.some((s) => s.seat >= n))) {
      if (!home(phase) && home(this.phase)) this.mix();
      if (home(phase)) this.slips.forEach((s, i) => { s.seat = i; });
      this.phase = phase;
    }
    // who fills in is picked by seat after mixing, so it is nobody's in particular
    const order = this.slips.slice().sort((x, y) => x.seat - y.seat);
    if (phase === "open") order.forEach((s, i) => { s.on = signed[i] ? 1 : 0; s.ink = INKS[1]; });
    else if (phase === "result" && tally) {
      const inks = []; tally.forEach((c, k) => { for (let i = 0; i < c; i++) inks.push(INKS[k % INKS.length]); });
      // they line up by answer from a random place on, for the same reason
      order.forEach((s, i) => { const k = (i + this.from) % n; s.on = k < inks.length ? 1 : 0; s.ink = inks[k] || INK; });
    } else order.forEach((s) => { s.on = phase === "vote" && s.rank < voted ? 1 : 0; s.ink = INK; });
  }
  angle(i, n) { return TOP + (i / Math.max(1, n)) * TAU; }
  mix() {
    const n = this.slips.length, draw = () => { const p = Array.from({ length: n }, (_, i) => i); for (let i = n - 1; i > 0; i--) { const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1); [p[i], p[j]] = [p[j], p[i]]; } return p; };
    const seats = draw(), ranks = draw();
    this.slips.forEach((s, i) => { s.seat = seats[i]; s.rank = ranks[i]; });
    this.from = crypto.getRandomValues(new Uint32Array(1))[0] % Math.max(1, n);
    this.mixedAt = performance.now();
  }

  draw(now, dt) {
    const { ctx, h, dpr } = this, n = this.names.length, t = this.still ? 0 : now / 1000;
    if (!h) return;
    ctx.setTransform(1, 0, 0, 1, h, h); ctx.clearRect(-h, -h, this.size, this.size);
    const apart = this.phase === "gather" || this.phase === "open" ? 0 : 1;
    this.mixed += (apart - this.mixed) * (this.still ? 1 : 1 - Math.exp(-dt * 2.4));

    // two fine rules and the list's rosette
    ctx.strokeStyle = "rgba(27,19,64,0.35)"; ctx.lineWidth = dpr;
    for (const r of [0.665, 0.345]) { ctx.beginPath(); ctx.arc(0, 0, r * h, 0, TAU); ctx.stroke(); }
    if (this.rosette) for (const b of this.rosette) {
      ctx.strokeStyle = "rgba(" + b.ink + ",0.3)"; ctx.lineWidth = 0.7 * dpr;
      for (let j = 0; j < b.strands; j++) {
        const p1 = b.phi + (j * Math.PI) / b.strands + t * b.spin, p2 = (-2 * j * Math.PI) / b.strands;
        ctx.beginPath();
        for (let i = 0; i <= 200; i++) {
          const th = (i / 200) * TAU, r = (0.2 + b.R * 0.13 + b.A * 0.45 * Math.cos(b.n * th + p1) + b.B * 0.4 * Math.cos(b.m * th + p2)) * h;
          if (i) ctx.lineTo(r * Math.cos(th), r * Math.sin(th)); else ctx.moveTo(r * Math.cos(th), r * Math.sin(th));
        }
        ctx.stroke();
      }
    }

    const size = h * Math.min(0.15, 1.05 / Math.max(6, n)), stirring = this.mixedAt ? clamp((now - this.mixedAt) / 1900) : 1;
    // while a name still holds its ballot, a hairline joins them
    if (this.mixed < 0.98) for (let i = 0; i < n; i++) {
      const a = this.angle(i, n);
      ctx.strokeStyle = "rgba(27,19,64," + 0.4 * (1 - this.mixed) + ")";
      ctx.beginPath(); ctx.moveTo(Math.cos(a) * h * 0.58, Math.sin(a) * h * 0.58); ctx.lineTo(Math.cos(a) * h * 0.695, Math.sin(a) * h * 0.695); ctx.stroke();
    }
    // once mixed, a ballot rests between two names, never beside one, so that
    // none seems to belong to anybody
    const past = apart ? Math.PI / Math.max(1, n) : 0;
    for (const s of this.slips) {
      const aim = this.angle(s.seat, n) + past, wave = apart && !this.still ? Math.sin(Math.PI * smooth(stirring)) : 0;
      const k = this.still ? 1 : 1 - Math.exp(-dt * (apart && stirring < 1 ? 3.2 : 6));
      s.a += near(s.a, aim) * k;
      s.r += (0.505 - 0.16 * wave * (s.seat % 2 ? 1 : -0.35) - s.r) * k;
      s.fill += (s.on - s.fill) * (this.still ? 1 : 1 - Math.exp(-dt * 5));
      this.slip(s, size, t, wave);
    }
    if (n <= 18) this.labels(n); // more would overlap; the list below names everyone
  }

  slip(s, size, t, wave) {
    if (this.bare) { const { ctx, h, dpr } = this; ctx.fillStyle = LIFT; ctx.strokeStyle = INK; ctx.lineWidth = dpr; ctx.beginPath(); ctx.arc(Math.cos(s.a) * s.r * h, Math.sin(s.a) * s.r * h, size * 0.2, 0, TAU); ctx.fill(); ctx.stroke(); return; }
    const { ctx, h, dpr } = this, w = size * 1.42, q = size, bob = this.still || this.phase !== "gather" ? 0 : Math.sin(t * 1.3 + s.seat * 1.7) * 0.004 * h;
    ctx.save();
    ctx.translate(Math.cos(s.a) * s.r * h, Math.sin(s.a) * s.r * h + bob);
    ctx.rotate(wave * 1.4 * (s.seat % 2 ? 1 : -1));
    ctx.fillStyle = "rgba(27,19,64,0.14)"; ctx.fillRect(-w / 2 + 2 * dpr, -q / 2 + 3 * dpr, w, q);
    ctx.fillStyle = LIFT; ctx.fillRect(-w / 2, -q / 2, w, q);
    if (s.fill > 0.01) { ctx.globalAlpha = s.fill; ctx.fillStyle = s.ink; ctx.fillRect(-w / 2, -q / 2, w, q); ctx.globalAlpha = 1; }
    ctx.strokeStyle = INK; ctx.lineWidth = dpr; ctx.strokeRect(-w / 2, -q / 2, w, q);
    ctx.strokeStyle = s.fill > 0.5 ? "rgba(245,244,251,0.6)" : "rgba(27,19,64,0.5)";
    ctx.beginPath(); ctx.moveTo(-w / 2, -q / 2); ctx.lineTo(0, q * 0.12); ctx.lineTo(w / 2, -q / 2); ctx.stroke();
    const foil = ctx.createLinearGradient(-q * 0.17, -q * 0.1, q * 0.17, q * 0.25);
    [["#ff4d9d", 0], ["#ffb23e", 0.35], ["#1fd3a6", 0.65], ["#7c5cff", 1]].forEach(([c, at]) => foil.addColorStop(at, c));
    ctx.fillStyle = foil; ctx.beginPath(); ctx.arc(0, q * 0.1, q * 0.17, 0, TAU); ctx.fill();
    ctx.restore();
  }

  labels(n) {
    const { ctx, h, dpr } = this, size = Math.max(10.5 * dpr, h * (n > 16 ? 0.042 : 0.054));
    ctx.textBaseline = "middle";
    for (let i = 0; i < n; i++) {
      const a = this.angle(i, n), x = Math.cos(a), y = Math.sin(a);
      ctx.font = (i === this.me ? "750 " : "500 ") + size * 0.94 + 'px "Figtree", sans-serif';
      ctx.fillStyle = i === this.me ? INK : "rgba(" + SOFT + "," + (1 - 0.12 * this.mixed) + ")";
      ctx.textAlign = Math.abs(x) < 0.25 ? "center" : x > 0 ? "left" : "right";
      const room = Math.abs(x) < 0.25 ? h * 0.8 : h * (1 - 0.72 * Math.abs(x)) - 4 * dpr;
      let text = this.names[i] || "?";
      while (text.length > 2 && ctx.measureText(text).width > room) text = text.slice(0, text.endsWith("…") ? -2 : -1) + "…";
      ctx.fillText(text, x * h * 0.72, y * h * (Math.abs(x) < 0.25 ? 0.755 : 0.72));
    }
  }
}
