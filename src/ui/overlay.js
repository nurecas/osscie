// The layer over the display: status, scales, draggable markers (zero levels, trigger level, trigger
// position), cursors, spectrum axes and peaks, warnings, the file transport, and display gestures.

import { h, icon, clock, wheelSteps } from './dom.js';
import { explainClipping } from './safety.js';
import { formatSI, stepIn, VDIV_STEPS, TDIV_STEPS, nearestIndex } from '../engine/units.js';
import { MATH } from '../engine/core.js';

const CH_VAR = ['--ch1', '--ch2', '--ch3', '--ch4', '--math'];
const chName = (c) => (c === MATH ? 'M' : String(c + 1));
const chLabel = (c) => (c === MATH ? 'MATH' : `CH${c + 1}`);

export function overlay(app) {
  const store = app.store;
  const root = h('div.overlay');
  const gesture = h('div.gesture-layer.interactive', { 'aria-hidden': 'true' });
  const status = h('div.ov-status', null);
  const stState = h('span.state', { text: '—' }), stRate = h('span'), stTrig = h('span');
  status.append(stState, stRate, stTrig);
  const scalesL = h('div.ov-scales'), scalesR = h('div.ov-scales');
  let clippedNow = [];
  const warnText = h('span');
  const warn = h('button.ov-warn', { type: 'button', hidden: true, onclick: () => explainClipping(app, clippedNow) },
    icon('triangle-alert', 14), warnText, h('span.ov-warn-more', { text: 'What to do' }));
  const levelLine = h('div.level-line');
  const axes = h('div');
  const peaks = h('div');
  const hint = h('div.hint-card', { hidden: true });
  const cursors = h('div', { hidden: true });
  const readout = h('div.cursor-read', { hidden: true });
  const transport = h('div.transport', { hidden: true });

  // ---- markers ----
  const grounds = [0, 1, 2, 3, MATH].map((c) => {
    const m = h('div.marker.ground.interactive', {
      role: 'slider', tabindex: 0, 'aria-label': `${chLabel(c)} zero level`, style: { background: `var(${CH_VAR[c]})` }, text: chName(c),
    });
    dragY(m, (y) => {
      const sc = app.scope, g = sc.grid;
      const div = g.h / sc.divs[1];
      const vdiv = sc.vdivOf(c);
      const off = Math.round(((g.y + g.h / 2 - y) / div) * 25) / 25 * vdiv;
      store.set(c === MATH ? 'math.offset' : `ch.${c}.offset`, off, 'drag');
    });
    m.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      e.preventDefault();
      const p = c === MATH ? 'math.offset' : `ch.${c}.offset`;
      const vdiv = app.scope.vdivOf(c);
      store.set(p, store.get(p) + (e.key === 'ArrowUp' ? 0.1 : -0.1) * vdiv);
    });
    m.addEventListener('dblclick', () => store.set(c === MATH ? 'math.offset' : `ch.${c}.offset`, 0));
    m.addEventListener('pointerdown', () => { app.ui.activeCh = c; });
    m.title = `${chLabel(c)}: drag to move, double-click to centre. Gestures on the display now adjust ${chLabel(c)}.`;
    return m;
  });
  const level = h('div.marker.level.interactive', { role: 'slider', tabindex: 0, 'aria-label': 'Trigger level', text: 'T' });
  dragY(level, (y) => {
    const t = store.get('trig');
    const v = app.scope.vAt(y, t.src);
    const vdiv = app.scope.vdivOf(t.src);
    store.set('trig.level', Math.round(v / (vdiv / 50)) * (vdiv / 50), 'drag');
  }, (on) => levelLine.classList.toggle('show', on));
  level.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    const vdiv = app.scope.vdivOf(store.get('trig.src'));
    store.set('trig.level', store.get('trig.level') + (e.key === 'ArrowUp' ? 0.1 : -0.1) * vdiv);
  });
  const tpos = h('div.marker.tpos.interactive', { role: 'slider', tabindex: 0, 'aria-label': 'Trigger position' });
  dragX(tpos, (x) => {
    const g = app.scope.grid;
    store.set('time.pos', Math.round(Math.min(1, Math.max(0, (x - g.x) / g.w)) * 100) / 100, 'drag');
  });
  tpos.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    store.set('time.pos', store.get('time.pos') + (e.key === 'ArrowRight' ? 0.05 : -0.05));
  });

  // ---- cursors ----
  const curV = [0, 1].map((i) => {
    const el = h('div.cursor-line.v.interactive', { role: 'slider', tabindex: 0, 'aria-label': `Time cursor ${i + 1}` });
    dragX(el, (x) => { const g = app.scope.grid; store.set(`cursors.x${i + 1}`, Math.min(1, Math.max(0, (x - g.x) / g.w)), 'drag'); });
    return el;
  });
  const curH = [0, 1].map((i) => {
    const el = h('div.cursor-line.h.interactive', { role: 'slider', tabindex: 0, 'aria-label': `Level cursor ${i + 1}` });
    dragY(el, (y) => { const g = app.scope.grid; store.set(`cursors.y${i + 1}`, Math.min(1, Math.max(0, (y - g.y) / g.h)), 'drag'); });
    return el;
  });
  cursors.append(...curV, ...curH);

  root.append(gesture, axes, peaks, levelLine, cursors, ...grounds, level, tpos, status, scalesL, scalesR, warn, readout, hint, transport);

  // ---- helpers for dragging ----
  function local(e) {
    const r = root.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  function dragY(el, onY, onActive) {
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault(); e.stopPropagation();
      el.setPointerCapture(e.pointerId);
      if (onActive) onActive(true);
      const move = (ev) => onY(local(ev).y);
      const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); if (onActive) onActive(false); };
      el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    });
  }
  function dragX(el, onX) {
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault(); e.stopPropagation();
      el.setPointerCapture(e.pointerId);
      const move = (ev) => onX(local(ev).x);
      const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); };
      el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    });
  }

  // ---- gestures on the display ----
  const pointers = new Map();
  let start = null;
  let lastTap = 0, tapStart = 0;
  const activeCh = () => app.ui.activeCh ?? 0;
  const wheel = wheelSteps();
  gesture.addEventListener('wheel', (e) => {
    e.preventDefault();
    const dir = wheel(e);
    if (!dir) return;
    const s = store.get();
    if (s.mode === 'fft' || s.mode === 'waterfall') {
      if (e.shiftKey) store.set('fft.top', s.fft.top - dir * 5);
      else store.set('fft.range', s.fft.range + dir * 10);
      return;
    }
    if (s.mode === 'xy' || s.mode === 'ring') {
      const chs = s.mode === 'xy' ? [s.xy.x, s.xy.y] : [s.ring.src];
      for (const c of chs) if (c !== MATH) store.set(`ch.${c}.vdiv`, stepIn(VDIV_STEPS, s.ch[c].vdiv, dir));
      return;
    }
    const c = activeCh();
    if (e.shiftKey || e.altKey) store.set(c === MATH ? 'math.vdiv' : `ch.${c}.vdiv`, stepIn(VDIV_STEPS, c === MATH ? s.math.vdiv : s.ch[c].vdiv, dir));
    else store.set('time.tdiv', stepIn(TDIV_STEPS, s.time.tdiv, dir));
  }, { passive: false });
  gesture.addEventListener('pointerdown', (e) => {
    gesture.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, local(e));
    const s = store.get();
    const now = performance.now();
    if (pointers.size === 1) {
      if (now - lastTap < 320) { app.autoset(); lastTap = 0; return; }
      tapStart = now;
    }
    const pts = [...pointers.values()];
    start = {
      pts, s, moved: false,
      dist: pts.length === 2 ? { x: Math.abs(pts[0].x - pts[1].x) + 1, y: Math.abs(pts[0].y - pts[1].y) + 1 } : null,
    };
  });
  gesture.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId) || !start) return;
    pointers.set(e.pointerId, local(e));
    const pts = [...pointers.values()];
    const s = start.s, sc = app.scope, g = sc.grid;
    if (pts.length === 2 && start.dist) {
      const dx = Math.abs(pts[0].x - pts[1].x) + 1, dy = Math.abs(pts[0].y - pts[1].y) + 1;
      const kx = start.dist.x / dx, ky = start.dist.y / dy;
      if (s.mode === 'yt' && start.dist.x > 40) store.set('time.tdiv', TDIV_STEPS[nearestIndex(TDIV_STEPS, s.time.tdiv * kx)], 'gesture');
      const c = activeCh();
      if (start.dist.y > 40 && s.mode !== 'fft' && s.mode !== 'waterfall' && c !== MATH) {
        store.set(`ch.${c}.vdiv`, VDIV_STEPS[nearestIndex(VDIV_STEPS, s.ch[c].vdiv * ky)], 'gesture');
      }
      return;
    }
    const p0 = start.pts[0], p = pts[0];
    const dx = p.x - p0.x, dy = p.y - p0.y;
    if (!start.moved && Math.hypot(dx, dy) < 5) return;
    start.moved = true;
    gesture.classList.add('drag');
    if (s.mode === 'fft' || s.mode === 'waterfall') {
      store.set('fft.top', s.fft.top + (dy / g.h) * s.fft.range, 'gesture');
    } else if (s.mode === 'xy') {
      const div = g.w / sc.divs[0];
      if (s.xy.x !== MATH) store.set(`ch.${s.xy.x}.offset`, s.ch[s.xy.x].offset + (dx / div) * s.ch[s.xy.x].vdiv, 'gesture');
      if (s.xy.y !== MATH) store.set(`ch.${s.xy.y}.offset`, s.ch[s.xy.y].offset - (dy / div) * s.ch[s.xy.y].vdiv, 'gesture');
    } else if (s.mode === 'yt') {
      if (Math.abs(dx) > Math.abs(dy)) store.set('time.pos', Math.min(1, Math.max(0, s.time.pos + dx / g.w)), 'gesture');
      else {
        const c = activeCh();
        const div = g.h / sc.divs[1];
        const path = c === MATH ? 'math.offset' : `ch.${c}.offset`;
        const base = c === MATH ? s.math.offset : s.ch[c].offset;
        store.set(path, base - (dy / div) * sc.vdivOf(c), 'gesture');
      }
    }
  });
  const end = (e) => {
    // a quick tap without dragging can start a double tap; drags never do
    if (pointers.size === 1 && start && !start.moved && performance.now() - tapStart < 250) lastTap = performance.now();
    else lastTap = 0;
    pointers.delete(e.pointerId);
    gesture.classList.remove('drag');
    if (!pointers.size) start = null;
    else start = { pts: [...pointers.values()], s: store.get(), moved: true, dist: null };
  };
  gesture.addEventListener('pointerup', end);
  gesture.addEventListener('pointercancel', end);

  // ---- layout ----
  let lastStatus = 0;
  function layout() {
    if (!app.scope || !app.scope.settings) return;
    const s = store.get(), sc = app.scope, g = sc.grid;
    const n = app.sources.info ? app.sources.info.channels || 2 : 2;
    const is2d = s.mode !== '3d';
    gesture.hidden = !is2d;
    const narrow = window.matchMedia('(max-width: 760px)').matches;
    status.style.left = `${g.x + 10}px`; status.style.top = `${g.y + (narrow ? 50 : 10)}px`;
    scalesL.style.left = `${g.x + 10}px`; scalesL.style.bottom = `${root.clientHeight - (g.y + g.h) + 10 + (s.ui.measbar && s.mode !== '3d' ? 52 : 0)}px`;
    scalesR.style.right = `${root.clientWidth - (g.x + g.w) + 10}px`;
    scalesR.style.bottom = narrow ? `${parseFloat(scalesL.style.bottom) + 34}px` : scalesL.style.bottom;
    warn.style.right = `${root.clientWidth - (g.x + g.w) + 10}px`; warn.style.top = `${g.y + 10}px`;
    const yt = s.mode === 'yt';
    // zero-level markers
    grounds.forEach((m, i) => {
      const c = i === 4 ? MATH : i;
      const on = yt && (c === MATH ? s.math.on : c < n && s.ch[c].on);
      m.hidden = !on;
      if (!on) return;
      const y = sc.yOf(0, c);
      m.style.left = `${g.x - 24}px`;
      m.style.top = `${Math.min(g.y + g.h, Math.max(g.y, y))}px`;
      m.style.opacity = y < g.y || y > g.y + g.h ? '0.55' : '1';
    });
    // trigger
    const trigOn = yt && !sc.roll && !(s.time.roll === 'on' || (s.time.roll === 'auto' && s.time.tdiv >= 0.1));
    level.hidden = tpos.hidden = !trigOn;
    if (trigOn) {
      const ly = sc.yOf(s.trig.level, s.trig.src);
      level.style.left = `${g.x + g.w + 2}px`;
      level.style.top = `${Math.min(g.y + g.h, Math.max(g.y, ly))}px`;
      level.style.background = `var(${CH_VAR[s.trig.src] || '--ch1'})`;
      levelLine.style.left = `${g.x}px`; levelLine.style.width = `${g.w}px`; levelLine.style.top = `${ly}px`;
      levelLine.style.borderColor = `var(${CH_VAR[s.trig.src] || '--ch1'})`;
      tpos.style.left = `${g.x + s.time.pos * g.w}px`; tpos.style.top = `${g.y - 15}px`;
    }
    // cursors
    cursors.hidden = !s.cursors.on || s.mode === '3d' || s.mode === 'ring';
    readout.hidden = cursors.hidden;
    if (!cursors.hidden) {
      const kind = s.cursors.kind;
      curV.forEach((el, i) => {
        el.hidden = kind === 'volt';
        el.style.left = `${g.x + s.cursors[`x${i + 1}`] * g.w}px`; el.style.top = `${g.y}px`; el.style.height = `${g.h}px`;
      });
      curH.forEach((el, i) => {
        el.hidden = kind === 'time';
        el.style.top = `${g.y + s.cursors[`y${i + 1}`] * g.h}px`; el.style.left = `${g.x}px`; el.style.width = `${g.w}px`;
      });
      readout.style.right = `${root.clientWidth - (g.x + g.w) + 10}px`; readout.style.top = `${g.y + 44}px`;
      updateReadout(s);
    }
    // tags
    scalesL.replaceChildren();
    scalesR.replaceChildren();
    if (s.mode === 'yt' || s.mode === '3d') {
      for (let c = 0; c < Math.min(4, n); c++) {
        if (!s.ch[c].on) continue;
        const ch = s.ch[c];
        const flags = [ch.probe !== 1 ? `×${ch.probe}` : '', ch.ac ? 'AC' : '', ch.bwl ? 'BW' : '', ch.invert ? 'INV' : ''].filter(Boolean).join(' ');
        scalesL.append(tag(c, `${formatSI(ch.vdiv, 'V')}/div${flags ? ` ${flags}` : ''}`));
      }
      if (s.math.on) scalesL.append(tag(MATH, `${formatSI(s.math.vdiv, s.math.op === 'mul' ? 'V²' : 'V')}/div`));
      const roll = s.time.roll === 'on' || (s.time.roll === 'auto' && s.time.tdiv >= 0.1);
      const t = s.trig;
      const edge = { rise: '↑', fall: '↓', any: '↕' }[t.edge];
      scalesR.append(h('div.ov-tag', null, h('b', { text: `${formatSI(s.time.tdiv, 's')}/div` })));
      if (!roll) scalesR.append(h('div.ov-tag', { style: { color: `var(${CH_VAR[t.src]})` } }, `${chLabel(t.src)} ${edge} ${formatSI(t.level, 'V')}`));
      else scalesR.append(h('div.ov-tag', { text: 'Roll' }));
      if (s.acq.avg > 1) scalesR.append(h('div.ov-tag', { text: `Avg ${s.acq.avg}` }));
    } else if (s.mode === 'xy') {
      scalesL.append(tag(s.xy.x, `X ${formatSI(sc.vdivOf(s.xy.x), 'V')}/div`), tag(s.xy.y, `Y ${formatSI(sc.vdivOf(s.xy.y), 'V')}/div`));
      if (s.xy.up > 1) scalesR.append(h('div.ov-tag', { text: `${s.xy.up}× upsampled` }));
    } else if (s.mode === 'ring') {
      scalesL.append(tag(s.ring.src, `${formatSI(sc.vdivOf(s.ring.src), 'V')}/div`));
      scalesR.append(h('div.ov-tag', { text: s.ring.lock === 'strobe' ? `Strobe ${formatSI(s.ring.ref, 'Hz', 5)}` : `Locked to trigger · ${s.ring.turns} turn${s.ring.turns > 1 ? 's' : ''}` }));
    } else {
      scalesR.append(h('div.ov-tag', { text: `${{ hann: 'Hann', blackman: 'Blackman-Harris', flattop: 'Flat-top', rect: 'Rectangular' }[s.fft.window]} · ${s.fft.size} pts` }));
    }
    drawAxes(s);
  }

  function tag(c, text) {
    return h('div.ov-tag', { style: { color: `var(${CH_VAR[c] || '--ch1'})` } },
      h('b', { text: `${chLabel(c)} ` }), text);
  }

  function drawAxes(s) {
    axes.replaceChildren();
    const sc = app.scope, g = sc.grid;
    if (s.mode !== 'fft' && s.mode !== 'waterfall') return;
    const [fa, fb] = sc.freqRange();
    const ticks = [];
    if (s.fft.logf) {
      for (let e = Math.floor(Math.log10(Math.max(fa, 1e-3))); e <= Math.ceil(Math.log10(fb)); e++) {
        const f = 10 ** e;
        if (f >= fa && f <= fb) ticks.push(f);
      }
    } else {
      const span = fb - fa, raw = span / 8, mag = 10 ** Math.floor(Math.log10(raw));
      const step = [1, 2, 5, 10].map((m) => m * mag).find((x) => x >= raw);
      for (let f = Math.ceil(fa / step) * step; f <= fb + 1e-9; f += step) ticks.push(f);
    }
    for (const f of ticks) {
      const x = sc.xOfF(f);
      axes.append(h('div.axis-label', { style: { left: `${x}px`, top: `${g.y + g.h + 4}px` }, text: formatSI(f, 'Hz') }));
    }
    if (s.mode === 'fft') {
      const step = s.fft.range > 80 ? 20 : 10;
      for (let db = Math.floor(s.fft.top / step) * step; db >= s.fft.top - s.fft.range; db -= step) {
        axes.append(h('div.axis-label.y', { style: { left: `${g.x + 6}px`, top: `${sc.yOfDb(db)}px` }, text: `${db} dBV` }));
      }
    } else {
      axes.append(h('div.axis-label.y', { style: { left: `${g.x + 6}px`, top: `${g.y + 12}px` }, text: 'now' }));
    }
  }

  function updateReadout(s) {
    const sc = app.scope, g = sc.grid, c = s.cursors;
    const lines = [];
    const x1 = g.x + c.x1 * g.w, x2 = g.x + c.x2 * g.w, y1 = g.y + c.y1 * g.h, y2 = g.y + c.y2 * g.h;
    if (s.mode === 'fft' || s.mode === 'waterfall') {
      if (c.kind !== 'volt') {
        const f1 = sc.fAt(x1), f2 = sc.fAt(x2);
        lines.push(`f1 ${formatSI(f1, 'Hz', 5)}`, `f2 ${formatSI(f2, 'Hz', 5)}`, `Δf ${formatSI(f2 - f1, 'Hz', 5)}`);
      }
      if (c.kind !== 'time' && s.mode === 'fft') {
        const d1 = sc.dbAt(y1), d2 = sc.dbAt(y2);
        lines.push(`${d1.toFixed(1)} dBV`, `${d2.toFixed(1)} dBV`, `Δ ${(d1 - d2).toFixed(1)} dB`);
      }
    } else {
      if (c.kind !== 'volt' && s.mode === 'yt') {
        const t1 = sc.tAt(x1), t2 = sc.tAt(x2), dt = t2 - t1;
        lines.push(`t1 ${formatSI(t1, 's', 4)}`, `t2 ${formatSI(t2, 's', 4)}`, `Δt ${formatSI(dt, 's', 4)}`, `1/Δt ${formatSI(dt ? 1 / Math.abs(dt) : NaN, 'Hz', 4)}`);
      }
      if (c.kind !== 'time') {
        const ch = s.mode === 'xy' ? s.xy.y : c.ch;
        const v1 = sc.vAt(y1, ch), v2 = sc.vAt(y2, ch);
        lines.push(`${chLabel(ch)} ${formatSI(v1, 'V', 4)}`, `${formatSI(v2, 'V', 4)}`, `ΔV ${formatSI(v1 - v2, 'V', 4)}`);
      }
    }
    readout.replaceChildren(...lines.map((l) => h('div', { text: l })));
  }

  // ---- per frame ----
  function onFrame(frame) {
    const s = store.get();
    const now = performance.now();
    if (now - lastStatus < 120) return;
    lastStatus = now;
    const st = frame.status;
    let state = 'WAIT', cls = 'wait';
    if (!st.running) { state = 'STOP'; cls = 'stop'; }
    else if (s.mode === 'yt' && st.roll) { state = 'ROLL'; cls = 'roll'; }
    else if (s.mode === 'xy' || s.mode === 'fft' || s.mode === 'waterfall' || (s.mode === 'ring' && s.ring.lock === 'strobe') || (s.mode === '3d' && s.three.view !== 'history')) { state = 'LIVE'; cls = 'trig'; }
    else if (s.trig.mode === 'single') { state = 'ARMED'; cls = 'auto'; }
    else if (st.triggered && !st.auto) { state = "TRIG'D"; cls = 'trig'; }
    else if (st.auto) { state = 'AUTO'; cls = 'auto'; }
    stState.textContent = state;
    stState.className = `state ${cls}`;
    stRate.textContent = st.fs ? `${formatSI(st.fs, 'S/s')}` : '';
    stTrig.textContent = cls === 'trig' && st.trigRate > 0 && s.mode === 'yt' ? `${formatSI(st.trigRate, 'Hz')}` : '';
    const clipped = st.clip.map((v, c) => (v ? `CH${c + 1}` : '')).filter(Boolean);
    warn.hidden = !clipped.length;
    if (clipped.length) { clippedNow = clipped; warnText.textContent = `${clipped.join(', ')} clipping`; }
    // spectrum peaks
    if ((s.mode === 'fft') && s.fft.peaks && app.scope.lastSpectra) {
      const sp = app.scope.lastSpectra;
      peaks.replaceChildren();
      sp.peaks.forEach((list, c) => {
        if (!list) return;
        for (const p of list.slice(0, 3)) {
          const x = app.scope.xOfF(p.freq), y = app.scope.yOfDb(p.db);
          const g = app.scope.grid;
          if (x < g.x || x > g.x + g.w || y < g.y) continue;
          peaks.append(h('div.peak-label', { style: { left: `${x}px`, top: `${y}px`, color: `var(${CH_VAR[c]})` }, text: `${formatSI(p.freq, 'Hz', 4)} · ${p.db.toFixed(1)} dBV` }));
        }
      });
    } else if (peaks.firstChild) peaks.replaceChildren();
    // file transport
    const src = app.sources.current;
    transport.hidden = !(src && src.kind === 'file');
    if (!transport.hidden) updateTransport(src);
    if (!readout.hidden) updateReadout(s);
  }

  // ---- file transport ----
  const tPlay = h('button.btn.icon-only.ghost', { type: 'button', 'aria-label': 'Play or pause' });
  const tSeek = h('input', { type: 'range', min: 0, max: 1000, value: 0, 'aria-label': 'Position' });
  const tTime = h('span');
  tPlay.addEventListener('click', () => {
    const src = app.sources.current;
    if (!src || src.kind !== 'file') return;
    if (src.playing) src.pause(); else src.play();
  });
  tSeek.addEventListener('input', () => {
    const src = app.sources.current;
    if (src && src.kind === 'file') src.play((Number(tSeek.value) / 1000) * src.duration);
  });
  transport.append(tPlay, tTime, tSeek);
  function updateTransport(src) {
    tPlay.replaceChildren(icon(src.playing ? 'pause' : 'play', 16));
    if (document.activeElement !== tSeek) tSeek.value = String(src.duration ? (src.position / src.duration) * 1000 : 0);
    tTime.textContent = `${clock(src.position * 1000)} / ${clock(src.duration * 1000)}`;
  }

  function showHint(content) {
    if (!content) { hint.hidden = true; return; }
    hint.replaceChildren(...[content].flat());
    hint.hidden = false;
  }

  return { el: root, layout, onFrame, showHint };
}
