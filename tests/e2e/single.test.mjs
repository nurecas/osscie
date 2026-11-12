// The single-file build (spanda.html) opened straight from disk, as someone would after downloading it.
// The full suite also runs against it over HTTP: SPANDA_PAGE=/spanda.html npm run test:e2e

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch, openApp, download, displayBrightness, ROOT } from './helpers.mjs';
import { pngReadText } from '../../src/export/formats.js';

const FILE = pathToFileURL(join(ROOT, 'spanda.html')).href;
let browser;
before(async () => { browser = await launch(); });
after(async () => { if (browser) await browser.close(); });

test('spanda.html opened from disk: display, worker, inputs, exports and storage', async () => {
  const { ctx, page, errors } = await openApp(browser, FILE);
  try {
    assert.equal(await page.evaluate(() => location.protocol), 'file:');
    const b = await displayBrightness(page);
    assert.ok(b.mean > 2, `the display draws (mean ${b.mean.toFixed(2)})`);
    // microphone through the audio worklet
    await page.evaluate(() => window.spanda.sources.connect('audio', {}));
    await page.waitForFunction(() => window.spanda.sources.info && window.spanda.sources.info.kind === 'audio' && window.spanda.sources.lastBlock > 0, null, { timeout: 20000 });
    // the USB scope with the firmware carried inside the file
    await page.evaluate(() => window.spanda.sources.connect('usb', {}));
    await page.getByRole('button', { name: 'Select the scope' }).waitFor({ timeout: 20000 });
    assert.equal(await page.evaluate(() => window.__mock.usb.fwBytes), readFileSync(join(ROOT, 'assets/firmware/fx2lafw-hantek-6022be.fw')).length);
    await page.getByRole('button', { name: 'Select the scope' }).click();
    await page.waitForFunction(() => window.spanda.sources.info && window.spanda.sources.info.kind === 'usb', null, { timeout: 20000 });
    // the 3D view, bundled inside
    await page.evaluate(() => window.spanda.store.set('mode', '3d'));
    await page.waitForFunction(() => !!window.spanda.three, null, { timeout: 30000 });
    await page.evaluate(() => window.spanda.store.set('mode', 'yt'));
    // a PNG export with its settings inside
    await page.keyboard.press('e');
    await page.waitForSelector('dialog[open]');
    await page.locator('dialog select[aria-label="Shorter side"]').selectOption({ label: '1080 (HD)' });
    const png = await download(page, () => page.getByRole('button', { name: 'Save image' }).click());
    assert.equal(JSON.parse(pngReadText(new Uint8Array(readFileSync(png))).spanda).format, 'spanda-image');
    // settings kept across a reload
    await page.evaluate(() => { document.querySelectorAll('dialog[open]').forEach((d) => d.close()); window.spanda.store.set('disp.palette', 'ice'); });
    await new Promise((r) => setTimeout(r, 800));
    await page.reload();
    await page.waitForFunction(() => window.spanda && window.spanda.sources && window.spanda.sources.state === 'live', null, { timeout: 30000 });
    assert.equal(await page.evaluate(() => window.spanda.store.get('disp.palette')), 'ice');
    assert.deepEqual(await page.evaluate(() => window.__csp), []);
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); }
});
