import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { StreamParser, encodeFrame, crc16 } from '../../src/sources/serialProtocol.js';
import * as H from '../../src/sources/hantekProtocol.js';

test('crc16: CCITT-FALSE check value', () => {
  assert.equal(crc16(new TextEncoder().encode('123456789')), 0x29b1);
});

test('serial: binary frames decode across arbitrary chunking', () => {
  const frames = [];
  for (let s = 0; s < 5; s++) {
    frames.push(encodeFrame({ rate: 250000, type: 2, seq: s, scale: 3.3 / 4095, offset: 0, channels: [[0, 1024, 2048, 4095], [4095, 0, 100, 200]] }));
  }
  const stream = new Uint8Array(frames.reduce((n, f) => n + f.length, 0));
  let o = 0; for (const f of frames) { stream.set(f, o); o += f.length; }
  const p = new StreamParser();
  const blocks = [];
  for (let i = 0; i < stream.length; i += 7) blocks.push(...p.push(stream.subarray(i, i + 7)));
  const total = blocks.reduce((n, b) => n + b.data[0].length, 0);
  assert.equal(total, 20);
  assert.equal(blocks[0].fs, 250000);
  assert.ok(Math.abs(blocks[0].data[0][3] - 3.3) < 1e-5);
  assert.ok(Math.abs(blocks[0].data[1][1]) < 1e-9);
  assert.equal(p.stats.crcErrors, 0);
  assert.ok(blocks.every((b) => !b.gap));
});

test('serial: corruption, garbage and sequence gaps', () => {
  const good = (seq) => encodeFrame({ rate: 1000, type: 3, seq, channels: [[1, -1, 2]] });
  const bad = good(1); bad[25] ^= 0xff; // flip a payload byte: CRC fails
  const junk = Uint8Array.from({ length: 300 }, (_, i) => (i * 37) & 255);
  const parts = [good(0), junk, bad, good(2), Uint8Array.of(0xa5, 0x5a, 0xff), good(5)];
  const stream = new Uint8Array(parts.reduce((n, f) => n + f.length, 0));
  let o = 0; for (const f of parts) { stream.set(f, o); o += f.length; }
  const p = new StreamParser({ format: 'binary' });
  const blocks = p.push(stream);
  const total = blocks.reduce((n, b) => n + b.data[0].length, 0);
  assert.equal(total, 9, 'three good frames survive');
  assert.ok(p.stats.crcErrors >= 1);
  assert.ok(blocks.some((b) => b.gap), 'sequence jump is reported');
});

test('serial: text lines like the Arduino plotter, with estimated rate', () => {
  const p = new StreamParser();
  let now = 0;
  const out = [];
  for (let i = 0; i < 400; i++) {
    out.push(...p.push(new TextEncoder().encode(`a:${Math.sin(i / 10).toFixed(3)},b:${(i % 7)}\r\n`), now));
    now += 2.5; // 400 lines per second
  }
  assert.equal(p.mode, 'text');
  const last = out[out.length - 1];
  assert.equal(last.data.length, 2);
  assert.deepEqual(last.labels, ['a', 'b']);
  assert.ok(Math.abs(last.fs - 400) <= 10, `fs ${last.fs}`);
  // hostile lines are ignored, not executed or kept
  const q = new StreamParser({ format: 'text', textRate: 100 });
  const r = q.push(new TextEncoder().encode('<script>alert(1)</script>\n1 2 3 4 5 6\n' + 'x'.repeat(10000) + '\n'), 0);
  assert.equal(r[0].data.length, 4, 'at most four channels');
  assert.equal(r[0].data[0].length, 1);
});

test('hantek: tables match the firmware and driver', () => {
  assert.equal(H.rateReg(48e6), 48);
  assert.equal(H.rateReg(500e3), 50);
  assert.equal(H.rateReg(100e3), 10);
  assert.throws(() => H.rateReg(3e6));
  assert.deepEqual(H.GAINS.map((g) => g.reg), [1, 2, 5, 10]);
  assert.equal(H.rangeOf(10), 1);
  assert.equal(H.coldProfile(0x04b4, 0x6022).model, 'Hantek 6022BE');
  assert.equal(H.coldProfile(0x1234, 0x5678), null);
  assert.equal(H.runningProfile(0x1d50, 0x608e, 0x0003).model, 'Hantek 6022BL');
  assert.equal(H.runningProfile(0x1d50, 0x608e, 0x0009), null);
  assert.equal(H.transferSize(48e6), 2 * 1024 * 1024);
  assert.equal(H.transferSize(100e3), 8192);
  assert.equal(H.autoRate(1e-3), 1e6);
  assert.equal(H.autoRate(10), 100e3);
});

