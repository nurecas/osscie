// Built-in signal generator: deterministic, phase-continuous waveforms with noise, jitter and glitches,
// plus an oscilloscope-art mode that draws a slowly turning torus knot in XY.

/** Presets: generator settings plus display settings that show them off. */
export const DEMO_PRESETS = {
  showcase: {
    label: 'Showcase', note: 'A breathing AM wave and a ringing square',
    ch: [{ wave: 'am', freq: 1000, amp: 1, mod: 2.5, depth: 0.55, noise: 0.01 }, { wave: 'ringing', freq: 1000, amp: 0.6, noise: 0.008 }],
    view: { mode: 'yt', time: { tdiv: 2e-4, pos: 0.3 }, trig: { src: 1, level: 0, edge: 'rise', mode: 'auto' }, ch: [{ vdiv: 0.5, offset: -0.95 }, { vdiv: 0.5, offset: 0.5 }] },
  },
  lissajous: {
    label: 'Lissajous', note: 'Two sines at 3:2, slowly drifting in phase',
    ch: [{ wave: 'sine', freq: 300.15, amp: 1 }, { wave: 'sine', freq: 200, amp: 1 }],
    view: { mode: 'xy', ch: [{ vdiv: 0.3, offset: 0 }, { vdiv: 0.3, offset: 0 }] },
  },
  art: {
    label: 'Torus knot', note: 'Oscilloscope art: a (2,5) torus knot turning in space',
    ch: [{ wave: 'art', freq: 45, amp: 1 }, { wave: 'art', freq: 45, amp: 1 }],
    view: { mode: 'xy', ch: [{ vdiv: 0.5, offset: 0 }, { vdiv: 0.5, offset: 0 }] },
  },
  glitch: {
    label: 'Glitch hunt', note: 'A square wave with a rare runt pulse: intensity grading finds it',
    ch: [{ wave: 'glitch', freq: 20000, amp: 1, jitter: 0.004, noise: 0.01 }, { wave: 'off' }],
    view: { mode: 'yt', time: { tdiv: 1e-5, pos: 0.3 }, trig: { src: 0, level: 0.5, mode: 'auto' }, disp: { grading: true, persist: 3 }, ch: [{ vdiv: 0.5, offset: -0.5 }, { on: false }] },
  },
  am: {
    label: 'AM radio', note: 'A 12 kHz carrier modulated at 700 Hz: see the sidebands in the spectrum',
    ch: [{ wave: 'am', freq: 12000, amp: 1, mod: 700, depth: 0.6, noise: 0.003 }, { wave: 'sine', freq: 700, amp: 0.5 }],
    view: { mode: 'fft', fft: { logf: false, fmax: 24000, top: 0, range: 110 } },
  },
  pulses: {
    label: 'Jittery pulses', note: 'A 20 % duty pulse train with timing jitter',
    ch: [{ wave: 'pulse', freq: 5000, amp: 1, duty: 0.2, jitter: 0.02, noise: 0.005 }, { wave: 'triangle', freq: 500, amp: 0.7 }],
    view: { mode: 'yt', time: { tdiv: 5e-5, pos: 0.25 }, trig: { src: 0, level: 0.5 }, ch: [{ vdiv: 0.5, offset: -1.5 }, { vdiv: 0.5, offset: 1.5 }] },
  },
  mains: {
    label: 'Mains 120 V (simulated)', note: 'What a 120 V, 60 Hz outlet looks like through a ×100 high-voltage probe',
    ch: [{ wave: 'sine', freq: 60, amp: 1.6971, noise: 0.003 }, { wave: 'off' }],
    view: { mode: 'yt', time: { tdiv: 5e-3, pos: 0.5 }, trig: { src: 0, level: 0, edge: 'rise', mode: 'auto' }, ch: [{ vdiv: 50, offset: 0, probe: 100 }, { on: false }] },
  },
  noisy: {
    label: 'Noisy sensor', note: 'A small sine buried in noise: try averaging',
    ch: [{ wave: 'sine', freq: 440, amp: 0.2, noise: 0.15 }, { wave: 'heart', freq: 1.2, amp: 0.8, noise: 0.01 }],
    view: { mode: 'yt', time: { tdiv: 1e-3, pos: 0.5 }, trig: { src: 0, level: 0 }, ch: [{ vdiv: 0.2, offset: 0 }, { vdiv: 0.5, offset: -2 }] },
  },
};

