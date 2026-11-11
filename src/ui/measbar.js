// Measurement strip along the bottom of the display.

import { h } from './dom.js';
import { formatReading } from '../engine/units.js';
import { MATH } from '../engine/core.js';

export const MEAS_INFO = {
  vpp: { name: 'Pk-pk', unit: 'V', key: 'pp' },
  vmax: { name: 'Max', unit: 'V', key: 'max' },
  vmin: { name: 'Min', unit: 'V', key: 'min' },
  mean: { name: 'Mean', unit: 'V', key: 'mean' },
  rms: { name: 'RMS', unit: 'V', key: 'rms' },
  acrms: { name: 'AC RMS', unit: 'V', key: 'acrms' },
  amp: { name: 'Ampl', unit: 'V', key: 'amp' },
  freq: { name: 'Freq', unit: 'Hz', key: 'freq' },
  period: { name: 'Period', unit: 's', key: 'period' },
  duty: { name: 'Duty', unit: '%', key: 'duty' },
  rise: { name: 'Rise', unit: 's', key: 'rise' },
  fall: { name: 'Fall', unit: 's', key: 'fall' },
};

export function formatMeas(item, m) {
  const info = MEAS_INFO[item];
  if (!m) return '—';
  const v = m[info.key];
  if (item === 'duty') return Number.isFinite(v) ? `${(v * 100).toFixed(1)} %` : '—';
  return formatReading(v, info.unit, 4);
}

export function measbar(app) {
  const el = h('div.measbar', { role: 'region', 'aria-label': 'Measurements' });
  let lastKey = '';
  const cells = new Map();
  return {
    el,
    /** @param {any} meas engine measurements */
    update(meas) {
      const s = app.store.get();
      el.hidden = !s.ui.measbar || s.mode === '3d';
      if (el.hidden || !meas) return;
      const chans = [];
      const n = app.sources.info ? app.sources.info.channels || 2 : 2;
      for (let c = 0; c < Math.min(4, Math.max(n, 1)); c++) if (s.ch[c].on && meas.ch[c]) chans.push(c);
      if (s.math.on && meas.ch[MATH]) chans.push(MATH);
      const key = JSON.stringify([chans, s.meas.items, s.meas.phase, s.disp.palette]);
      if (key !== lastKey) {
        lastKey = key;
        cells.clear();
        el.replaceChildren();
        for (const c of chans) {
          const color = `var(--${c === MATH ? 'math' : `ch${c + 1}`})`;
          const card = h('div.meas-card', { title: c === MATH ? 'Math' : `CH${c + 1}` }, h('div.meas-ch', { style: { background: color, boxShadow: `0 0 10px ${color}` } }));
          for (const item of s.meas.items) {
            const val = h('div.meas-val');
            cells.set(`${c}:${item}`, val);
            card.append(h('div.meas-item', null, h('div.meas-name', { text: `${c === MATH ? 'M' : `CH${c + 1}`} ${MEAS_INFO[item].name}` }), val));
          }
          if (c === 0 && s.meas.phase && chans.includes(1)) {
            const val = h('div.meas-val');
            cells.set('phase', val);
            card.append(h('div.meas-item', null, h('div.meas-name', { text: 'Phase 1→2' }), val));
          }
          el.append(card);
        }
      }
      for (const c of chans) for (const item of s.meas.items) {
        const cell = cells.get(`${c}:${item}`);
        if (cell) cell.textContent = formatMeas(item, meas.ch[c]);
      }
      const ph = cells.get('phase');
      if (ph) ph.textContent = Number.isFinite(meas.phase) ? `${meas.phase >= 0 ? '+' : '−'}${Math.abs(meas.phase).toFixed(1)}°` : '—';
    },
  };
}