test('hantek: decode bytes to volts and flag clipping', () => {
  const bytes = Uint8Array.of(0, 128, 255, 127, 128, 255);
  const { data, clip, peak } = H.decode(bytes, [1, 10]);
  assert.ok(Math.abs(data[0][0] + 5) < 1e-6, 'byte 0 at ±5 V range is -5 V');
  assert.ok(Math.abs(data[0][1] - 5) < 1e-6, 'byte 255 is +5 V');
  assert.ok(Math.abs(data[1][0] - (128 / 255 - 0.5)) < 1e-6);
  assert.deepEqual(clip, [true, true]);
  assert.ok(Math.abs(peak[0] - 5) < 1e-6 && Math.abs(peak[1] - 0.5) < 1e-6, `largest |volts| per channel: ${peak}`);
  assert.deepEqual(H.decode(Uint8Array.of(100, 128, 30, 128), [1, 1]).peak.map((v) => Math.round(v * 1000)), [3824, 20]);
});

test('hantek: rates below 100 kS/s run the scope at 100 kS/s and average; following the timebase keeps long windows in memory', async () => {
  const { memoryFor } = await import('../../src/engine/core.js');
  assert.deepEqual(H.rateSetup(1e3), { hw: 1e5, reg: 10, n: 100 });
  assert.deepEqual(H.rateSetup(50e3), { hw: 1e5, reg: 10, n: 2 });
  assert.deepEqual(H.rateSetup(100), { hw: 1e5, reg: 10, n: 1000 });
  assert.deepEqual(H.rateSetup(1e6), { hw: 1e6, reg: 1, n: 1 });
  assert.throws(() => H.rateSetup(3e3));
  assert.deepEqual(H.ALL_RATES.slice(0, 10), [100, 200, 500, 1e3, 2e3, 5e3, 10e3, 20e3, 50e3, 100e3]);
  const mem = (r) => 0.9 * memoryFor(r);
  assert.equal(H.autoRate(1e-3, 1000, mem), 1e6, 'short windows as before');
  assert.equal(H.autoRate(2, 1000, mem), 1e5, '200 ms/div still fits at 100 kS/s');
  assert.equal(H.autoRate(5, 1000, mem), 20e3, '500 ms/div: 20 kS/s');
  assert.equal(H.autoRate(10, 1000, mem), 5e3, '1 s/div: 5 kS/s');
  assert.equal(H.autoRate(500, 1000, mem), 100, '50 s/div: 100 S/s');
  for (const w of [3, 5, 10, 20, 50, 100, 200, 500]) {
    const r = H.autoRate(w, 1000, mem);
    assert.ok(w * r <= mem(r) && w * r >= 1000, `a ${w} s window fits at ${r} S/s with enough samples`);
  }
  assert.equal(H.autoRate(10), 100e3, 'without a memory limit, the firmware\'s slowest rate');
});

test('hantek: the averager makes one sample of each run of n across blocks, and carries clipping to the next sample', () => {
  const avg = new H.Averager(4);
  const blk = (vals) => [Float32Array.from(vals), Float32Array.from(vals.map((v) => v * 10))];
  assert.equal(avg.push(blk([1, 2, 3]), [false, true]), null, 'no whole run yet');
  const a = avg.push(blk([4, 5, 6, 7, 8, 9]), [false, false]);
  assert.deepEqual([...a.data[0]], [2.5, 6.5], 'runs 1-4 and 5-8; 9 waits');
  assert.deepEqual([...a.data[1]], [25, 65]);
  assert.deepEqual(a.clip, [false, true], 'the clipped first block marks the next finished samples');
  const b = avg.push(blk([10, 11, 12, 13, 14, 15, 16]), [true, false]);
  assert.deepEqual([...b.data[0]], [10.5, 14.5], 'run 9-12 spans the blocks');
  assert.deepEqual(b.clip, [true, false]);
  const c = avg.push(blk([1, 1, 1, 1]), [false, false]);
  assert.deepEqual([...c.data[0]], [1]);
  assert.deepEqual(c.clip, [false, false], 'clipping is not carried past the samples it touched');
});

test('hantek: firmware steps and shipped firmware hashes', async () => {
  for (const [name, hash] of Object.entries(H.FIRMWARE_SHA256)) {
    const fw = new Uint8Array(readFileSync(new URL(`../../assets/firmware/${name}`, import.meta.url)));
    assert.equal(await H.sha256Hex(fw), hash, name);
    const steps = H.firmwareSteps(fw);
    assert.deepEqual([steps[0].value, steps[0].data[0]], [0xe600, 1]);
    assert.deepEqual([steps.at(-1).value, steps.at(-1).data[0]], [0xe600, 0]);
    assert.equal(steps.slice(1, -1).reduce((n, s) => n + s.data.length, 0), fw.length);
    assert.ok(steps.slice(1, -1).every((s) => s.data.length <= 4096));
  }
});

