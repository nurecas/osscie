import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SETTINGS, validate, defaults, specAt } from '../../src/app/schema.js';
import { Store, diff } from '../../src/app/store.js';

test('schema: defaults are valid and stable', () => {
  const d = defaults(SETTINGS);
  assert.deepEqual(validate(SETTINGS, d), d);
  assert.equal(d.ch.length, 4);
  assert.equal(d.ch[0].on, true);
  assert.equal(d.ch[2].on, false);
  assert.deepEqual(d.meas.items, ['vpp', 'freq', 'rms']);
});

test('schema: hostile input is coerced, clamped or dropped', () => {
  const evil = JSON.parse(`{
    "__proto__": {"polluted": true},
    "constructor": {"prototype": {"polluted": true}},
    "mode": "<img src=x onerror=alert(1)>",
    "run": "yes",
    "ch": [{"vdiv": -5, "offset": 1e99, "on": 1, "__proto__": {"x": 1}}, "nope", null, {"vdiv": "0.2"}],
    "time": {"tdiv": "Infinity", "pos": 7},
    "meas": {"items": ["vpp", "rm -rf", "freq", 3, "duty", "rise", "fall", "rms", "mean", "amp", "vmax", "vmin", "period", "acrms"]},
    "disp": {"palette": "toString", "persist": "NaN"},
    "extra": {"deep": {"deeper": 1}}
  }`);
  const v = validate(SETTINGS, evil);
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.getPrototypeOf(v), Object.prototype);
  assert.equal(v.mode, 'yt');
  assert.equal(v.run, true);
  assert.equal(v.ch[0].vdiv, 1e-4);
  assert.equal(v.ch[0].offset, 1e4);
  assert.equal(v.ch[0].on, true, 'non-boolean falls back to the default');
  assert.equal(v.ch[1].vdiv, 0.5);
  assert.equal(v.ch[3].vdiv, 0.2, 'numeric strings are accepted');
  assert.equal(v.time.tdiv, 1e-3);
  assert.equal(v.time.pos, 1);
  assert.equal(v.disp.palette, 'gold');
  assert.equal(v.meas.items.length, 12);
  assert.deepEqual(v.meas.items.slice(0, 4), ['vpp', 'vpp', 'freq', 'vpp']);
  assert.equal('extra' in v, false);
  assert.equal(Object.hasOwn(v.ch[0], 'x'), false);
});

test('schema: specAt resolves dotted paths', () => {
  assert.equal(specAt(SETTINGS, 'ch.1.vdiv').t, 'num');
  assert.equal(specAt(SETTINGS, 'sources.hantek.gain.0').t, 'enum');
  assert.equal(specAt(SETTINGS, 'nope.path'), null);
  assert.equal(specAt(SETTINGS, '__proto__'), null);
});

test('store: set, patch, replace and change lists', () => {
  const s = new Store(SETTINGS);
  const seen = [];
  s.subscribe((changes, origin) => seen.push({ changes, origin }));
  s.set('ch.0.vdiv', 0.2);
  assert.equal(s.get('ch.0.vdiv'), 0.2);
  assert.deepEqual(seen[0].changes, [{ path: 'ch.0.vdiv', value: 0.2, prev: 0.5 }]);
  s.set('ch.0.vdiv', 0.2); // no change, no event
  assert.equal(seen.length, 1);
  s.patch({ time: { tdiv: 2e-3 }, trig: { level: 0.25 } }, 'autoset');
  assert.equal(seen[1].origin, 'autoset');
  assert.deepEqual(seen[1].changes.map((c) => c.path).sort(), ['time.tdiv', 'trig.level']);
  s.patch({ ch: [{ offset: 1 }] });
  assert.equal(s.get('ch.0.offset'), 1);
  assert.equal(s.get('ch.0.vdiv'), 0.2, 'patch merges');
  s.set('meas.items', ['duty']);
  assert.deepEqual(s.get('meas.items'), ['duty']);
  assert.throws(() => s.set('nope', 1));
  s.replace({ mode: 'xy' });
  assert.equal(s.get('mode'), 'xy');
  assert.equal(s.get('ch.0.vdiv'), 0.5, 'replace resets to defaults');
});

test('store: diff reports leaf changes', () => {
  const a = { x: 1, y: { z: [1, 2] }, w: [{ q: 1 }] };
  const b = { x: 1, y: { z: [1, 3] }, w: [{ q: 2 }] };
  assert.deepEqual(diff(a, b).map((c) => c.path), ['y.z', 'w.0.q']);
});

test('store: patch replaces variable-length lists whole', () => {
  const st = new Store(SETTINGS, {});
  st.patch({ meas: { items: ['vpp'] } });
  assert.deepEqual(st.get('meas.items'), ['vpp']);
  st.patch({ meas: { items: ['vpp', 'freq', 'rms', 'duty', 'rise'] } });
  assert.deepEqual(st.get('meas.items'), ['vpp', 'freq', 'rms', 'duty', 'rise']);
  st.patch({ ch: [{ vdiv: 0.2 }] });
  assert.equal(st.get('ch.0.vdiv'), 0.2);
  assert.equal(st.get('ch.1.vdiv'), defaults(SETTINGS).ch[1].vdiv, 'tuples still merge per item');
});

test('high-voltage probes and custom colours validate', async () => {
  const { VDIV_STEPS } = await import('../../src/engine/units.js');
  const { withColors, palette } = await import('../../src/render/palettes.js');
  const v = validate(SETTINGS, { ch: [{ probe: 1000, vdiv: 1000 }, { probe: 3 }], disp: { colors: ['#00FF00', 'red', '#12345', '', '<b>', '#abcdef'] } });
  assert.equal(v.ch[0].probe, 1000);
  assert.equal(v.ch[0].vdiv, 1000);
  assert.equal(v.ch[1].probe, 1, 'only the listed probe factors');
  assert.deepEqual(v.disp.colors, ['#00FF00', '', '', '', '', '#abcdef'], 'only #rrggbb colours');
  assert.equal(VDIV_STEPS.at(-1), 1000);
  const p = withColors(palette('gold'), v.disp.colors);
  assert.equal(p.traces[0], '#00ff00');
  assert.equal(p.traces[1], palette('gold').traces[1], 'empty keeps the palette colour');
  assert.equal(p.traces[5], '#abcdef');
});
