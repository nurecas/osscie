// Screenshots for the README and docs/QA.md, taken at 2× pixel density, and a visual check that each
// view is lit. Run: npm run test:e2e (writes docs/screenshots/*.jpg)

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { startServer, launch, openApp, displayBrightness, ROOT, devices } from './helpers.mjs';

const OUT = join(ROOT, 'docs/screenshots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let server, browser;

before(async () => {
  mkdirSync(OUT, { recursive: true });
  server = await startServer();
  browser = await launch();
});
after(async () => {
  if (browser) await browser.close();
  if (server) server.close();
});

test('desktop screenshots', async () => {
  const { ctx, page, errors } = await openApp(browser, `${server.url}/`, { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 }, { welcome: true });
  try {
    await page.waitForSelector('dialog.dlg-tour[open]', { timeout: 15000 });
    await sleep(2500);
    await page.screenshot({ path: join(OUT, 'welcome.jpg'), type: 'jpeg', quality: 88 });
    await page.getByRole('button', { name: 'Skip' }).click();
    const shot = async (name, settle = 2500) => {
      await sleep(settle);
      const b = await displayBrightness(page);
      assert.ok(b.mean > 2, `${name} is lit (${b.mean.toFixed(2)})`);
      await page.screenshot({ path: join(OUT, `${name}.jpg`), type: 'jpeg', quality: 88 });
    };
    const preset = (k) => page.evaluate((key) => window.spanda.applyDemoPreset(key), k);
    await page.evaluate(() => { const p = document.querySelector('aside.panel'); if (p.classList.contains('collapsed')) window.spanda.ui.togglePanel(); });
    await shot('controls', 3500);
    await page.evaluate(() => window.spanda.ui.togglePanel());
    await shot('time');
    await preset('glitch');
    await shot('grading', 5000);
    await preset('art');
    await shot('xy-art', 4000);
    await preset('lissajous');
    await shot('lissajous', 3000);
    await preset('am');
    await shot('spectrum');
    await page.evaluate(() => window.spanda.store.set('mode', 'waterfall'));
    await shot('waterfall', 15000);
    await preset('showcase');
    await page.evaluate(() => window.spanda.store.set('mode', '3d'));
    await page.waitForFunction(() => !!window.spanda.three, null, { timeout: 30000 });
    await shot('3d-history', 4000);
    await page.evaluate(() => { window.spanda.applyDemoPreset('am'); window.spanda.store.patch({ mode: '3d', three: { view: 'spectrum' } }); });
    await shot('3d-spectrum', 5000);
    await page.evaluate(() => { window.spanda.applyDemoPreset('art'); window.spanda.store.patch({ mode: '3d', three: { view: 'tunnel' } }); });
    await shot('3d-tunnel', 5000);
    await page.evaluate(() => { window.spanda.applyDemoPreset('showcase'); window.spanda.store.patch({ three: { view: 'history' } }); });
    await sleep(1500);
    await page.getByRole('button', { name: 'Choose an input' }).click();
    await sleep(600);
    await page.screenshot({ path: join(OUT, 'inputs.jpg'), type: 'jpeg', quality: 88 });
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
    await page.evaluate(() => { window.spanda.session.note('Probe on TP4, ground on the shield'); return window.spanda.bookmark(); });
    await page.keyboard.press('l');
    await sleep(1200);
    await page.screenshot({ path: join(OUT, 'session.jpg'), type: 'jpeg', quality: 88 });
    await page.keyboard.press('Escape');
    await page.keyboard.press('e');
    await sleep(800);
    await page.screenshot({ path: join(OUT, 'export.jpg'), type: 'jpeg', quality: 88 });
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); }
});

test('phone screenshots', async () => {
  const { ctx, page, errors } = await openApp(browser, `${server.url}/`, { ...devices['Pixel 7'] });
  try {
    await sleep(3000);
    await page.screenshot({ path: join(OUT, 'phone.jpg'), type: 'jpeg', quality: 88 });
    await page.getByRole('button', { name: 'Show or hide controls' }).tap();
    await sleep(900);
    await page.screenshot({ path: join(OUT, 'phone-controls.jpg'), type: 'jpeg', quality: 88 });
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); }
});
