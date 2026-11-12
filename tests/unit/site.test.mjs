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
    for (const d of ["default-src 'self'", "script-src 'self'", "object-src 'none'", "base-uri 'none'", "require-trusted-types-for 'script'", 'trusted-types osscie']) {
      assert.ok(csp.includes(d), `${page}: ${d}`);
    }
    assert.ok(!/unsafe-|data:|\*/.test(csp), `${page}: no unsafe sources, data: or wildcards`);
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), `${page}: no inline scripts`);
  }
});

test('osscie.html is built from the current sources (run node tools/build-single.mjs after changes)', () => {
  const out = execFileSync(process.execPath, [`${root}tools/build-single.mjs`, '--check'], { encoding: 'utf8' });
  assert.match(out, /current/);
});

test('osscie.html allows exactly its own inline script and style', async () => {
  const { createHash } = await import('node:crypto');
  const html = readFileSync(`${root}osscie.html`, 'utf8');
  const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  assert.ok(!/unsafe-|\*/.test(csp), 'no unsafe sources or wildcards');
  for (const d of ["default-src 'none'", "object-src 'none'", "base-uri 'none'", "require-trusted-types-for 'script'", 'trusted-types osscie']) {
    assert.ok(csp.includes(d), d);
  }
  const hash = (t) => `'sha256-${createHash('sha256').update(t, 'utf8').digest('base64')}'`;
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)];
  const styles = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)];
  assert.equal(scripts.length, 1);
  assert.equal(styles.length, 1);
  assert.ok(csp.includes(`script-src ${hash(scripts[0][1])}`), 'the script hash matches');
  assert.ok(csp.includes(`style-src ${hash(styles[0][1])}`), 'the style hash matches');
});
