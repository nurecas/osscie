// The static site itself: the offline file list is current, and the page's security policy is strict.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const root = new URL('../..', import.meta.url).pathname;

test('sw.js matches the shipped files (run node tools/build-sw.mjs after changes)', () => {
  const out = execFileSync(process.execPath, [`${root}tools/build-sw.mjs`, '--check'], { encoding: 'utf8' });
  assert.match(out, /current/);
});

test('every page carries a strict content security policy with Trusted Types', () => {
  for (const page of ['index.html', 'tools/dev/render.html', 'tools/dev/render3d.html']) {
    const html = readFileSync(`${root}${page}`, 'utf8');
    const m = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/);
    assert.ok(m, `${page} has a CSP`);
    const csp = m[1];
    for (const d of ["default-src 'self'", "script-src 'self'", "object-src 'none'", "base-uri 'none'", "require-trusted-types-for 'script'", 'trusted-types spanda']) {
      assert.ok(csp.includes(d), `${page}: ${d}`);
    }
    assert.ok(!/unsafe-|data:|\*/.test(csp), `${page}: no unsafe sources, data: or wildcards`);
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), `${page}: no inline scripts`);
  }
});
