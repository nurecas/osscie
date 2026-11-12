// Still images: the display re-rendered from its history at any size (PNG with the settings embedded,
// JPEG or WebP), and SVG vector traces.

import { Scope } from '../render/scope.js';
import { palette } from '../render/palettes.js';
import { drawLabels, fontsReady } from './labels.js';
import { pngAddText } from './formats.js';
import { presetOf } from './presets.js';
import { formatSI } from '../engine/units.js';

const MIME = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' };

function toBlob(canvas, type, q) {
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('The image could not be encoded.'))), type, q));
}

/**
 * What every export records about how it was made.
 * @param {any} app
 * @param {object} [extra]
 * @param {boolean} [names] include the session's and the input's names (file or device), which may be private
 */
export function provenance(app, extra = {}, names = true) {
  const meas = app.lastMeas;
  const info = app.sources.info;
  return {
    format: 'spanda-image', version: 1, app: `Spanda ${app.version}`, createdAt: new Date().toISOString(),
    session: names ? { id: app.session.id, name: app.session.meta.name } : null,
    source: info ? { kind: info.kind, ...(names ? { label: info.label, detail: info.detail } : {}), fs: info.fs } : null,
    readings: meas ? meas.ch.map((m, c) => (m ? { ch: c < 4 ? `CH${c + 1}` : 'MATH', pp: m.pp, rms: m.rms, mean: m.mean, freq: m.freq, duty: m.duty } : null)).filter(Boolean) : [],
    settings: presetOf(app.store.get()).settings,
    ...extra,
  };
}

/** A Scope that replays the live display's history at another size. */
function offscreenScope(app, w, h) {
  const stage = app.ui.stage.getBoundingClientRect();
  const k = Math.max(0.25, Math.sqrt((w * h) / Math.max(1, stage.width * stage.height)));
  const canvas = document.createElement('canvas');
  const sc = new Scope(canvas, { preserve: true, maxPixels: Math.min(w * h, 4096 * 4096) });
  const live = app.scope;
  const s = { ...app.store.get(), disp: { ...app.store.get().disp, grain: false } };
  sc.setSettings(s);
  sc.fs = live.fs; sc.roll = live.roll; sc.ref = live.ref; sc.lastSpectra = live.lastSpectra;
  sc.history = live.history.slice();
  sc.cache = live.cache;
  sc.resize(w / k, h / k, k);
  return { sc, canvas, k };
}

/**
 * Renders the current display as an image.
 * @param {any} app
 * @param {{width: number, height: number, style: 'lab'|'art', format: 'png'|'jpeg'|'webp'}} o
 * @returns {Promise<{blob: Blob, prov: object}>}
 */
export async function renderImage(app, o) {
  const s = app.store.get();
  const { width: W, height: H } = o;
  await fontsReady();
  const out = document.createElement('canvas');
  out.width = W; out.height = H;
  const ctx = out.getContext('2d');
  const pal = palette(s.disp.palette);
  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, W, H);
  let grid = { x: 0, y: 0, w: W, h: H }, scale = W / 1200;
  if (s.mode === '3d' && app.three) {
    const blob = await app.three.snapshot(W, H, 'image/png');
    const img = await createImageBitmap(blob);
    ctx.drawImage(img, 0, 0, W, H);
    grid = { x: W * 0.02, y: H * 0.03, w: W * 0.96, h: H * 0.94 };
  } else if (s.mode === 'waterfall') {
    const src = app.ui.canvas;
    const r = Math.min(W / src.width, H / src.height);
    const dw = src.width * r, dh = src.height * r;
    ctx.drawImage(src, (W - dw) / 2, (H - dh) / 2, dw, dh);
    const g = app.scope.grid, k = dw / app.scope.cssW;
    grid = { x: (W - dw) / 2 + g.x * k, y: (H - dh) / 2 + g.y * k, w: g.w * k, h: g.h * k };
    scale = k;
  } else {
    const { sc, canvas, k } = offscreenScope(app, W, H);
    sc.ph.render(sc.grid, { time: 0, divs: sc.divs });
    ctx.drawImage(canvas, 0, 0, W, H);
    grid = { x: sc.grid.x * k, y: sc.grid.y * k, w: sc.grid.w * k, h: sc.grid.h * k };
    scale = k;
    sc.ph.dispose();
  }
  if (o.style === 'lab') {
    drawLabels(ctx, W, H, { settings: s, grid, scale, info: app.sources.info, meas: app.lastMeas, session: o.names === false ? undefined : app.session.meta.name });
  }
  const prov = provenance(app, { image: { width: W, height: H, style: o.style, mode: s.mode } }, o.names !== false);
  let blob = await toBlob(out, MIME[o.format] || 'image/png', 0.93);
  if (o.format === 'png') {
    const bytes = pngAddText(new Uint8Array(await blob.arrayBuffer()), {
      Software: `Spanda ${app.version}`,
      Description: `Spanda oscilloscope capture, ${s.mode} mode${app.sources.info && o.names !== false ? `, ${app.sources.info.label}` : ''}`,
      'Creation Time': new Date().toUTCString(),
      spanda: JSON.stringify(prov),
    });
    blob = new Blob([bytes], { type: 'image/png' });
  }
  return { blob, prov };
}

const esc = (t) => String(t).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));

