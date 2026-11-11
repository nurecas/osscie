import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, pngAddText, pngReadText, zip, wav, csv, csvCell, base64url, fromBase64url, deflateRaw, inflateRaw } from '../../src/export/formats.js';

// a 1x1 PNG
const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
const dir = mkdtempSync(join(tmpdir(), 'spanda-'));
const py = (code, ...args) => execFileSync('python3', ['-I', '-c', code, ...args], { encoding: 'utf8' }).trim();

test('crc32 check value', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

test('png: text chunks round-trip and stay a valid PNG', () => {
  const json = JSON.stringify({ format: 'spanda-image', note: 'ūnicode ✓' });
  const out = pngAddText(PNG, { spanda: json, Software: 'Spanda 1.0.0' });
  const t = pngReadText(out);
  assert.equal(t.spanda, json);
  assert.equal(t.Software, 'Spanda 1.0.0');
  const f = join(dir, 'a.png');
  writeFileSync(f, out);
  // Python's zlib/struct check of every chunk CRC
  const res = py(`
import struct, sys, zlib
b = open(sys.argv[1], 'rb').read()
assert b[:8] == b'\\x89PNG\\r\\n\\x1a\\n'
p = 8; kinds = []
while p < len(b):
    n, = struct.unpack('>I', b[p:p+4]); t = b[p+4:p+8]; d = b[p+8:p+8+n]; c, = struct.unpack('>I', b[p+8+n:p+12+n])
    assert zlib.crc32(t + d) & 0xffffffff == c, t
    kinds.append(t.decode()); p += 12 + n
print(','.join(kinds))`, f);
  assert.equal(res, 'IHDR,IDAT,iTXt,iTXt,IEND');
  assert.throws(() => pngAddText(new Uint8Array(20), { a: 'b' }));
  assert.throws(() => pngAddText(PNG, { 'bad\u0000key': 'x' }));
});

test('png: a hostile PNG cannot crash the reader', () => {
  const evil = new Uint8Array([...PNG.subarray(0, 8), 0xff, 0xff, 0xff, 0xff, 116, 69, 88, 116, 1, 2, 3]);
  assert.deepEqual({ ...pngReadText(evil) }, {});
});

test('zip: readable by Python zipfile, stored and deflated, safe names', async () => {
  const big = 'spanda '.repeat(5000);
  const z = await zip([
    { name: 'session.json', data: '{"a":1}' },
    { name: 'notes/notebook.md', data: big },
    { name: '../../escape.txt', data: 'x' },
    { name: 'raw.bin', data: Uint8Array.from({ length: 300 }, (_, i) => (i * 7919) & 255) },
  ]);
  const f = join(dir, 'a.zip');
  writeFileSync(f, z);
  const out = JSON.parse(py(`
import json, sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
print(json.dumps({i.filename: [i.compress_type, len(z.read(i))] for i in z.infolist()}))`, f));
  assert.deepEqual(out['session.json'], [0, 7]);
  assert.equal(out['notes/notebook.md'][1], big.length);
  assert.equal(out['notes/notebook.md'][0], 8, 'large text is deflated');
  assert.ok(!Object.keys(out).some((k) => k.includes('..')), 'no path traversal');
});

test('wav: float32 and 16-bit files read back', () => {
  const a = Float32Array.from({ length: 480 }, (_, i) => Math.sin(i / 10));
  const b = Float32Array.from({ length: 480 }, (_, i) => 0.5 * Math.cos(i / 7));
  for (const bits of [32, 16]) {
    const f = join(dir, `a${bits}.wav`);
    writeFileSync(f, wav([a, b], 48000, { bits }));
    const r = py(`
import sys, struct
b = open(sys.argv[1], 'rb').read()
assert b[:4] == b'RIFF' and b[8:12] == b'WAVE'
fmt, ch, fs, br, ba, bits = struct.unpack('<HHIIHH', b[20:36])
n = struct.unpack('<I', b[40:44])[0] // ba
print(fmt, ch, fs, bits, n)`, f);
    assert.equal(r, `${bits === 32 ? 3 : 1} 2 48000 ${bits} 480`);
  }
});

test('csv: escaping and formula neutralising', () => {
  assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
  assert.equal(csvCell('+1'), "'+1");
  assert.equal(csvCell(-1.5), '-1.5');
  assert.equal(csvCell(NaN), '');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csv(['t', 'v'], [[0, 1], [1, 2]]), 't,v\r\n0,1\r\n1,2\r\n');
});

test('base64url and deflate round-trip, with a size limit on inflate', async () => {
  const data = new TextEncoder().encode(JSON.stringify({ mode: 'xy', s: 'x'.repeat(2000) }));
  const d = await deflateRaw(data);
  assert.ok(d.length < data.length);
  const s = base64url(d);
  assert.match(s, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(await inflateRaw(fromBase64url(s)), data);
  await assert.rejects(inflateRaw(fromBase64url(s), 100));
  assert.throws(() => fromBase64url('a+b/'));
});
