// Interpolation and decimation over a Ring: windowed-sinc (Lanczos) reconstruction for sparse data,
// min/max columns for dense data.

const A = 3; // Lanczos lobes

function lanczosKernel(x) {
  if (x === 0) return 1;
  if (x <= -A || x >= A) return 0;
  const px = Math.PI * x;
  return (A * Math.sin(px) * Math.sin(px / A)) / (px * px);
}

/**
 * Value at a fractional absolute position using Lanczos-3 reconstruction (band-limited, like a DSO's
 * sin(x)/x display).
 * @param {import('./ring.js').Ring} ring
 * @param {number} pos
 */
export function lanczosAt(ring, pos) {
  const i0 = Math.floor(pos);
  const f = pos - i0;
  if (f === 0) return ring.at(i0);
  let sum = 0, wsum = 0;
  for (let k = -A + 1; k <= A; k++) {
    const w = lanczosKernel(f - k);
    sum += ring.at(i0 + k) * w;
    wsum += w;
  }
  return wsum !== 0 ? sum / wsum : sum;
}

/**
 * Lanczos weights for the U - 1 fractional phases u / U (u = 1 .. U-1), six taps each (samples i-2 .. i+3),
 * normalised: for upsampling by a fixed factor without evaluating the kernel per point.
 * @param {number} U
 * @returns {Float64Array} row u at offset u * 6 (row 0 unused)
 */
export function lanczosTaps(U) {
  const t = new Float64Array(U * 6);
  for (let u = 1; u < U; u++) {
    const f = u / U;
    let sum = 0;
    for (let k = -A + 1; k <= A; k++) sum += (t[u * 6 + k + A - 1] = lanczosKernel(f - k));
    for (let j = 0; j < 6; j++) t[u * 6 + j] /= sum;
  }
  return t;
}

/**
 * Linear interpolation at a fractional absolute position.
 * @param {import('./ring.js').Ring} ring
 * @param {number} pos
 */
export function linearAt(ring, pos) {
  const i0 = Math.floor(pos);
  const f = pos - i0;
  const a = ring.at(i0);
  return f === 0 ? a : a + (ring.at(i0 + 1) - a) * f;
}

/** Margin of samples the Lanczos kernel needs on each side. */
export const INTERP_MARGIN = A + 1;

/**
 * Min and max of each column, columns of `spc` samples starting at fractional position a. Writes
 * (t, v) pairs in zig-zag order so the polyline stays continuous: [min, max], [max, min], ...
 * @param {import('./ring.js').Ring} ring
 * @param {number} a start position (fractional absolute index)
 * @param {number} spc samples per column (>= 1)
 * @param {number} cols
 * @param {(c: number, half: number) => number} tOf time for column c, half 0 or 1
 * @param {Float32Array} out length >= cols * 4
 * @param {number} [o=0] write offset in floats
 * @returns {number} floats written
 */
export function minMaxColumns(ring, a, spc, cols, tOf, out, o = 0) {
  const data = ring.data, mask = ring.mask;
  let w = o;
  let flip = false;
  for (let c = 0; c < cols; c++) {
    const i0 = Math.floor(a + c * spc);
    let i1 = Math.floor(a + (c + 1) * spc);
    if (i1 <= i0) i1 = i0 + 1;
    let mn = Infinity, mx = -Infinity;
    for (let i = i0; i < i1; i++) {
      const v = data[i & mask];
      if (v < mn) mn = v;
      if (v > mx) mx = v;
    }
    if (flip) { const t = mn; mn = mx; mx = t; }
    out[w++] = tOf(c, 0); out[w++] = mn;
    out[w++] = tOf(c, 1); out[w++] = mx;
    flip = !flip;
  }
  return w - o;
}
