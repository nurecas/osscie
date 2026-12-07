// End-to-end tests in headless Chromium against the static site, with simulated USB, serial and
// Bluetooth devices (mocks.js). Run: npm run test:e2e

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { startServer, launch, openApp, download, displayBrightness, meas, reset, ROOT, TMP, devices, APP } from './helpers.mjs';
import { deflateSync } from 'node:zlib';
import { pngReadText, pngAddText, crc32, deflateRaw, base64url, utf8 } from '../../src/export/formats.js';
import { PRESET_KEYS, MODES } from '../../src/app/schema.js';
import { TDIV_STEPS } from '../../src/engine/units.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const near = (v, want, tol) => Number.isFinite(v) && Math.abs(v - want) <= tol;

/** Polls fn() from Node until it returns {ok: true}. */
async function waitFor(fn, what, timeout = 20000, every = 250) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeout) {
    last = await fn();
    if (last && last.ok) return last;
    await sleep(every);
  }
  throw new Error(`timed out waiting for ${what}: ${JSON.stringify(last)}`);
}

/** A valid 1×1 PNG. */
function tinyPng() {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 2;
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.from([0, 20, 20, 20]))), chunk('IEND', Buffer.alloc(0))]));
}

const card = (page, title) => page.locator('dialog .card', { has: page.locator('h3', { hasText: title }) });

async function connectVia(page, title, button = 'Connect') {
  await page.getByRole('button', { name: 'Choose an input' }).click();
  await page.waitForSelector('dialog[open]');
  await card(page, title).getByRole('button', { name: button }).click();
}

function toastSeen(page, text, timeout = 15000) {
  return page.waitForFunction((t) => [...document.querySelectorAll('.toast .t-msg')].some((e) => e.textContent.includes(t)), text, { timeout });
}

const live = (page) => page.evaluate(() => {
  const s = window.osscie.sources;
  return { state: s.state, kind: s.info && s.info.kind, label: s.info && s.info.label, lastBlock: s.lastBlock };
});

async function closeDialogs(page) {
  await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
}

/** Frequency of a channel once it has settled near the expected value. */
async function settledFreq(page, c, want, tol, what) {
  const r = await waitFor(async () => {
    const m = await meas(page, c);
    return { ok: !!m && near(m.freq, want, tol), freq: m && m.freq, pp: m && m.pp, mean: m && m.mean };
  }, what, 25000);
  return r;
}

let server, browser;
before(async () => {
  server = await startServer();
  browser = await launch();
});
after(async () => {
  if (browser) await browser.close();
  if (server) server.close();
});

describe('static site', { skip: APP !== '/' && 'the single file has its own checks' }, () => {
  test('every file in the offline cache list exists', async () => {
    const sw = readFileSync(join(ROOT, 'sw.js'), 'utf8');
    const m = sw.match(/const FILES = (\{[^}]*\})/);
    assert.ok(m, 'sw.js has a FILES list');
    const files = JSON.parse(m[1]);
    assert.ok(Object.keys(files).length > 40);
    const { createHash } = await import('node:crypto');
    for (const [f, sha] of Object.entries(files)) {
      const res = await fetch(`${server.url}/${f}`);
      assert.equal(res.status, 200, `${f} is served`);
      const got = createHash('sha256').update(Buffer.from(await res.arrayBuffer())).digest('hex');
      assert.equal(got, sha, `${f} matches its recorded hash`);
    }
  });

  test('the page carries a strict content security policy', () => {
    const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
    const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/);
    assert.ok(csp, 'CSP meta tag present');
    for (const d of ["default-src 'self'", "script-src 'self'", "object-src 'none'", "base-uri 'none'", "require-trusted-types-for 'script'"]) {
      assert.ok(csp[1].includes(d), `CSP has ${d}`);
    }
    assert.ok(!/unsafe-(inline|eval)/.test(csp[1]), 'no unsafe-inline or unsafe-eval');
  });
});

