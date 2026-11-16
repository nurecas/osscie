// The application controller: settings, engine, display, inputs, session and interface.

import { Store } from './store.js';
import { SETTINGS, PRESET_KEYS, specAt, validate } from './schema.js';
import { toCoreConfig } from './coreconfig.js';
import { detect } from './capabilities.js';
import { Sources } from './sources.js';
import { Engine } from '../engine/engine.js';
import { MATH } from '../engine/core.js';
import { Scope } from '../render/scope.js';
import { Session } from '../session/session.js';
import { Recorder } from '../session/recorder.js';
import { UI } from '../ui/ui.js';
import { Binder } from '../ui/controls.js';
import { bindKeys } from '../ui/keys.js';
import { toast } from '../ui/toast.js';
import { debounce } from '../ui/dom.js';
import { DEMO_PRESETS } from '../sources/demo.js';
import { scriptURL } from './trust.js';
import { serviceWorkerURL } from './assets.js';
import { shouldWelcome, tour } from '../ui/tour.js';

export const VERSION = '1.0.0';
const SETTINGS_STORE = 'osscie.settings.v1';

/** Settings a demo preset resets before applying its own view. */
const BASE_VIEW = {
  disp: { grading: false, persist: 0.12, infinite: false }, acq: { avg: 1 }, math: { on: false },
  ch: [{ on: true, offset: 0, invert: false, ac: false, bwl: 0, probe: 1 }, { on: true, offset: 0, invert: false, ac: false, bwl: 0, probe: 1 }],
  time: { pos: 0.5, roll: 'auto' }, trig: { mode: 'auto', edge: 'rise', holdoff: 0 },
  fft: { logf: true, fmax: 0, top: 10, range: 120 },
};

function deepMerge(a, b) {
  if (Array.isArray(a) && Array.isArray(b)) return a.map((v, i) => (i < b.length && b[i] !== undefined ? deepMerge(v, b[i]) : v));
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(b)) {
    const o = { ...a };
    for (const k of Object.keys(b)) o[k] = k in a ? deepMerge(a[k], b[k]) : b[k];
    return o;
  }
  return b === undefined ? a : b;
}

export class App {
  /** @param {HTMLElement} root */
  constructor(root) {
    this.root = root;
    this.version = VERSION;
    this.lastT = performance.now();
    this.pulling = false;
    this.three = null;
    this.thumbWaiters = [];
  }

  async start() {
    this.caps = detect();
    if (!this.caps.webgl2) throw new Error('This browser has no WebGL 2, which the display needs. Try a current Chrome, Edge, Firefox or Safari.');
    const saved = this.loadSettings();
    this.firstRun = !saved || !Object.keys(saved).length;
    this.store = new Store(SETTINGS, saved);
    this.store.state.run = true;
    this.binder = new Binder(this.store);
    this.engine = new Engine();
    let errAt = -Infinity;
    this.engine.onerror = (m) => {
      if (performance.now() - errAt < 5000) return; // one message, not one per block
      errAt = performance.now();
      toast(`Signal engine: ${m}`, { kind: 'err' });
    };
    this.sources = new Sources(this);
    this.session = new Session(this);
    await this.session.open();
    this.ui = new UI(this);
    this.ui.mount(this.root);
    this.scope = new Scope(this.ui.canvas);
    this.save = debounce(() => this.saveSettings(), 500);
    this.store.subscribe((changes, origin) => this.onChanges(changes, origin));
    this.applyAll();
    new ResizeObserver(() => this.resize()).observe(this.ui.stage);
    this.resize();
    this.ui.onSettings([]);
    bindKeys(this);
    if (!this.store.get('ui.panel') && !window.matchMedia('(max-width: 760px)').matches) this.ui.panel.el.classList.add('collapsed');
    await this.sources.connect('demo');
    if (this.firstRun) this.applyDemoPreset('showcase');
    const linked = /^#s=/.test(location.hash);
    this.readShareLink();
    requestAnimationFrame((t) => this.loop(t));
    // The first visit opens a short tour once the display runs; a visit through a shared link shows the shared
    // view first, and the tour waits for the next visit.
    if (shouldWelcome() && !linked) setTimeout(() => { if (!document.querySelector('dialog[open]')) tour(); }, 900);
    const boot = document.getElementById('boot');
    if (boot) { boot.classList.add('gone'); setTimeout(() => boot.remove(), 700); }
    const sw = serviceWorkerURL();
    if (sw && 'serviceWorker' in navigator && location.protocol === 'https:') {
      navigator.serviceWorker.register(scriptURL(sw)).catch(() => {});
    }
    if (!this.session.ok) toast('This browser is not keeping sessions (storage is unavailable), so the log lasts until you close the tab.', { kind: 'warn' });
    window.addEventListener('beforeunload', () => this.saveSettings());
    window.addEventListener('hashchange', () => this.readShareLink()); // a share link pasted into this tab
    return this;
  }

