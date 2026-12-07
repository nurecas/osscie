// Settings schema and validator. Every value that enters the store (saved settings, presets, share
// links, settings embedded in exported images) passes through validate(), which keeps only known keys,
// coerces types, clamps numbers and falls back to defaults. Objects are built fresh from the schema, so
// keys such as "__proto__" in untrusted input are never copied.

import { ALL_RATES } from '../sources/hantekProtocol.js';

export const num = (def, min, max, int = false) => ({ t: 'num', def, min, max, int });
export const bool = (def) => ({ t: 'bool', def });
export const oneOf = (def, values) => ({ t: 'enum', def, values });
export const str = (def, max = 200, re = null) => ({ t: 'str', def, max, re });
export const obj = (fields) => ({ t: 'obj', fields });
export const arr = (items) => ({ t: 'arr', items });            // fixed-length tuple of specs
export const list = (max, item, def) => ({ t: 'list', max, item, def });

const own = (o, k) => o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);

/** Default value of a spec. */
export function defaults(spec) {
  switch (spec.t) {
    case 'obj': {
      const o = {};
      for (const k of Object.keys(spec.fields)) o[k] = defaults(spec.fields[k]);
      return o;
    }
    case 'arr': return spec.items.map(defaults);
    case 'list': return spec.def.map((v) => validate(spec.item, v));
    default: return spec.def;
  }
}

/**
 * Validates untrusted input against a spec.
 * @param {any} spec
 * @param {any} input
 * @returns {any}
 */
export function validate(spec, input) {
  switch (spec.t) {
    case 'num': {
      let v = typeof input === 'number' ? input : typeof input === 'string' && input.trim() !== '' ? Number(input) : NaN;
      if (!Number.isFinite(v)) return spec.def;
      v = Math.min(spec.max, Math.max(spec.min, v));
      return spec.int ? Math.round(v) : v;
    }
    case 'bool': return typeof input === 'boolean' ? input : spec.def;
    case 'enum': return spec.values.includes(input) ? input : spec.def;
    case 'str': {
      if (typeof input !== 'string') return spec.def;
      const s = input.slice(0, spec.max);
      return spec.re && !spec.re.test(s) ? spec.def : s;
    }
    case 'obj': {
      const o = {};
      for (const k of Object.keys(spec.fields)) o[k] = validate(spec.fields[k], own(input, k) ? input[k] : undefined);
      return o;
    }
    case 'arr': return spec.items.map((s, i) => validate(s, Array.isArray(input) ? input[i] : undefined));
    case 'list': return Array.isArray(input) ? input.slice(0, spec.max).map((v) => validate(spec.item, v)) : defaults(spec);
    default: return undefined;
  }
}

/** Spec of the value at a dotted path ("ch.0.vdiv"), or null. */
export function specAt(spec, path) {
  let s = spec;
  for (const key of path.split('.')) {
    if (!s) return null;
    if (s.t === 'obj') s = Object.prototype.hasOwnProperty.call(s.fields, key) ? s.fields[key] : null;
    else if (s.t === 'arr') s = s.items[Number(key)] ?? null;
    else if (s.t === 'list') s = s.item;
    else return null;
  }
  return s;
}

export const WAVES = ['sine', 'square', 'triangle', 'saw', 'pulse', 'noise', 'am', 'fm', 'chirp', 'ringing', 'glitch', 'heart', 'art', 'off'];
export const DEMO_PRESETS = ['showcase', 'lissajous', 'glitch', 'am', 'pulses', 'noisy', 'art', 'custom'];
export const MEAS_KEYS = ['vpp', 'vmax', 'vmin', 'mean', 'rms', 'acrms', 'amp', 'freq', 'period', 'duty', 'rise', 'fall'];
export const HANTEK_RATES = ALL_RATES; // 100 S/s to 48 MS/s; below 100 kS/s by averaging
export const BAUDS = [9600, 19200, 38400, 57600, 115200, 230400, 250000, 460800, 500000, 921600, 1000000, 2000000];
export const PALETTES = ['gold', 'phosphor', 'ice', 'amber', 'plasma', 'mono'];
export const MODES = ['yt', 'xy', 'ring', 'fft', 'waterfall', '3d'];
/** Probe attenuations: passive probes (×1, ×10, ×100) and high-voltage differential probes (×20 to ×1000). */
export const PROBE_FACTORS = [1, 10, 20, 50, 100, 200, 500, 1000];
/** Probe factors above this are for high-voltage probes: choosing one asks for a safety confirmation first. */
export const HV_PROBE = 10;

const channel = (on, vdiv) => obj({
  on: bool(on),
  vdiv: num(vdiv, 1e-4, 1000),
  offset: num(0, -1e4, 1e4),
  probe: oneOf(1, PROBE_FACTORS),                // the choices the panel offers, so a preset cannot hide one
  invert: bool(false),
  ac: bool(false),
  bwl: oneOf(0, [0, 20e3, 200e3, 2e6, 20e6]),
});

const demoChannel = (wave, freq, amp) => obj({
  wave: oneOf(wave, WAVES),
  freq: num(freq, 0.01, 2e5),
  amp: num(amp, 0, 100),
  offset: num(0, -100, 100),
  duty: num(0.5, 0.01, 0.99),
  noise: num(0, 0, 10),
  mod: num(3, 0, 1e5),
  depth: num(0.5, 0, 1),
  phase: num(0, -360, 360),
  jitter: num(0, 0, 0.5),
});

