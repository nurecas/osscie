// Developer check: demo source -> engine -> phosphor display, no UI. ?preset=showcase|lissajous|art|glitch|am|pulses|noisy
import { Store } from '../../src/app/store.js';
import { SETTINGS } from '../../src/app/schema.js';
import { Engine } from '../../src/engine/engine.js';
import { DemoSource, DEMO_PRESETS } from '../../src/sources/demo.js';
import { Scope } from '../../src/render/scope.js';
import { toCoreConfig } from '../../src/app/coreconfig.js';

const q = new URLSearchParams(location.search);
const preset = DEMO_PRESETS[q.get('preset') || 'showcase'];
const store = new Store(SETTINGS);
store.patch({ sources: { demo: { preset: q.get('preset') || 'showcase', ch: preset.ch } } }, 'dev');
store.patch(preset.view, 'dev');
if (q.get('mode')) store.set('mode', q.get('mode'));
if (q.get('palette')) store.set('disp.palette', q.get('palette'));
const canvas = document.getElementById('c');
const scope = new Scope(canvas);
const engine = new Engine();
const demo = new DemoSource(() => store.get('sources.demo'));
const apply = () => { scope.setSettings(store.get()); engine.configure(toCoreConfig(store.get(), scope)); };
const resize = () => { scope.resize(innerWidth, innerHeight, devicePixelRatio); apply(); };
addEventListener('resize', resize);
resize();
store.subscribe(apply);
demo.start((b) => engine.push(b));
let last = performance.now();
window.__frames = 0;
async function loop(now) {
  const frame = await engine.pull(Date.now());
  const t = performance.now();
  scope.draw(frame, (t - last) / 1000, t / 1000);
  last = t;
  window.__frames++;
  window.__lastFrame = { sweeps: frame.sweeps && frame.sweeps.length, meas: frame.meas && frame.meas.ch[0] && frame.meas.ch[0].freq };
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);
