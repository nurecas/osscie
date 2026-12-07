// The acquisition engine. Pure JavaScript (no DOM or worker APIs) so it runs in the DSP worker, in the
// offline video renderer and in unit tests alike.

import { Ring } from './ring.js';
import { EdgeTrigger } from './trigger.js';
import { lanczosAt, lanczosTaps, linearAt, minMaxColumns, INTERP_MARGIN } from './resample.js';
import { measure, phaseDeg } from './measure.js';
import { spectrumDbv, findPeaks } from './fft.js';
import { VDIV_STEPS, TDIV_STEPS, nearestIndex } from './units.js';

export const MAX_IN = 4;     // input channels
export const MATH = 4;       // index of the math channel
export const NCH = MAX_IN + 1;
const M = INTERP_MARGIN + 2; // samples kept around windows for interpolation

/** Default engine configuration; the app derives the real one from the settings store. */
export function defaultCoreConfig() {
  return {
    run: true,
    mode: 'yt',              // yt | xy | ring | fft | waterfall | 3d
    view3d: 'history',       // history | spectrum | tunnel
    ch: Array.from({ length: MAX_IN }, (_, i) => ({ on: i < 2, probe: 1, invert: false, ac: false, bwl: 0 })),
    math: { on: false, op: 'sub', a: 0, b: 1 },
    trig: { mode: 'auto', src: 0, level: 0, hyst: 0.02, edge: 'rise', holdoff: 0 },
    time: { tdiv: 1e-3, pos: 0.5, roll: 'auto' },
    acq: { avg: 1, maxSweeps: 4 },
    interp: 'sinc',
    cols: 1200,
    xy: { x: 0, y: 1, up: 4 },
    ring: { src: 0, lock: 'trigger', ref: 1000, turns: 1 },
    fft: { size: 8192, window: 'hann', avg: 4, ch: [true, true, false, false, false] },
    measure: true,
  };
}

function pow2Between(v, lo, hi) {
  let p = lo;
  while (p < v && p < hi) p *= 2;
  return p;
}

/** Samples kept per channel at a sample rate: about 4 s, at least 65,536 and at most 16 M (a power of two). */
export function memoryFor(fs) {
  return pow2Between(fs * 4, 1 << 16, 1 << 24);
}

function pow2Floor(v) {
  let p = 1;
  while (p * 2 <= v) p *= 2;
  return p;
}

export class Core {
  constructor() {
    this.cfg = defaultCoreConfig();
    this.setFormat(48000, 2);
  }

  /**
   * (Re)allocates buffers for a sample rate and number of input channels.
   * @param {number} fs
   * @param {number} nIn
   */
  setFormat(fs, nIn) {
    if (!(fs > 0) || !Number.isFinite(fs)) throw new Error(`bad sample rate ${fs}`);
    const n = Math.max(1, Math.min(MAX_IN, nIn | 0));
    const cap = memoryFor(fs);
    // allocate first: if memory runs out, the engine keeps its previous format
    const rings = [];
    for (let c = 0; c < NCH; c++) rings[c] = c < n || c === MATH ? new Ring(cap) : null;
    this.fs = fs;
    this.nIn = n;
    this.rings = rings;
    this.filt = Array.from({ length: MAX_IN }, () => ({ hpX: 0, hpY: 0, lpY: 0, last: 0, init: false }));
    this.scratch = Array.from({ length: NCH }, () => new Float32Array(0));
    this.trigger = new EdgeTrigger();
    this.pending = [];
    this.lastTrig = -Infinity;
    this.lastValidTrig = -Infinity;
    this.trigFed = false;
    this.frozen = false;
    this.trigTimes = [];
    this.gaps = [];
    this.xyPos = -1;
    this.ringPos = -1;
    this.lastSweepT = NaN;
    this.lastFreeEnd = -1;
    this.autoFree = false;
    this.avg = null;
    this.fftPow = null;
    this.fftKey = '';
    this.lastFftEnd = -1;
    this.measAt = -Infinity;
    this.measEvery = 100;
    this.measBuf = new Float32Array(0);
    this.lastMeas = null;
    this.clipUntil = new Float64Array(MAX_IN).fill(-1);
    this.halt = false;
    this.armed = false;
    this.singleDone = false;
    this.received = 0;
  }