describe('desktop app', () => {
  let ctx, page, errors;
  before(async () => {
    ({ ctx, page, errors } = await openApp(browser, `${server.url}${APP}`));
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.url });
  });
  after(async () => { if (ctx) await ctx.close(); });

  test('boots on the demo with a lit display and no errors or policy violations', async () => {
    const st = await live(page);
    assert.equal(st.state, 'live');
    assert.equal(st.kind, 'demo');
    const b = await displayBrightness(page);
    assert.ok(b.mean > 4, `display is lit (mean ${b.mean})`);
    assert.deepEqual(await page.evaluate(() => window.__csp), []);
    assert.deepEqual(errors, []);
    assert.equal(await page.evaluate(() => window.osscie.store.get('sources.demo.preset')), 'showcase', 'first run opens on the showcase');
  });

  test('every display mode draws', async () => {
    await reset(page);
    const titles = { yt: 'Time (Y-T)', xy: 'XY: CH1 against CH2', ring: 'Ring: each cycle around a circle', fft: 'Spectrum (FFT)', waterfall: 'Waterfall (spectrogram)', '3d': '3D view' };
    const lit = {};
    for (const mode of MODES) {
      await page.locator(`.modes button[aria-label="${titles[mode]}"]`).click();
      if (mode === '3d') await page.waitForFunction(() => !!window.osscie.three, null, { timeout: 30000 });
      await sleep(mode === 'waterfall' ? 4000 : 1500);
      assert.equal(await page.evaluate(() => window.osscie.store.get('mode')), mode);
      const b = await displayBrightness(page);
      lit[mode] = b.mean;
      assert.ok(b.mean > 2, `${mode} draws (mean ${b.mean.toFixed(2)})`);
    }
    // the waterfall's history fills the screen, not just the newest spectrum line
    assert.ok(lit.waterfall > lit.fft * 1.15, `waterfall rows are drawn (${lit.waterfall.toFixed(2)} vs spectrum ${lit.fft.toFixed(2)})`);
    for (const view of ['spectrum', 'tunnel', 'history']) {
      await page.evaluate((v) => window.osscie.store.set('three.view', v), view);
      await sleep(1500);
      const b = await displayBrightness(page);
      assert.ok(b.mean > 2, `3D ${view} draws (mean ${b.mean.toFixed(2)})`);
    }
    await page.locator('.modes button[aria-label="Time (Y-T)"]').click();
    await sleep(400);
    assert.deepEqual(errors, []);
  });

  test('keys and run controls work', async () => {
    await reset(page);
    const get = (p) => page.evaluate((p) => window.osscie.store.get(p), p);
    const t0 = await get('time.tdiv');
    await page.keyboard.press('ArrowRight');
    const t1 = await get('time.tdiv');
    assert.ok(t1 > t0 && TDIV_STEPS.includes(t1), `time/div stepped up (${t0} -> ${t1})`);
    await page.keyboard.press('ArrowLeft');
    assert.equal(await get('time.tdiv'), t0);
    await page.keyboard.press('2');
    assert.equal(await get('ch.1.on'), false);
    await page.keyboard.press('2');
    assert.equal(await get('ch.1.on'), true);
    await page.keyboard.press(' ');
    assert.equal(await get('run'), false);
    await page.keyboard.press(' ');
    assert.equal(await get('run'), true);
    // single capture: stops after one sweep and logs it with a picture
    await page.keyboard.press('s');
    await page.waitForFunction(() => window.osscie.store.get('run') === false, null, { timeout: 15000 });
    // the log entry waits for its picture, which a software renderer can take many seconds to read back
    await page.waitForFunction(() => window.osscie.session.entries.some((e) => e.type === 'capture' && e.msg === 'Single capture'), null, { timeout: 60000 });
    await page.evaluate(() => window.osscie.store.patch({ trig: { mode: 'auto' }, run: true }));
    // auto-set from the toolbar
    await page.getByRole('button', { name: 'Auto-set' }).click();
    await toastSeen(page, 'Auto-set done.');
    // cursors toggle
    await page.keyboard.press('c');
    assert.equal(await get('cursors.on'), true);
    await page.keyboard.press('c');
    assert.deepEqual(errors, []);
  });

  test('the session log takes notes as plain text and bookmarks with a picture', async () => {
    await reset(page);
    await page.keyboard.press('n');
    await page.waitForSelector('aside.drawer.open');
    const note = 'Probe <img src=x onerror="window.__xss=3"> on TP4 & "ground"';
    await page.waitForFunction(() => document.activeElement && document.activeElement.getAttribute('aria-label') === 'Note');
    await page.keyboard.type(note);
    await page.keyboard.press('Enter');
    await page.waitForFunction((n) => [...document.querySelectorAll('.drawer-list .entry.note .e-msg')].some((e) => e.textContent === n), note);
    assert.equal(await page.locator('.drawer-list img[src="x"]').count(), 0, 'the note was not parsed as HTML');
    await page.getByRole('button', { name: 'Bookmark this moment' }).click();
    await page.waitForSelector('.drawer-list .entry.bookmark img', { timeout: 30000 });
    const src = await page.locator('.drawer-list .entry.bookmark img').first().getAttribute('src');
    assert.ok(src.startsWith('blob:'), 'bookmark picture is a blob URL');
    // the name field takes anything as text
    await page.getByRole('textbox', { name: 'Session name' }).fill('=HYPERLINK("http://x")<b>Bench</b>');
    await page.getByRole('textbox', { name: 'Session name' }).press('Enter');
    await page.getByRole('button', { name: 'Close the session log' }).click();
    assert.equal(await page.evaluate(() => window.__xss), undefined);
    assert.deepEqual(errors, []);
  });

  test('image exports: PNG with settings inside, SVG traces', async () => {
    await reset(page);
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    await page.waitForSelector('dialog[open]');
    await page.locator('dialog select[aria-label="Shorter side"]').selectOption({ label: '1080 (HD)' });
    await page.locator('dialog .seg button', { hasText: /^PNG$/ }).click();
    const pngPath = await download(page, () => page.getByRole('button', { name: 'Save image' }).click());
    const png = new Uint8Array(readFileSync(pngPath));
    assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    // every chunk's CRC is right
    let p = 8, chunks = 0;
    const dv = new DataView(png.buffer, png.byteOffset);
    while (p < png.length) {
      const len = dv.getUint32(p);
      assert.equal(crc32(png.subarray(p + 4, p + 8 + len)) >>> 0, dv.getUint32(p + 8 + len), `chunk ${chunks} CRC`);
      p += 12 + len; chunks++;
    }
    const w = dv.getUint32(16), hgt = dv.getUint32(20);
    assert.equal(Math.min(w, hgt), 1080);
    const text = pngReadText(png);
    const prov = JSON.parse(text.osscie);
    assert.equal(prov.format, 'osscie-image');
    assert.deepEqual(Object.keys(prov.settings).sort(), [...PRESET_KEYS].sort());
    assert.equal(prov.session.name, '=HYPERLINK("http://x")<b>Bench</b>');
    assert.ok(text.Software.startsWith('Osscie'));
    // SVG
    await page.locator('dialog .seg button', { hasText: /^SVG$/ }).click();
    const svgPath = await download(page, () => page.getByRole('button', { name: 'Save image' }).click());
    const svg = readFileSync(svgPath, 'utf8');
    assert.ok(/^(<\?xml[^>]*>\s*)?<svg[\s>]/.test(svg), 'starts with an svg element');
    assert.ok(/<(path|polyline)\b/.test(svg), 'has traces');
    assert.ok(!/<script|onerror=|<b>Bench/i.test(svg), 'no script and the session name is escaped');
    await page.locator('dialog .seg button', { hasText: /^PNG$/ }).click();
    await closeDialogs(page);
  });

  test('data exports: CSV, WAV and JSON of the captured window', async () => {
    await reset(page);
    await page.keyboard.press('e');
    await page.waitForSelector('dialog[open]');
    await page.getByRole('tab', { name: 'Data' }).click();
    const csvPath = await download(page, () => page.getByRole('button', { name: 'CSV' }).click());
    const lines = readFileSync(csvPath, 'utf8').trim().split('\r\n');
    assert.match(lines[0], /^time_s,CH1_V,CH2_V/);
    assert.ok(lines.length > 100, `${lines.length} rows`);
    const row = lines[50].split(',').map(Number);
    assert.ok(row.every(Number.isFinite), 'numeric rows');
    const wavPath = await download(page, () => page.getByRole('button', { name: /^WAV/ }).click());
    const wav = readFileSync(wavPath);
    assert.equal(wav.toString('latin1', 0, 4), 'RIFF');
    assert.equal(wav.toString('latin1', 8, 12), 'WAVE');
    assert.equal(wav.readUInt16LE(20), 3, 'IEEE float');
    assert.ok(wav.readUInt16LE(22) >= 2, 'two or more channels');
    assert.equal(wav.readUInt32LE(4), wav.length - 8, 'RIFF size');
    const jsonPath = await download(page, () => page.getByRole('button', { name: 'JSON' }).click());
    const cap = JSON.parse(readFileSync(jsonPath, 'utf8'));
    assert.equal(cap.format, 'osscie-capture');
    assert.ok(cap.fs > 0 && cap.data.CH1.length > 100);
    await closeDialogs(page);
  });

  test('session exports: ZIP with log, readings, notebook, captures and pictures', async () => {
    await reset(page);
    await page.keyboard.press('e');
    await page.waitForSelector('dialog[open]');
    await page.getByRole('tab', { name: 'Session log' }).click();
    const zipPath = await download(page, () => page.getByRole('button', { name: 'Everything (ZIP)' }).click());
    const out = execFileSync('python3', ['-I', '-c', [
      'import zipfile, sys, json',
      'z = zipfile.ZipFile(sys.argv[1])',
      'assert z.testzip() is None',
      'print(json.dumps({"names": z.namelist(), "md": z.read("notebook.md").decode(), "log": json.loads(z.read("session.json")), "csv": z.read("readings.csv").decode()[:400]}))',
    ].join('\n'), zipPath]).toString();
    const z = JSON.parse(out);
    for (const n of ['session.json', 'readings.csv', 'notebook.md', 'preset.json', 'README.txt']) assert.ok(z.names.includes(n), `zip has ${n}`);
    assert.ok(z.names.some((n) => /^captures\/capture-\d+\.csv$/.test(n)), 'zip has the single capture');
    assert.ok(z.names.some((n) => /^images\/\d+-bookmark\.jpg$/.test(n)), 'zip has the bookmark picture');
    assert.ok(z.names.every((n) => !n.startsWith('/') && !n.includes('..')), 'safe paths');
    assert.ok(z.md.includes('Probe &lt;img src=x onerror="window.\\_\\_xss=3"&gt; on TP4 &amp; "ground"'), 'notebook escapes HTML and Markdown');
    assert.ok(z.log.entries.some((e) => e.type === 'note'));
    assert.ok(z.log.entries.some((e) => e.type === 'export'), 'earlier exports are logged');
    assert.match(z.csv, /^t,time_iso,channel,pp,/);
    const mdPath = await download(page, () => page.getByRole('button', { name: 'Notebook (Markdown)' }).click());
    assert.ok(readFileSync(mdPath, 'utf8').startsWith('# '));
    await closeDialogs(page);
  });

  test('presets: save, and a share link that opens with the same settings', async () => {
    await reset(page);
    await page.evaluate(() => window.osscie.store.patch({ disp: { palette: 'ice' }, time: { tdiv: 0.002 } }));
    await page.keyboard.press('e');
    await page.waitForSelector('dialog[open]');
    await page.getByRole('tab', { name: 'Preset' }).click();
    const presetPath = await download(page, () => page.getByRole('button', { name: 'Save preset' }).click());
    const preset = JSON.parse(readFileSync(presetPath, 'utf8'));
    assert.equal(preset.format, 'osscie-preset');
    assert.deepEqual(Object.keys(preset.settings).sort(), [...PRESET_KEYS].sort());
    assert.equal(preset.settings.disp.palette, 'ice');
    await page.bringToFront();
    await page.getByRole('button', { name: 'Copy share link' }).click();
    await toastSeen(page, 'Copied a link');
    const link = await page.evaluate(() => navigator.clipboard.readText());
    assert.match(link, /#s=[A-Za-z0-9_-]+$/);
    assert.ok(link.length < 2000, `link is short (${link.length})`);
    await closeDialogs(page);
    // a fresh browser profile opens the link
    const other = await openApp(browser, link);
    try {
      await toastSeen(other.page, 'Settings loaded from the shared link.');
      const s = await other.page.evaluate(() => ({ p: window.osscie.store.get('disp.palette'), t: window.osscie.store.get('time.tdiv'), hash: location.hash }));
      assert.deepEqual(s, { p: 'ice', t: 0.002, hash: '' });
      assert.deepEqual(other.errors, []);
    } finally { await other.ctx.close(); }
    await page.evaluate(() => window.osscie.store.patch({ disp: { palette: 'gold' } }));
  });

  test('record the signal, render it to WebM, MP4, GIF and PNG frames, and replay it', async () => {
    await reset(page);
    await page.getByRole('button', { name: 'Session log', exact: true }).click();
    await page.getByRole('button', { name: /Record signal/ }).click();
    await page.waitForFunction(() => window.osscie.session.rec && window.osscie.session.rec.on);
    await sleep(3200);
    await page.getByRole('button', { name: /Recording…/ }).click();
    await page.waitForFunction(() => !window.osscie.session.rec.on);
    await page.getByRole('button', { name: 'Close the session log' }).click();
    await page.keyboard.press('e');
    await page.waitForSelector('dialog[open]');
    await page.getByRole('tab', { name: 'Video' }).click();
    await page.waitForFunction(() => { const b = [...document.querySelectorAll('dialog button')].find((x) => x.textContent.includes('Render video')); return b && !b.disabled; }, null, { timeout: 15000 });
    const dur = page.locator('dialog input[aria-label="Length (s)"]');
    await dur.fill('1');
    await dur.dispatchEvent('change');
    await page.locator('dialog select[aria-label="Shorter side"]').selectOption({ label: '720' });
    await page.locator('dialog .seg button', { hasText: /^24$/ }).click();
    const heads = {};
    for (const [fmt, label] of [['webm', 'WebM'], ['mp4', 'MP4'], ['gif', 'GIF'], ['png', 'PNG frames']]) {
      await page.locator('dialog .seg button', { hasText: new RegExp(`^${label}$`) }).click();
      const f = await download(page, () => page.getByRole('button', { name: 'Render video' }).click());
      const b = readFileSync(f);
      heads[fmt] = b.length;
      if (fmt === 'webm') assert.deepEqual([...b.subarray(0, 4)], [0x1a, 0x45, 0xdf, 0xa3], 'WebM EBML header');
      if (fmt === 'mp4') assert.equal(b.toString('latin1', 4, 8), 'ftyp', 'MP4 ftyp box');
      if (fmt === 'gif') assert.equal(b.toString('latin1', 0, 6), 'GIF89a');
      if (fmt === 'png') assert.equal(b.toString('latin1', 0, 2), 'PK', 'ZIP of frames');
      assert.ok(b.length > 2000, `${fmt} has content (${b.length} bytes)`);
      await page.waitForFunction(() => { const b2 = [...document.querySelectorAll('dialog button')].find((x) => x.textContent.includes('Render video')); return b2 && !b2.disabled; });
    }
    // the MP4 plays back in the preview with the right length
    await page.locator('dialog .seg button', { hasText: /^MP4$/ }).click();
    await download(page, () => page.getByRole('button', { name: 'Render video' }).click());
    const dur2 = await page.waitForFunction(() => { const v = document.querySelector('dialog video.preview'); return v && !v.hidden && v.duration > 0 && Number.isFinite(v.duration) ? v.duration : 0; }, null, { timeout: 15000 });
    const secs = await dur2.jsonValue();
    assert.ok(near(secs, 1, 0.2), `rendered video is about 1 s (${secs})`);
    // live recording of the display
    await page.locator('dialog .seg button', { hasText: /^WebM$/ }).click();
    await page.getByRole('button', { name: 'Start recording' }).click();
    await page.waitForFunction(() => window.osscie.liveRec && window.osscie.liveRec.seconds > 4, null, { timeout: 30000 });
    const livePath = await download(page, () => page.getByRole('button', { name: 'Stop and save' }).click());
    const lb = readFileSync(livePath);
    assert.ok(lb.length > 1000, `live recording has content (${lb.length})`);
    await closeDialogs(page);
    // replay the recording as an input
    await page.evaluate(() => window.osscie.sources.connect('replay', { sessionId: window.osscie.session.id, name: 'this session' }));
    const r = await waitFor(async () => { const s = await live(page); return { ok: s.state === 'live' && s.kind === 'replay' && s.lastBlock > 0, ...s }; }, 'replay');
    assert.equal(r.kind, 'replay');
    await sleep(800);
    const b = await displayBrightness(page);
    assert.ok(b.mean > 2, 'replay draws');
    assert.deepEqual(errors, []);
  });

  test('microphone input (simulated device)', async () => {
    await reset(page);
    await connectVia(page, 'Microphone or audio interface');
    const s = await waitFor(async () => { const x = await live(page); return { ok: x.state === 'live' && x.kind === 'audio' && x.lastBlock > 0, ...x }; }, 'microphone');
    assert.equal(s.kind, 'audio');
    assert.deepEqual(errors, []);
  });

  test('audio file input measures a 440 Hz tone', async () => {
    await reset(page);
    const fs = 48000, n = fs * 3;
    const buf = Buffer.alloc(44 + n * 4);
    buf.write('RIFF', 0, 'latin1'); buf.writeUInt32LE(36 + n * 4, 4); buf.write('WAVE', 8, 'latin1'); buf.write('fmt ', 12, 'latin1');
    buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22); buf.writeUInt32LE(fs, 24); buf.writeUInt32LE(fs * 4, 28);
    buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36, 'latin1'); buf.writeUInt32LE(n * 4, 40);
    for (let i = 0; i < n; i++) {
      buf.writeInt16LE(Math.round(16000 * Math.sin((2 * Math.PI * 440 * i) / fs)), 44 + 4 * i);
      buf.writeInt16LE(Math.round(12000 * Math.sin((2 * Math.PI * 660 * i) / fs)), 46 + 4 * i);
    }
    const wavFile = join(TMP, 'tone-440.wav');
    writeFileSync(wavFile, buf);
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), connectVia(page, 'Audio file', 'Choose file')]);
    await chooser.setFiles(wavFile);
    await waitFor(async () => { const x = await live(page); return { ok: x.state === 'live' && x.kind === 'file', ...x }; }, 'file input');
    const m = await settledFreq(page, 0, 440, 4, '440 Hz on CH1');
    assert.ok(near(m.freq, 440, 4), `CH1 ${m.freq} Hz`);
    const m2 = await settledFreq(page, 1, 660, 6, '660 Hz on CH2');
    assert.ok(near(m2.freq, 660, 6));
    assert.deepEqual(errors, []);
  });

  test('CSV data file input', async () => {
    await reset(page);
    const lines = ['time,ch1,ch2'];
    for (let i = 0; i < 20000; i++) {
      const t = i / 10000;
      lines.push(`${t.toFixed(6)},${(Math.sin(2 * Math.PI * 100 * t)).toFixed(5)},${Math.sin(2 * Math.PI * 25 * t) >= 0 ? 1 : -1}`);
    }
    const csvFile = join(TMP, 'logger.csv');
    writeFileSync(csvFile, lines.join('\n'));
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), connectVia(page, 'Data file', 'Choose file')]);
    await chooser.setFiles(csvFile);
    await waitFor(async () => { const x = await live(page); return { ok: x.state === 'live' && x.kind === 'data', ...x }; }, 'data input');
    const m = await settledFreq(page, 0, 100, 2, '100 Hz on CH1');
    assert.ok(near(m.pp, 2, 0.1), `CH1 pk-pk ${m.pp}`);
    assert.deepEqual(errors, []);
  });

  test('USB serial board: binary frames split across reads', async () => {
    await reset(page);
    await connectVia(page, 'USB serial board');
    const s = await waitFor(async () => { const x = await live(page); return { ok: x.state === 'live' && x.kind === 'serial', ...x }; }, 'serial');
    assert.equal(s.label, 'Raspberry Pi Pico');
    const m = await settledFreq(page, 0, 2000, 20, '2 kHz from the Pico');
    assert.ok(near(m.pp, 3000 * 3.3 / 4095, 0.08), `CH1 pk-pk ${m.pp}`);
    const stats = await page.evaluate(() => window.osscie.sources.current.stats);
    assert.equal(stats.crcErrors, 0);
    assert.ok(stats.frames > 20, `${stats.frames} frames`);
    assert.equal(await page.evaluate(() => window.__mock.serial.baud), await page.evaluate(() => window.osscie.store.get('sources.serial.baud')));
    assert.deepEqual(errors, []);
  });

  test('USB serial board: plotter-style text lines', async () => {
    await page.evaluate(() => { window.__mock.serial.mode = 'text'; });
    await page.evaluate(() => window.osscie.sources.connect('serial', {}));
    await waitFor(async () => {
      const x = await page.evaluate(() => { const c = window.osscie.sources.current; return c && c.kind === 'serial' && c.parser ? { mode: c.parser.mode, lines: c.stats.lines } : null; });
      return { ok: !!x && x.mode === 'text' && x.lines > 20, ...x };
    }, 'text lines');
    const m = await waitFor(async () => { const x = await meas(page, 0); return { ok: !!x && near(x.mean, 2.5, 0.35), mean: x && x.mean }; }, 'text mean', 25000);
    assert.ok(near(m.mean, 2.5, 0.35));
    await page.evaluate(() => { window.__mock.serial.mode = 'binary'; });
    assert.deepEqual(errors, []);
  });

  test('Hantek 6022BE over WebUSB: firmware upload, second pick, streaming, auto range, clipping help', async () => {
    await reset(page);
    await connectVia(page, 'USB oscilloscope');
    await page.getByRole('button', { name: 'Select the scope' }).waitFor({ timeout: 20000 });
    const fwSize = statSync(join(ROOT, 'assets/firmware/fx2lafw-hantek-6022be.fw')).size;
    const mock = await page.evaluate(() => ({ ...window.__mock.usb, log: window.__mock.usb.log.length }));
    assert.equal(mock.fwBytes, fwSize, 'the whole firmware was written');
    assert.deepEqual(mock.resets, [1, 0], 'CPU held in reset, then released');
    assert.deepEqual(mock.forgotten, ['cold'], 'permission for the firmware-less scope is dropped');
    await page.getByRole('button', { name: 'Select the scope' }).click();
    const s = await waitFor(async () => { const x = await live(page); return { ok: x.state === 'live' && x.kind === 'usb', ...x }; }, 'Hantek');
    assert.equal(s.label, 'Hantek 6022BE');
    await settledFreq(page, 0, 1000, 10, '1 kHz sine on CH1');
    // the first sweeps still hold the moment the scope started: wait for a full window of signal
    await waitFor(async () => { const m = await meas(page, 0); return { ok: !!m && near(m.pp, 4, 0.15) && near(m.freq, 1000, 10), pp: m && m.pp }; }, 'CH1 at 4 V pk-pk');
    await settledFreq(page, 1, 250, 4, '250 Hz square on CH2');
    const gains = () => page.evaluate(() => window.osscie.store.get('sources.hantek.gain'));
    // auto range (on by default) narrows both channels to ±2.5 V: the ±2 V sine and the ±1 V square fit it
    await waitFor(async () => { const g = await gains(); return { ok: g[0] === 2 && g[1] === 2, g }; }, 'auto range narrows to ±2.5 V', 20000);
    await sleep(1500);
    const m2 = await meas(page, 0);
    assert.ok(near(m2.pp, 4, 0.15), `CH1 pk-pk on ±2.5 V ${m2.pp}`);
    // forced onto ±0.5 V the sine clips: auto range widens step by step until it fits again
    await page.evaluate(() => window.osscie.store.set('sources.hantek.gain.0', 10, 'test'));
    await waitFor(async () => { const g = await gains(); return { ok: g[0] === 2, g }; }, 'auto range widens back to ±2.5 V', 20000);
    // a range chosen by hand stays: auto range turns off, the acquisition restarts on ±5 V
    const starts = await page.evaluate(() => window.__mock.usb.starts);
    await page.evaluate(() => window.osscie.store.set('sources.hantek.gain.0', 1));
    await waitFor(async () => { const n = await page.evaluate(() => window.__mock.usb.starts); return { ok: n > starts, n }; }, 'acquisition restart');
    assert.equal(await page.evaluate(() => window.osscie.store.get('sources.hantek.autoRange')), false, 'auto range off after a manual range');
    await sleep(2500);
    assert.equal((await gains())[0], 1, 'the chosen range stays');
    const m3 = await meas(page, 0);
    assert.ok(near(m3.pp, 4, 0.15), `CH1 pk-pk on ±5 V ${m3.pp}`);
    // clipping shows a notice that explains what to do, with the probe factors for mains
    await page.evaluate(() => window.osscie.store.set('sources.hantek.gain.0', 10));
    const notice = page.getByRole('button', { name: /CH1 clipping/ });
    await notice.waitFor({ timeout: 20000 });
    await notice.click();
    const dlg = page.locator('dialog[open]');
    await dlg.getByRole('heading', { name: 'The input is clipping' }).waitFor();
    const text = await dlg.innerText();
    assert.ok(/×10/.test(text) && /isolated high-voltage differential probe/.test(text), 'advice for the scope and for mains');
    assert.deepEqual(await dlg.locator('tbody tr').evaluateAll((rows) => rows.map((r) => r.innerText.replace(/\s+/g, ' ').trim())),
      ['USB scope, ±5 V ×50 ×100', 'Audio line input, about ±1 V ×200 ×500']);
    await dlg.getByRole('button', { name: 'Turn on auto range' }).click();
    await page.waitForFunction(() => !document.querySelector('dialog[open]'));
    await waitFor(async () => { const g = await gains(); return { ok: g[0] === 2, g }; }, 'auto range fixes the clipping', 20000);
    await page.waitForFunction(() => document.querySelector('.ov-warn').hidden, null, { timeout: 20000 });
    const log = await waitFor(async () => {
      const list = await page.evaluate(() => window.osscie.session.entries.filter((e) => e.type === 'settings').map((e) => ({ msg: e.msg, by: e.data && e.data.by })));
      return { ok: list.some((e) => /Scope range \(CH1, CH2\) ±[\d.]+ V, ±[\d.]+ V → ±[\d.]+ V, ±[\d.]+ V/.test(e.msg) && /auto range/.test(e.by)), list };
    }, 'the session log names the range changes and who made them', 10000);
    assert.ok(log.ok);
    // slower than the firmware's 100 kS/s: the scope keeps sampling at 100 kS/s and Osscie averages runs of samples
    const tdiv0 = await page.evaluate(() => window.osscie.store.get('time.tdiv'));
    await page.evaluate(() => { const st = window.osscie.store; st.set('sources.hantek.auto', false); st.set('sources.hantek.rate', 5000); st.set('time.tdiv', 0.01); });
    await waitFor(async () => {
      const x = await page.evaluate(() => ({ fs: window.osscie.sources.current.curRate, n: window.osscie.sources.current.setup.n, hw: window.__mock.usb.rate, status: document.querySelector('.ov-status').textContent }));
      return { ok: x.fs === 5000 && x.n === 20 && x.hw === 1e5 && /5 kS\/s/.test(x.status), ...x };
    }, '5 kS/s from the scope at 100 kS/s');
    // the 1 kHz sine averaged over 200 µs keeps 93.6 % of its amplitude (1.323 V RMS); the 250 Hz square keeps its 2 V
    const slow = await waitFor(async () => {
      const a = await meas(page, 0), q = await meas(page, 1);
      return { ok: !!a && !!q && near(a.freq, 1000, 10) && near(a.rms, 1.323, 0.06) && near(q.freq, 250, 4) && near(q.pp, 2, 0.12), a: a && [a.freq, a.rms], q: q && [q.freq, q.pp] };
    }, 'readings at 5 kS/s', 25000);
    assert.ok(slow.ok);
    // following the timebase: at 500 ms/div the 5 s window does not fit in memory at 100 kS/s, so it takes 20 kS/s
    await page.evaluate(() => { const st = window.osscie.store; st.set('sources.hantek.auto', true); st.set('time.tdiv', 0.5); });
    await waitFor(async () => {
      const x = await page.evaluate(() => ({ fs: window.osscie.sources.current.curRate, hw: window.__mock.usb.rate }));
      return { ok: x.fs === 20e3 && x.hw === 1e5, ...x };
    }, 'auto rate of 20 kS/s at 500 ms/div');
    await page.evaluate((t) => window.osscie.store.set('time.tdiv', t), tdiv0);
    assert.equal(await page.evaluate(() => window.__xss), undefined, 'device strings never parsed as HTML');
    await page.evaluate(() => window.osscie.sources.disconnect());
    assert.deepEqual(errors, []);
  });

  test('Bluetooth board: names shown as text, samples arrive', async () => {
    await reset(page);
    await connectVia(page, 'Bluetooth');
    await waitFor(async () => { const x = await live(page); return { ok: x.state === 'live' && x.kind === 'ble' && x.lastBlock > 0, ...x }; }, 'BLE');
    const chip = await page.evaluate(() => { const c = document.querySelector('.chip-text'); return { text: c.textContent, html: c.children.length }; });
    assert.equal(chip.text, 'Osscie <b onmouseover=alert(1)>ESP32</b>');
    assert.equal(chip.html, 0);
    assert.equal(await page.locator('b[onmouseover]').count(), 0);
    assert.deepEqual(errors, []);
  });

  test('hostile files: a PNG with polluting settings, an oversized and a deeply nested preset', async () => {
    await reset(page);
    await page.evaluate(() => window.osscie.sources.connect('demo'));
    const before = await page.evaluate(() => ({ baud: window.osscie.store.get('sources.serial.baud') }));
    const evil = '{"format":"osscie-image","settings":{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted2":"yes"}},'
      + '"mode":"<img src=x onerror=window.__xss=4>","time":{"tdiv":1e9,"pos":"x","__proto__":{"p3":1}},"ch":[{"vdiv":-1,"offset":1e300,"on":"yes"}],'
      + '"sources":{"serial":{"baud":3}},"disp":{"palette":"ice\\"><script>"},"trig":{"level":"NaN","src":99},"meas":{"items":["vpp","__proto__","x"]}}}';
    const evilPng = Buffer.from(pngAddText(tinyPng(), { osscie: evil })).toString('base64');
    const res = await page.evaluate(async (b64) => {
      const png = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
      const drop = (file) => {
        const dt = new DataTransfer();
        dt.items.add(file);
        document.querySelector('main.stage').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
      };
      drop(new File([png], 'evil.png', { type: 'image/png' }));
      await new Promise((r) => setTimeout(r, 600));
      // deeply nested and oversized JSON presets
      let deep = '0';
      for (let i = 0; i < 20000; i++) deep = `[${deep}]`;
      drop(new File([`{"format":"osscie-preset","settings":{"ch":${deep},"mode":"fft"}}`], 'deep.json', { type: 'application/json' }));
      await new Promise((r) => setTimeout(r, 600));
      drop(new File(['{"format":"osscie-preset","settings":{"mode":"xy"},"pad":"', 'x'.repeat(33 * 1024 * 1024), '"}'], 'big.json', { type: 'application/json' }));
      await new Promise((r) => setTimeout(r, 1200));
      const s = window.osscie.store.get();
      return {
        polluted: ({}).polluted, polluted2: ({}).polluted2, p3: ({}).p3, xss: window.__xss,
        mode: s.mode, tdiv: s.time.tdiv, pos: s.time.pos, vdiv: s.ch[0].vdiv, offset: s.ch[0].offset, on: s.ch[0].on,
        palette: s.disp.palette, level: s.trig.level, src: s.trig.src, items: s.meas.items, baud: s.sources.serial.baud,
      };
    }, evilPng);
    assert.equal(res.polluted, undefined);
    assert.equal(res.polluted2, undefined);
    assert.equal(res.p3, undefined);
    assert.equal(res.xss, undefined);
    assert.ok(MODES.includes(res.mode), `mode stays valid (${res.mode})`);
    assert.ok(res.tdiv > 0 && res.tdiv <= 100, `tdiv valid (${res.tdiv})`);
    assert.ok(res.pos >= 0 && res.pos <= 1);
    assert.ok(res.vdiv > 0 && Number.isFinite(res.offset) && Math.abs(res.offset) < 1e6, `vdiv ${res.vdiv} offset ${res.offset}`);
    assert.equal(typeof res.on, 'boolean');
    assert.ok(['gold', 'phosphor', 'ice', 'amber', 'plasma', 'mono'].includes(res.palette), res.palette);
    assert.ok(Number.isFinite(res.level));
    assert.ok(res.src >= 0 && res.src <= 4);
    assert.ok(res.items.every((k) => typeof k === 'string' && k !== '__proto__'), JSON.stringify(res.items));
    assert.equal(res.baud, before.baud, 'presets never change device settings');
    await toastSeen(page, 'too large');
    assert.deepEqual(await page.evaluate(() => window.__csp), []);
    assert.deepEqual(errors, []);
  });

  test('hostile share links are refused quietly', async () => {
    const bomb = base64url(await deflateRaw(utf8(JSON.stringify({ mode: 'xy', pad: ' '.repeat(2 * 1024 * 1024) }))));
    const pollute = base64url(await deflateRaw(utf8('{"__proto__":{"polluted":"yes"},"mode":"fft","ch":[{"__proto__":{"x":1},"vdiv":0.5}]}')));
    const notJson = base64url(await deflateRaw(utf8('<script>alert(1)</script>')));
    const arr = base64url(await deflateRaw(utf8('[1,2,3]')));
    assert.ok(bomb.length < 8000, `bomb link fits (${bomb.length})`);
    const run = (hash) => page.evaluate(async (h) => {
      const modeBefore = window.osscie.store.get('mode');
      history.replaceState(null, '', `${location.pathname}${h}`);
      await window.osscie.readShareLink();
      return { modeBefore, mode: window.osscie.store.get('mode'), hash: location.hash, polluted: ({}).polluted, x: ({}).x };
    }, hash);
    await page.evaluate(() => window.osscie.store.set('mode', 'yt'));
    let r = await run(`#s=${bomb}`);
    assert.equal(r.mode, 'yt', 'the decompression bomb was refused');
    await toastSeen(page, 'The shared link could not be read.');
    r = await run('#s=AAAA');
    assert.equal(r.mode, 'yt');
    r = await run(`#s=${notJson}`);
    assert.equal(r.mode, 'yt');
    r = await run(`#s=${arr}`);
    assert.equal(r.mode, 'yt');
    r = await run(`#s=${'A'.repeat(9000)}`);
    assert.equal(r.hash, `#s=${'A'.repeat(9000)}`, 'an over-long link is ignored, not parsed');
    r = await run('#s=<img src=x>');
    assert.equal(r.mode, 'yt');
    r = await run(`#s=${pollute}`);
    assert.equal(r.mode, 'fft', 'the valid part applies');
    assert.equal(r.polluted, undefined);
    assert.equal(r.x, undefined);
    assert.equal(await page.evaluate(() => window.osscie.store.get('ch.0.vdiv')), 0.5);
    await page.evaluate(() => { history.replaceState(null, '', location.pathname); window.osscie.store.set('mode', 'yt'); });
    assert.deepEqual(errors, []);
  });

  test('every button, field and select has an accessible name', async () => {
    await reset(page);
    const audit = () => page.evaluate(() => {
      const visible = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
      const nameOf = (e) => (e.getAttribute('aria-label') || e.getAttribute('aria-labelledby') || e.title || (e.labels && e.labels.length ? 'label' : '') || e.textContent || e.placeholder || '').trim();
      const bad = [];
      for (const e of document.querySelectorAll('button, input:not([type=hidden]):not([type=file]), select, textarea, [role=switch], [role=tab]')) {
        if (!visible(e)) continue;
        if (!nameOf(e)) bad.push(`${e.tagName.toLowerCase()}.${e.className} in ${e.parentElement && e.parentElement.className}`);
      }
      return bad;
    });
    // the panel open, every section expanded
    await page.evaluate(() => {
      const p = document.querySelector('aside.panel');
      p.classList.remove('collapsed');
      p.querySelectorAll('section.section.closed .section-head').forEach((h) => h.click());
    });
    await sleep(300);
    assert.deepEqual(await audit(), [], 'main view');
    await page.getByRole('button', { name: 'Choose an input' }).click();
    assert.deepEqual(await audit(), [], 'connect dialog');
    await closeDialogs(page);
    for (const tab of ['Image', 'Video', 'Data', 'Session log', 'Preset']) {
      await page.keyboard.press('e');
      await page.waitForSelector('dialog[open]');
      await page.getByRole('tab', { name: tab }).click();
      assert.deepEqual(await audit(), [], `export: ${tab}`);
      await closeDialogs(page);
    }
    await page.keyboard.press('?');
    await page.getByRole('button', { name: 'Take the tour' }).click();
    await page.waitForSelector('dialog.dlg-tour[open]');
    assert.deepEqual(await audit(), [], 'welcome tour');
    await closeDialogs(page);
    await page.keyboard.press('?');
    for (const tab of ['Start', 'Inputs and setup', 'Safety', 'Privacy and about']) {
      await page.getByRole('tab', { name: tab }).click();
      assert.deepEqual(await audit(), [], `help: ${tab}`);
    }
    await closeDialogs(page);
    await page.evaluate(() => window.osscie.ui.openDrawer());
    await page.getByRole('button', { name: 'Past sessions' }).click();
    await sleep(300);
    assert.deepEqual(await audit(), [], 'session drawer');
    await page.keyboard.press('Escape');
    // every source panel
    for (const kind of ['serial', 'ble']) {
      await page.evaluate((k) => window.osscie.sources.connect(k, {}), kind);
      await sleep(500);
      await page.evaluate(() => document.querySelectorAll('aside.panel section.section.closed .section-head').forEach((h) => h.click()));
      assert.deepEqual(await audit(), [], `panel for ${kind}`);
    }
    await page.evaluate(() => window.osscie.sources.connect('demo'));
    assert.deepEqual(errors, []);
  });

  test('input switching: a cancelled picker keeps the running input; a quick switch leaves one running', async () => {
    await reset(page);
    await page.evaluate(() => window.osscie.sources.connect('demo'));
    await page.evaluate(() => { window.__mock.serial.cancel = true; });
    await page.evaluate(() => window.osscie.sources.connect('serial', {}));
    let st = await live(page);
    assert.deepEqual([st.state, st.kind], ['live', 'demo'], 'the demo kept running');
    await page.evaluate(() => { window.__mock.serial.cancel = false; });
    const closedBefore = await page.evaluate(() => window.__mock.serial.closed || 0);
    await page.evaluate(async () => { const s = window.osscie.sources; s.connect('serial', {}); await s.connect('file', { file: new File([], 'x') }).catch(() => {}); await s.connect('demo'); });
    await sleep(1500);
    st = await live(page);
    assert.deepEqual([st.state, st.kind], ['live', 'demo']);
    const closed = await page.evaluate(() => window.__mock.serial.closed || 0);
    assert.ok(closed > closedBefore, 'the serial port that lost the race was closed');
    assert.deepEqual(errors, []);
  });

  test('keyboard: Space presses a focused button; level reset keeps the trigger channel', async () => {
    await reset(page);
    await page.getByRole('button', { name: 'Export', exact: true }).focus();
    await page.keyboard.press(' ');
    await page.waitForSelector('dialog[open]');
    assert.equal(await page.evaluate(() => window.osscie.store.get('run')), true, 'Run was not toggled');
    await reset(page);
    await page.evaluate(() => window.osscie.store.set('trig.src', 1));
    await page.evaluate(() => window.osscie.autoset(['trig']));
    assert.equal(await page.evaluate(() => window.osscie.store.get('trig.src')), 1);
    await page.evaluate(() => window.osscie.store.set('trig.src', 0));
  });

  test('settings from a link can be undone', async () => {
    await reset(page);
    await page.evaluate(() => window.osscie.store.patch({ mode: 'yt', disp: { palette: 'gold' } }));
    const code = base64url(await deflateRaw(utf8('{"mode":"xy","disp":{"palette":"plasma"}}')));
    await page.evaluate(async (c) => { history.replaceState(null, '', `${location.pathname}#s=${c}`); await window.osscie.readShareLink(); }, code);
    assert.equal(await page.evaluate(() => window.osscie.store.get('disp.palette')), 'plasma');
    await page.locator('.toast button', { hasText: 'Undo' }).last().click();
    const s = await page.evaluate(() => ({ p: window.osscie.store.get('disp.palette'), m: window.osscie.store.get('mode') }));
    assert.deepEqual(s, { p: 'gold', m: 'yt' });
  });

  test('high voltage: a probe above ×10 asks once for safety, then mains reads in volts', async () => {
    await reset(page);
    await page.evaluate(() => { window.osscie.sources.connect('demo'); window.osscie.ui.panel.el.classList.remove('collapsed'); });
    await page.evaluate(() => document.querySelectorAll('aside.panel section.section.closed .section-head').forEach((h) => h.click()));
    const probe = page.locator('select[aria-label="CH1 probe attenuation"]');
    await probe.selectOption({ label: '×100 · high voltage' });
    await page.waitForSelector('dialog.dlg-warn[open]');
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.waitForFunction(() => !document.querySelector('dialog[open]'));
    assert.equal(await page.evaluate(() => window.osscie.store.get('ch.0.probe')), 1, 'cancel keeps the probe');
    assert.equal(await probe.inputValue(), '×1', 'the selector shows ×1 again');
    await probe.selectOption({ label: '×100 · high voltage' });
    await page.getByRole('button', { name: 'My probe is isolated and rated for this' }).click();
    assert.equal(await page.evaluate(() => window.osscie.store.get('ch.0.probe')), 100);
    await probe.selectOption({ label: '×200 · high voltage' });
    assert.equal(await page.locator('dialog[open]').count(), 0, 'asked only once');
    assert.equal(await page.evaluate(() => window.osscie.store.get('ch.0.probe')), 200);
    // the simulated 120 V outlet reads right through a ×100 probe
    await page.evaluate(() => window.osscie.applyDemoPreset('mains'));
    const m = await waitFor(async () => {
      const x = await meas(page, 0);
      return { ok: !!x && near(x.rms, 120, 2.5) && near(x.freq, 60, 0.5), rms: x && x.rms, freq: x && x.freq, pp: x && x.pp };
    }, '120 V RMS at 60 Hz', 20000);
    assert.ok(near(m.pp, 339.4, 8), `pk-pk ${m.pp}`);
    assert.equal(await page.evaluate(() => window.osscie.store.get('ch.0.vdiv')), 50);
    await page.evaluate(() => window.osscie.applyDemoPreset('showcase'));
    assert.deepEqual(errors, []);
  });

  test('custom trace colours reach the display, the interface and exports', async () => {
    await reset(page);
    await page.evaluate(() => window.osscie.ui.panel.el.classList.remove('collapsed'));
    await page.evaluate(() => document.querySelectorAll('aside.panel section.section.closed .section-head').forEach((h) => h.click()));
    await page.locator('input[aria-label="CH1 colour"]').fill('#00ff66');
    const r = await page.evaluate(() => ({
      stored: window.osscie.store.get('disp.colors.0'),
      css: getComputedStyle(document.documentElement).getPropertyValue('--ch1').trim(),
      beam: window.osscie.scope.ph.pal.traces[0],
    }));
    assert.deepEqual(r, { stored: '#00ff66', css: '#00ff66', beam: '#00ff66' });
    await page.getByRole('button', { name: 'Palette colours' }).click();
    assert.equal(await page.evaluate(() => window.osscie.store.get('disp.colors.0')), '');
    assert.notEqual(await page.evaluate(() => window.osscie.scope.ph.pal.traces[0]), '#00ff66');
    assert.deepEqual(errors, []);
  });

  test('settings survive a reload', async () => {
    await reset(page);
    await page.evaluate(() => window.osscie.store.patch({ disp: { palette: 'amber' }, mode: 'xy' }));
    await sleep(800);
    await page.reload();
    await page.waitForFunction(() => window.osscie && window.osscie.sources && window.osscie.sources.state === 'live', null, { timeout: 30000 });
    const s = await page.evaluate(() => ({ p: window.osscie.store.get('disp.palette'), m: window.osscie.store.get('mode'), past: 0 }));
    assert.deepEqual(s, { p: 'amber', m: 'xy', past: 0 });
    const past = await page.evaluate(() => window.osscie.session.past());
    assert.ok(past.length >= 1, 'the previous session is in the log');
    assert.ok(past.some((x) => x.recorded), 'and it kept its recording');
    await page.evaluate(() => window.osscie.store.patch({ disp: { palette: 'gold' }, mode: 'yt' }));
  });
});

