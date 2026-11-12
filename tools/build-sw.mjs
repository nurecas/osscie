// Writes sw.js: the offline file list with each file's SHA-256, and a cache name derived from them.
// Run after changing any shipped file: node tools/build-sw.mjs
// Check that sw.js is current (CI and the unit tests): node tools/build-sw.mjs --check
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const SHIP = ['index.html', 'manifest.webmanifest', 'assets', 'src', 'vendor/three.min.js', 'vendor/media.min.js'];
const SKIP = /(\.LICENSE|COPYING|README\.md|\.DS_Store)$/;
const files = [];
const walk = (p) => {
  const st = statSync(join(root, p));
  if (st.isDirectory()) for (const n of readdirSync(join(root, p)).sort()) walk(join(p, n));
  else if (!SKIP.test(p)) files.push(p.split('\\').join('/'));
};
for (const p of SHIP) walk(p);
const list = {};
const all = createHash('sha256');
for (const f of files) {
  const bytes = readFileSync(join(root, f));
  list[f] = createHash('sha256').update(bytes).digest('hex');
  all.update(f).update(list[f]);
}
const version = all.digest('hex').slice(0, 12);
const src = readFileSync(join(root, 'tools/sw.template.js'), 'utf8')
  .replace('__VERSION__', () => version)
  .replace('__FILES__', () => JSON.stringify(list, null, 2));
if (src.includes('__FILES__') || src.includes('__VERSION__')) throw new Error('template placeholders left in sw.js');
if (process.argv.includes('--check')) {
  const current = readFileSync(join(root, 'sw.js'), 'utf8');
  if (current !== src) { console.error('sw.js is out of date: run node tools/build-sw.mjs'); process.exit(1); }
  console.log(`sw.js is current (spanda-${version})`);
} else {
  writeFileSync(join(root, 'sw.js'), src);
  console.log(`sw.js: ${files.length} files, cache spanda-${version}`);
}