  get end() {
    return this.rings[0].end;
  }

  /** @param {ReturnType<typeof defaultCoreConfig>} cfg */
  configure(cfg) {
    const prev = this.cfg;
    this.cfg = cfg;
    if (prev.trig.src !== cfg.trig.src || prev.trig.edge !== cfg.trig.edge) {
      this.trigger.reset();
      this.pending = [];
    }
    if (prev.time.tdiv !== cfg.time.tdiv || prev.time.pos !== cfg.time.pos || prev.acq.avg !== cfg.acq.avg
      || prev.trig.src !== cfg.trig.src || prev.mode !== cfg.mode) this.avg = null;
    // a channel turned on, or its probe, inversion, coupling, bandwidth or the math changed: restart the averages
    if (JSON.stringify([prev.ch, prev.math]) !== JSON.stringify([cfg.ch, cfg.math])) { this.avg = null; this.fftPow = null; }
    if (!prev.run && cfg.run) { this.halt = false; this.singleDone = false; }
    if (cfg.trig.mode !== 'single') { this.armed = false; this.halt = false; }
  }

  /** Arms a single capture. */
  arm() {
    this.armed = true;
    this.halt = false;
    this.singleDone = false;
    this.pending = [];
    this.avg = null;
  }

  /** Clears what the display is built from (after scale or mode changes). */
  clearDisplay() {
    this.avg = null;
    this.fftPow = null;
  }

  /** True when the engine accepts triggers and produces new output. */
  get running() {
    return this.cfg.run && !this.halt;
  }

  isRoll() {
    const t = this.cfg.time;
    return this.cfg.mode === 'yt' && (t.roll === 'on' || (t.roll === 'auto' && t.tdiv >= 0.1));
  }

  usesTrigger() {
    const m = this.cfg.mode;
    return (m === 'yt' && !this.isRoll()) || (m === 'ring' && this.cfg.ring.lock === 'trigger')
      || (m === '3d' && this.cfg.view3d === 'history');
  }

  /**
   * Accepts a block of samples.
   * @param {{fs: number, data: Float32Array[], gap?: boolean, clip?: boolean[]}} block volts per channel
   */
  push(block) {
    const data = block.data;
    if (!data || !data.length) return;
    const n = data[0].length;
    if (!n) return;
    // Stopped, or holding a single capture: keep what was captured, so the display, its data export and
    // its measurements stay the same samples. The stream resumes after a gap.
    if (!this.running) { this.frozen = true; return; }
    if (block.fs !== this.fs || data.length !== this.nIn) this.setFormat(block.fs, data.length);
    const abs0 = this.rings[0].end;
    const gap = !!block.gap || this.frozen;
    this.frozen = false;
    if (gap && abs0 > 0) {
      this.gaps.push(abs0);
      if (this.gaps.length > 64) this.gaps.shift();
      this.trigger.markGap();
    }
    const cond = [];
    for (let c = 0; c < this.nIn; c++) {
      const x = data[c].length === n ? data[c] : new Float32Array(n);
      cond[c] = this.condition(c, x, gap);
      this.rings[c].push(cond[c]);
      if (block.clip && block.clip[c]) this.clipUntil[c] = abs0 + n + this.fs * 0.5;
    }
    const m = this.mathOf(cond, n);
    this.rings[MATH].push(m);
    this.received += n;

    if (!this.usesTrigger()) {
      this.trigFed = false;
    } else {
      if (!this.trigFed) {
        // triggering resumes (after XY, a spectrum, roll mode or a stop): no crossing against old samples
        this.trigger.markGap();
        this.pending = [];
        this.trigFed = true;
      }
      const t = this.cfg.trig;
      const src = t.src === MATH ? m : cond[t.src];
      if (src) {
        const p = { level: t.level, hyst: t.hyst, edge: t.edge, holdoff: Math.max(0, t.holdoff) * this.fs };
        this.trigger.process(src, abs0, p, (pos) => {
          this.pending.push(pos);
          this.lastTrig = pos;
          this.trigTimes.push(pos);
        });
        if (this.pending.length > 8192) {
          // a single capture wants the first trigger after arming; the display wants the newest
          if (this.armed) this.pending.length = 8192; else this.pending.splice(0, this.pending.length - 8192);
        }
        if (this.trigTimes.length > 512) this.trigTimes.splice(0, this.trigTimes.length - 512);
      }
    }
  }