describe('welcome tour', () => {
  test('the first visit opens a short tour, once; Help opens it again', async () => {
    const { ctx, page, errors } = await openApp(browser, `${server.url}${APP}`, {}, { welcome: true });
    try {
      await page.waitForSelector('dialog.dlg-tour[open]', { timeout: 15000 });
      const title = () => page.locator('.tour-title').textContent();
      assert.equal(await title(), 'Welcome to Osscie');
      assert.ok(await page.getByRole('button', { name: 'Back', exact: true }).isDisabled());
      const seen = [await title()];
      for (let k = 0; k < 4; k++) { await page.getByRole('button', { name: 'Next' }).click(); seen.push(await title()); }
      assert.deepEqual(seen, ['Welcome to Osscie', 'Connect something real', 'Read and adjust', 'Look at it another way', 'Keep a record']);
      await page.keyboard.press('ArrowLeft');
      assert.equal(await title(), 'Look at it another way');
      await page.keyboard.press('ArrowRight');
      await page.getByRole('button', { name: 'Start' }).click();
      await page.waitForFunction(() => !document.querySelector('dialog[open]'));
      // not again on the next visit
      await page.reload();
      await page.waitForFunction(() => window.osscie && window.osscie.sources && window.osscie.sources.state === 'live', null, { timeout: 30000 });
      await sleep(2000);
      assert.equal(await page.locator('dialog[open]').count(), 0, 'no tour on the second visit');
      // Help opens it again
      await page.keyboard.press('?');
      await page.getByRole('button', { name: 'Take the tour' }).click();
      await page.waitForSelector('dialog.dlg-tour[open]');
      assert.equal(await title(), 'Welcome to Osscie');
      await page.getByRole('button', { name: 'Skip' }).click();
      await page.waitForFunction(() => !document.querySelector('dialog[open]'));
      assert.deepEqual(errors, []);
    } finally { await ctx.close(); }
  });

  test('a first visit through a shared link shows the shared view, not the tour', async () => {
    const code = base64url(await deflateRaw(utf8('{"mode":"xy"}')));
    const { ctx, page, errors } = await openApp(browser, `${server.url}${APP}#s=${code}`, {}, { welcome: true });
    try {
      await toastSeen(page, 'Settings loaded from the shared link.');
      await sleep(2500);
      assert.equal(await page.locator('dialog[open]').count(), 0);
      assert.equal(await page.evaluate(() => window.osscie.store.get('mode')), 'xy');
      assert.deepEqual(errors, []);
    } finally { await ctx.close(); }
  });
});

