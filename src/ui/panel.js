// The control panel: source, channels, timebase and trigger, display, measure and cursors.

import { h } from './dom.js';
import { row, segmented, toggle, select, stepper, slider, numberField, button, section } from './controls.js';
import { VDIV_STEPS, TDIV_STEPS, formatSI } from '../engine/units.js';
import { MATH } from '../engine/core.js';
import { PALETTE_KEYS, PALETTE_NAMES, palette, paletteFor } from '../render/palettes.js';
import { confirmHighVoltage } from './safety.js';
import { MEAS_KEYS, WAVES, BAUDS, PROBE_FACTORS, HV_PROBE } from '../app/schema.js';
import { MEAS_INFO } from './measbar.js';
import { DEMO_PRESETS } from '../sources/demo.js';
import { GAINS, ALL_RATES, SOFT_RATES, CAL_OUT } from '../sources/hantekProtocol.js';
import { AudioInputSource } from '../sources/audio.js';
import { toast } from './toast.js';

const PROBES = PROBE_FACTORS.map((v) => ({ value: v, label: v > HV_PROBE ? `×${v} · high voltage` : `×${v}` }));
const COLOR_NAMES = ['CH1', 'CH2', 'CH3', 'CH4', 'Math', 'Reference'];
const BWL = [{ value: 0, label: 'Full' }, { value: 20e3, label: '20 kHz' }, { value: 200e3, label: '200 kHz' }, { value: 2e6, label: '2 MHz' }, { value: 20e6, label: '20 MHz' }];
const AVG = [1, 2, 4, 8, 16, 32, 64, 128].map((v) => ({ value: v, label: v === 1 ? 'Off' : `${v} sweeps` }));
const WAVE_LABELS = { sine: 'Sine', square: 'Square', triangle: 'Triangle', saw: 'Sawtooth', pulse: 'Pulse', noise: 'Noise', am: 'AM', fm: 'FM', chirp: 'Chirp', ringing: 'Ringing square', glitch: 'Square with glitch', heart: 'Heartbeat', art: 'Torus knot (XY art)', off: 'Off' };