  /** Probe, invert, AC coupling (1.5 Hz high-pass) and bandwidth limit (one-pole low-pass). */
  condition(c, x, gap) {
    const n = x.length;
    if (this.scratch[c].length < n) this.scratch[c] = new Float32Array(Math.max(n, 1024));
    const out = this.scratch[c].subarray(0, n);
    const cc = this.cfg.ch[c] || { probe: 1, invert: false, ac: false, bwl: 0 };
    const k = (cc.probe || 1) * (cc.invert ? -1 : 1);
    const f = this.filt[c];
    const aHP = Math.exp((-2 * Math.PI * 1.5) / this.fs);
    const aLP = cc.bwl > 0 && cc.bwl < this.fs * 0.45 ? 1 - Math.exp((-2 * Math.PI * cc.bwl) / this.fs) : 0;
    if (!f.init || (cc.ac && !f.ac)) {
      // Start the filters from the first real sample. AC coupling starts with the block's mean as its
      // DC estimate, so the trace is centred at once instead of settling for a second.
      let x0 = NaN, sum = 0, cnt = 0;
      for (let i = 0; i < n; i++) {
        const v = x[i] * k;
        if (v - v === 0) { if (x0 !== x0) x0 = v; sum += v; cnt++; }
      }
      if (x0 !== x0) x0 = f.init ? f.last : 0;
      const dc = cnt ? sum / cnt : x0;
      f.hpX = x0; f.hpY = x0 - dc; f.lpY = cc.ac ? x0 - dc : x0;
      if (!f.init) f.last = x0;
      f.init = true;
    }
    f.ac = !!cc.ac;
    // across a gap the AC coupling keeps its DC estimate; the bandwidth filter restarts on the new data
    let lpReset = gap;
    let { hpX, hpY, lpY, last } = f;
    for (let i = 0; i < n; i++) {
      let v = x[i] * k;
      if (v - v === 0) last = v; else v = last; // NaN or ±Infinity: hold the last real value
      if (cc.ac) { hpY = aHP * (hpY + v - hpX); hpX = v; v = hpY; } else { hpX = v; hpY = 0; }
      if (aLP) {
        if (lpReset) { lpY = v; lpReset = false; } else lpY += aLP * (v - lpY);
        v = lpY;
      } else lpY = v;
      out[i] = v;
    }
    f.hpX = hpX; f.hpY = hpY; f.lpY = lpY; f.last = last;
    return out;
  }

  mathOf(cond, n) {
    if (this.scratch[MATH].length < n) this.scratch[MATH] = new Float32Array(Math.max(n, 1024));
    const out = this.scratch[MATH].subarray(0, n);
    const { op, a, b } = this.cfg.math;
    const xa = cond[a], xb = cond[b];
    if (!xa) { out.fill(0); return out; }
    if (!xb) { if (op === 'mul') out.fill(0); else out.set(xa); return out; } // a missing operand is 0 V
    switch (op) {
      case 'add': for (let i = 0; i < n; i++) out[i] = xa[i] + xb[i]; break;
      case 'mul': for (let i = 0; i < n; i++) out[i] = xa[i] * xb[i]; break;
      default: for (let i = 0; i < n; i++) out[i] = xa[i] - xb[i];
    }
    return out;
  }

  chOn(c) {
    if (c === MATH) return this.cfg.math.on;
    return c < this.nIn && !!this.cfg.ch[c] && this.cfg.ch[c].on;
  }

