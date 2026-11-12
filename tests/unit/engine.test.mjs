import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatSI, parseSI, steps125, stepIn, VDIV_STEPS, TDIV_STEPS } from '../../src/engine/units.js';
import { fft, spectrumDbv, findPeaks, makeWindow } from '../../src/engine/fft.js';
import { Ring } from '../../src/engine/ring.js';
import { EdgeTrigger } from '../../src/engine/trigger.js';
import { measure, phaseDeg } from '../../src/engine/measure.js';
import { lanczosAt, lanczosTaps } from '../../src/engine/resample.js';
import { Core, defaultCoreConfig, MATH } from '../../src/engine/core.js';

const sine = (n, fs, f, a = 1, ph = 0, dc = 0) => Float32Array.from({ length: n }, (_, i) => dc + a * Math.sin(2 * Math.PI * f * i / fs + ph));
const square = (n, fs, f, duty = 0.5, lo = 0, hi = 1) => Float32Array.from({ length: n }, (_, i) => ((i / fs) * f % 1) < duty ? hi : lo);
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (tol ${tol})`);

test('units: formatting, parsing and steps', () => {
  assert.equal(formatSI(0.0012, 'V'), '1.2 mV');
  assert.equal(formatSI(1000, 'Hz'), '1 kHz');
  assert.equal(formatSI(-2.5e-6, 's'), '−2.5 µs');
  assert.equal(formatSI(NaN, 'V'), '—');
  near(parseSI('500mV'), 0.5, 1e-12, 'parse mV');
  near(parseSI('1.5 k'), 1500, 1e-9, 'parse k');
  near(parseSI('2e-3'), 0.002, 1e-15, 'parse exp');
  assert.ok(Number.isNaN(parseSI('abc')));
  assert.deepEqual(steps125(1, 10), [1, 2, 5, 10]);
  assert.equal(stepIn(VDIV_STEPS, 0.5, 1), 1);
  assert.equal(stepIn(VDIV_STEPS, 0.5, -1), 0.2);
  assert.equal(stepIn(TDIV_STEPS, 1e-3, 1), 2e-3);
  assert.ok(TDIV_STEPS[0] <= 50e-9 && TDIV_STEPS.at(-1) >= 50);
});

test('fft: matches a direct DFT', () => {
  const n = 64;
  const re = Float64Array.from({ length: n }, (_, i) => Math.sin(i * 0.37) + 0.3 * Math.cos(i * 1.9));
  const im = new Float64Array(n);
  const ref = [];
  for (let k = 0; k < n; k++) {
    let sr = 0, si = 0;
    for (let t = 0; t < n; t++) { sr += re[t] * Math.cos(-2 * Math.PI * k * t / n); si += re[t] * Math.sin(-2 * Math.PI * k * t / n); }
    ref.push([sr, si]);
  }
  fft(re, im);
  for (let k = 0; k < n; k++) { near(re[k], ref[k][0], 1e-9, `re ${k}`); near(im[k], ref[k][1], 1e-9, `im ${k}`); }
});

test('fft: a 1 V peak sine reads -3.01 dBV at its frequency', () => {
  const fs = 48000, n = 8192, f = (100 * fs) / n; // bin-centred
  for (const w of ['hann', 'blackman', 'flattop', 'rect']) {
    const db = spectrumDbv(sine(n, fs, f), w);
    const peaks = findPeaks(db, fs / n, 1);
    near(peaks[0].freq, f, fs / n * 0.05, `${w} peak freq`);
    near(peaks[0].db, -3.0103, 0.05, `${w} peak level`);
  }
  assert.ok(makeWindow('hann', 1024).enbw > 1.49 && makeWindow('hann', 1024).enbw < 1.51);
});

test('ring: wraps and copies by absolute index', () => {
  const r = new Ring(8);
  r.push(Float32Array.from([1, 2, 3, 4, 5]));
  r.push(Float32Array.from([6, 7, 8, 9, 10]));
  assert.equal(r.end, 10);
  assert.equal(r.start, 2);
  assert.deepEqual(Array.from(r.copy(6, 4)), [7, 8, 9, 10]);
  assert.equal(r.at(2), 3);
  assert.ok(r.has(2, 10));
  assert.ok(!r.has(1, 10));
  r.push(new Float32Array(20).fill(7));
  assert.equal(r.end, 30);
  assert.equal(r.at(29), 7);
});

test('trigger: sub-sample crossings, hysteresis, holdoff and gaps', () => {
  const fs = 48000, f = 1234.5;
  const x = sine(48000, fs, f, 1, 0.3);
  const found = [];
  const trig = new EdgeTrigger();
  // feed in uneven blocks to cross block boundaries
  let abs = 0;
  for (const len of [17, 1000, 333, 46650]) {
    trig.process(x.subarray(abs, abs + len), abs, { level: 0.25, hyst: 0.05, edge: 'rise', holdoff: 0 }, (p) => found.push(p));
    abs += len;
  }
  const t1 = (Math.asin(0.25) - 0.3) / (2 * Math.PI * f); // first rising crossing of 0.25 (may be negative)
  for (let k = 0; k < found.length; k++) {
    const expectedT = t1 + (Math.ceil(-t1 * f) + k) / f;
    near(found[k] / fs, expectedT, 0.02 / fs, `crossing ${k}`);
  }
  assert.ok(Math.abs(found.length - f) <= 1, `count ${found.length}`);

  // noise: hysteresis keeps one trigger per period
  const noisy = Float32Array.from(sine(48000, fs, 100), (v, i) => v + 0.02 * Math.sin(i * 2.7));
  const n2 = [];
  new EdgeTrigger().process(noisy, 0, { level: 0, hyst: 0.05, edge: 'rise', holdoff: 0 }, (p) => n2.push(p));
  assert.ok(Math.abs(n2.length - 100) <= 1, `noisy count ${n2.length}`);

  // holdoff of 2.5 periods keeps every third trigger
  const n3 = [];
  new EdgeTrigger().process(sine(48000, fs, 100), 0, { level: 0, hyst: 0.01, edge: 'rise', holdoff: 2.5 * fs / 100 }, (p) => n3.push(p));
  assert.ok(n3.length >= 33 && n3.length <= 35, `holdoff count ${n3.length}`);

  // falling and either edge
  const nf = [], na = [];
  new EdgeTrigger().process(sine(4800, fs, 100), 0, { level: 0, hyst: 0.01, edge: 'fall', holdoff: 0 }, (p) => nf.push(p));
  new EdgeTrigger().process(sine(4800, fs, 100), 0, { level: 0, hyst: 0.01, edge: 'any', holdoff: 0 }, (p) => na.push(p));
  assert.equal(nf.length, 10);
  assert.ok(na.length >= 19 && na.length <= 20);

  // no crossing is interpolated across a gap
  const g = new EdgeTrigger(); const ng = [];
  g.process(Float32Array.from([-1, -1, -1]), 0, { level: 0, hyst: 0.1, edge: 'rise', holdoff: 0 }, (p) => ng.push(p));
  g.markGap();
  g.process(Float32Array.from([1, 1, 1]), 3, { level: 0, hyst: 0.1, edge: 'rise', holdoff: 0 }, (p) => ng.push(p));
  assert.equal(ng.length, 0);
});

test('measure: sine, square, edges and phase', () => {
  const fs = 1e6;
  const m = measure(sine(200000, fs, 1000, 1, 0, 0.5), fs);
  near(m.pp, 2, 1e-3, 'pp'); near(m.mean, 0.5, 1e-3, 'mean');
  near(m.acrms, Math.SQRT1_2, 1e-3, 'acrms'); near(m.freq, 1000, 0.1, 'freq');
  const q = measure(square(200000, fs, 2000, 0.25, -1, 3), fs);
  near(q.top, 3, 0.05, 'top'); near(q.base, -1, 0.05, 'base'); near(q.duty, 0.25, 0.002, 'duty'); near(q.freq, 2000, 0.5, 'sq freq');
  // trapezoid with 10 µs linear edges: 10-90 % rise = 8 µs
  const trap = Float32Array.from({ length: 100000 }, (_, i) => {
    const t = (i % 1000); // 1 ms period at 1 MS/s
    if (t < 10) return t / 10; if (t < 500) return 1; if (t < 510) return 1 - (t - 500) / 10; return 0;
  });
  const tm = measure(trap, fs);
  near(tm.rise, 8e-6, 0.3e-6, 'rise'); near(tm.fall, 8e-6, 0.3e-6, 'fall');
  const a = measure(sine(100000, fs, 1000), fs);
  const b = measure(sine(100000, fs, 1000, 1, Math.PI / 2), fs); // b leads a by 90 degrees
  near(phaseDeg(a, b, fs), 90, 0.5, 'phase');
  assert.ok(Number.isNaN(measure(new Float32Array(3), fs).pp));
});

test('resample: Lanczos reconstruction of a band-limited sine', () => {
  const fs = 48000, f = 3000;
  const r = new Ring(4096);
  r.push(sine(4096, fs, f));
  for (const pos of [100.25, 200.5, 300.75, 1234.125]) near(lanczosAt(r, pos), Math.sin(2 * Math.PI * f * pos / fs), 0.02, `at ${pos}`);
});

function feed(core, x, fs, block = 4800, extra = []) {
  for (let i = 0; i < x.length; i += block) {
    core.push({ fs, data: [x.slice(i, i + block), ...extra.map((e) => e.slice(i, i + block))] });
  }
}

test('core: triggered sweeps are stable and centred on the trigger', () => {
  const fs = 48000, core = new Core();
  const cfg = defaultCoreConfig();
  cfg.time.tdiv = 0.2e-3; cfg.trig.level = 0.3; cfg.cols = 800;
  core.configure(cfg);
  feed(core, sine(48000, fs, 1000, 1, 0.7), fs, 4800, [sine(48000, fs, 1000, 0.5, 0.2)]);
  const frame = core.pull(0);
  assert.equal(frame.mode, 'yt');
  assert.ok(frame.sweeps.length >= 1 && frame.sweeps.length <= cfg.acq.maxSweeps);
  for (const s of frame.sweeps) {
    const pts = s.ch[0];
    assert.equal(s.kind, 'interp'); // 2 ms window = 96 samples < 800 columns
    // the point nearest t = 0 sits on the trigger level, rising
    let best = 0;
    for (let i = 0; i < pts.length / 2; i++) if (Math.abs(pts[2 * i]) < Math.abs(pts[2 * best])) best = i;
    near(pts[2 * best + 1], 0.3, 0.02, 'level at t=0');
    assert.ok(pts[2 * best + 3] > pts[2 * best - 1], 'rising');
    near(pts[0], -1e-3, 1e-6, 'starts at -pre');
  }
  assert.ok(frame.status.triggered);
  assert.ok(frame.meas && Math.abs(frame.meas.ch[0].freq - 1000) < 1);
  assert.equal(frame.sweeps[0].ch[MATH], null);
});

test('core: dense windows decimate to min/max columns; roll mode; auto free-run', () => {
  const fs = 1e6, core = new Core();
  const cfg = defaultCoreConfig();
  cfg.time.tdiv = 1e-3; cfg.cols = 500; // 10 ms window = 10000 samples > 2 x 500
  core.configure(cfg);
  feed(core, sine(200000, fs, 1000), fs, 20000);
  let f = core.pull(0);
  assert.equal(f.sweeps[0].kind, 'minmax');
  assert.equal(f.sweeps[0].ch[0].length, 500 * 4);

  // DC input: no triggers, auto mode still draws
  const c2 = new Core(); const k2 = defaultCoreConfig(); k2.trig.level = 0.5; c2.configure(k2);
  feed(c2, new Float32Array(48000).fill(0.1), 48000);
  f = c2.pull(0);
  assert.equal(f.sweeps.length, 1);
  assert.ok(f.status.auto);
  k2.trig.mode = 'normal'; c2.configure({ ...k2 });
  feed(c2, new Float32Array(4800).fill(0.1), 48000);
  assert.ok(c2.pull(0).hold, 'normal mode holds without triggers');

  // roll
  const c3 = new Core(); const k3 = defaultCoreConfig(); k3.time.tdiv = 0.2; c3.configure(k3);
  feed(c3, sine(48000, 48000, 1), 48000);
  f = c3.pull(0);
  assert.ok(f.roll);
  const pts = f.sweeps[0].ch[0];
  assert.ok(pts[pts.length - 2] <= 0 && pts[pts.length - 2] > -0.01);
});

test('core: single capture halts and reports once', () => {
  const fs = 48000, core = new Core();
  const cfg = defaultCoreConfig();
  cfg.trig.mode = 'single'; cfg.time.tdiv = 1e-4;
  core.configure(cfg);
  feed(core, sine(9600, fs, 500), fs);
  assert.equal(core.pull(0).sweeps.length, 0, 'not armed yet');
  core.arm();
  feed(core, sine(9600, fs, 500), fs);
  const f = core.pull(0);
  assert.equal(f.sweeps.length, 1);
  assert.ok(f.status.singleDone);
  assert.ok(!f.status.running);
  feed(core, sine(9600, fs, 500), fs);
  const g = core.pull(0);
  assert.ok(g.hold && !g.status.singleDone);
});

test('core: XY, ring, spectra, math, averaging, snapshot and autoset', () => {
  const fs = 48000, core = new Core();
  const cfg = defaultCoreConfig();
  cfg.mode = 'xy'; cfg.xy.up = 4;
  core.configure(cfg);
  feed(core, sine(4800, fs, 300), fs, 480, [sine(4800, fs, 200)]);
  const xy = core.pull(0).xy;
  assert.ok(xy.count > 1000 && xy.pts.length === xy.count * 2);

  cfg.mode = 'fft'; cfg.fft.size = 4096; core.configure({ ...cfg });
  feed(core, sine(8192, fs, 3000), fs, 4096, [sine(8192, fs, 200)]);
  const sp = core.pull(0).spectra;
  near(sp.peaks[0][0].freq, 3000, 15, 'ch1 peak');

  cfg.mode = 'ring'; cfg.ring.lock = 'strobe'; cfg.ring.ref = 1000; core.configure({ ...cfg });
  feed(core, sine(4800, fs, 1000), fs, 4800, [sine(4800, fs, 1000)]);
  const rg = core.pull(0).ring;
  assert.ok(rg.count > 0 && rg.pts[0] >= 0 && rg.pts[0] < 2 * Math.PI);

  cfg.mode = 'yt'; cfg.math = { on: true, op: 'sub', a: 0, b: 1 }; cfg.acq.avg = 8; cfg.time.tdiv = 1e-4; core.configure({ ...cfg, ch: cfg.ch.map((c) => ({ ...c })) });
  feed(core, sine(48000, fs, 1000), fs, 4800, [sine(48000, fs, 1000, 0.5)]);
  const avgFrame = core.pull(1000);
  const s = avgFrame.sweeps[0];
  assert.equal(s.kind, 'avg');
  assert.ok(s.ch[MATH], 'math trace');
  const mid = s.ch[MATH].length / 4 | 0;
  near(s.ch[MATH][2 * mid + 1], s.ch[0][2 * mid + 1] - s.ch[1][2 * mid + 1], 1e-5, 'math = a - b');
  assert.ok(avgFrame.meas.ch[MATH] && avgFrame.meas.ch[MATH].pp > 0.9);

  const snap = core.snapshot();
  assert.equal(snap.names.join(','), 'CH1,CH2,MATH');
  assert.equal(snap.channels[0].length, snap.n);

  const auto = core.autoset();
  assert.ok(auto.ch[0].vdiv >= 0.2 && auto.ch[0].vdiv <= 0.5, `vdiv ${auto.ch[0].vdiv}`);
  near(auto.tdiv, 0.2e-3, 0.11e-3, 'tdiv for 1 kHz');
  assert.equal(auto.trig.src, 0);
});

test('core: gaps never produce sweeps across a discontinuity', () => {
  const fs = 48000, core = new Core();
  const cfg = defaultCoreConfig(); cfg.time.tdiv = 1e-3; cfg.trig.mode = 'normal';
  core.configure(cfg);
  const x = sine(4800, fs, 100);
  core.push({ fs, data: [x] });
  core.push({ fs, data: [x], gap: true });
  core.push({ fs, data: [x] });
  const f = core.pull(0);
  for (const s of f.sweeps) {
    const lo = s.t - 0.5 * 480 - 10, hi = s.t + 0.5 * 480 + 10;
    assert.ok(!(4800 > lo && 4800 < hi), 'sweep spans the gap');
  }
});

// ---- regressions from the independent review ----

test('core: stop and single freeze the samples behind the display', () => {
  const fs = 192000, core = new Core();
  const cfg = defaultCoreConfig(); cfg.trig.mode = 'single'; cfg.time.tdiv = 1e-3; cfg.trig.level = 0.5;
  core.configure(cfg);
  let t = 0;
  const push = (sec, fn) => {
    for (let i = 0; i < Math.round(sec * fs); i += 1920) {
      const a = Float32Array.from({ length: 1920 }, (_, k) => fn((t + k) / fs));
      t += 1920;
      core.push({ fs, data: [a, a] });
    }
  };
  push(0.1, () => 0);
  core.arm();
  push(0.05, (x) => (x > 0.12 && x < 0.121 ? 1 : 0));
  const f = core.pull(0);
  assert.equal(f.sweeps.length, 1);
  assert.ok(f.status.singleDone);
  core.configure({ ...cfg, run: false });
  const a = core.snapshot();
  push(6, (x) => 0.02 * Math.sin(2 * Math.PI * 50 * x));
  const b = core.snapshot();
  assert.equal(b.t0, a.t0);
  assert.equal(Math.max(...b.channels[0]), 1, 'the captured pulse is still in the exported data');
  assert.ok(core.pull(1000).hold, 'the display holds');
  // running again continues after a gap, with no sweep across it
  core.configure({ ...cfg, run: true, trig: { ...cfg.trig, mode: 'auto' } });
  push(0.2, (x) => Math.sin(2 * Math.PI * 1000 * x));
  assert.ok(core.gaps.length >= 1, 'resume marks a gap');
});

test('core: every mode holds its picture while stopped', () => {
  const fs = 48000;
  for (const mode of ['xy', 'ring', 'fft', 'yt']) {
    const core = new Core();
    const cfg = defaultCoreConfig(); cfg.mode = mode; cfg.ring.lock = 'strobe';
    core.configure(cfg);
    feed(core, sine(9600, fs, 440), fs, 960, [sine(9600, fs, 660)]);
    core.configure({ ...cfg, run: false });
    assert.equal(core.pull(0).hold, true, mode);
  }
});

test('core: auto mode free-runs when every trigger window holds a gap', () => {
  const fs = 100000, B = 6554, core = new Core(); // 65 ms blocks, each after a gap; 100 ms window
  const cfg = defaultCoreConfig(); cfg.time.tdiv = 10e-3; cfg.time.roll = 'off'; cfg.trig.mode = 'auto';
  core.configure(cfg);
  let t = 0, drawn = 0;
  for (let k = 0; k < 16; k++) {
    const a = Float32Array.from({ length: B }, (_, i) => Math.sin(2 * Math.PI * 1000 * (t + i) / fs));
    t += B;
    core.push({ fs, data: [a, a], gap: true });
    for (let p = 0; p < 4; p++) drawn += core.pull(k * 66 + p * 16).sweeps.length;
  }
  assert.ok(drawn >= 4, `free-run sweeps drawn: ${drawn}`);
});

test('core: a window longer than the sample memory still draws the part that fits', () => {
  const fs = 48000, core = new Core(); // ring of 262144 samples (5.5 s); 2 s/div = 20 s window
  const cfg = defaultCoreConfig(); cfg.time.tdiv = 2; cfg.time.roll = 'off'; cfg.trig.mode = 'auto';
  core.configure(cfg);
  let drawn = 0;
  for (let k = 0; k < 80; k++) {
    core.push({ fs, data: [sine(4800, fs, 3, 1, k * 4800 * 2 * Math.PI * 3 / fs)] });
    drawn += core.pull(k * 100).sweeps.length;
  }
  assert.ok(drawn >= 1, 'not blank');
});

test('core: AC coupling keeps its DC estimate across gaps and starts centred', () => {
  const fs = 1e6, B = 1 << 14, core = new Core();
  const cfg = defaultCoreConfig(); cfg.ch[0].ac = true;
  core.configure(cfg);
  let t = 0;
  for (let k = 0; k < 8; k++) {
    const a = Float32Array.from({ length: B }, (_, i) => 1 + Math.sin(2 * Math.PI * 1000 * (t + i) / fs + 0.3));
    t += B * 1.37;
    core.push({ fs, data: [a, a], gap: true });
    const r = core.rings[0], x = r.copy(r.end - B, B);
    let m = 0;
    for (const v of x) m += v;
    near(m / B, 0, 0.05, `block ${k} mean`);
  }
});

test('core: NaN and infinite samples never poison a channel or fire the trigger', () => {
  const fs = 48000;
  for (const opt of [{ ac: true }, { bwl: 1000 }, {}]) {
    const core = new Core();
    const cfg = defaultCoreConfig(); Object.assign(cfg.ch[0], opt); cfg.trig.level = 1; cfg.trig.mode = 'normal';
    core.configure(cfg);
    const x = Float32Array.from({ length: 9600 }, () => 2);
    x[0] = NaN; x[5000] = Infinity; x[6000] = NaN;
    core.push({ fs, data: [x] });
    const r = core.rings[0], y = r.copy(0, 9600);
    assert.ok(y.every(Number.isFinite), `finite with ${JSON.stringify(opt)}`);
    if (!opt.ac) {
      assert.equal(core.pending.length, 0, 'no trigger from a NaN dip');
      near(y[6000], 2, 0.01, 'NaN holds the last value');
    }
  }
});

test('core: measurements cover the whole displayed window', () => {
  const fs = 200000, core = new Core(); // 0.5 s/div = 5 s window, 1M samples, 0.5 Hz: 2.5 periods
  const cfg = defaultCoreConfig(); cfg.time.tdiv = 0.5;
  core.configure(cfg);
  const n = 1060000;
  for (let i = 0; i < n; i += 20000) {
    const a = Float32Array.from({ length: 20000 }, (_, k) => Math.sin(2 * Math.PI * 0.5 * (i + k) / fs));
    core.push({ fs, data: [a] });
  }
  const m = core.pull(0).meas;
  assert.ok(m.window > 4.9, `window ${m.window}`);
  near(m.ch[0].freq, 0.5, 0.01, 'frequency');
  near(m.ch[0].pp, 2, 0.01, 'pk-pk');
});

test('measure: a lone spike changes neither the levels nor the frequency', () => {
  const fs = 100000;
  for (const spike of [2.2, 3, -1.2]) {
    const x = square(100000, fs, 1000);
    x[50123] = spike;
    const m = measure(x, fs);
    near(m.freq, 1000, 0.5, `freq with ${spike}`);
    near(m.top, 1, 0.03, `top with ${spike}`);
    near(m.base, 0, 0.03, `base with ${spike}`);
    near(m.duty, 0.5, 0.01, `duty with ${spike}`);
  }
});

test('core: no phantom sweep when triggering resumes after another mode', () => {
  const fs = 48000, core = new Core();
  const cfg = defaultCoreConfig(); cfg.time.tdiv = 1e-3; cfg.trig.level = 0; cfg.cols = 800;
  core.configure(cfg);
  let t = 0;
  const block = (fn) => { const a = Float32Array.from({ length: 960 }, (_, k) => fn(t + k)); t += 960; return a; };
  const sin100 = (i) => Math.sin(2 * Math.PI * 100 * i / fs);
  for (let k = 0; k < 10; k++) { core.push({ fs, data: [block(sin100)] }); core.pull(k * 20); }
  core.configure({ ...cfg, mode: 'xy' }); // the trigger is not fed in XY
  for (let k = 0; k < 3; k++) { core.push({ fs, data: [block(() => 1)] }); core.pull(300 + k * 20); }
  core.configure({ ...cfg });
  let checked = 0;
  for (let k = 0; k < 6; k++) {
    core.push({ fs, data: [block((i) => sin100(i + 13))] });
    for (const s of core.pull(500 + k * 20).sweeps) {
      const pts = s.ch[0];
      let best = 0;
      for (let i = 0; i < pts.length / 2; i++) if (Math.abs(pts[2 * i]) < Math.abs(pts[2 * best])) best = i;
      near(pts[2 * best + 1], 0, 0.05, 'trace crosses the level at the trigger');
      checked++;
    }
  }
  assert.ok(checked > 0);
});

test('core: averaging restarts when a channel is switched on', () => {
  const fs = 48000, core = new Core();
  const cfg = defaultCoreConfig(); cfg.acq.avg = 64; cfg.time.tdiv = 1e-3; cfg.ch[1].on = false;
  core.configure(cfg);
  const two = () => Float32Array.from({ length: 4800 }, () => 2);
  for (let k = 0; k < 20; k++) { core.push({ fs, data: [sine(4800, fs, 1000, 1, k * 0.0), two()] }); core.pull(k); }
  core.configure({ ...cfg, ch: cfg.ch.map((c, i) => (i === 1 ? { ...c, on: true } : c)) });
  core.push({ fs, data: [sine(4800, fs, 1000), two()] });
  const s = core.pull(100).sweeps[0];
  const pts = s.ch[1];
  near(pts[pts.length >> 1 | 1], 2, 0.01, 'the first averaged CH2 sweep reads 2 V');
});

test('resample: precomputed Lanczos taps match lanczosAt', () => {
  const r = new Ring(4096);
  r.push(Float32Array.from({ length: 3000 }, () => Math.random() * 2 - 1));
  for (const U of [2, 4, 8]) {
    const w = lanczosTaps(U);
    for (let b = 100; b < 110; b++) {
      for (let u = 1; u < U; u++) {
        let v = 0;
        for (let k = 0; k < 6; k++) v += r.at(b - 2 + k) * w[u * 6 + k];
        near(v, lanczosAt(r, b + u / U), 1e-6, `U=${U} u=${u}`);
      }
    }
  }
});

test('units and math: more number forms; a missing math operand is 0 V', () => {
  assert.equal(parseSI('1E3'), 1000);
  assert.equal(parseSI('10.'), 10);
  assert.equal(parseSI('5 Ω'), 5);
  assert.equal(parseSI('1 MHz'), 1e6);
  assert.equal(parseSI('2.5 ms'), 0.0025);
  const core = new Core();
  const cfg = defaultCoreConfig(); cfg.math = { on: true, op: 'mul', a: 0, b: 1 };
  core.configure(cfg);
  core.push({ fs: 48000, data: [Float32Array.from({ length: 480 }, () => 3)] });
  assert.equal(core.rings[MATH].at(100), 0);
});
