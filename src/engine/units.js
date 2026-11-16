// Engineering units: formatting, parsing and the 1-2-5 step sequences used by the controls.

const PREFIXES = [
  [1e12, 'T'], [1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''],
  [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p'],
];

/**
 * Formats a value with an SI prefix, e.g. formatSI(0.0012, 'V') -> "1.20 mV".
 * @param {number} value
 * @param {string} unit
 * @param {number} [digits=3] significant digits
 * @returns {string}
 */
export function formatSI(value, unit = '', digits = 3) {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  if (!Number.isFinite(value)) return value > 0 ? '∞' : '−∞';
  if (value === 0) return `0 ${unit}`.trim();
  const abs = Math.abs(value);
  let [scale, prefix] = PREFIXES[PREFIXES.length - 1];
  for (const p of PREFIXES) {
    if (abs >= p[0] * 0.9995) { [scale, prefix] = p; break; }
  }
  const scaled = value / scale;
  const intDigits = Math.max(1, Math.floor(Math.log10(Math.abs(scaled) + 1e-300)) + 1);
  const decimals = Math.max(0, digits - intDigits);
  let text = scaled.toFixed(decimals);
  if (text.includes('.')) text = text.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  return `${text.replace('-', '−')} ${prefix}${unit}`.trim();
}

/**
 * Fixed-decimal formatting that keeps a stable width for live readings.
 * @param {number} value
 * @param {string} unit
 * @param {number} [digits=4]
 */
export function formatReading(value, unit, digits = 4) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  if (value === 0) return `0.000 ${unit}`;
  const abs = Math.abs(value);
  let [scale, prefix] = PREFIXES[PREFIXES.length - 1];
  for (const p of PREFIXES) {
    if (abs >= p[0] * 0.99995) { [scale, prefix] = p; break; }
  }
  const scaled = value / scale;
  const intDigits = Math.max(1, Math.floor(Math.log10(Math.abs(scaled))) + 1);
  const decimals = Math.max(0, digits - intDigits);
  return `${scaled.toFixed(decimals).replace('-', '−')} ${prefix}${unit}`;
}

const PARSE_PREFIX = { T: 1e12, G: 1e9, M: 1e6, k: 1e3, K: 1e3, m: 1e-3, u: 1e-6, 'µ': 1e-6, 'μ': 1e-6, n: 1e-9, p: 1e-12 };

/**
 * Parses text like "1.5 m", "500mV", "2k", "1e-3" into a number. Returns NaN when it cannot.
 * @param {string} text
 * @returns {number}
 */
export function parseSI(text) {
  if (typeof text !== 'string') return NaN;
  const m = text.trim().replace(/[−–]/g, '-')
    .match(/^([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)\s*([TGMkKmuµμnp]?)\s*[\p{L}/%°]*$/u);
  if (!m) return NaN;
  const base = Number(m[1]);
  const mult = m[2] ? PARSE_PREFIX[m[2]] : 1;
  return base * mult;
}

/**
 * A 1-2-5 sequence between lo and hi inclusive.
 * @param {number} lo
 * @param {number} hi
 * @returns {number[]}
 */
export function steps125(lo, hi) {
  const out = [];
  for (let e = Math.floor(Math.log10(lo)) - 1; e <= Math.ceil(Math.log10(hi)) + 1; e++) {
    for (const m of [1, 2, 5]) {
      const v = Number((m * 10 ** e).toPrecision(3));
      if (v >= lo * 0.999 && v <= hi * 1.001) out.push(v);
    }
  }
  return out;
}

export const VDIV_STEPS = steps125(1e-3, 1000); // up to 1 kV/div for high-voltage probes
export const TDIV_STEPS = steps125(50e-9, 50);

/**
 * Moves one step through a sequence from the nearest value.
 * @param {number[]} seq
 * @param {number} value
 * @param {number} dir +1 or -1
 */
export function stepIn(seq, value, dir) {
  let i = nearestIndex(seq, value);
  if (dir > 0 && seq[i] <= value * 1.0001) i++;
  else if (dir < 0 && seq[i] >= value * 0.9999) i--;
  return seq[Math.min(seq.length - 1, Math.max(0, i))];
}

/**
 * Index of the sequence value nearest (in log terms) to value.
 * @param {number[]} seq
 * @param {number} value
 */
export function nearestIndex(seq, value) {
  let best = 0, bestErr = Infinity;
  const lv = Math.log(Math.max(value, 1e-30));
  for (let i = 0; i < seq.length; i++) {
    const err = Math.abs(Math.log(seq[i]) - lv);
    if (err < bestErr) { bestErr = err; best = i; }
  }
  return best;
}

/** Rounds to a "nice" display number with 3 significant digits. */
export function nice(v) {
  return Number.isFinite(v) ? Number(v.toPrecision(3)) : v;
}

/** Clamp helper. */
export function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}