describe('layout', () => {
  /** Every top-bar control can be hit where it is drawn, and nothing scrolls sideways. */
  const topbarOk = (page) => page.evaluate(() => {
    const bad = [];
    for (const b of document.querySelectorAll('header.topbar button')) {
      const r = b.getBoundingClientRect();
      if (!r.width || getComputedStyle(b).display === 'none') continue;
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      if (x > innerWidth || !hit || !(hit === b || b.contains(hit))) bad.push(b.getAttribute('aria-label') || b.textContent.trim());
    }
    return { bad, overflow: document.documentElement.scrollWidth - innerWidth };
  });

  test('the top bar fits at every width from 360 to 1360 pixels', async () => {
    const { ctx, page, errors } = await openApp(browser, `${server.url}${APP}`);
    try {
      for (const [w, h] of [[1360, 860], [1100, 800], [1000, 760], [834, 1112], [820, 700], [768, 1024], [761, 700], [412, 915], [375, 812], [360, 740]]) {
        await page.setViewportSize({ width: w, height: h });
        await sleep(400);
        const r = await topbarOk(page);
        assert.deepEqual(r.bad, [], `${w}px: every top-bar control is reachable`);
        assert.ok(r.overflow <= 0, `${w}px: no sideways scroll (${r.overflow})`);
      }
      assert.deepEqual(errors, []);
    } finally { await ctx.close(); }
  });

  test('rotating a phone moves the mode bar between the top bar and the display', async () => {
    const { ctx, page, errors } = await openApp(browser, `${server.url}${APP}`, { viewport: { width: 915, height: 412 }, isMobile: true, hasTouch: true });
    try {
      assert.equal(await page.evaluate(() => !!document.querySelector('header.topbar .modebar')), true, 'landscape: in the top bar');
      const moved = (sel) => page.waitForFunction((q) => !!document.querySelector(q), sel, { timeout: 15000 }).then(() => true, () => false);
      await page.setViewportSize({ width: 412, height: 915 });
      assert.equal(await moved('main.stage .modebar'), true, 'portrait: on the display');
      await sleep(300);
      assert.deepEqual((await topbarOk(page)).bad, []);
      await page.setViewportSize({ width: 915, height: 412 });
      assert.equal(await moved('header.topbar .modebar'), true, 'landscape again');
      await sleep(300);
      assert.deepEqual((await topbarOk(page)).bad, []);
      assert.deepEqual(errors, []);
    } finally { await ctx.close(); }
  });

  test('inside another site\'s frame the app refuses to start', async () => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    try {
      await page.setContent(`<iframe src="${server.url}${APP}" width="800" height="600"></iframe>`);
      const frame = await (await page.waitForSelector('iframe')).contentFrame();
      await frame.waitForSelector('.hint-card', { timeout: 20000 });
      const text = await frame.locator('.hint-card').textContent();
      assert.match(text, /own tab/);
      assert.equal(await frame.evaluate(() => window.osscie.sources ? window.osscie.sources.state : 'not started'), 'not started');
    } finally { await ctx.close(); }
  });
});