export const SETTINGS = obj({
  v: num(1, 1, 1, true),
  run: bool(true),
  mode: oneOf('yt', MODES),
  ch: arr([channel(true, 0.5), channel(true, 0.5), channel(false, 0.5), channel(false, 0.5)]),
  math: obj({
    on: bool(false), op: oneOf('sub', ['add', 'sub', 'mul']), a: num(0, 0, 3, true), b: num(1, 0, 3, true),
    vdiv: num(1, 1e-4, 1e6), offset: num(0, -1e6, 1e6),
  }),
  time: obj({ tdiv: num(1e-3, 1e-9, 100), pos: num(0.5, 0, 1), roll: oneOf('auto', ['auto', 'on', 'off']) }),
  trig: obj({
    mode: oneOf('auto', ['auto', 'normal', 'single']), src: num(0, 0, 4, true), edge: oneOf('rise', ['rise', 'fall', 'any']),
    level: num(0, -1e6, 1e6), hyst: num(0.1, 0, 2), holdoff: num(0, 0, 10),
  }),
  acq: obj({ avg: num(1, 1, 256, true) }),
  disp: obj({
    palette: oneOf('gold', PALETTES),
    // custom trace colours for CH1-CH4, math and the reference; empty keeps the palette's colour
    colors: arr([0, 1, 2, 3, 4, 5].map(() => str('', 7, /^(#[0-9a-fA-F]{6})?$/))),
    persist: num(0.12, 0, 10), infinite: bool(false), grading: bool(false),
    focus: num(1.2, 0.4, 4), intensity: num(1, 0.1, 4), bloom: num(0.8, 0, 2),
    grid: oneOf('lines', ['lines', 'dots', 'cross', 'off']), interp: oneOf('sinc', ['sinc', 'linear']),
    labels: bool(true), grain: bool(true),
  }),
  xy: obj({ x: num(0, 0, 4, true), y: num(1, 0, 4, true), up: oneOf(4, [1, 2, 4, 8]) }),
  ring: obj({
    src: num(0, 0, 4, true), lock: oneOf('trigger', ['trigger', 'strobe']), ref: num(1000, 0.01, 1e8),
    turns: num(1, 1, 8, true), spiral: bool(true),
  }),
  fft: obj({
    size: oneOf(8192, [1024, 2048, 4096, 8192, 16384, 32768, 65536]),
    window: oneOf('hann', ['hann', 'blackman', 'flattop', 'rect']), avg: num(4, 1, 64, true),
    logf: bool(true), top: num(10, -200, 60), range: num(120, 20, 200), peaks: bool(true), fmax: num(0, 0, 1e9),
  }),
  three: obj({ view: oneOf('history', ['history', 'spectrum', 'tunnel']), depth: num(48, 8, 160, true), particles: bool(true), spin: bool(true) }),
  meas: obj({ items: list(12, oneOf('vpp', MEAS_KEYS), ['vpp', 'freq', 'rms']), phase: bool(true) }),
  cursors: obj({
    on: bool(false), kind: oneOf('both', ['time', 'volt', 'both']), ch: num(0, 0, 4, true),
    x1: num(0.35, 0, 1), x2: num(0.65, 0, 1), y1: num(0.3, 0, 1), y2: num(0.7, 0, 1),
  }),
  ui: obj({ panel: bool(true), motion: oneOf('auto', ['auto', 'reduce', 'full']), measbar: bool(true) }),
  sources: obj({
    demo: obj({
      preset: oneOf('showcase', DEMO_PRESETS),
      rate: oneOf(192000, [48000, 96000, 192000, 1000000]),
      ch: arr([demoChannel('am', 1000, 1), demoChannel('ringing', 1000, 0.8)]),
    }),
    audio: obj({
      fullScale: arr([num(1, 1e-6, 1e4), num(1, 1e-6, 1e4)]),
      dcBlock: bool(true), monitor: bool(false),
      rate: oneOf(0, [0, 44100, 48000, 88200, 96000, 192000]),
    }),
    file: obj({ audible: bool(true), loop: bool(true), speed: num(1, 0.1, 4) }),
    hantek: obj({
      rate: oneOf(1e6, HANTEK_RATES), auto: bool(true),
      gain: arr([oneOf(1, [1, 2, 5, 10]), oneOf(1, [1, 2, 5, 10])]),
      autoRange: bool(true),
      coupling: arr([oneOf('dc', ['dc', 'ac']), oneOf('dc', ['dc', 'ac'])]),
      cal: oneOf(1, [0, 1, 10, 50]),
    }),
    serial: obj({
      baud: oneOf(115200, BAUDS), format: oneOf('auto', ['auto', 'binary', 'text']),
      textRate: num(0, 0, 1e6), scale: num(1, 1e-9, 1e9),
    }),
    ble: obj({ format: oneOf('auto', ['auto', 'binary', 'text']), textRate: num(0, 0, 1e5), scale: num(1, 1e-9, 1e9) }),
  }),
});

/** The parts of the settings that make sense to share as a preset (no device choices). */
export const PRESET_KEYS = ['mode', 'ch', 'math', 'time', 'trig', 'acq', 'disp', 'xy', 'ring', 'fft', 'three', 'meas', 'cursors'];
