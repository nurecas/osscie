// Radix-2 FFT, analysis windows and amplitude spectra in dBV.

const twiddleCache = new Map();
const bitrevCache = new Map();

function twiddles(n) {
  let t = twiddleCache.get(n);
  if (!t) {
    t = { cos: new Float64Array(n / 2), sin: new Float64Array(n / 2) };
    for (let i = 0; i < n / 2; i++) {
      t.cos[i] = Math.cos((2 * Math.PI * i) / n);
      t.sin[i] = -Math.sin((2 * Math.PI * i) / n);
    }
    twiddleCache.set(n, t);
  }
  return t;
}

function bitReverse(n) {
  let r = bitrevCache.get(n);
  if (!r) {
    r = new Uint32Array(n);
    const bits = Math.log2(n);
    for (let i = 0; i < n; i++) {
      let x = i, y = 0;
      for (let b = 0; b < bits; b++) { y = (y << 1) | (x & 1); x >>= 1; }
      r[i] = y;
    }
    bitrevCache.set(n, r);
  }
  return r;
}

/** True when n is a power of two of at least 2. */
export function isPow2(n) {
  return Number.isInteger(n) && n >= 2 && (n & (n - 1)) === 0;
}

/**
 * In-place complex FFT.
 * @param {Float64Array} re
 * @param {Float64Array} im
 */
export function fft(re, im) {
  const n = re.length;
  if (!isPow2(n) || im.length !== n) throw new Error('fft: length must be a power of two');
  const rev = bitReverse(n);
  for (let i = 0; i < n; i++) {
    const j = rev[i];
    if (j > i) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  const { cos, sin } = twiddles(n);
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1, step = n / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < half; k++) {
        const wr = cos[k * step], wi = sin[k * step];
        const a = start + k, b = a + half;
        const xr = re[b] * wr - im[b] * wi;
        const xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
      }
    }
  }
}

const windowCache = new Map();

/**
 * Window coefficients and their coherent gain (mean value) and equivalent noise bandwidth in bins.
 * @param {'hann'|'blackman'|'flattop'|'rect'} kind
 * @param {number} n
 * @returns {{w: Float64Array, cg: number, enbw: number}}
 */
export function makeWindow(kind, n) {
  const key = `${kind}:${n}`;
  let cached = windowCache.get(key);
  if (cached) return cached;
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const x = (2 * Math.PI * i) / n;
    switch (kind) {
      case 'hann': w[i] = 0.5 - 0.5 * Math.cos(x); break;
      case 'blackman': // 4-term Blackman-Harris
        w[i] = 0.35875 - 0.48829 * Math.cos(x) + 0.14128 * Math.cos(2 * x) - 0.01168 * Math.cos(3 * x); break;
      case 'flattop':
        w[i] = 0.21557895 - 0.41663158 * Math.cos(x) + 0.277263158 * Math.cos(2 * x)
          - 0.083578947 * Math.cos(3 * x) + 0.006947368 * Math.cos(4 * x); break;
      default: w[i] = 1;
    }
  }
  let sum = 0, sum2 = 0;
  for (let i = 0; i < n; i++) { sum += w[i]; sum2 += w[i] * w[i]; }
  cached = { w, cg: sum / n, enbw: (n * sum2) / (sum * sum) };
  windowCache.set(key, cached);
  return cached;
}

/**
 * Amplitude spectrum of real samples in dBV (RMS volts of a sine at each bin).
 * @param {ArrayLike<number>} samples length n (power of two)
 * @param {'hann'|'blackman'|'flattop'|'rect'} windowKind
 * @param {Float32Array} [out] length n/2 + 1
 * @returns {Float32Array}
 */
export function spectrumDbv(samples, windowKind = 'hann', out) {
  const n = samples.length;
  const { w, cg } = makeWindow(windowKind, n);
  const re = new Float64Array(n), im = new Float64Array(n);
  let mean = 0;
  for (let i = 0; i < n; i++) mean += samples[i];
  mean /= n;
  for (let i = 0; i < n; i++) re[i] = (samples[i] - mean) * w[i];
  fft(re, im);
  const bins = n / 2 + 1;
  const res = out && out.length === bins ? out : new Float32Array(bins);
  const norm = 1 / (n * cg);
  for (let k = 0; k < bins; k++) {
    const mag = Math.hypot(re[k], im[k]) * norm;
    // single-sided: double everything except DC and Nyquist; RMS = peak / sqrt(2)
    const peak = k === 0 || k === n / 2 ? mag : 2 * mag;
    const rms = k === 0 ? Math.abs(mean) : peak / Math.SQRT2;
    res[k] = 20 * Math.log10(rms + 1e-12);
  }
  return res;
}

/**
 * Finds the strongest local maxima in a dB spectrum, refined by parabolic interpolation.
 * @param {Float32Array} db
 * @param {number} binHz
 * @param {number} [count=5]
 * @param {number} [floorDb=-110]
 * @returns {{freq: number, db: number}[]}
 */
export function findPeaks(db, binHz, count = 5, floorDb = -110, flatTop = false) {
  const peaks = [];
  for (let k = 2; k < db.length - 1; k++) {
    const v = db[k];
    if (v > floorDb && v >= db[k - 1] && v > db[k + 1]) {
      const a = db[k - 1], b = v, c = db[k + 1];
      const den = a - 2 * b + c;
      const p = den !== 0 ? (0.5 * (a - c)) / den : 0;
      // a flat-top window already reads the true level in its highest bin; the fit would overshoot
      peaks.push({ freq: (k + p) * binHz, db: flatTop ? b : b - 0.25 * (a - c) * p });
    }
  }
  peaks.sort((x, y) => y.db - x.db);
  const chosen = [];
  for (const p of peaks) {
    if (chosen.every((q) => Math.abs(q.freq - p.freq) > 3 * binHz)) chosen.push(p);
    if (chosen.length >= count) break;
  }
  return chosen;
}