export function panel(app) {
  const b = app.binder;
  const el = h('aside.panel', { 'aria-label': 'Controls' });
  let built = '';
  const closed = new Set(['measure']);

  const chOptions = (n, withMath) => {
    const o = [];
    for (let c = 0; c < n; c++) o.push({ value: c, label: `CH${c + 1}` });
    if (withMath) o.push({ value: MATH, label: 'Math' });
    return o;
  };

  function build() {
    const s = app.store.get();
    const info = app.sources.info;
    const kind = app.sources.current ? app.sources.current.kind : 'none';
    const n = Math.max(1, Math.min(4, info ? info.channels || 2 : 2));
    const key = JSON.stringify([kind, n, s.mode, s.math.on, info && info.label]);
    if (key === built) return;
    built = key;
    b.prune();
    const keep = (k, title, ic, body, extra) => section(title, ic, body, {
      key: k, closed: closed.has(k), extra,
      onToggle: (c) => (c ? closed.add(k) : closed.delete(k)),
    });
    el.replaceChildren(
      keep('source', 'Input', 'cable', sourceBody(kind, info)),
      keep('channels', 'Channels', 'activity', channelsBody(n)),
      s.mode === 'yt' || s.mode === 'ring' || s.mode === '3d' ? keep('time', 'Timebase and trigger', 'timer', timeBody(n)) : null,
      keep('display', 'Display', 'sparkles', displayBody(s, n)),
      keep('measure', 'Measure and cursors', 'ruler', measureBody(n)),
    );
  }

  // ---------------------------------------------------------------- source
  function sourceBody(kind, info) {
    const body = [];
    if (info) {
      body.push(h('div.kv', null, h('span', { text: 'Device' }), h('b', { text: info.label }), h('span', { text: 'Details' }), h('b', { text: info.detail || '' })));
    } else {
      body.push(h('p.note', { text: 'No input is running.' }));
    }
    switch (kind) {
      case 'demo': body.push(...demoControls()); break;
      case 'audio': body.push(...audioControls()); break;
      case 'file': body.push(
        row('Sound', toggle(b, 'sources.file.audible', 'Play out loud')),
        row('Loop', toggle(b, 'sources.file.loop', 'Repeat')),
        row('Speed', slider(b, 'sources.file.speed', { min: 0.1, max: 4, log: true, format: (v) => `${v.toFixed(2)}×` })),
      ); break;
      case 'tab': body.push(h('p.note', { text: 'Showing the sound of the tab or screen you shared. Stop sharing from the browser bar, or pick another input.' })); break;
      case 'usb': body.push(...usbControls()); break;
      case 'serial': body.push(...streamControls('serial')); break;
      case 'ble': body.push(...streamControls('ble')); break;
      default: break;
    }
    body.push(h('div.btn-row', null,
      button('Change input', 'plug-zap', () => app.ui.openConnect(), { variant: 'small' }),
      app.sources.current && kind !== 'demo' ? button('Disconnect', 'unplug', () => app.sources.disconnect(), { variant: 'small ghost' }) : null));
    return body;
  }

  function demoControls() {
    const presetSel = h('select', { 'aria-label': 'Demo preset' },
      Object.entries(DEMO_PRESETS).map(([k, p]) => h('option', { value: k, text: p.label })), h('option', { value: 'custom', text: 'Custom' }));
    b.own(presetSel, 'sources.demo.preset', (v) => { presetSel.value = v; });
    presetSel.addEventListener('change', () => app.applyDemoPreset(presetSel.value));
    const note = h('p.note');
    b.own(note, 'sources.demo.preset', (v) => { note.textContent = DEMO_PRESETS[v] ? DEMO_PRESETS[v].note : 'Your own generator settings.'; });
    const gen = [];
    for (let c = 0; c < 2; c++) {
      const p = `sources.demo.ch.${c}`;
      const card = h('div.ch-card', { style: { '--c': `var(--ch${c + 1})` } },
        h('div.ch-head', null, h('span.ch-name', { text: `Generator ${c + 1}` })),
        row('Wave', select(b, `${p}.wave`, WAVES.map((w) => ({ value: w, label: WAVE_LABELS[w] })))),
        row('Frequency', numberField(b, `${p}.freq`, { unit: 'Hz' })),
        row('Amplitude', numberField(b, `${p}.amp`, { unit: 'V' })),
        row('Offset', numberField(b, `${p}.offset`, { unit: 'V' })),
        row('Noise', numberField(b, `${p}.noise`, { unit: 'V' }), 'Gaussian noise, standard deviation'),
        row('Jitter', slider(b, `${p}.jitter`, { min: 0, max: 0.2, step: 0.001, format: (v) => `${(v * 100).toFixed(1)} %` }), 'Timing jitter as a share of the period'),
        row('Duty', slider(b, `${p}.duty`, { min: 0.01, max: 0.99, step: 0.01, format: (v) => `${Math.round(v * 100)} %` })),
        row('Modulation', numberField(b, `${p}.mod`, { unit: 'Hz' }), 'For AM, FM and chirp'),
        row('Depth', slider(b, `${p}.depth`, { min: 0, max: 1, step: 0.01, format: (v) => `${Math.round(v * 100)} %` })));
      gen.push(card);
    }
    const genWrap = h('div.sub', { hidden: true }, h('div.sub-title', { text: 'Generator' }), row('Sample rate', select(b, 'sources.demo.rate', [48000, 96000, 192000, 1000000].map((v) => ({ value: v, label: formatSI(v, 'S/s') })))), ...gen);
    const more = button('Generator settings', 'sliders-horizontal', () => { genWrap.hidden = !genWrap.hidden; }, { variant: 'small ghost' });
    // editing the generator by hand makes it a custom preset
    for (const node of gen) node.addEventListener('change', () => app.store.set('sources.demo.preset', 'custom'));
    return [row('Preset', presetSel), note, more, genWrap];
  }

  function audioControls() {
    const dev = h('select', { 'aria-label': 'Audio input device' }, h('option', { text: 'Current input' }));
    AudioInputSource.devices().then((list) => {
      if (!list.length) return;
      const cur = app.sources.info && app.sources.info.device ? app.sources.info.device.deviceId : '';
      dev.replaceChildren(...list.map((d) => h('option', { value: d.id, text: d.label })));
      if (cur) dev.value = cur;
    }).catch(() => {});
    dev.addEventListener('change', () => app.sources.connect('audio', { deviceId: dev.value }));
    return [
      row('Device', dev),
      row('CH1 full scale', numberField(b, 'sources.audio.fullScale.0', { unit: 'V' }), 'Volts that reach the top of the input range. Calibrate with a known signal.'),
      row('CH2 full scale', numberField(b, 'sources.audio.fullScale.1', { unit: 'V' })),
      row('DC block', toggle(b, 'sources.audio.dcBlock', 'Remove offset'), 'Most audio inputs block DC in hardware anyway. Turn off for DC-coupled interfaces such as the Expert Sleepers ES-8 and ES-9.'),
      row('Monitor', toggle(b, 'sources.audio.monitor', 'Hear the input'), 'Use headphones, or it may feed back.'),
      h('p.note', { text: 'Audio inputs measure sound-range signals (about 20 Hz to 20 kHz) at about ±1 V. Probe circuits through an attenuator only.' }),
    ];
  }

  function usbControls() {
    const prof = app.sources.current && app.sources.current.profile;
    const rateSel = select(b, 'sources.hantek.rate', ALL_RATES.map((hz) => ({ value: hz, label: formatSI(hz, 'S/s') + (SOFT_RATES.includes(hz) ? ' · averaged' : '') })));
    b.own(rateSel, 'sources.hantek.auto', (v) => { rateSel.disabled = v; });
    const cal = button('Calibrate zero', 'target', async () => {
      if (!confirm('Connect both probes to ground (or short them), then press OK. This measures the zero level at every range.')) return;
      try {
        await app.sources.current.calibrateZero((m) => toast(m, { ms: 1200 }));
        toast('Zero levels saved for this scope.', { kind: 'ok' });
        app.session.log('source', 'Calibrated the scope zero level');
      } catch (err) { toast(String(err.message || err), { kind: 'err' }); }
    }, { variant: 'small' });
    return [
      row('Sample rate', toggle(b, 'sources.hantek.auto', 'Follow the timebase'), 'Or choose one: 100 S/s to 48 MS/s. Below 100 kS/s the scope still samples at 100 kS/s and Osscie averages, for less noise, long windows and fine spectra; nothing faster than half the rate shows.'),
      row('', rateSel),
      row('Auto range', toggle(b, 'sources.hantek.autoRange', 'Widen when it clips'), 'Like a meter: a wider range as soon as a channel clips, a finer one when the signal is small'),
      row('CH1 range', select(b, 'sources.hantek.gain.0', GAINS.map((g) => ({ value: g.reg, label: g.label })))),
      row('CH2 range', select(b, 'sources.hantek.gain.1', GAINS.map((g) => ({ value: g.reg, label: g.label })))),
      prof && prof.coupling ? row('CH1 coupling', segmented(b, 'sources.hantek.coupling.0', [{ value: 'dc', label: 'DC' }, { value: 'ac', label: 'AC' }], { small: true })) : null,
      prof && prof.coupling ? row('CH2 coupling', segmented(b, 'sources.hantek.coupling.1', [{ value: 'dc', label: 'DC' }, { value: 'ac', label: 'AC' }], { small: true })) : null,
      row('Probe check', select(b, 'sources.hantek.cal', CAL_OUT.map((c) => ({ value: c.reg, label: c.label }))), 'Frequency of the square wave on the scope\'s calibration terminal, for compensating ×10 probes.'),
      h('div.btn-row', null, cal),
      h('p.note', { text: 'Ranges are the scope\'s own (±5 V at most); with a ×10 probe set the channel\'s probe to ×10 below. For mains and above, use an isolated high-voltage probe.' }),
    ];
  }

  function streamControls(kind) {
    const p = `sources.${kind}`;
    const stats = h('div.kv');
    const tick = () => {
      if (!stats.isConnected) return;
      const st = app.sources.current && app.sources.current.parser ? app.sources.current.parser.stats : null;
      if (st) {
        stats.replaceChildren(
          h('span', { text: 'Format' }), h('b', { text: app.sources.current.parser.mode || 'detecting…' }),
          h('span', { text: 'Frames' }), h('b', { text: String(st.frames) }),
          h('span', { text: 'Text lines' }), h('b', { text: String(st.lines) }),
          h('span', { text: 'CRC errors' }), h('b', { text: String(st.crcErrors) }));
      }
      setTimeout(tick, 1000);
    };
    setTimeout(tick, 300);
    return [
      kind === 'serial' ? row('Baud rate', select(b, `${p}.baud`, BAUDS.map((v) => ({ value: v, label: v.toLocaleString() }))), 'Native USB boards such as the Pico ignore this; USB-to-serial chips need it to match the sketch.') : null,
      row('Format', segmented(b, `${p}.format`, [{ value: 'auto', label: 'Auto' }, { value: 'binary', label: 'Frames' }, { value: 'text', label: 'Text' }], { small: true })),
      row('Text rate', numberField(b, `${p}.textRate`, { unit: 'S/s' }), '0 estimates the rate from how fast lines arrive'),
      row('Text scale', numberField(b, `${p}.scale`, { unit: 'V' }), 'Volts per unit for text values'),
      stats,
      h('p.note', null, 'Stream format: ', h('a', { href: 'docs/PROTOCOL.md', target: '_blank', rel: 'noopener', text: 'Osscie protocol' }), '. Firmware for Arduino, Pico and ESP32 is in the repository.'),
    ];
  }

  // ---------------------------------------------------------------- channels
  /** Probe attenuation; a high-voltage factor asks for the safety confirmation first. */
  function probeSelect(p, c) {
    const el = h('select', { 'aria-label': `CH${c + 1} probe attenuation` }, PROBES.map((o) => h('option', { text: o.label })));
    const show = (v) => { el.selectedIndex = Math.max(0, PROBES.findIndex((o) => o.value === v)); };
    el.addEventListener('change', () => {
      const v = PROBES[el.selectedIndex].value;
      const apply = () => app.store.set(`${p}.probe`, v);
      if (v > HV_PROBE) confirmHighVoltage(apply, () => show(app.store.get(`${p}.probe`)));
      else apply();
    });
    return b.own(el, `${p}.probe`, show);
  }

  function channelsBody(n) {
    const cards = [];
    for (let c = 0; c < n; c++) {
      const p = `ch.${c}`;
      const card = h('div.ch-card', { style: { '--c': `var(--ch${c + 1})` } },
        h('div.ch-head', null, h('span.ch-name', { text: `CH${c + 1}` }), toggle(b, `${p}.on`, '')),
        row('Volts/div', stepper(b, `${p}.vdiv`, { seq: VDIV_STEPS, unit: 'V', label: `CH${c + 1} volts per division`, min: 1e-4, max: 1000 })),
        row('Position', stepper(b, `${p}.offset`, {
          unit: 'V', label: `CH${c + 1} offset`, format: (v) => formatSI(v, 'V', 3),
          next: (v, dir) => { const vd = app.store.get(`${p}.vdiv`); return Math.round((v + dir * 0.1 * vd) / (vd / 100)) * (vd / 100); },
        })),
        row('Probe', probeSelect(p, c), 'The probe\'s attenuation, so readings show the real voltage. Above ×10 is for high-voltage probes.'),
        row('Coupling', segmented(b, `${p}.ac`, [{ value: false, label: 'DC' }, { value: true, label: 'AC' }], { small: true }), 'AC removes the steady part of the signal (1.5 Hz high-pass)'),
        row('Bandwidth', select(b, `${p}.bwl`, BWL), 'A low-pass filter that hides noise above the limit'),
        row('Invert', toggle(b, `${p}.invert`, '')));
      b.own(card, `${p}.on`, (on) => card.classList.toggle('off', !on));
      card.addEventListener('pointerdown', () => { app.ui.activeCh = c; });
      cards.push(card);
    }
    const math = h('div.ch-card', { style: { '--c': 'var(--math)' } },
      h('div.ch-head', null, h('span.ch-name', { text: 'MATH' }), toggle(b, 'math.on', '')),
      row('Operation', segmented(b, 'math.op', [{ value: 'add', label: 'A + B' }, { value: 'sub', label: 'A − B' }, { value: 'mul', label: 'A × B' }], { small: true })),
      row('A', select(b, 'math.a', chOptions(n, false))),
      row('B', select(b, 'math.b', chOptions(n, false))),
      row('Volts/div', stepper(b, 'math.vdiv', { seq: VDIV_STEPS, unit: 'V', label: 'Math volts per division' })),
      row('Position', numberField(b, 'math.offset', { unit: 'V' })));
    b.own(math, 'math.on', (on) => math.classList.toggle('off', !on));
    const ref = h('div.btn-row', null,
      button('Save reference', 'layers', () => app.saveReference(), { variant: 'small', title: 'Freeze the active channel as a grey reference trace' }),
      button('Clear', 'x', () => app.clearReference(), { variant: 'small ghost' }));
    return [...cards, math, h('div.sub', null, h('div.sub-title', { text: 'Reference trace' }), ref)];
  }

  // ---------------------------------------------------------------- time and trigger
  function timeBody(n) {
    const s = app.store.get();
    return [
      row('Time/div', stepper(b, 'time.tdiv', { seq: TDIV_STEPS, unit: 's', label: 'Time per division', min: 1e-9, max: 100 })),
      row('Trigger at', slider(b, 'time.pos', { min: 0, max: 1, step: 0.01, format: (v) => `${Math.round(v * 100)} %` }), 'Where the trigger sits across the screen'),
      row('Roll', segmented(b, 'time.roll', [{ value: 'auto', label: 'Auto' }, { value: 'on', label: 'On' }, { value: 'off', label: 'Off' }], { small: true }), 'Auto rolls from 100 ms per division'),
      h('div.sub', null,
        h('div.sub-title', { text: 'Trigger' }),
        row('Mode', segmented(b, 'trig.mode', [{ value: 'auto', label: 'Auto' }, { value: 'normal', label: 'Normal' }, { value: 'single', label: 'Single' }], { small: true }), 'Auto draws even without a trigger; Normal waits for one; Single captures once'),
        row('Source', select(b, 'trig.src', chOptions(n, s.math.on))),
        row('Edge', segmented(b, 'trig.edge', [{ value: 'rise', label: 'Rising' }, { value: 'fall', label: 'Falling' }, { value: 'any', label: 'Both' }], { small: true })),
        row('Level', numberField(b, 'trig.level', { unit: 'V' })),
        row('Noise reject', slider(b, 'trig.hyst', { min: 0, max: 2, step: 0.05, format: (v) => `${v.toFixed(2)} div` }), 'Hysteresis: the signal must swing this far to re-arm, so noise cannot re-trigger'),
        row('Holdoff', numberField(b, 'trig.holdoff', { unit: 's' }), 'Ignore triggers for this long after each one'),
        h('div.btn-row', null, button('Arm single', 'step-forward', () => app.single(), { variant: 'small' }), button('Level to 50 %', 'crosshair', () => app.autoset(['trig']), { variant: 'small ghost' }))),
      h('div.sub', null,
        h('div.sub-title', { text: 'Acquisition' }),
        row('Average', select(b, 'acq.avg', AVG), 'Averages successive sweeps: noise falls, the signal stays')),
    ];
  }

  // ---------------------------------------------------------------- display
  function displayBody(s, n) {
    const sw = h('div.swatches', { role: 'group', 'aria-label': 'Phosphor colour' }, PALETTE_KEYS.map((k) => {
      const btn = h('button.swatch', { type: 'button', title: PALETTE_NAMES[k], 'aria-label': PALETTE_NAMES[k], style: { '--sw': palette(k).traces[0] }, onclick: () => app.store.set('disp.palette', k) });
      return btn;
    }));
    b.own(sw, 'disp.palette', (v) => [...sw.children].forEach((btn, i) => { btn.classList.toggle('on', PALETTE_KEYS[i] === v); btn.setAttribute('aria-pressed', String(PALETTE_KEYS[i] === v)); }));
    // custom colours for each trace, over the palette
    const shown = [...Array.from({ length: n }, (_, i) => i), 4, 5];
    const picks = h('div.color-picks', { role: 'group', 'aria-label': 'Trace colours' }, shown.map((i) => {
      const input = h('input', { type: 'color', 'aria-label': `${COLOR_NAMES[i]} colour`, title: `${COLOR_NAMES[i]} colour` });
      input.addEventListener('input', () => app.store.set(`disp.colors.${i}`, input.value));
      return h('label.color-pick', { dataset: { i: String(i) } }, input, h('span', { text: COLOR_NAMES[i] }));
    }));
    b.own(picks, 'disp', () => {
      const pal = paletteFor(app.store.get());
      for (const lab of picks.children) lab.firstChild.value = pal.traces[Number(lab.dataset.i)];
    });
    const resetColors = button('Palette colours', 'rotate-ccw', () => app.store.set('disp.colors', ['', '', '', '', '', '']), { variant: 'small ghost' });
    const body = [
      row('Phosphor', sw),
      row('Colours', h('div.color-row', null, picks, resetColors), 'Your own colour for each trace; the palette sets the rest'),
      row('Persistence', slider(b, 'disp.persist', { min: 0.02, max: 10, log: true, zero: true, format: (v) => (v <= 0 ? 'Off' : formatSI(v, 's', 2)) }), 'How long the afterglow lasts'),
      row('Hold forever', toggle(b, 'disp.infinite', 'Infinite persistence')),
      s.mode === 'yt' ? row('Grading', toggle(b, 'disp.grading', 'Intensity grading'), 'Thousands of sweeps as a heat map: rare paths show cold, common ones hot') : null,
      row('Focus', slider(b, 'disp.focus', { min: 0.4, max: 4, step: 0.05, format: (v) => v.toFixed(2) }), 'Beam width'),
      row('Intensity', slider(b, 'disp.intensity', { min: 0.1, max: 4, log: true, format: (v) => `${v.toFixed(2)}×` })),
      row('Glow', slider(b, 'disp.bloom', { min: 0, max: 2, step: 0.05, format: (v) => v.toFixed(2) })),
      row('Graticule', segmented(b, 'disp.grid', [{ value: 'lines', label: 'Lines' }, { value: 'dots', label: 'Dots' }, { value: 'cross', label: 'Axes' }, { value: 'off', label: 'Off' }], { small: true })),
      row('Interpolation', segmented(b, 'disp.interp', [{ value: 'sinc', label: 'sin(x)/x' }, { value: 'linear', label: 'Linear' }], { small: true }), 'How the trace is drawn between samples when they are sparse'),
      row('Film grain', toggle(b, 'disp.grain', '')),
    ];
    const chs = chOptions(n, s.math.on);
    if (s.mode === 'xy') body.push(h('div.sub', null, h('div.sub-title', { text: 'XY' }),
      row('X axis', select(b, 'xy.x', chs)), row('Y axis', select(b, 'xy.y', chs)),
      row('Upsampling', select(b, 'xy.up', [1, 2, 4, 8].map((v) => ({ value: v, label: v === 1 ? 'Off' : `${v}×` }))), 'Smooth curves between samples (band-limited)')));
    if (s.mode === 'ring') body.push(h('div.sub', null, h('div.sub-title', { text: 'Ring' }),
      row('Signal', select(b, 'ring.src', chs)),
      row('Lock', segmented(b, 'ring.lock', [{ value: 'trigger', label: 'Trigger' }, { value: 'strobe', label: 'Strobe' }], { small: true }), 'Strobe turns at the difference between the signal and the reference, like a strobe tuner'),
      row('Reference', numberField(b, 'ring.ref', { unit: 'Hz' })),
      row('Turns', stepper(b, 'ring.turns', { step: 1, min: 1, max: 8, format: (v) => String(v) })),
      row('Spiral', toggle(b, 'ring.spiral', 'Spread turns outwards'))));
    if (s.mode === 'fft' || s.mode === 'waterfall' || (s.mode === '3d')) body.push(h('div.sub', null, h('div.sub-title', { text: 'Spectrum' }),
      row('Points', select(b, 'fft.size', [1024, 2048, 4096, 8192, 16384, 32768, 65536].map((v) => ({ value: v, label: v.toLocaleString() })))),
      row('Window', select(b, 'fft.window', [{ value: 'hann', label: 'Hann' }, { value: 'blackman', label: 'Blackman-Harris' }, { value: 'flattop', label: 'Flat-top (amplitude)' }, { value: 'rect', label: 'Rectangular' }])),
      row('Averaging', select(b, 'fft.avg', [1, 2, 4, 8, 16, 32].map((v) => ({ value: v, label: v === 1 ? 'Off' : `${v}` })))),
      row('Frequency axis', segmented(b, 'fft.logf', [{ value: true, label: 'Log' }, { value: false, label: 'Linear' }], { small: true })),
      row('Span', select(b, 'fft.fmax', [0, 1e3, 2e3, 5e3, 1e4, 2e4, 5e4, 1e5, 2e5, 5e5, 1e6, 5e6, 1e7, 2.4e7].map((v) => ({ value: v, label: v ? `0 – ${formatSI(v, 'Hz')}` : 'Full' })))),
      row('Top', stepper(b, 'fft.top', { step: 5, min: -200, max: 60, format: (v) => `${v} dBV` })),
      row('Range', stepper(b, 'fft.range', { step: 10, min: 20, max: 200, format: (v) => `${v} dB` })),
      s.mode === 'fft' ? row('Peaks', toggle(b, 'fft.peaks', 'Label the strongest')) : null));
    if (s.mode === '3d') body.push(h('div.sub', null, h('div.sub-title', { text: '3D' }),
      row('View', segmented(b, 'three.view', [{ value: 'history', label: 'History' }, { value: 'spectrum', label: 'Mountains' }, { value: 'tunnel', label: 'XY tunnel' }], { small: true })),
      row('Depth', stepper(b, 'three.depth', { step: 8, min: 8, max: 160, format: (v) => `${v} sweeps` })),
      row('Particles', toggle(b, 'three.particles', 'Sparks off the wave')),
      row('Turn', toggle(b, 'three.spin', 'Slowly orbit')),
      h('p.note', { text: 'Drag to orbit, scroll or pinch to zoom.' })));
    body.push(h('div.sub', null, h('div.sub-title', { text: 'Interface' }),
      row('Readings bar', toggle(b, 'ui.measbar', 'Show')),
      row('Motion', segmented(b, 'ui.motion', [{ value: 'auto', label: 'Auto' }, { value: 'reduce', label: 'Reduced' }, { value: 'full', label: 'Full' }], { small: true }))));
    return body;
  }

  // ---------------------------------------------------------------- measure
  function measureBody(n) {
    const chips = h('div.chips', { role: 'group', 'aria-label': 'Readings to show' }, MEAS_KEYS.map((k) => {
      const btn = h('button.chip-toggle', { type: 'button', text: MEAS_INFO[k].name });
      btn.addEventListener('click', () => {
        const items = [...app.store.get('meas.items')];
        const i = items.indexOf(k);
        if (i >= 0) items.splice(i, 1); else items.push(k);
        app.store.set('meas.items', MEAS_KEYS.filter((x) => items.includes(x)));
      });
      return btn;
    }));
    b.own(chips, 'meas.items', (items) => [...chips.children].forEach((btn, i) => {
      const on = items.includes(MEAS_KEYS[i]);
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', String(on));
    }));
    return [
      chips,
      row('Phase', toggle(b, 'meas.phase', 'CH2 against CH1')),
      h('div.sub', null, h('div.sub-title', { text: 'Cursors' }),
        row('Cursors', toggle(b, 'cursors.on', 'Show')),
        row('Kind', segmented(b, 'cursors.kind', [{ value: 'time', label: 'Time' }, { value: 'volt', label: 'Level' }, { value: 'both', label: 'Both' }], { small: true })),
        row('Channel', select(b, 'cursors.ch', chOptions(n, app.store.get('math.on')))),
        h('p.note', { text: 'Drag the dashed lines on the display.' })),
    ];
  }

  return { el, build, rebuild: () => { built = ''; build(); } };
}