describe('phone', () => {
  test('lays out as a phone app with a bottom sheet and no sideways scroll', async () => {
    const { ctx, page, errors } = await openApp(browser, `${server.url}${APP}`, { ...devices['Pixel 7'] });
    try {
      const m = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        modebarInStage: !!document.querySelector('main.stage .modebar'),
      }));
      assert.ok(m.overflow <= 0, `no horizontal overflow (${m.overflow}px)`);
      assert.ok(m.modebarInStage, 'mode bar sits on the display');
      const b = await displayBrightness(page);
      assert.ok(b.mean > 3, 'display lit');
      await page.getByRole('button', { name: 'Show or hide controls' }).tap();
      await page.waitForSelector('aside.panel.sheet-open');
      // the sheet slides up; on a software renderer the animation can take a while
      await page.waitForFunction(() => document.querySelector('aside.panel').getBoundingClientRect().bottom <= window.innerHeight + 1, null, { timeout: 10000 }).catch(() => {});
      const sheet = await page.evaluate(() => { const r = document.querySelector('aside.panel').getBoundingClientRect(); return { top: r.top, bottom: r.bottom, h: window.innerHeight, w: r.width, vw: window.innerWidth }; });
      assert.ok(sheet.bottom <= sheet.h + 1 && sheet.top > sheet.h * 0.2, `sheet rises from the bottom ${JSON.stringify(sheet)}`);
      assert.ok(Math.abs(sheet.w - sheet.vw) < 2, 'sheet spans the width');
      await page.locator('main.stage').tap({ position: { x: 100, y: 120 } });
      await page.waitForFunction(() => !document.querySelector('aside.panel.sheet-open'));
      assert.deepEqual(errors, []);
    } finally { await ctx.close(); }
  });
});
