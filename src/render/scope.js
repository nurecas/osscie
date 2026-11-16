// The scope display: maps engine frames to polylines for the phosphor renderer, per display mode, and
// keeps a short history in signal units so exports can re-render the same image at any resolution.

import { Phosphor } from './phosphor.js';
import { MATH } from '../engine/core.js';

export const REF_SLOT = 5;
const HISTORY_FLOATS = 6e6;
const WF_ROWS_PER_SEC = 40; // waterfall scroll speed: 512 rows hold about 13 s

/**
 * Settings the display depends on, flattened for quick comparison.
 * @param {any} s settings
 */
function mappingKey(s, cssW, cssH) {
  return JSON.stringify([s.mode, s.ch.map((c) => [c.on, c.vdiv, c.offset]), s.math.on, s.math.vdiv, s.math.offset,
    s.time.tdiv, s.time.pos, s.time.roll, s.xy, s.ring, s.fft.logf, s.fft.top, s.fft.range, s.fft.size, s.fft.fmax, cssW, cssH]);
}

export class Scope {
  /**
   * @param {HTMLCanvasElement|OffscreenCanvas} canvas
   * @param {{maxPixels?: number, preserve?: boolean}} [opts]
   */
  constructor(canvas, opts = {}) {
    this.ph = new Phosphor(canvas, opts);
    this.settings = null;
    this.cssW = 1; this.cssH = 1; this.dpr = 1;
    this.grid = { x: 0, y: 0, w: 1, h: 1 };
    this.divs = [10, 8];
    this.key = '';
    this.cache = null;       // last drawn lines, redrawn when no new data arrives
    this.history = [];
    this.historyFloats = 0;
    this.ref = null;         // reference trace: {t: Float32Array pairs (t, v), slotOf, vdiv, offset}
    this.lastSpectra = null;
    this.peaks = [];
    this.fs = 0;
    this.pre = 0; this.W = 0; this.roll = false;
    this.time = 0;
  }

  /** @param {number} cssW @param {number} cssH @param {number} dpr */
  resize(cssW, cssH, dpr) {
    this.cssW = cssW; this.cssH = cssH; this.dpr = dpr;
    this.ph.resize(cssW, cssH, dpr);
    this.layout();
    this.restoreFromHistory();
  }

  layout() {
    const s = this.settings;
    const pad = Math.round(Math.min(this.cssW, this.cssH) * 0.035) + 6;
    const w = Math.max(10, this.cssW - 2 * pad), h = Math.max(10, this.cssH - 2 * pad);
    if (s && (s.mode === 'xy' || s.mode === 'ring')) {
      const div = Math.min(w / 10, h / 8);
      const n = Math.max(6, Math.floor(Math.min(w, h) / div));
      const side = div * n;
      this.grid = { x: (this.cssW - side) / 2, y: (this.cssH - side) / 2, w: side, h: side };
      this.divs = [n, n];
    } else {
      this.grid = { x: pad, y: pad, w, h };
      this.divs = [10, 8];
    }
    this.ph.clipRect = this.grid;
  }

  /** @param {any} s full settings */
  setSettings(s) {
    const prevMode = this.settings && this.settings.mode;
    this.settings = s;
    this.ph.setStyle({
      palette: s.disp.palette, colors: s.disp.colors, focus: s.disp.focus, intensity: s.disp.intensity, bloom: s.disp.bloom,
      grid: s.disp.grid, grain: s.disp.grain, grading: s.disp.grading && s.mode === 'yt',
      motion: s.ui.motion !== 'reduce',
    });
    const key = mappingKey(s, this.cssW, this.cssH);
    if (key !== this.key) {
      this.key = key;
      this.layout();
      this.ph.clear();
      if (prevMode !== s.mode) {
        this.history = []; this.historyFloats = 0; this.cache = null;
        if (s.mode === 'waterfall') { this.ph.clearWaterfall(); this.wfLast = null; this.wfDebt = 0; }
      } else {
        this.restoreFromHistory();
      }
    }
  }

  /** Per-frame multiplier for the accumulation, from persistence time. */
  decayFor(dt) {
    const d = this.settings.disp;
    if (d.infinite) return 1;
    const tau = d.grading ? Math.max(d.persist, 1.5) : d.persist;
    if (tau <= 0) return 0;
    return Math.exp(-Math.max(dt, 0.001) / tau);
  }

  // ---- mappings (css pixels) ----

  vdivOf(c) { return c === MATH ? this.settings.math.vdiv : this.settings.ch[c].vdiv; }
  offsetOf(c) { return c === MATH ? this.settings.math.offset : this.settings.ch[c].offset; }

