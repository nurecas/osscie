// Edge trigger with hysteresis, holdoff and sub-sample crossing positions.
// Processes a stream incrementally, so triggers are found across block boundaries.

export class EdgeTrigger {
  constructor() {
    this.reset();
  }

  reset() {
    this.prev = NaN;
    this.armedRise = false;
    this.armedFall = false;
    this.last = -Infinity;
  }

  /** Forget the previous sample after a discontinuity, so no crossing is interpolated across it. */
  markGap() {
    this.prev = NaN;
    this.armedRise = false;
    this.armedFall = false;
  }

  /**
   * @param {Float32Array} x new samples of the trigger source
   * @param {number} abs0 absolute index of x[0]
   * @param {{level: number, hyst: number, edge: 'rise'|'fall'|'any', holdoff: number}} p
   *   hyst: half-width of the noise band in volts (the signal must leave level ± hyst to re-arm);
   *   holdoff in samples
   * @param {(pos: number, rising: boolean) => void} emit fractional absolute position of each crossing
   */
  process(x, abs0, p, emit) {
    const level = p.level;
    const h = Math.max(0, p.hyst);
    const lo = level - h, hi = level + h;
    const wantRise = p.edge !== 'fall';
    const wantFall = p.edge !== 'rise';
    let prev = this.prev;
    let armedRise = this.armedRise, armedFall = this.armedFall;
    for (let i = 0; i < x.length; i++) {
      const v = x[i];
      if (v !== v) { prev = NaN; armedRise = armedFall = false; continue; } // NaN
      if (v < lo) armedRise = true;
      if (v > hi) armedFall = true;
      if (prev === prev) {
        if (wantRise && armedRise && prev < level && v >= level) {
          const pos = abs0 + i - 1 + (level - prev) / (v - prev);
          armedRise = false;
          if (pos - this.last >= p.holdoff) { this.last = pos; emit(pos, true); }
        } else if (wantFall && armedFall && prev > level && v <= level) {
          const pos = abs0 + i - 1 + (prev - level) / (prev - v);
          armedFall = false;
          if (pos - this.last >= p.holdoff) { this.last = pos; emit(pos, false); }
        }
      }
      prev = v;
    }
    this.prev = prev;
    this.armedRise = armedRise;
    this.armedFall = armedFall;
  }
}
