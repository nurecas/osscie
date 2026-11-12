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
  const { data, clip } = H.decode(bytes, [1, 10]);
  assert.ok(Math.abs(data[0][0] + 5) < 1e-6, 'byte 0 at ±5 V range is -5 V');
  assert.ok(Math.abs(data[0][1] - 5) < 1e-6, 'byte 255 is +5 V');
  assert.ok(Math.abs(data[1][0] - (128 / 255 - 0.5)) < 1e-6);
  assert.deepEqual(clip, [true, true]);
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
