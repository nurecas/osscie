// Developer check for the 3D view. ?view=history|spectrum|tunnel&preset=...
import { Store } from '../../src/app/store.js';
import { SETTINGS } from '../../src/app/schema.js';
import { Engine } from '../../src/engine/engine.js';
import { DemoSource, DEMO_PRESETS } from '../../src/sources/demo.js';
import { Three3D } from '../../src/render/three3d.js';
import { toCoreConfig } from '../../src/app/coreconfig.js';

const q = new URLSearchParams(location.search);
const name = q.get('preset') || 'showcase';
const preset = DEMO_PRESETS[name];
const store = new Store(SETTINGS);
store.patch({ sources: { demo: { preset: name, ch: preset.ch } } }, 'dev');
store.patch(preset.view, 'dev');
store.patch({ mode: '3d', three: { view: q.get('view') || 'history' } }, 'dev');
const canvas = document.getElementById('c');
const view = new Three3D(canvas);
const engine = new Engine();
const demo = new DemoSource(() => store.get('sources.demo'));
await view.init();
const apply = () => { view.setSettings(store.get()); engine.configure(toCoreConfig(store.get(), { grid: { w: 900 }, dpr: 1 })); };
const resize = () => { view.resize(innerWidth, innerHeight, devicePixelRatio); apply(); };
addEventListener('resize', resize);
resize();
demo.start((b) => engine.push(b));
let last = performance.now();
window.__frames = 0;
async function loop() {
  const frame = await engine.pull(Date.now());
  const t = performance.now();
  view.draw(frame, (t - last) / 1000);
  last = t;
  window.__frames++;
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);