  /**
   * Everything new since the last pull, for one display frame.
   * @param {number} [now] milliseconds (wall clock in the app, virtual time in offline renders)
   */
  pull(now = Date.now()) {
    const cfg = this.cfg;
    const W = 10 * cfg.time.tdiv;
    const frame = {
      fs: this.fs, nIn: this.nIn, mode: cfg.mode, end: this.end,
      sweeps: null, roll: false, hold: false, xy: null, ring: null, spectra: null, meas: null, status: null,
    };
    const mode = cfg.mode;
    if (mode === 'yt' || (mode === '3d' && cfg.view3d === 'history')) {
      if (this.isRoll() && mode === 'yt') {
        frame.roll = true;
        frame.sweeps = this.running ? [this.rollSweep(W)] : [];
      } else {
        frame.sweeps = this.collectSweeps(W);
      }
      frame.hold = frame.sweeps.length === 0;
    }
    if (!this.running) frame.hold = true; // stopped: every mode keeps its picture
    if (mode === 'xy' || (mode === '3d' && cfg.view3d === 'tunnel')) frame.xy = this.running ? this.collectXY() : null;
    if (mode === 'ring') frame.ring = this.running ? this.collectRing(W) : null;
    if (mode === 'fft' || mode === 'waterfall' || (mode === '3d' && cfg.view3d === 'spectrum')) {
      frame.spectra = this.running ? this.computeSpectra() : null;
    }
    if (cfg.measure && (now - this.measAt >= this.measEvery || now < this.measAt)) {
      this.measAt = now;
      frame.meas = this.computeMeasurements(W);
    }
    frame.status = this.status(W);
    return frame;
  }

  /** Triggers whose windows [T - preS, T + postS] are complete, thinned to what one frame needs. */
  takeTriggers(preS, postS) {
    const r0 = this.rings[0];
    const start = r0.start, end = r0.end;
    const ready = [], keep = [];
    for (const T of this.pending) {
      if (T - preS - M < start) continue;
      if (T + postS + M <= end) ready.push(T); else keep.push(T);
    }
    this.pending = keep;
    const valid = this.gaps.length
      ? ready.filter((T) => !this.gaps.some((g) => g > T - preS - M && g < T + postS + M))
      : ready;
    if (valid.length) this.lastValidTrig = valid[valid.length - 1];
    if (!this.running) return [];
    const cfg = this.cfg;
    if (cfg.trig.mode === 'single') {
      if (this.armed && valid.length) {
        this.armed = false;
        this.halt = true;
        this.singleDone = true;
        this.autoFree = false;
        return [valid[0]];
      }
      return [];
    }
    if (valid.length) {
      this.autoFree = false;
      const L = Math.max(1, cfg.acq.maxSweeps | 0);
      if (valid.length <= L) return valid;
      const chosen = [];
      for (let i = 0; i < L; i++) chosen.push(valid[Math.round(((i + 1) * valid.length) / L) - 1]);
      return chosen;
    }
    if (cfg.trig.mode === 'auto') {
      const timeout = Math.max(0.1 * this.fs, 2 * (preS + postS));
      if (end - this.lastValidTrig > timeout && end - M - postS - preS >= start && this.lastFreeEnd !== end) {
        this.lastFreeEnd = end;
        this.autoFree = true;
        return [end - M - postS];
      }
    }
    return [];
  }

  collectSweeps(W) {
    const cfg = this.cfg, fs = this.fs;
    let preS = cfg.time.pos * W * fs, postS = (1 - cfg.time.pos) * W * fs;
    // a window longer than the sample memory shows the part that fits, around the trigger
    const room = this.rings[0].cap - 4 * M;
    if (preS + postS > room) { const k = room / (preS + postS); preS *= k; postS *= k; W *= k; }
    const chosen = this.takeTriggers(preS, postS);
    if (!chosen.length) return [];
    this.lastSweepT = chosen[chosen.length - 1];
    if (cfg.acq.avg > 1 && !this.autoFree) return [this.averageSweeps(chosen, preS, W)];
    return chosen.map((T) => this.buildSweep(T, preS, W));
  }

