// Top bar: brand, source chip, run/stop/single/auto-set, display modes, session, export, menu.

import { h, icon, svg, clock } from './dom.js';

export const MODE_LIST = [
  { value: 'yt', label: 'Time', icon: 'activity', title: 'Time (Y-T)' },
  { value: 'xy', label: 'XY', icon: 'infinity', title: 'XY: CH1 against CH2' },
  { value: 'ring', label: 'Ring', icon: 'circle-dot', title: 'Ring: each cycle around a circle' },
  { value: 'fft', label: 'Spectrum', icon: 'chart-column', title: 'Spectrum (FFT)' },
  { value: 'waterfall', label: 'Waterfall', icon: 'audio-lines', title: 'Waterfall (spectrogram)' },
  { value: '3d', label: '3D', icon: 'box', title: '3D view' },
];

/** The brand mark: a 3:2 Lissajous figure. */
export function brandMark() {
  let d = '';
  for (let i = 0; i <= 160; i++) {
    const t = (i / 160) * 2 * Math.PI;
    const x = 15 + 11.5 * Math.sin(3 * t + Math.PI / 2), y = 15 + 11.5 * Math.sin(2 * t);
    d += `${i ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)}`;
  }
  return svg('svg', { class: 'brand-mark', viewBox: '0 0 30 30', 'aria-hidden': 'true' }, svg('path', { d }));
}

/**
 * @param {any} app
 */
export function topbar(app) {
  const chipDot = h('span.dot.idle');
  const chipText = h('span.chip-text', { text: 'No source' });
  const chipSub = h('span.chip-sub');
  const chip = h('button.chip', { type: 'button', title: 'Choose an input', 'aria-label': 'Choose an input', onclick: () => app.ui.openConnect() },
    chipDot, chipText, chipSub, icon('chevron-down', 14));

  const runLabel = h('span.run-label', { text: 'Run' });
  const runIcon = h('span');
  const run = h('button.btn.run', { type: 'button', title: 'Run or stop (Space)', onclick: () => app.toggleRun() }, runIcon, runLabel);
  const single = h('button.btn.icon-only.hide-small', { type: 'button', title: 'Single capture (S)', 'aria-label': 'Single capture', onclick: () => app.single() }, icon('step-forward'));
  const auto = h('button.btn.icon-only', { type: 'button', title: 'Auto-set (A)', 'aria-label': 'Auto-set', onclick: () => app.autoset() }, icon('wand-sparkles'));

  const modeButtons = MODE_LIST.map((m) => h('button', {
    type: 'button', title: m.title, 'aria-label': m.title, onclick: () => app.store.set('mode', m.value),
  }, icon(m.icon, 16), h('span', { text: m.label })));
  const modes = h('div.modes', { role: 'group', 'aria-label': 'Display mode' }, modeButtons);
  const modebar = h('div.modebar', null, modes);

  const recDot = h('span.rec-dot');
  const sessionClock = h('span.hide-small', { text: '0:00' });
  const sessionBtn = h('button.btn.rec', { type: 'button', title: 'Session log (L)', 'aria-label': 'Session log', onclick: () => app.ui.toggleDrawer() },
    recDot, icon('notebook-pen', 16), sessionClock);
  const exportBtn = h('button.btn.primary', { type: 'button', title: 'Export (E)', 'aria-label': 'Export', onclick: () => app.ui.openExport() },
    icon('download', 16), h('span.hide-small', { text: 'Export' }));
  const panelBtn = h('button.btn.icon-only', { type: 'button', title: 'Controls (P)', 'aria-label': 'Show or hide controls', onclick: () => app.ui.togglePanel() }, icon('sliders-horizontal'));
  const helpBtn = h('button.btn.icon-only.ghost.hide-small', { type: 'button', title: 'Help and setup (?)', 'aria-label': 'Help', onclick: () => app.ui.openHelp() }, icon('circle-help'));

  const el = h('header.topbar', null,
    h('div.brand', null, brandMark(), h('span.brand-name', { text: 'Spanda' }), h('span.brand-sub.hide-medium', { text: 'oscilloscope' })),
    chip,
    h('div.top-group', null, run, single, auto),
    h('div.spacer'),
    modebar,
    h('div.spacer'),
    h('div.top-group', null, sessionBtn, exportBtn, panelBtn, helpBtn));

  return {
    el, modebar,
    setMode(mode) {
      MODE_LIST.forEach((m, i) => {
        modeButtons[i].classList.toggle('on', m.value === mode);
        modeButtons[i].setAttribute('aria-pressed', String(m.value === mode));
      });
    },
    setRun(running, singleArmed) {
      run.classList.toggle('stopped', !running);
      runIcon.replaceChildren(icon(running ? 'pause' : 'play', 16));
      runLabel.textContent = running ? (singleArmed ? 'Armed' : 'Stop') : 'Run';
      run.title = running ? 'Stop (Space)' : 'Run (Space)';
    },
    setSource(info, state) {
      chipDot.className = `dot ${state === 'live' ? '' : state === 'connecting' ? 'warn' : 'idle'}`;
      chipText.textContent = info ? info.label : state === 'connecting' ? 'Connecting…' : 'No source';
      chipSub.textContent = info && info.detail ? info.detail.split(' · ')[0] : '';
    },
    setSession(ms, recording) {
      sessionClock.textContent = clock(ms);
      sessionBtn.classList.toggle('on', !!recording);
      sessionBtn.title = recording ? 'Session log (recording the signal)' : 'Session log (L)';
    },
  };
}
