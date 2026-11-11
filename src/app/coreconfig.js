// Derives the DSP engine's configuration from the user settings and the display geometry.

import { MATH } from '../engine/core.js';

/**
 * @param {any} s settings
 * @param {{grid: {w: number}, dpr: number}} [scope]
 */
export function toCoreConfig(s, scope) {
  const src = s.trig.src;
  const vdivTrig = src === MATH ? s.math.vdiv : (s.ch[src] && s.ch[src].vdiv) || 1;
  const cols = scope ? Math.max(200, Math.min(4096, Math.round(scope.grid.w * Math.min(2, scope.dpr || 1)))) : 1200;
  const maxSweeps = s.disp.grading ? 48 : s.disp.infinite || s.disp.persist > 1 ? 12 : 4;
  return {
    run: s.run,
    mode: s.mode,
    view3d: s.three.view,
    ch: s.ch.map((c) => ({ on: c.on, probe: c.probe, invert: c.invert, ac: c.ac, bwl: c.bwl })),
    math: { on: s.math.on, op: s.math.op, a: s.math.a, b: s.math.b },
    trig: {
      mode: s.trig.mode, src, level: s.trig.level, edge: s.trig.edge, holdoff: s.trig.holdoff,
      hyst: Math.max(1e-9, s.trig.hyst * vdivTrig * 0.5),
    },
    time: { tdiv: s.time.tdiv, pos: s.time.pos, roll: s.time.roll },
    acq: { avg: s.acq.avg, maxSweeps },
    interp: s.disp.interp,
    cols,
    xy: { x: s.xy.x, y: s.xy.y, up: s.xy.up },
    ring: { src: s.ring.src, lock: s.ring.lock, ref: s.ring.ref, turns: s.ring.turns },
    fft: { size: s.fft.size, window: s.fft.window, avg: s.fft.avg, ch: [s.ch[0].on, s.ch[1].on, s.ch[2].on, s.ch[3].on, s.math.on] },
    measure: true,
  };
}
