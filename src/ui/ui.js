// Builds the interface and routes app events to its parts.

import { h, icon } from './dom.js';
import { topbar } from './topbar.js';
import { overlay } from './overlay.js';
import { measbar } from './measbar.js';
import { panel } from './panel.js';
import { drawer } from './drawer.js';
import { connectDialog, helpDialog } from './dialogs.js';
import { paletteFor } from '../render/palettes.js';

export class UI {
  constructor(app) {
    this.app = app;
    this.activeCh = 0;
  }

  /** @param {HTMLElement} root */
  mount(root) {
    const app = this.app;
    this.top = topbar(app);
    this.canvas = h('canvas', { 'aria-label': 'Oscilloscope display', role: 'img' });
    this.canvas3d = h('canvas.gl3d', { 'aria-label': '3D view', role: 'img', hidden: true });
    this.overlay = overlay(app);
    this.meas = measbar(app);
    this.stage = h('main.stage', null, this.canvas, this.canvas3d, this.overlay.el, this.meas.el);
    this.panel = panel(app);
    this.drawer = drawer(app);
    root.append(this.top.el, this.stage, this.panel.el);
    document.body.append(this.drawer.el);
    // on phones the display modes sit on the display; the layout follows rotation and window resizes
    const small = window.matchMedia('(max-width: 760px)');
    const anchor = this.top.modebar.previousSibling;
    const place = () => {
      if (small.matches) this.stage.append(this.top.modebar);
      else if (anchor) anchor.after(this.top.modebar);
      this.panel.el.classList.remove('sheet-open');
      requestAnimationFrame(() => { app.resize(); this.overlay.layout(); });
    };
    if (small.matches) this.stage.append(this.top.modebar);
    small.addEventListener('change', place);
    this.stage.addEventListener('pointerdown', () => this.panel.el.classList.remove('sheet-open'));
    // files dropped anywhere on the page open in Osscie, never as a page of their own
    window.addEventListener('dragover', (e) => { e.preventDefault(); });
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      if (document.querySelector('dialog[open]')) return;
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) app.openDropped(f);
    });
    this.applyTheme();
  }

  /** Mirrors the palette into CSS variables. */
  applyTheme() {
    const s = this.app.store.get();
    const p = paletteFor(s);
    const r = document.documentElement.style;
    r.setProperty('--accent', p.accent);
    ['--ch1', '--ch2', '--ch3', '--ch4', '--math', '--ref'].forEach((v, i) => r.setProperty(v, p.traces[i]));
    r.setProperty('--bg', p.bg);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', p.bg);
    document.body.classList.toggle('reduce-motion', s.ui.motion === 'reduce');
  }

  onSettings(changes) {
    const s = this.app.store.get();
    if (changes.some((c) => c.path === 'disp.palette' || c.path.startsWith('disp.colors') || c.path === 'ui.motion')) this.applyTheme();
    this.top.setMode(s.mode);
    this.top.setRun(s.run, s.trig.mode === 'single' && s.run);
    this.canvas.hidden = s.mode === '3d';
    this.canvas3d.hidden = s.mode !== '3d';
    this.panel.build();
    this.overlay.layout();
  }

  onSource() {
    const src = this.app.sources;
    this.top.setSource(src.info, src.state);
    this.panel.build();
    this.overlay.layout();
  }

  onFrame(frame) {
    this.overlay.onFrame(frame);
    if (frame.meas) this.meas.update(frame.meas);
  }

  openConnect() { connectDialog(this.app); }
  openHelp(tab = 0, focus) { helpDialog(this.app, tab, focus); }
  async openExport(tab, sessionId) {
    const { exportDialog } = await import('../export/dialog.js');
    exportDialog(this.app, tab, sessionId);
  }

  toggleDrawer() { this.drawer.toggle(); }
  openDrawer(focusNote) { this.drawer.open(focusNote); }

  togglePanel() {
    const small = window.matchMedia('(max-width: 760px)').matches;
    if (small) this.panel.el.classList.toggle('sheet-open');
    else {
      this.panel.el.classList.toggle('collapsed');
      this.app.store.set('ui.panel', !this.panel.el.classList.contains('collapsed'));
    }
    requestAnimationFrame(() => this.app.resize());
  }

  fullscreen() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else this.stage.requestFullscreen().catch(() => {});
  }

  closeOverlays() {
    if (this.drawer.isOpen()) this.drawer.close();
    this.panel.el.classList.remove('sheet-open');
  }

  /** After a firmware upload the scope restarts under a new USB ID: ask for a second pick. */
  showReselect(model) {
    this.overlay.showHint([
      h('div', { style: { marginBottom: '10px' } }, icon('usb', 26)),
      h('div', { style: { color: 'var(--text)', fontWeight: '600', marginBottom: '6px' }, text: `The ${model} is running the open firmware.` }),
      h('div', { style: { marginBottom: '12px' }, text: 'It restarted under a new USB ID, so the browser needs you to select it once more.' }),
      h('button.btn.primary', { type: 'button', onclick: () => this.app.sources.resume() }, icon('plug-zap', 16), h('span', { text: 'Select the scope' })),
    ]);
  }

  hideHint() { this.overlay.showHint(null); }
}