/**
 * Vector traces of the latest frame as SVG (glowing, or plain strokes for a pen plotter).
 * @param {any} app
 * @param {{width: number, height: number, style: 'lab'|'art', plotter?: boolean}} o
 */
export function renderSvg(app, o) {
  const s = app.store.get();
  if (s.mode === '3d' || s.mode === 'waterfall') throw new Error('SVG works in the Time, XY, Ring and Spectrum modes.');
  const live = app.scope;
  if (!live.cache || !live.cache.length) throw new Error('Nothing is on the display yet.');
  const W = o.width, H = o.height;
  const stage = app.ui.stage.getBoundingClientRect();
  const k = Math.sqrt((W * H) / Math.max(1, stage.width * stage.height));
  // a mapping-only scope at the export size (no WebGL)
  const m = Object.create(Scope.prototype);
  Object.assign(m, { settings: s, cssW: W / k, cssH: H / k, dpr: 1, fs: live.fs, roll: live.roll, ph: { wf: { cols: 1024 } }, grid: null, divs: [10, 8] });
  m.ph.clipRect = null;
  m.layout();
  const pal = palette(s.disp.palette);
  const g = m.grid;
  const tf = (v) => (v * k).toFixed(2);
  const parts = [`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`];
  parts.push(`<title>Spanda ${esc(s.mode)} capture</title>`);
  if (!o.plotter) {
    parts.push(`<defs><filter id="glow" x="-5%" y="-5%" width="110%" height="110%"><feGaussianBlur stdDeviation="${(2.4 * k).toFixed(2)}" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>`
      + `<clipPath id="screen"><rect x="${tf(g.x)}" y="${tf(g.y)}" width="${tf(g.w)}" height="${tf(g.h)}"/></clipPath></defs>`);
    parts.push(`<rect width="${W}" height="${H}" fill="${pal.bg}"/>`);
  } else {
    parts.push(`<defs><clipPath id="screen"><rect x="${tf(g.x)}" y="${tf(g.y)}" width="${tf(g.w)}" height="${tf(g.h)}"/></clipPath></defs>`);
  }
  if (s.disp.grid !== 'off') {
    const gl = [];
    for (let i = 0; i <= m.divs[0]; i++) { const x = g.x + (g.w * i) / m.divs[0]; gl.push(`M${tf(x)} ${tf(g.y)}V${tf(g.y + g.h)}`); }
    for (let i = 0; i <= m.divs[1]; i++) { const y = g.y + (g.h * i) / m.divs[1]; gl.push(`M${tf(g.x)} ${tf(y)}H${tf(g.x + g.w)}`); }
    parts.push(`<path d="${gl.join('')}" fill="none" stroke="${o.plotter ? '#999' : pal.grid}" stroke-opacity="${o.plotter ? 1 : 0.28}" stroke-width="${(0.8 * k).toFixed(2)}"/>`);
  }
  parts.push(`<g clip-path="url(#screen)"${o.plotter ? '' : ' filter="url(#glow)"'} fill="none" stroke-linecap="round" stroke-linejoin="round">`);
  for (const l of live.cache) {
    const pts = m.toPx(l);
    let d = '', pen = false;
    for (let i = 0; i < pts.length / 2; i++) {
      const x = pts[2 * i], y = pts[2 * i + 1];
      if (x !== x || y !== y) { pen = false; continue; }
      d += `${pen ? 'L' : 'M'}${tf(x)} ${tf(y)}`;
      pen = true;
    }
    if (d) parts.push(`<path d="${d}" stroke="${o.plotter ? '#000' : pal.traces[l.slot] || pal.traces[0]}" stroke-width="${((o.plotter ? 0.6 : 1.3) * k).toFixed(2)}" stroke-opacity="${o.plotter ? 1 : 0.92}"/>`);
  }
  parts.push('</g>');
  if (o.style === 'lab') {
    const fsz = (12 * k).toFixed(1);
    const label = (x, y, t, c, anchor = 'start') => parts.push(`<text x="${tf(x)}" y="${tf(y)}" fill="${c}" font-family="JetBrains Mono, monospace" font-size="${fsz}" text-anchor="${anchor}">${esc(t)}</text>`);
    let y = g.y + g.h - 10;
    if (s.mode === 'yt') {
      s.ch.forEach((c, i) => { if (c.on) { label(g.x + 10, y, `CH${i + 1} ${formatSI(c.vdiv, 'V')}/div`, o.plotter ? '#000' : pal.traces[i]); y -= 18; } });
      label(g.x + g.w - 10, g.y + g.h - 10, `${formatSI(s.time.tdiv, 's')}/div`, o.plotter ? '#000' : '#eee8de', 'end');
    }
    label(g.x + g.w - 10, g.y + 22, `Spanda · ${new Date().toLocaleString()}`, o.plotter ? '#000' : pal.accent, 'end');
    if (app.sources.info) label(g.x + 10, g.y + 22, app.sources.info.label, o.plotter ? '#000' : '#cfc7bc');
  }
  parts.push(`<metadata>${esc(JSON.stringify(provenance(app, { image: { width: W, height: H, style: o.style, vector: true } }, o.names !== false)))}</metadata>`);
  parts.push('</svg>');
  return new Blob([parts.join('\n')], { type: 'image/svg+xml' });
}