  /** One trace per enabled channel as interleaved (t, v) pairs, t in seconds from the trigger. */
  buildSweep(T, preS, W) {
    const fs = this.fs, cols = Math.max(64, this.cfg.cols | 0);
    const winS = W * fs;
    const startPos = T - preS;
    const ch = [];
    let kind;
    for (let c = 0; c < NCH; c++) {
      const ring = this.rings[c];
      if (!ring || !this.chOn(c)) { ch.push(null); continue; }
      let out;
      if (winS < cols) {
        kind = 'interp';
        // about 12 points per real sample is plenty for a smooth reconstruction
        const segs = Math.min(cols, Math.max(64, Math.ceil(winS * 12)));
        const count = segs + 1;
        out = new Float32Array(count * 2);
        const step = winS / segs;
        const at = this.cfg.interp === 'linear' ? linearAt : lanczosAt;
        for (let i = 0; i < count; i++) {
          const pos = startPos + i * step;
          out[2 * i] = (pos - T) / fs;
          out[2 * i + 1] = at(ring, pos);
        }
      } else if (winS <= cols * 2) {
        kind = 'raw';
        const i0 = Math.ceil(startPos), i1 = Math.floor(startPos + winS);
        const count = Math.max(0, i1 - i0 + 1);
        out = new Float32Array(count * 2);
        for (let k = 0; k < count; k++) {
          const i = i0 + k;
          out[2 * k] = (i - T) / fs;
          out[2 * k + 1] = ring.at(i);
        }
      } else {
        kind = 'minmax';
        const spc = winS / cols;
        out = new Float32Array(cols * 4);
        minMaxColumns(ring, startPos, spc, cols, (col, half) => (-preS + (col + (half ? 0.75 : 0.25)) * spc) / fs, out, 0);
      }
      ch.push(out);
    }
    return { t: T, kind, ch };
  }

  /** Averages sweeps on a uniform grid (noise reduction). */
  averageSweeps(chosen, preS, W) {
    const fs = this.fs, cols = Math.max(64, this.cfg.cols | 0), N = this.cfg.acq.avg;
    const winS = W * fs, count = cols + 1, step = winS / cols;
    if (!this.avg || this.avg.count !== count) {
      this.avg = { count, n: 0, acc: Array.from({ length: NCH }, () => new Float64Array(count)) };
    }
    for (const T of chosen) {
      const startPos = T - preS;
      this.avg.n = Math.min(this.avg.n + 1, N);
      const a = 1 / this.avg.n;
      for (let c = 0; c < NCH; c++) {
        const ring = this.rings[c];
        if (!ring || !this.chOn(c)) continue;
        const acc = this.avg.acc[c];
        const lo = Math.floor(startPos), hi = Math.ceil(startPos + winS);
        for (let i = 0; i < count; i++) {
          const pos = startPos + i * step;
          let v;
          if (step <= 1) v = lanczosAt(ring, pos);
          else { // box average over the column, centred on pos, inside the window
            const i0 = Math.max(lo, Math.floor(pos - step / 2)), i1 = Math.min(hi, Math.max(i0 + 1, Math.floor(pos + step / 2)));
            let s = 0;
            for (let j = i0; j < i1; j++) s += ring.at(j);
            v = s / (i1 - i0);
          }
          acc[i] += (v - acc[i]) * a;
        }
      }
    }
    const ch = [];
    for (let c = 0; c < NCH; c++) {
      if (!this.rings[c] || !this.chOn(c)) { ch.push(null); continue; }
      const out = new Float32Array(count * 2), acc = this.avg.acc[c];
      for (let i = 0; i < count; i++) { out[2 * i] = (-preS + i * step) / fs; out[2 * i + 1] = acc[i]; }
      ch.push(out);
    }
    return { t: chosen[chosen.length - 1], kind: 'avg', ch, avgN: this.avg.n };
  }

  /** Roll mode: the newest W seconds, t from -W (left) to 0 (right). */
  rollSweep(W) {
    const fs = this.fs, cols = Math.max(64, this.cfg.cols | 0);
    const r0 = this.rings[0];
    const end = r0.end;
    const winS = W * fs;
    const startPos = Math.max(r0.start, end - winS);
    const have = end - startPos;
    const ch = [];
    for (let c = 0; c < NCH; c++) {
      const ring = this.rings[c];
      if (!ring || !this.chOn(c) || have < 2) { ch.push(null); continue; }
      let out;
      if (have <= cols * 2) {
        const i0 = Math.ceil(startPos), count = end - i0;
        out = new Float32Array(count * 2);
        for (let k = 0; k < count; k++) { out[2 * k] = (i0 + k - end) / fs; out[2 * k + 1] = ring.at(i0 + k); }
      } else {
        const spc = winS / cols;
        const usedCols = Math.min(cols, Math.floor(have / spc));
        const a = end - usedCols * spc;
        out = new Float32Array(usedCols * 4);
        minMaxColumns(ring, a, spc, usedCols, (col, half) => (-(usedCols - col) * spc + (half ? 0.75 : 0.25) * spc) / fs, out, 0);
      }
      ch.push(out);
    }
    return { t: end, kind: 'roll', ch };
  }