  loadSettings() {
    try {
      const raw = localStorage.getItem(SETTINGS_STORE);
      return raw && raw.length < 200000 ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  }

  saveSettings() {
    try {
      const s = this.store.snapshot();
      delete s.run;
      localStorage.setItem(SETTINGS_STORE, JSON.stringify(s));
    } catch { /* storage full or blocked */ }
  }

  resize() {
    const r = this.ui.stage.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.scope.resize(r.width, r.height, dpr);
    if (this.three) this.three.resize(r.width, r.height, dpr);
    this.engine.configure(toCoreConfig(this.store.get(), this.scope));
    this.ui.overlay.layout();
  }

  applyAll() {
    const s = this.store.get();
    this.scope.setSettings(s);
    if (this.three) this.three.setSettings(s);
    this.engine.configure(toCoreConfig(s, this.scope));
  }

  onChanges(changes, origin) {
    this.applyAll();
    const paths = changes.map((c) => c.path);
    if (paths.includes('mode')) this.onMode();
    if (origin === 'user' && paths.some((p) => p.startsWith('sources.hantek.gain')) && this.store.get('sources.hantek.autoRange')) {
      // a range chosen by hand stays: auto range would undo it
      this.store.set('sources.hantek.autoRange', false, 'auto range');
      toast('Auto range is off, so the range you chose stays. Turn it back on under Input.');
    }
    if (paths.some((p) => p.startsWith('sources.'))) this.sources.configure();
    if (paths.includes('time.tdiv') && this.sources.current && this.sources.current.kind === 'usb') this.sources.configure();
    if (paths.some((p) => /^(ch\.\d\.(vdiv|offset)|time\.|mode|fft\.)/.test(p))) this.engine.clear();
    this.ui.onSettings(changes);
    this.session.settingsChanged(changes, origin);
    this.save();
  }

  async onMode() {
    const s = this.store.get();
    if (s.mode === '3d' && !this.three) {
      try {
        const { Three3D } = await import('../render/three3d.js');
        const t = new Three3D(this.ui.canvas3d);
        await t.init();
        this.three = t;
        this.resize();
        this.three.setSettings(this.store.get());
      } catch (err) {
        toast(`The 3D view could not start: ${err.message || err}`, { kind: 'err' });
        this.store.set('mode', 'yt');
      }
    }
  }

  loop(now) {
    requestAnimationFrame((t) => this.loop(t));
    if (this.pulling || document.hidden) return;
    this.pulling = true;
    this.engine.pull(performance.now()).then((frame) => {
      this.pulling = false;
      this.frame(frame, now);
    }, () => { this.pulling = false; });
  }

  frame(frame, now) {
    const dt = Math.min(0.25, Math.max(0, (now - this.lastT) / 1000));
    this.lastT = now;
    const s = this.store.get();
    if (s.mode === '3d') { if (this.three) this.three.draw(frame, dt); } else this.scope.draw(frame, dt, now / 1000);
    if (this.thumbWaiters.length) this.takeThumbs();
    if (frame.meas) this.lastMeas = frame.meas;
    this.ui.onFrame(frame);
    this.session.onFrame(frame);
    this.ui.top.setSession(this.session.elapsed, this.session.rec && this.session.rec.on);
    if (frame.status.singleDone) this.onSingleDone();
    if (this.liveRec) this.liveRec.frame();
  }

  // ---- actions ----

  toggleRun() {
    const s = this.store.get();
    if (!s.run && s.trig.mode === 'single') { this.single(); return; }
    this.store.set('run', !s.run);
  }

  single() {
    const s = this.store.get();
    const roll = s.time.roll === 'on' || (s.time.roll === 'auto' && s.time.tdiv >= 0.1);
    const triggered = (s.mode === 'yt' && !roll) || (s.mode === 'ring' && s.ring.lock === 'trigger') || (s.mode === '3d' && s.three.view === 'history');
    if (!triggered) {
      // XY, spectra, strobe and roll have no trigger to wait for: Single holds what is on screen now
      this.store.set('run', false, 'single');
      this.onSingleDone('Holding this moment. Press Run to go on.', 'Single capture (held)');
      return;
    }
    this.store.patch({ trig: { mode: 'single' }, run: true }, 'single');
    this.engine.arm();
    this.session.log('capture', 'Armed a single capture');
  }

  async onSingleDone(message = 'Captured one sweep. Press Run or Single to go again.', why = 'Single capture') {
    this.store.set('run', false, 'single');
    toast(message, { kind: 'ok' });
    const [snap, thumb] = await Promise.all([this.engine.snapshot(), this.thumbnail()]);
    this.session.capture(snap, thumb, why);
  }

  /** Auto-set: scales, timebase and trigger from the signal (parts limits it, e.g. ['trig']). */
  async autoset(parts) {
    const keepSrc = parts && parts.includes('trig') ? this.store.get('trig.src') : undefined;
    const r = await this.engine.autoset(keepSrc);
    if (!r) { toast('No signal to set up from yet.'); return; }
    const s = this.store.get();
    const n = this.sources.info ? this.sources.info.channels || 2 : 2;
    const patch = {};
    if (!parts || parts.includes('trig')) patch.trig = { src: keepSrc ?? r.trig.src, level: Number(r.trig.level.toPrecision(3)), ...(parts ? {} : { mode: 'auto' }) };
    if (!parts) {
      patch.ch = s.ch.map((c, i) => (i < n && r.ch[i] ? { vdiv: r.ch[i].vdiv, offset: Number(r.ch[i].offset.toPrecision(3)) } : {}));
      if (s.mode === 'yt' || s.mode === '3d') patch.time = { tdiv: r.tdiv };
      if (s.mode === 'yt' && !s.run) patch.run = true;
    }
    this.store.patch(patch, 'autoset');
    toast(parts ? 'Trigger level set to the middle of the signal.' : 'Auto-set done.', { kind: 'ok', ms: 1800 });
  }

  async bookmark() {
    const thumb = await this.thumbnail();
    await this.session.bookmark(thumb);
    toast('Bookmarked, with a picture of the display, in the session log.', { kind: 'ok', ms: 2200 });
  }

  saveReference() {
    if (this.store.get('mode') !== 'yt') { toast('Reference traces work in the Time mode.'); return; }
    const c = this.ui.activeCh === MATH ? 0 : this.ui.activeCh || 0;
    if (this.scope.setReference(c)) { toast(`Saved CH${c + 1} as the reference trace.`, { kind: 'ok' }); this.session.log('capture', `Saved CH${c + 1} as a reference trace`); }
    else toast('No trace to save yet.');
  }

  clearReference() { this.scope.setReference(null); }

  async toggleRecording() {
    if (this.recStarting) return; // a second click while storage is checked
    if (!this.session.rec) this.session.rec = new Recorder(this.session);
    if (this.session.rec.on) { this.session.rec.stop(); toast('Recording stopped. Render it to video from Export.'); }
    else {
      if (!this.session.ok) { toast('Recording needs browser storage, which is unavailable here.', { kind: 'err' }); return; }
      this.recStarting = true;
      try { await this.session.rec.start(); } finally { this.recStarting = false; }
      toast('Recording the signal into this session.', { kind: 'ok' });
    }
  }

  applyDemoPreset(key) {
    const p = DEMO_PRESETS[key];
    if (!p) { this.store.set('sources.demo.preset', 'custom'); return; }
    const chSpec = specAt(SETTINGS, 'sources.demo.ch.0');
    this.store.patch({ sources: { demo: { preset: key, ch: p.ch.map((c) => validate(chSpec, c)) } } }, 'preset');
    this.store.patch(deepMerge(BASE_VIEW, p.view), 'preset');
    this.engine.clear();
  }

  onSourceChanged(info) {
    const n = info.channels || 2;
    const s = this.store.get();
    const patch = {};
    if (s.trig.src !== MATH && s.trig.src >= n) patch.trig = { src: 0 };
    if (info.kind !== 'demo' && info.kind !== 'replay') {
      // a fresh real input: scale it once the first samples arrive
      setTimeout(() => { if (this.sources.info === info) this.autoset(); }, 1200);
    }
    if (Object.keys(patch).length) this.store.patch(patch, 'source');
  }

  /**
   * A small JPEG of the display, taken right after the next frame is drawn (the canvas keeps no copy).
   * Resolves null when no frame comes within 4 s, e.g. while stopped on a slow GPU.
   */
  thumbnail() {
    return new Promise((resolve) => {
      const w = { resolve, taken: false };
      this.thumbWaiters.push(w);
      setTimeout(() => {
        if (w.taken) return; // the frame was captured; the encoder answers
        this.thumbWaiters = this.thumbWaiters.filter((x) => x !== w);
        resolve(null);
      }, 4000);
    });
  }

  takeThumbs() {
    const waiters = this.thumbWaiters.splice(0);
    for (const w of waiters) w.taken = true;
    const done = (b) => waiters.forEach((w) => w.resolve(b));
    try {
      const src = this.store.get('mode') === '3d' ? this.ui.canvas3d : this.ui.canvas;
      const w = 480, hgt = Math.max(1, Math.round((w * src.height) / Math.max(1, src.width)));
      const c = document.createElement('canvas');
      c.width = w; c.height = hgt;
      c.getContext('2d').drawImage(src, 0, 0, w, hgt);
      c.toBlob(done, 'image/jpeg', 0.84);
    } catch {
      done(null);
    }
  }

  /** A file dropped on the display: audio, data, or a Osscie image or preset to restore. */
  async openDropped(file) {
    const name = file.name.toLowerCase();
    if (file.type.startsWith('audio/') || /\.(wav|mp3|flac|ogg|oga|m4a|aac|opus)$/.test(name)) return this.sources.connect('file', { file });
    if (/\.(csv|tsv|txt)$/.test(name)) return this.sources.connect('data', { file });
    if (file.type === 'image/png' || name.endsWith('.png') || name.endsWith('.json')) {
      const { readSettingsFromFile } = await import('../export/presets.js');
      try {
        const settings = await readSettingsFromFile(file);
        if (!settings) { toast('That file holds no Osscie settings.'); return undefined; }
        this.applyPreset(settings, `Settings restored from ${file.name}`);
      } catch (err) { toast(String(err.message || err), { kind: 'err' }); }
      return undefined;
    }
    toast('Drop an audio file, a CSV, or a Osscie image or preset.');
    return undefined;
  }

  /**
   * Applies untrusted preset settings: only display keys, validated by the schema. Settings that came
   * from a link or a file can be undone in one click.
   */
  applyPreset(obj, message) {
    const clean = {};
    for (const k of PRESET_KEYS) if (obj && Object.prototype.hasOwnProperty.call(obj, k)) clean[k] = obj[k];
    const before = {};
    for (const k of Object.keys(clean)) before[k] = structuredClone(this.store.get(k));
    this.store.patch(clean, 'preset');
    toast(message || 'Preset applied.', {
      kind: 'ok', ms: 10000,
      action: { label: 'Undo', run: () => { this.store.patch(before, 'preset'); toast('Settings put back.'); } },
    });
  }

  async readShareLink() {
    const m = location.hash.match(/^#s=([A-Za-z0-9_-]{1,8000})$/);
    if (!m) return;
    try {
      const { decodeShare } = await import('../export/presets.js');
      const obj = await decodeShare(m[1]);
      this.applyPreset(obj, 'Settings loaded from the shared link.');
    } catch {
      toast('The shared link could not be read.', { kind: 'warn' });
    }
    history.replaceState(null, '', location.pathname + location.search);
  }
}
