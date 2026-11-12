// Builds spanda.html: the whole app in one file (scripts, styles, fonts, the signal worker, the audio
// worklet and the scope firmware inline). Open it from disk or put it on any web server.
//   node tools/build-single.mjs          write spanda.html
//   node tools/build-single.mjs --check  fail if spanda.html is not what the sources build
import { build, transform } from 'esbuild';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const read = (p) => readFileSync(join(root, p));
const text = (p) => readFileSync(join(root, p), 'utf8');
const TARGET = ['es2022', 'chrome100', 'edge100', 'firefox115', 'safari16'];

/** Makes script text safe inside an HTML <script> element. */
const forHtml = (js) => js.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');

async function bundle(entry, plugins = [], format = 'esm') {
  const r = await build({
    entryPoints: [join(root, entry)], bundle: true, write: false, format, minify: true,
    target: TARGET, legalComments: 'eof', charset: 'utf8', plugins, logLevel: 'silent',
  });
  return r.outputFiles[0].text;
}

// 1. the signal worker and the audio worklet, as text. The worker is a classic script: a page opened from
// disk has no origin, and browsers refuse module workers from its blob URLs.
const worker = await bundle('src/engine/dsp.worker.js', [], 'iife');
const worklet = (await transform(text('src/sources/capture.worklet.js'), { minify: true, target: TARGET, loader: 'js' })).code;

// 2. the firmware, as base64 (checked against its SHA-256 before upload, as in the multi-file site)
const firmware = {};
for (const f of readdirSync(join(root, 'assets/firmware')).filter((n) => n.endsWith('.fw')).sort()) {
  firmware[f] = read(`assets/firmware/${f}`).toString('base64');
}

// 3. the asset module for one file: blob URLs for the worker and worklet, firmware from memory
const assets = `
export const SINGLE_FILE = true;
export const DSP_WORKER_TYPE = 'classic';
const url = (code) => URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
const DSP = url(${JSON.stringify(worker)});
// worklets load as modules, which a page opened from disk can take from a data: URL but not a blob: URL
const WORKLET = ${JSON.stringify(`data:text/javascript;base64,${Buffer.from(worklet).toString('base64')}`)};
const FIRMWARE = ${JSON.stringify(firmware)};
export function dspWorkerURL() { return DSP; }
export function captureWorkletURL() { return WORKLET; }
export function serviceWorkerURL() { return null; }
export async function firmwareBytes(name) {
  const b64 = FIRMWARE[name];
  if (!b64) throw new Error('The scope firmware could not be loaded.');
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
`;
const inlineAssets = {
  name: 'inline-assets',
  setup(b) {
    b.onLoad({ filter: /[\\/]src[\\/]app[\\/]assets\.js$/ }, () => ({ contents: assets, loader: 'js' }));
  },
};

// 4. the app, everything it imports (three.js and the video muxers included) in one module
const app = forHtml(await bundle('src/main.js', [inlineAssets]));

// 5. styles, with the fonts inline
let css = text('assets/styles/app.css').replace(/url\('\.\.\/fonts\/([\w.-]+\.woff2)'\)/g,
  (_, f) => `url(data:font/woff2;base64,${read(`assets/fonts/${f}`).toString('base64')})`);
if (/url\((?!data:)/.test(css)) throw new Error('app.css refers to a file the single build does not inline');
css = (await transform(css, { loader: 'css', minify: true })).code;

// 6. the page: index.html with everything inline and a policy that allows exactly these inline parts
const sha = (s) => `'sha256-${createHash('sha256').update(s, 'utf8').digest('base64')}'`;
const icon = `data:image/svg+xml;base64,${read('assets/icons/icon.svg').toString('base64')}`;
const csp = [
  "default-src 'none'", `script-src ${sha(app)} data:`, `style-src ${sha(css)}`, 'img-src blob: data:', 'media-src blob:',
  'font-src data:', 'worker-src blob:', "connect-src 'none'", "manifest-src 'none'", "object-src 'none'",
  "base-uri 'none'", "form-action 'none'", "require-trusted-types-for 'script'", 'trusted-types spanda',
].join('; ');
const licences = ['vendor/LICENSES.md', ...readdirSync(join(root, 'vendor/licenses')).sort().map((f) => `vendor/licenses/${f}`),
  'assets/fonts/Inter.LICENSE', 'assets/fonts/JetBrainsMono.LICENSE', 'assets/fonts/MontserratAlternates.LICENSE',
  'assets/firmware/README.md']
  .map((p) => `===== ${p} =====\n${text(p).replace(/--/g, '- -')}`).join('\n\n');

let html = text('index.html');
const swap = (from, to) => {
  if (!html.includes(from)) throw new Error(`index.html changed: cannot find ${from}`);
  html = html.replace(from, () => to);
};
swap(html.match(/<meta http-equiv="Content-Security-Policy" content="[^"]*">/)[0], `<meta http-equiv="Content-Security-Policy" content="${csp}">`);
swap('<link rel="manifest" href="manifest.webmanifest">\n', '');
swap('<link rel="icon" href="assets/icons/icon.svg" type="image/svg+xml">', `<link rel="icon" href="${icon}" type="image/svg+xml">`);
swap('<link rel="apple-touch-icon" href="assets/icons/icon-180.png">\n', '');
html = html.replace(/<link rel="preload"[^>]*>\n/g, '');
swap('<link rel="stylesheet" href="assets/styles/app.css">', `<style>${css}</style>`);
swap('<script type="module" src="src/main.js"></script>', `<script type="module">${app}</script>`);
swap('<!doctype html>\n', `<!doctype html>
<!--
  Spanda, a web oscilloscope: the whole app in one file. Open it in Chrome or Edge (from disk works too).
  Built from the sources at https://github.com/nurecas/temptests by tools/build-single.mjs; do not edit by hand.
  It includes three.js, mp4-muxer, webm-muxer and gifenc (MIT), Lucide icons (ISC), the Inter, JetBrains Mono and
  Montserrat Alternates fonts (SIL OFL 1.1) and sigrok's fx2lafw firmware (GPL-2.0-or-later); licences at the end.
-->
`);
html = html.replace('</html>', () => `</html>\n<!--\n${licences}\n-->\n`);

const out = join(root, 'spanda.html');
if (process.argv.includes('--check')) {
  if (readFileSync(out, 'utf8') !== html) { console.error('spanda.html is out of date: run node tools/build-single.mjs'); process.exit(1); }
  console.log('spanda.html is current');
} else {
  writeFileSync(out, html);
  console.log(`spanda.html: ${(Buffer.byteLength(html) / 1048576).toFixed(2)} MB`);
}
