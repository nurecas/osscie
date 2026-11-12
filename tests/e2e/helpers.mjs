// Shared helpers for the end-to-end tests: a static server, the browser, pages that collect errors,
// downloads, and pixel checks.

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { readFileSync, mkdtempSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let pw;
try { pw = require('playwright'); } catch { pw = require('/opt/node22/lib/node_modules/playwright'); }
export const { chromium, devices } = pw;

export const ROOT = resolve(new URL('../..', import.meta.url).pathname);
export const TMP = mkdtempSync(join(tmpdir(), 'spanda-e2e-'));
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.woff2': 'font/woff2', '.fw': 'application/octet-stream', '.md': 'text/markdown; charset=utf-8',
};

/** Serves the repository as GitHub Pages would (static files only). */
export function startServer() {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      let p = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
      if (p.endsWith('/')) p += 'index.html';
      const file = join(ROOT, p);
      if (!file.startsWith(ROOT)) { res.writeHead(403).end(); return; }
      const st = await stat(file);
      if (!st.isFile()) { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(await readFile(file));
    } catch {
      res.writeHead(404).end();
    }
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() })));
}

export async function launch() {
  return chromium.launch({
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
      '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
  });
}

const MOCKS = readFileSync(new URL('./mocks.js', import.meta.url), 'utf8');

/** The page under test: the multi-file site (default) or the single file (SPANDA_PAGE=/spanda.html). */
export const APP = process.env.SPANDA_PAGE || '/';

/**
 * A page with the simulated devices, collecting console errors, page errors and CSP violations.
 * @param {import('playwright').Browser} browser
 * @param {string} url
 * @param {object} [ctxOpts]
 * @param {{welcome?: boolean}} [opts] welcome: show the first-visit tour (skipped otherwise)
 */
export async function openApp(browser, url, ctxOpts = {}, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 700 }, acceptDownloads: true, ...ctxOpts });
  if (!opts.welcome) await ctx.addInitScript(() => { try { localStorage.setItem('spanda.welcome.v1', 'seen in tests'); } catch { /* file pages */ } });
  await ctx.addInitScript(() => {
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  await ctx.addInitScript(MOCKS);
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(url);
  await page.waitForFunction(() => window.spanda && window.spanda.sources && window.spanda.sources.state === 'live', null, { timeout: 30000 });
  await page.waitForTimeout(800);
  return { ctx, page, errors };
}

/** Clicks something that triggers a download and returns the saved path. */
export async function download(page, action) {
  const [d] = await Promise.all([page.waitForEvent('download', { timeout: 300000 }), action()]); // software rendering is slow
  const path = join(TMP, d.suggestedFilename());
  await d.saveAs(path);
  return path;
}

/** Mean brightness (0..255) of the display, taken right after a frame is drawn. */
export async function displayBrightness(page) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await brightnessOnce(page);
    if (r) return r;
  }
  throw new Error('no frame was drawn for a thumbnail');
}

function brightnessOnce(page) {
  return page.evaluate(async () => {
    const blob = await window.spanda.thumbnail();
    if (!blob) return null;
    const bmp = await createImageBitmap(blob);
    const c = document.createElement('canvas');
    c.width = bmp.width; c.height = bmp.height;
    const g = c.getContext('2d');
    g.drawImage(bmp, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let s = 0, bright = 0;
    for (let i = 0; i < d.length; i += 4) {
      const v = (d[i] + d[i + 1] + d[i + 2]) / 3;
      s += v;
      if (v > 120) bright++;
    }
    return { mean: s / (d.length / 4), brightShare: bright / (d.length / 4) };
  });
}

/** Waits until a predicate on the app holds. */
export function until(page, fn, arg, timeout = 30000) {
  return page.waitForFunction(fn, arg, { timeout, polling: 200 });
}

/** The newest measurements of a channel. */
export function meas(page, c) {
  return page.evaluate((c) => (window.spanda.lastMeas && window.spanda.lastMeas.ch[c]) || null, c);
}

/** Closes dialogs, the session drawer and the phone sheet, and moves focus to the display. */
export async function reset(page) {
  await page.evaluate(() => {
    document.querySelectorAll('dialog[open]').forEach((d) => d.close());
    const ui = window.spanda.ui;
    if (ui.drawer.isOpen()) ui.drawer.close();
    ui.panel.el.classList.remove('sheet-open');
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  });
}