test('serial: a hostile stream of near-valid headers costs bounded work', () => {
  // headers that claim 4096-sample frames, one per byte offset, all with bad CRCs
  const n = 1 << 18, buf = new Uint8Array(n);
  for (let i = 0; i + 20 < n; i += 3) {
    buf[i] = 0xa5; buf[i + 1] = 0x5a; buf[i + 2] = 1; buf[i + 3] = 0x34; // f32, 4 channels
    buf[i + 4] = 0x40; buf[i + 5] = 0x42; buf[i + 6] = 0x0f; buf[i + 7] = 0; // 1 MS/s
    buf[i + 8] = 0x00; buf[i + 9] = 0x10; // 4096 samples
    buf[i + 12] = 0; buf[i + 13] = 0; buf[i + 14] = 0x80; buf[i + 15] = 0x3f; // scale 1
  }
  const p = new StreamParser({ format: 'binary' });
  const t0 = performance.now();
  for (let i = 0; i < n; i += 4096) p.push(buf.subarray(i, i + 4096));
  const ms = performance.now() - t0;
  assert.ok(ms < 1500, `parsed in ${ms.toFixed(0)} ms`);
});

test('serial: a rate change needs to repeat before the stream switches', () => {
  const p = new StreamParser({ format: 'binary' });
  const ch = [Array.from({ length: 64 }, (_, i) => i)];
  const frames = [];
  for (let k = 0; k < 13; k++) frames.push(encodeFrame({ rate: k % 2 ? 1000 : 2000, seq: k, channels: ch }));
  const blocks = frames.flatMap((f) => p.push(f));
  assert.ok(blocks.every((b) => b.fs === 2000), 'alternating rates never take over');
  const more = [3, 4, 5].flatMap((k) => p.push(encodeFrame({ rate: 1000, seq: 20 + k, channels: ch })));
  assert.equal(more.length, 1, 'a steady new rate is taken on its third frame');
  assert.equal(more[0].fs, 1000);
  assert.equal(more[0].gap, true);
});

test('hantek auto range: widens a clipping channel at once, narrows a small one after 1.5 s, one step at a time', async () => {
  const { HantekSource } = await import('../../src/sources/devices.js');
  const real = performance.now;
  let t = 1000;
  performance.now = () => t;
  try {
    const settings = { autoRange: true };
    const events = [];
    const src = new HantekSource(() => settings, () => 0.01);
    src.onEvent = (e) => events.push(e);
    const restarted = (gain) => { src.curGain = gain; src.rangeWait = -Infinity; src.rangeStat = null; events.length = 0; };

    // CH1 clips on ±0.5 V: the next wider range, ±1 V, at once; CH2 is left alone for now
    restarted([10, 1]);
    src.autoRange([0.5, 2], [true, false]);
    assert.deepEqual(events, [{ type: 'range', gain: [5, 1] }]);
    // nothing more until the acquisition restarts with it
    src.autoRange([0.5, 2], [true, false]);
    assert.equal(events.length, 1);

    // a small CH1 on ±5 V narrows after 1.5 s, by one step; CH2 at 2.1 V stays (80 % of ±2.5 V is 2 V)
    const fresh = new HantekSource(() => settings, () => 0.01);
    fresh.onEvent = (e) => events.push(e);
    fresh.curGain = [1, 1];
    events.length = 0;
    fresh.autoRange([0.3, 2.1], [false, false]);
    t += 1000;
    fresh.autoRange([0.3, 2.1], [false, false]);
    assert.equal(events.length, 0, 'not before 1.5 s');
    t += 600;
    fresh.autoRange([0.3, 2.1], [false, false]);
    assert.deepEqual(events, [{ type: 'range', gain: [2, 1] }]);

    // after having to widen, a channel waits 5 s before it narrows again: a bursty signal does not make it hunt
    restarted([2, 1]);
    src.widenedAt = [t - 1000, -Infinity];
    src.autoRange([0.1, 4], [false, false]);
    t += 1600;
    src.autoRange([0.1, 4], [false, false]);
    assert.equal(events.length, 0, 'held after widening');
    t += 3000;
    src.autoRange([0.1, 4], [false, false]);
    t += 1600;
    src.autoRange([0.1, 4], [false, false]);
    assert.deepEqual(events, [{ type: 'range', gain: [5, 1] }], 'narrows once calm');

    // the widest range cannot widen further, the narrowest cannot narrow, and nothing happens with auto range off
    restarted([1, 10]);
    src.autoRange([6, 0.1], [true, false]);
    t += 2000;
    src.autoRange([6, 0.1], [true, false]);
    assert.equal(events.length, 0);
    settings.autoRange = false;
    restarted([10, 10]);
    src.autoRange([1, 1], [true, true]);
    assert.equal(events.length, 0);

    // a range change that never arrives does not stop auto range for good
    settings.autoRange = true;
    src.autoRange([1, 1], [true, true]);
    assert.deepEqual(events.at(-1), { type: 'range', gain: [5, 5] });
    t += 3100;
    src.autoRange([1, 1], [true, true]);
    assert.equal(events.length, 2);
  } finally {
    performance.now = real;
  }
});