  /** Screen y of value v on channel c (YT, FFT-less modes). */
  yOf(v, c) {
    const g = this.grid;
    return g.y + g.h / 2 - ((v + this.offsetOf(c)) / this.vdivOf(c)) * (g.h / this.divs[1]);
  }

  /** Value on channel c at screen y. */
  vAt(y, c) {
    const g = this.grid;
    return ((g.y + g.h / 2 - y) / (g.h / this.divs[1])) * this.vdivOf(c) - this.offsetOf(c);
  }

  /** Screen x of time t relative to the trigger (YT). */
  xOfT(t) {
    const g = this.grid, s = this.settings;
    const W = 10 * s.time.tdiv;
    const pre = this.roll ? W : s.time.pos * W;
    return g.x + (g.w * (t + pre)) / W;
  }

  tAt(x) {
    const g = this.grid, s = this.settings;
    const W = 10 * s.time.tdiv;
    const pre = this.roll ? W : s.time.pos * W;
    return ((x - g.x) / g.w) * W - pre;
  }

  freqRange() {
    const fs = this.fs || 48000;
    const span = this.settings.fft.fmax;
    const fmax = span > 0 ? Math.min(span, fs / 2) : fs / 2;
    const fmin = this.settings.fft.logf ? Math.max(fs / this.settings.fft.size, fmax / 1e5, 1) : 0;
    return [fmin, fmax];
  }

  xOfF(f) {
    const g = this.grid, [a, b] = this.freqRange();
    if (this.settings.fft.logf) return g.x + (g.w * Math.log(Math.max(f, a) / a)) / Math.log(b / a);
    return g.x + (g.w * (f - a)) / (b - a);
  }

  fAt(x) {
    const g = this.grid, [a, b] = this.freqRange();
    const u = (x - g.x) / g.w;
    return this.settings.fft.logf ? a * (b / a) ** u : a + u * (b - a);
  }

  yOfDb(db) {
    const g = this.grid, f = this.settings.fft;
    return g.y + (g.h * (f.top - db)) / f.range;
  }

  dbAt(y) {
    const g = this.grid, f = this.settings.fft;
    return f.top - ((y - g.y) / g.h) * f.range;
  }

  // ---- conversions from engine output (signal units) to css pixels ----