  collectXY() {
    const { x, y, up } = this.cfg.xy;
    const rx = this.rings[x], ry = this.rings[y];
    if (!rx || !ry) return null;
    const U = Math.max(1, Math.min(16, up | 0));
    const end = rx.end - INTERP_MARGIN;
    if (end <= rx.start + INTERP_MARGIN) return { pts: new Float32Array(0), count: 0 };
    if (this.xyPos < rx.start + INTERP_MARGIN || this.xyPos > end) {
      this.xyPos = Math.max(rx.start + INTERP_MARGIN, end - Math.floor(this.fs / 30));
    }
    // at most 1/15 s of signal per frame: a slow display then draws the newest part, which is all a
    // phosphor this persistent would still show, instead of ever larger batches
    const maxPts = Math.min(262144, Math.max(4096, Math.ceil(this.fs / 15) * U));
    let n = end - this.xyPos;
    if (n * U > maxPts) { this.xyPos = end - Math.floor(maxPts / U); n = end - this.xyPos; }
    const out = new Float32Array(n * U * 2);
    const dx = rx.data, dy = ry.data, mx = rx.mask, my = ry.mask;
    if (!this.taps || this.taps.U !== U) this.taps = { U, w: lanczosTaps(U) };
    const tw = this.taps.w;
    let w = 0;
    for (let i = 0; i < n; i++) {
      const b = this.xyPos + i; // whole sample: the positions in between use precomputed Lanczos weights
      out[w++] = dx[b & mx]; out[w++] = dy[b & my];
      for (let u = 1; u < U; u++) {
        let sx = 0, sy = 0;
        for (let k = 0; k < 6; k++) {
          const wt = tw[u * 6 + k], j = b - 2 + k;
          sx += dx[j & mx] * wt; sy += dy[j & my] * wt;
        }
        out[w++] = sx; out[w++] = sy;
      }
    }
    this.xyPos = end;
    return { pts: out, count: n * U };
  }

  /** Ring view: (theta, v) pairs. Locked to the trigger, or strobed against a reference frequency. */
  collectRing(W) {
    const cfg = this.cfg, fs = this.fs;
    const src = cfg.ring.src;
    const ring = this.rings[src];
    if (!ring) return null;
    const turns = Math.max(1, Math.min(8, cfg.ring.turns | 0));
    if (cfg.ring.lock === 'strobe') {
      const f = cfg.ring.ref;
      if (!(f > 0)) return null;
      const end = ring.end - INTERP_MARGIN;
      if (this.ringPos < ring.start + INTERP_MARGIN || this.ringPos > end) {
        this.ringPos = Math.max(ring.start + INTERP_MARGIN, end - Math.floor(fs / 30));
      }
      const perTurn = fs / f;
      const step = Math.min(1, perTurn / 720);
      let n = Math.floor((end - this.ringPos) / step);
      const maxPts = 200000;
      if (n > maxPts) { this.ringPos = end - maxPts * step; n = maxPts; }
      const out = new Float32Array(n * 2);
      for (let i = 0; i < n; i++) {
        const pos = this.ringPos + i * step;
        out[2 * i] = (2 * Math.PI * ((pos / perTurn) % 1));
        out[2 * i + 1] = step < 1 ? lanczosAt(ring, pos) : ring.at(pos);
      }
      this.ringPos += n * step;
      return { pts: out, count: n, turns: 1 };
    }
    // locked: one or more periods after each trigger
    const meas = this.lastMeas && this.lastMeas.ch[src];
    const period = meas && meas.period > 0 ? meas.period : W / 2;
    const perTurn = period * fs;
    const postS = perTurn * turns;
    const chosen = this.takeTriggers(0, postS).slice(-4);
    if (!chosen.length) return { pts: new Float32Array(0), count: 0, turns, hold: true };
    const K = 720;
    const per = turns * K + 1;
    const out = new Float32Array(chosen.length * (per + 1) * 2);
    let w = 0;
    for (const T of chosen) {
      for (let k = 0; k < per; k++) {
        const pos = T + (k / K) * perTurn;
        out[w++] = (2 * Math.PI * k) / K;
        out[w++] = perTurn / K < 1 ? lanczosAt(ring, pos) : linearAt(ring, pos);
      }
      out[w++] = NaN; out[w++] = NaN; // break between captures
    }
    return { pts: out, count: w / 2, turns };
  }

