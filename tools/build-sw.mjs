// Writes sw.js: the offline app shell list and a cache name derived from the files' contents.
// Run after changing any shipped file: node tools/build-sw.mjs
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
const hash = createHash('sha256');
for (const f of files) hash.update(f).update(readFileSync(join(root, f)));
const version = hash.digest('hex').slice(0, 12);
const src = readFileSync(join(root, 'tools/sw.template.js'), 'utf8')
  .replace('__VERSION__', () => version)
  .replace('__FILES__', () => JSON.stringify(['./', ...files], null, 2));
if (src.includes('__FILES__') || src.includes('__VERSION__')) throw new Error('template placeholders left in sw.js');
writeFileSync(join(root, 'sw.js'), src);
console.log(`sw.js: ${files.length} files, cache spanda-${version}`);