/** Standard normal noise (Box-Muller), from a small deterministic PRNG. */
function makeRng(seed) {
  let s = seed >>> 0 || 1;
  const next = () => {
    s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
  let spare = NaN;
  return {
    next,
    gauss() {
      if (spare === spare) { const v = spare; spare = NaN; return v; }
      const u = Math.max(next(), 1e-12), v = next();
      const r = Math.sqrt(-2 * Math.log(u));
      spare = r * Math.sin(2 * Math.PI * v);
      return r * Math.cos(2 * Math.PI * v);
    },
  };
}

const TAU = 2 * Math.PI;

/** Per-channel generator state. */
class Channel {
  constructor(index) {
    this.index = index;
    this.phase = 0;        // cycles
    this.modPhase = 0;
    this.cycle = 0;
    this.jit = 0;
    this.ring = [0, 0];    // 2nd-order filter state for ringing
    this.lp = 0;
    this.rng = makeRng(0x9e3779b9 + index * 7919);
    this.t = 0;
  }
}

function ecg(x) {
  // a stylised heartbeat over one cycle (x in 0..1)
  const g = (c, w, a) => a * Math.exp(-((x - c) ** 2) / (2 * w * w));
  return g(0.18, 0.025, 0.12) - g(0.29, 0.008, 0.12) + g(0.31, 0.011, 1.0) - g(0.335, 0.01, 0.25) + g(0.56, 0.045, 0.28);
}

export class DemoSource {
  /** @param {() => any} getSettings returns sources.demo settings */
  constructor(getSettings) {
    this.kind = 'demo';
    this.label = 'Demo';
    this.getSettings = getSettings;
    this.timer = 0;
    this.chans = [new Channel(0), new Channel(1)];
    this.onBlock = null;
    this.t0 = 0;
    this.made = 0;
    this.fs = 192000;
    this.artTime = 0;
  }

  get info() {
    return { kind: 'demo', label: 'Demo', detail: `${(this.fs / 1000).toFixed(0)} kS/s generator`, channels: 2, fs: this.fs };
  }

  /** @param {(block: {fs: number, data: Float32Array[]}) => void} onBlock */
  async start(onBlock) {
    this.onBlock = onBlock;
    this.fs = this.getSettings().rate;
    this.t0 = performance.now();
    this.made = 0;
    this.timer = setInterval(() => this.tick(), 10);
    return this.info;
  }

  stop() {
    clearInterval(this.timer);
    this.timer = 0;
  }

  tick() {
    const s = this.getSettings();
    if (s.rate !== this.fs) { this.fs = s.rate; this.t0 = performance.now(); this.made = 0; }
    const fs = this.fs;
    const due = Math.floor(((performance.now() - this.t0) / 1000) * fs);
    let n = due - this.made;
    if (n <= 0) return;
    const max = Math.floor(fs * 0.25);
    if (n > max) { this.made = due - max; n = max; }
    this.made += n;
    const data = [this.generate(0, s.ch[0], n), this.generate(1, s.ch[1], n)];
    if (this.onBlock) this.onBlock({ fs, data });
  }

  /**
   * Generates n samples of channel i.
   * @param {number} i
   * @param {any} p channel settings
   * @param {number} n
   */
  generate(i, p, n) {
    const out = new Float32Array(n);
    const st = this.chans[i];
    const fs = this.fs;
    const dt = 1 / fs;
    const f = p.freq, a = p.amp;
    const phase0 = (p.phase || 0) / 360;
    const noise = p.noise || 0;
    if (p.wave === 'off') { st.t += n * dt; return out; }
    if (p.wave === 'art') return this.art(i, p, n, out);
    for (let k = 0; k < n; k++) {
      let ph = st.phase + phase0 + st.jit;
      ph -= Math.floor(ph);
      let v;
      switch (p.wave) {
        case 'square': v = ph < 0.5 ? 1 : -1; break;
        case 'triangle': v = ph < 0.5 ? 4 * ph - 1 : 3 - 4 * ph; break;
        case 'saw': v = 2 * ph - 1; break;
        case 'pulse': v = ph < p.duty ? 1 : 0; break;
        case 'noise': v = st.rng.gauss() * 0.5; break;
        case 'am': v = Math.sin(TAU * ph) * (1 + p.depth * Math.sin(TAU * st.modPhase)) / (1 + p.depth); break;
        case 'fm': v = Math.sin(TAU * ph + p.depth * 8 * Math.sin(TAU * st.modPhase)); break;
        case 'chirp': v = Math.sin(TAU * ph); break;
        case 'ringing': {
          const target = ph < 0.5 ? 1 : -1;
          // underdamped 2nd-order response, ringing near 9x the fundamental
          const w = TAU * Math.min(f * 9, fs * 0.2), zeta = 0.12;
          const [y, yd] = st.ring;
          const acc = w * w * (target - y) - 2 * zeta * w * yd;
          const yd2 = yd + acc * dt, y2 = y + yd2 * dt;
          st.ring = [y2, yd2];
          v = y2;
          break;
        }
        case 'glitch': {
          v = ph < 0.5 ? 1 : 0;
          if (st.cycle % 97 === 41 && ph > 0.62 && ph < 0.7) v = 0.55; // a runt pulse, rarely
          break;
        }
        case 'heart': v = ecg(ph) * 1.6 - 0.25; break;
        default: v = Math.sin(TAU * ph);
      }
      let fNow = f;
      if (p.wave === 'chirp') fNow = f * (1 + 9 * (0.5 - 0.5 * Math.cos(TAU * st.modPhase)));
      out[k] = a * v + (p.offset || 0) + (noise ? noise * st.rng.gauss() : 0);
      const before = st.phase;
      st.phase += fNow * dt;
      if (Math.floor(st.phase) !== Math.floor(before)) {
        st.cycle++;
        st.jit = p.jitter ? p.jitter * st.rng.gauss() * 0.5 : 0;
        if (st.phase > 1e6) st.phase -= Math.floor(st.phase);
      }
      st.modPhase += (p.mod || 0) * dt;
      if (st.modPhase > 1e6) st.modPhase -= Math.floor(st.modPhase);
    }
    st.t += n * dt;
    return out;
  }

  /** XY art: a (2,5) torus knot, rotating; channel 0 is x, channel 1 is y. */
  art(i, p, n, out) {
    const fs = this.fs;
    const st = this.chans[0];
    const start = i === 0 ? st.t : st.t - n / fs;
    for (let k = 0; k < n; k++) {
      const t = start + k / fs;
      const th = TAU * p.freq * t;
      const R = 1, r = 0.42, P = 2, Q = 5;
      const cx = (R + r * Math.cos(Q * th)) * Math.cos(P * th);
      const cy = (R + r * Math.cos(Q * th)) * Math.sin(P * th);
      const cz = r * Math.sin(Q * th);
      const ay = 0.31 * t, ax = 0.9 + 0.35 * Math.sin(0.13 * t);
      const x1 = cx * Math.cos(ay) + cz * Math.sin(ay);
      const z1 = -cx * Math.sin(ay) + cz * Math.cos(ay);
      const y2 = cy * Math.cos(ax) - z1 * Math.sin(ax);
      out[k] = p.amp * (i === 0 ? x1 : y2) + (p.noise ? p.noise * this.chans[i].rng.gauss() : 0);
    }
    if (i === 0) st.t += n / fs;
    return out;
  }
}
