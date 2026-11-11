// Automatic measurements on a window of samples.

/** @typedef {{n: number, min: number, max: number, pp: number, mean: number, rms: number, acrms: number,
 *  top: number, base: number, amp: number, freq: number, period: number, duty: number, rise: number,
 *  fall: number, risings: number[]}} Measurement */

const NAN_RESULT = Object.freeze({
  n: 0, min: NaN, max: NaN, pp: NaN, mean: NaN, rms: NaN, acrms: NaN, top: NaN, base: NaN, amp: NaN,
  freq: NaN, period: NaN, duty: NaN, rise: NaN, fall: NaN, risings: [],
});

/**
 * @param {Float32Array|Float64Array} x samples (volts)
 * @param {number} fs sample rate (Hz)
 * @returns {Measurement}
 */
export function measure(x, fs) {
  const n = x.length;
  if (n < 4 || !(fs > 0)) return { ...NAN_RESULT, risings: [] };
  let min = Infinity, max = -Infinity, sum = 0, sum2 = 0, count = 0;
  for (let i = 0; i < n; i++) {
    const v = x[i];
    if (v !== v) continue;
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v; sum2 += v * v; count++;
  }
  if (count < 4) return { ...NAN_RESULT, risings: [] };
  const mean = sum / count;
  const rms = Math.sqrt(sum2 / count);
  const acrms = Math.sqrt(Math.max(0, sum2 / count - mean * mean));
  const pp = max - min;

  // top and base: the most common levels in the upper and lower halves (robust for pulses)
  let top = max, base = min;
  if (pp > 0) {
    const bins = 128;
    const hist = new Uint32Array(bins);
    const k = (bins - 1) / pp;
    for (let i = 0; i < n; i++) {
      const v = x[i];
      if (v === v) hist[Math.round((v - min) * k)]++;
    }
    let bLo = 0, bHi = bins - 1, cLo = -1, cHi = -1;
    for (let b = 0; b < bins / 2; b++) if (hist[b] > cLo) { cLo = hist[b]; bLo = b; }
    for (let b = bins / 2; b < bins; b++) if (hist[b] > cHi) { cHi = hist[b]; bHi = b; }
    // only trust the modes when they hold a real share of samples (square-ish signals)
    if (cLo > count * 0.05) base = min + bLo / k;
    if (cHi > count * 0.05) top = min + bHi / k;
  }
  const amp = top - base;

  let freq = NaN, period = NaN, duty = NaN, rise = NaN, fall = NaN;
  const risings = [];
  if (amp > 0 && amp > 1e-9 * Math.max(1, Math.abs(mean))) {
    const mid = (top + base) / 2;
    const hyst = 0.1 * amp;
    const falls = [];
    let state = x[0] > mid ? 1 : 0;
    for (let i = 1; i < n; i++) {
      const v = x[i];
      if (v !== v) continue;
      if (state === 0 && v > mid + hyst) {
        // find the crossing of mid before i
        let j = i;
        while (j > 1 && x[j - 1] > mid) j--;
        const a = x[j - 1], b = x[j];
        risings.push(j - 1 + (b !== a ? (mid - a) / (b - a) : 0));
        state = 1;
      } else if (state === 1 && v < mid - hyst) {
        let j = i;
        while (j > 1 && x[j - 1] < mid) j--;
        const a = x[j - 1], b = x[j];
        falls.push(j - 1 + (b !== a ? (a - mid) / (a - b) : 0));
        state = 0;
      }
    }
    if (risings.length >= 2) {
      period = (risings[risings.length - 1] - risings[0]) / (risings.length - 1) / fs;
    } else if (falls.length >= 2) {
      period = (falls[falls.length - 1] - falls[0]) / (falls.length - 1) / fs;
    }
    if (period > 0) freq = 1 / period;

    // duty: high time over whole periods
    if (risings.length >= 2 && falls.length >= 1) {
      let high = 0, spans = 0, fi = 0;
      for (let r = 0; r + 1 < risings.length; r++) {
        while (fi < falls.length && falls[fi] <= risings[r]) fi++;
        if (fi < falls.length && falls[fi] < risings[r + 1]) {
          high += falls[fi] - risings[r];
          spans += risings[r + 1] - risings[r];
        }
      }
      if (spans > 0) duty = high / spans;
    }

    // rise and fall times, 10 % to 90 %
    const lo = base + 0.1 * amp, hi = base + 0.9 * amp;
    const cross = (i, level) => {
      const a = x[i - 1], b = x[i];
      return i - 1 + (b !== a ? (level - a) / (b - a) : 0);
    };
    let tLo = NaN, tHi = NaN, riseSum = 0, riseN = 0, fallSum = 0, fallN = 0;
    let zone = x[0] < lo ? -1 : x[0] > hi ? 1 : 0;
    let lastExtreme = zone;
    for (let i = 1; i < n; i++) {
      const v = x[i];
      const z = v < lo ? -1 : v > hi ? 1 : 0;
      if (z === zone) continue;
      if (zone === -1 && z >= 0) tLo = cross(i, lo);
      if (zone === 1 && z <= 0) tHi = cross(i, hi);
      if (z === 1 && zone <= 0) {
        const t = cross(i, hi);
        if (lastExtreme === -1 && tLo === tLo) { riseSum += t - tLo; riseN++; }
        lastExtreme = 1;
      }
      if (z === -1 && zone >= 0) {
        const t = cross(i, lo);
        if (lastExtreme === 1 && tHi === tHi) { fallSum += t - tHi; fallN++; }
        lastExtreme = -1;
      }
      zone = z;
    }
    if (riseN) rise = riseSum / riseN / fs;
    if (fallN) fall = fallSum / fallN / fs;
  }

  return { n: count, min, max, pp, mean, rms, acrms, top, base, amp, freq, period, duty, rise, fall, risings };
}

/**
 * Phase of b relative to a in degrees (-180..180], positive when b leads a, from rising crossings.
 * @param {Measurement} ma
 * @param {Measurement} mb
 * @param {number} fs
 */
export function phaseDeg(ma, mb, fs) {
  if (!(ma.period > 0) || !ma.risings.length || !mb.risings.length) return NaN;
  const p = ma.period * fs;
  const a = ma.risings[0];
  let best = Infinity;
  for (const r of mb.risings) {
    let d = (r - a) / p;
    d -= Math.round(d);
    if (Math.abs(d) < Math.abs(best)) best = d;
  }
  let deg = -best * 360;
  if (deg <= -180) deg += 360;
  if (deg > 180) deg -= 360;
  return deg;
}
