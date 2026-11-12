// Writes docs/Osscie-guide.pdf: the user guide (docs/guide/guide.html) printed to an A4 PDF, with a fresh
// screenshot of the app whose parts are numbered where they really are. Pictures are scaled to print size.
// Run after the screenshots are current (npm run test:e2e writes them): node tools/build-guide.mjs
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { extname, join, normalize } from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
let pw;
try { pw = require('playwright'); } catch { pw = require('/opt/node22/lib/node_modules/playwright'); }
const root = new URL('..', import.meta.url).pathname;
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.jpg': 'image/jpeg', '.png': 'image/png', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };

const browser = await pw.chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });

// 1. the app as it first looks, panel open, with its parts measured
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
await ctx.addInitScript(() => { try { localStorage.setItem('osscie.welcome.v1', 'guide'); } catch { /* fine */ } });
const app = await ctx.newPage();
await app.goto(pathToFileURL(join(root, 'osscie.html')).href);
await app.waitForFunction(() => window.osscie && window.osscie.sources && window.osscie.sources.state === 'live', null, { timeout: 30000 });
await app.evaluate(() => { const p = document.querySelector('aside.panel'); if (p.classList.contains('collapsed')) window.osscie.ui.togglePanel(); });
await app.waitForTimeout(4500);
const points = await app.evaluate(() => {
  const W = innerWidth, H = innerHeight, q = (s) => document.querySelector(s);
  const pct = (x, y) => ({ x: (100 * x) / W, y: (100 * y) / H });
  const below = (el) => { const r = el.getBoundingClientRect(); return pct(r.left + r.width / 2, r.bottom + 17); };
  const status = q('.ov-status').getBoundingClientRect();
  const reading = (q('.meas-item') || q('.measbar')).getBoundingClientRect();
  const panel = q('aside.panel').getBoundingClientRect();
  return [
    below(q('.chip')),
    below(q('header .top-group')),
    below(q('.modes')),
    below(q('button[aria-label="Session log"]')),
    below(q('button[aria-label="Export"]')),
    pct(panel.left + 2, panel.top + 74),
    pct(status.right + 16, status.top + status.height / 2),
    pct(reading.left + 22, reading.top - 16),
  ];
});
await app.screenshot({ path: join(root, 'docs/guide/screen.jpg'), type: 'jpeg', quality: 90 });
await ctx.close();

// 2. the guide, served over HTTP so its pictures can be scaled in the page, then printed
const server = createServer(async (req, res) => {
  try {
    const p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
    const file = join(root, p);
    if (!file.startsWith(root)) throw new Error('outside');
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' }).end(await readFile(file));
  } catch { res.writeHead(404).end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const doc = await browser.newPage();
await doc.goto(`http://127.0.0.1:${server.address().port}/docs/guide/guide.html`);
await doc.evaluate(async (pts) => {
  const box = document.querySelector('#screen .callouts');
  pts.forEach((p, i) => {
    const s = document.createElement('span');
    s.className = 'callout';
    s.textContent = String(i + 1);
    s.style.left = `${p.x}%`; s.style.top = `${p.y}%`;
    box.append(s);
  });
  await document.fonts.ready;
  // each picture at about 290 dpi for its printed size: sharp on paper, light to share
  await Promise.all([...document.images].map(async (img) => {
    await img.decode();
    const want = Math.min(img.naturalWidth, Math.ceil(img.getBoundingClientRect().width * 3));
    if (want >= img.naturalWidth) return;
    const c = document.createElement('canvas');
    c.width = want; c.height = Math.round((img.naturalHeight * want) / img.naturalWidth);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.84));
    img.src = URL.createObjectURL(blob);
    await img.decode();
  }));
}, points);
await doc.pdf({ path: join(root, 'docs/Osscie-guide.pdf'), format: 'A4', printBackground: true, preferCSSPageSize: true, tagged: true, outline: true });
await browser.close();
server.close();
console.log('docs/Osscie-guide.pdf written');