  computeSpectra() {
    const cfg = this.cfg, fs = this.fs;
    const r0 = this.rings[0];
    const avail = r0.end - r0.start;
    const N = Math.min(cfg.fft.size, pow2Floor(avail));
    if (N < 256) return null;
    if (r0.end === this.lastFftEnd) return null;
    this.lastFftEnd = r0.end;
    const key = `${N}:${cfg.fft.window}:${fs}`;
    if (this.fftKey !== key || !this.fftPow) {
      this.fftKey = key;
      this.fftPow = new Array(NCH).fill(null);
    }
    const alpha = 1 / Math.max(1, cfg.fft.avg);
    const x = new Float32Array(N);
    const ch = [];
    const peaks = [];
    for (let c = 0; c < NCH; c++) {
      const ring = this.rings[c];
      if (!ring || !this.chOn(c) || !cfg.fft.ch[c]) { ch.push(null); peaks.push(null); this.fftPow[c] = null; continue; }
      ring.copy(r0.end - N, N, x);
      const db = spectrumDbv(x, cfg.fft.window);
      let pow = this.fftPow[c];
      if (!pow || pow.length !== db.length) {
        pow = new Float64Array(db.length);
        for (let k = 0; k < db.length; k++) pow[k] = 10 ** (db[k] / 10);
        this.fftPow[c] = pow;
      } else {
        for (let k = 0; k < db.length; k++) pow[k] += (10 ** (db[k] / 10) - pow[k]) * alpha;
      }
      const out = new Float32Array(db.length);
      for (let k = 0; k < db.length; k++) out[k] = 10 * Math.log10(pow[k] + 1e-24);
      ch.push(out);
      peaks.push(findPeaks(out, fs / N, 5, -110, cfg.fft.window === 'flattop'));
    }
    return { binHz: fs / N, n: N, ch, peaks };
  }

  /** Measurements over a window around the displayed sweep, long enough to count several periods. */
  computeMeasurements(W) {
    const fs = this.fs, r0 = this.rings[0];
    const avail = r0.end - r0.start;
    if (avail < 16) return null;
    const winS = Math.round(W * fs);
    // the whole displayed window (at least 32768 samples, so short windows still count several periods)
    const L = Math.min(avail, 1 << 22, Math.max(winS, 32768));
    this.measEvery = L > 1 << 20 ? 300 : 100;
    const endAt = this.running ? r0.end : Math.min(r0.end, Number.isFinite(this.lastSweepT)
      ? Math.ceil(this.lastSweepT + (1 - this.cfg.time.pos) * winS) : r0.end);
    const startAt = Math.max(r0.start, endAt - L);
    const n = endAt - startAt;
    if (n < 16) return null;
    if (this.measBuf.length < n) this.measBuf = new Float32Array(n);
    const x = this.measBuf.subarray(0, n);
    const res = [];
    for (let c = 0; c < NCH; c++) {
      const ring = this.rings[c];
      if (!ring || !this.chOn(c)) { res.push(null); continue; }
      ring.copy(startAt, n, x);
      res.push(measure(x, fs));
    }
    const phase = res[0] && res[1] ? phaseDeg(res[0], res[1], fs) : NaN;
    this.lastMeas = { ch: res };
    return {
      ch: res.map((m) => (m ? { ...m, risings: undefined } : null)),
      phase,
      window: n / fs,
    };
  }

