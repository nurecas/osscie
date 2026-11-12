// The single-file build (osscie.html) opened straight from disk, as someone would after downloading it.
// The full suite also runs against it over HTTP: OSSCIE_PAGE=/osscie.html npm run test:e2e

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch, openApp, download, displayBrightness, ROOT } from './helpers.mjs';
import { pngReadText } from '../../src/export/formats.js';

const FILE = pathToFileURL(join(ROOT, 'osscie.html')).href;
let browser;
before(async () => { browser = await launch(); });
after(async () => { if (browser) await browser.close(); });

test('osscie.html opened from disk: display, worker, inputs, exports and storage', async () => {
  // no injected storage writes here: on file pages they disturb the page's own storage; close the tour instead
  const { ctx, page, errors } = await openApp(browser, FILE, {}, { welcome: true });
  try {
    await page.getByRole('button', { name: 'Skip' }).click({ timeout: 15000 });
    assert.equal(await page.evaluate(() => location.protocol), 'file:');
    const b = await displayBrightness(page);
    assert.ok(b.mean > 2, `the display draws (mean ${b.mean.toFixed(2)})`);
    // microphone through the audio worklet
    await page.evaluate(() => window.osscie.sources.connect('audio', {}));
    await page.waitForFunction(() => window.osscie.sources.info && window.osscie.sources.info.kind === 'audio' && window.osscie.sources.lastBlock > 0, null, { timeout: 20000 });
    // the USB scope with the firmware carried inside the file
    await page.evaluate(() => window.osscie.sources.connect('usb', {}));
    await page.getByRole('button', { name: 'Select the scope' }).waitFor({ timeout: 20000 });
    assert.equal(await page.evaluate(() => window.__mock.usb.fwBytes), readFileSync(join(ROOT, 'assets/firmware/fx2lafw-hantek-6022be.fw')).length);
    await page.getByRole('button', { name: 'Select the scope' }).click();
    await page.waitForFunction(() => window.osscie.sources.info && window.osscie.sources.info.kind === 'usb', null, { timeout: 20000 });
    // the 3D view, bundled inside
    await page.evaluate(() => window.osscie.store.set('mode', '3d'));
    await page.waitForFunction(() => !!window.osscie.three, null, { timeout: 30000 });
    await page.evaluate(() => window.osscie.store.set('mode', 'yt'));
    // a PNG export with its settings inside
    await page.keyboard.press('e');
    await page.waitForSelector('dialog[open]');
    await page.locator('dialog select[aria-label="Shorter side"]').selectOption({ label: '1080 (HD)' });
    const png = await download(page, () => page.getByRole('button', { name: 'Save image' }).click());
    assert.equal(JSON.parse(pngReadText(new Uint8Array(readFileSync(png))).osscie).format, 'osscie-image');
    // settings kept across a reload
    await page.evaluate(() => { document.querySelectorAll('dialog[open]').forEach((d) => d.close()); window.osscie.store.set('disp.palette', 'ice'); });
    await new Promise((r) => setTimeout(r, 800));
    await page.reload();
    await page.waitForFunction(() => window.osscie && window.osscie.sources && window.osscie.sources.state === 'live', null, { timeout: 30000 });
    assert.equal(await page.evaluate(() => window.osscie.store.get('disp.palette')), 'ice');
    assert.deepEqual(await page.evaluate(() => window.__csp), []);
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); }
});
