// A Float32 ring buffer addressed by absolute sample index (the count of samples ever written).

export class Ring {
  /** @param {number} capacity rounded up to a power of two */
  constructor(capacity) {
    let cap = 1;
    while (cap < capacity) cap <<= 1;
    this.cap = cap;
    this.mask = cap - 1;
    this.data = new Float32Array(cap);
    /** absolute index one past the newest sample */
    this.end = 0;
  }

  /** Oldest absolute index still held. */
  get start() {
    return Math.max(0, this.end - this.cap);
  }

  /** @param {ArrayLike<number>} samples */
  push(samples) {
    const n = samples.length;
    if (n >= this.cap) {
      // only the newest cap samples survive
      const off = n - this.cap;
      for (let i = 0; i < this.cap; i++) this.data[(this.end + off + i) & this.mask] = samples[off + i];
      this.end += n;
      return;
    }
    const pos = this.end & this.mask;
    const first = Math.min(n, this.cap - pos);
    if (samples instanceof Float32Array) {
      this.data.set(samples.subarray(0, first), pos);
      if (first < n) this.data.set(samples.subarray(first), 0);
    } else {
      for (let i = 0; i < n; i++) this.data[(pos + i) & this.mask] = samples[i];
    }
    this.end += n;
  }

  /** True when [a, b) is still in the buffer. */
  has(a, b) {
    return a >= this.start && b <= this.end && a <= b;
  }

  /** Sample at absolute index i (clamped to what is held). */
  at(i) {
    const j = Math.min(this.end - 1, Math.max(this.start, i));
    return this.data[j & this.mask];
  }

  /**
   * Copies [a, a + n) into out (Float32Array or Float64Array).
   * @param {number} a
   * @param {number} n
   * @param {Float32Array|Float64Array} [out]
   */
  copy(a, n, out) {
    const res = out || new Float32Array(n);
    for (let i = 0; i < n; i++) res[i] = this.data[(a + i) & this.mask];
    return res;
  }

  /** Clears the content and restarts the index at zero. */
  reset() {
    this.end = 0;
    this.data.fill(0);
  }
}