  ytLine(pairs, c) {
    const n = pairs.length / 2, out = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) { out[2 * i] = this.xOfT(pairs[2 * i]); out[2 * i + 1] = this.yOf(pairs[2 * i + 1], c); }
    return out;
  }

  xyLine(pairs) {
    const s = this.settings, g = this.grid;
    const div = g.w / this.divs[0];
    const cx = g.x + g.w / 2, cy = g.y + g.h / 2;
    const ax = s.xy.x, ay = s.xy.y;
    const kx = div / this.vdivOf(ax), ky = div / this.vdivOf(ay);
    const ox = this.offsetOf(ax), oy = this.offsetOf(ay);
    const n = pairs.length / 2, out = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      out[2 * i] = cx + (pairs[2 * i] + ox) * kx;
      out[2 * i + 1] = cy - (pairs[2 * i + 1] + oy) * ky;
    }
    return out;
  }

  ringLine(pairs) {
    const s = this.settings, g = this.grid;
    const div = g.w / this.divs[0];
    const cx = g.x + g.w / 2, cy = g.y + g.h / 2;
    const c = s.ring.src;
    const R0 = Math.min(g.w, g.h) * 0.27;
    const k = (div * 0.6) / this.vdivOf(c), off = this.offsetOf(c);
    const spiral = s.ring.spiral && s.ring.lock === 'trigger' && s.ring.turns > 1;
    const step = spiral ? (Math.min(g.w, g.h) * 0.16) / s.ring.turns : 0;
    const n = pairs.length / 2, out = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      const th = pairs[2 * i];
      const r = R0 + (pairs[2 * i + 1] + off) * k + (spiral ? Math.floor(th / (2 * Math.PI) + 1e-9) * step : 0);
      out[2 * i] = cx + r * Math.sin(th);
      out[2 * i + 1] = cy - r * Math.cos(th);
    }
    return out;
  }

  /** Spectrum (dB per bin) to a peak-preserving polyline, one point per pixel column. */
  fftLine(db, binHz) {
    const g = this.grid;
    const cols = Math.max(16, Math.round(g.w));
    const out = new Float32Array(cols * 2);
    const [fa, fb] = this.freqRange();
    let w = 0;
    for (let x = 0; x < cols; x++) {
      const f0 = this.fAt(g.x + x), f1 = this.fAt(g.x + x + 1);
      if (f1 < fa || f0 > fb) continue;
      let k0 = Math.floor(f0 / binHz), k1 = Math.ceil(f1 / binHz);
      k0 = Math.max(1, Math.min(db.length - 1, k0)); k1 = Math.max(k0, Math.min(db.length - 1, k1));
      let v;
      if (k1 - k0 <= 1) {
        const fk = (f0 + f1) / 2 / binHz, i0 = Math.max(1, Math.min(db.length - 2, Math.floor(fk))), fr = fk - i0;
        v = db[i0] + (db[i0 + 1] - db[i0]) * Math.min(1, Math.max(0, fr));
      } else {
        v = -Infinity;
        for (let k = k0; k <= k1; k++) if (db[k] > v) v = db[k];
      }
      out[w++] = g.x + x + 0.5;
      out[w++] = Math.min(g.y + g.h + 4, Math.max(g.y - 4, this.yOfDb(v)));
    }
    return out.subarray(0, w);
  }

  /** Spectrum resampled to the waterfall's columns as levels 0..1. */
  wfRow(db, binHz) {
    const cols = this.ph.wf.cols, out = new Float32Array(cols);
    const f = this.settings.fft;
    const g = this.grid;
    for (let i = 0; i < cols; i++) {
      const x0 = g.x + (g.w * i) / cols, x1 = g.x + (g.w * (i + 1)) / cols;
      let k0 = Math.floor(this.fAt(x0) / binHz), k1 = Math.ceil(this.fAt(x1) / binHz);
      k0 = Math.max(1, Math.min(db.length - 1, k0)); k1 = Math.max(k0, Math.min(db.length - 1, k1));
      let v = -Infinity;
      for (let k = k0; k <= k1; k++) if (db[k] > v) v = db[k];
      out[i] = Math.max(0, Math.min(1, (v - (f.top - f.range)) / f.range));
    }
    return out;
  }

  // ---- drawing ----

  /**
   * Lines of a frame in signal units: [{slot, data (pairs), kind}].
   * @param {any} frame
   */
  linesOf(frame) {
    const s = this.settings;
    const lines = [];
    if (frame.sweeps && frame.sweeps.length) {
      for (const sw of frame.sweeps) {
        sw.ch.forEach((d, c) => { if (d && d.length) lines.push({ slot: c, data: d, kind: 'yt', n: frame.sweeps.length }); });
      }
    }
    if (frame.xy && frame.xy.count) lines.push({ slot: s.xy.y === MATH ? 4 : 0, data: frame.xy.pts, kind: 'xy', n: 1 });
    if (frame.ring && frame.ring.count) lines.push({ slot: s.ring.src, data: frame.ring.pts, kind: 'ring', n: 1 });
    if (frame.spectra) {
      frame.spectra.ch.forEach((db, c) => { if (db) lines.push({ slot: c, data: db, binHz: frame.spectra.binHz, kind: 'fft', n: 1 }); });
    }
    return lines;
  }

  toPx(l) {
    switch (l.kind) {
      case 'yt': return this.ytLine(l.data, l.slot);
      case 'xy': return this.xyLine(l.data);
      case 'ring': return this.ringLine(l.data);
      case 'fft': return this.fftLine(l.data, l.binHz);
      default: return new Float32Array(0);
    }
  }

  /**
   * Draws signal-unit lines into the accumulation with the right energy.
   * @param {{slot: number, data: Float32Array, kind: string, n: number, binHz?: number}[]} lines
   * @param {number} decay per-frame multiplier in use
   */
  drawLines(lines, decay) {
    const s = this.settings, g = this.grid;
    const target = s.disp.grading && s.mode === 'yt' ? 0.35 : 1;
    const bySlot = new Map();
    for (const l of lines) {
      const pts = this.toPx(l);
      const count = pts.length / 2;
      if (count < 2) continue;
      let ref = g.w;
      if (l.kind === 'xy' || l.kind === 'ring') ref = Math.min(g.w, g.h) * 2.2;
      // grading: every sweep adds the same energy, so brightness shows how often a path is taken
      const share = s.disp.grading && l.kind === 'yt' ? 0.25 : 1 / Math.max(1, l.n);
      const energy = this.ph.polylineEnergy(ref, decay, target) * share;
      if (!bySlot.has(l.slot)) bySlot.set(l.slot, []);
      bySlot.get(l.slot).push({ pts, count, energy: l.kind === 'fft' ? energy * 0.8 : energy, uniform: l.kind === 'fft' });
    }
    for (const [slot, ls] of bySlot) this.ph.drawLines(slot, ls);
  }

  /** @param {number} decay this frame's decay; 0 draws the reference at its full steady brightness at once */
  drawRef(decay) {
    if (!this.ref || this.settings.mode !== 'yt') return;
    const r = this.ref;
    const pts = new Float32Array(r.data.length);
    for (let i = 0; i < r.data.length / 2; i++) {
      pts[2 * i] = this.xOfT(r.data[2 * i]);
      pts[2 * i + 1] = this.yOf(r.data[2 * i + 1], r.ch);
    }
    this.ph.drawLines(REF_SLOT, [{ pts, count: pts.length / 2, energy: this.ph.polylineEnergy(this.grid.w, decay, 0.6) }]);
  }

  /**
   * One display frame.
   * @param {any|null} frame engine output (null when nothing new arrived)
   * @param {number} dt seconds since the previous display frame
   * @param {number} timeSec
   */
  draw(frame, dt, timeSec) {
    const s = this.settings;
    if (!s) return;
    this.time = timeSec;
    if (frame) {
      this.fs = frame.fs;
      this.roll = !!frame.roll;
    }
    const mode = s.mode;
    if (mode === 'waterfall') {
      if (frame && frame.spectra) {
        const chs = frame.spectra.ch.map((db, c) => (db ? c : -1)).filter((c) => c >= 0);
        const a = chs.length ? this.wfRow(frame.spectra.ch[chs[0]], frame.spectra.binHz) : null;
        const b = chs.length > 1 ? this.wfRow(frame.spectra.ch[chs[1]], frame.spectra.binHz) : null;
        this.wfLast = [a, b];
        this.wfColors = [chs[0] ?? 0, chs[1] ?? 1];
        this.lastSpectra = frame.spectra;
      }
      // rows advance with time, not with the frame rate: the same history on a 60 Hz or a 144 Hz screen,
      // or a slow one; a stopped display stands still
      const stopped = (frame && frame.hold && !frame.status.running) || (!frame && !s.run);
      if (this.wfLast && !stopped) {
        this.wfDebt = Math.min(8, (this.wfDebt || 0) + dt * WF_ROWS_PER_SEC);
        for (; this.wfDebt >= 1; this.wfDebt -= 1) this.ph.waterfallRow(this.wfLast[0], this.wfLast[1]);
      }
      this.ph.render(this.grid, { waterfall: true, time: timeSec, divs: this.divs, wfColors: this.wfColors });
      return;
    }
    const lines = frame ? this.linesOf(frame) : [];
    if (frame && frame.spectra) this.lastSpectra = frame.spectra;
    const holding = frame && frame.hold && !frame.status.running;
    if (holding || (!frame && !s.run)) {
      // stopped: keep the image as it is
      this.ph.render(this.grid, { time: timeSec, divs: this.divs });
      return;
    }
    const decay = this.decayFor(dt);
    this.ph.decay(decay);
    let drawn = lines;
    const continuous = mode === 'xy' || (mode === 'ring' && s.ring.lock === 'strobe') || (mode === '3d');
    if (!lines.length && this.cache && !(s.disp.grading && mode === 'yt') && !continuous) drawn = this.cache;
    if (drawn.length) this.drawLines(drawn, decay);
    if (lines.length) this.cache = lines;
    this.drawRef(decay);
    this.remember(drawn, decay);
    this.ph.render(this.grid, { time: timeSec, divs: this.divs });
  }

  remember(lines, decay) {
    let floats = 0;
    for (const l of lines) floats += l.data.length;
    this.history.push({ lines, decay, floats });
    this.historyFloats += floats;
    // frame i-1 is dimmed by the decay of every later frame; drop frames that faded below 1 %
    let weight = 1, first = 0;
    for (let i = this.history.length - 1; i > 0; i--) {
      weight *= this.history[i].decay;
      if (weight < 0.01) { first = i; break; }
    }
    for (let k = 0; k < first; k++) this.historyFloats -= this.history[k].floats;
    if (first) this.history.splice(0, first);
    while (this.historyFloats > HISTORY_FLOATS && this.history.length > 1) {
      this.historyFloats -= this.history[0].floats;
      this.history.shift();
    }
  }

  /** Rebuilds the accumulation from history (after a resize or a scale change). */
  restoreFromHistory() {
    if (!this.settings || this.settings.mode === 'waterfall') return;
    this.ph.clear();
    for (const h of this.history) {
      this.ph.decay(h.decay);
      this.drawLines(h.lines, h.decay);
    }
    this.drawRef(0);
  }

  /** Sets or clears the reference trace from the latest frame lines of a channel. */
  setReference(ch) {
    if (ch === null) { this.ref = null; return false; }
    const src = this.cache && this.cache.filter((l) => l.kind === 'yt' && l.slot === ch).at(-1);
    if (!src) return false;
    this.ref = { data: src.data.slice(), ch };
    return true;
  }
}