  status(W) {
    const fs = this.fs, end = this.end;
    const recent = this.trigTimes.filter((t) => t > end - fs);
    let rate = 0;
    if (recent.length >= 2) rate = ((recent.length - 1) * fs) / (recent[recent.length - 1] - recent[0]);
    const clip = [];
    for (let c = 0; c < MAX_IN; c++) clip.push(this.clipUntil[c] > end);
    const singleDone = this.singleDone;
    this.singleDone = false;
    return {
      fs, end, nIn: this.nIn,
      running: this.running,
      roll: this.isRoll(),
      triggered: end - this.lastValidTrig < Math.max(0.25 * fs, 2.2 * W * fs) + Math.min(W * fs, this.rings[0].cap),
      auto: this.autoFree,
      armed: this.armed,
      singleDone,
      trigRate: rate,
      clip,
      gaps: this.gaps.length,
    };
  }

  /** Raw samples of the displayed window for captures and data export. */
  snapshot() {
    const cfg = this.cfg, fs = this.fs, r0 = this.rings[0];
    const W = 10 * cfg.time.tdiv;
    const winS = Math.min(Math.round(W * fs), 1 << 22);
    let a, T;
    if (Number.isFinite(this.lastSweepT) && !this.isRoll()) {
      T = this.lastSweepT;
      a = Math.round(T - cfg.time.pos * winS);
    } else {
      a = r0.end - winS;
      T = r0.end;
    }
    a = Math.max(r0.start, a);
    const n = Math.max(0, Math.min(winS, r0.end - a));
    const channels = [];
    const names = [];
    for (let c = 0; c < NCH; c++) {
      if (!this.rings[c] || !this.chOn(c)) continue;
      channels.push(this.rings[c].copy(a, n));
      names.push(c === MATH ? 'MATH' : `CH${c + 1}`);
    }
    return { fs, t0: (a - T) / fs, n, channels, names };
  }

  /**
   * Suggests scales, timebase and trigger from recent data.
   * @param {number} [trigSrc] keep this trigger source and find its level (otherwise the strongest channel)
   */
  autoset(trigSrc) {
    const fs = this.fs, r0 = this.rings[0];
    const avail = r0.end - r0.start;
    const L = Math.min(avail, Math.max(32768, Math.round(fs * 0.25)), 1 << 21);
    if (L < 64) return null;
    const x = new Float32Array(L);
    const chs = [];
    let best = -1, bestAmp = -1, bestFreq = NaN;
    for (let c = 0; c < this.nIn; c++) {
      this.rings[c].copy(r0.end - L, L, x);
      const m = measure(x, fs);
      const pp = Number.isFinite(m.pp) ? m.pp : 0;
      const raw = Math.max(pp / 6, 0.002);
      let vdiv = VDIV_STEPS[VDIV_STEPS.length - 1];
      for (const s of VDIV_STEPS) if (s >= raw * 0.98) { vdiv = s; break; }
      const centre = Number.isFinite(m.max) ? (m.max + m.min) / 2 : 0;
      const offset = Math.round((-centre / vdiv) * 10) * vdiv / 10;
      chs.push({ vdiv, offset, pp, freq: m.freq });
      const on = this.cfg.ch[c] && this.cfg.ch[c].on;
      if (on && m.amp > bestAmp) { bestAmp = m.amp; best = c; bestFreq = m.freq; }
    }
    if (best < 0) best = 0;
    const src = chs[best];
    const levelOf = Number.isInteger(trigSrc) && this.rings[trigSrc] ? trigSrc : best;
    let tdiv = this.cfg.time.tdiv;
    const f = Number.isFinite(bestFreq) && bestFreq > 0 ? bestFreq : src.freq;
    if (Number.isFinite(f) && f > 0) {
      const target = 2.5 / f / 10;
      tdiv = TDIV_STEPS[nearestIndex(TDIV_STEPS, target)];
    }
    tdiv = Math.max(tdiv, TDIV_STEPS.find((s) => s * 10 * fs >= 40) || tdiv);
    // trigger at the middle of the trigger channel's swing
    this.rings[levelOf].copy(r0.end - L, L, x);
    const mb = measure(x, fs);
    const level = Number.isFinite(mb.top) ? (mb.top + mb.base) / 2 : 0;
    return { ch: chs.map(({ vdiv, offset }) => ({ vdiv, offset })), tdiv, trig: { src: levelOf, level } };
  }
}
