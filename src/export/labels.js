// "Lab view" annotations drawn into exported images and video frames: scales, timebase, trigger,
// readings, source, time and the wordmark.

import { formatSI } from '../engine/units.js';
import { palette } from '../render/palettes.js';
import { MATH } from '../engine/core.js';
import { MEAS_INFO, formatMeas } from '../ui/measbar.js';

const chLabel = (c) => (c === MATH ? 'MATH' : `CH${c + 1}`);

/** Makes sure the interface fonts can be used in canvas text. */
export async function fontsReady() {
  try {
    await Promise.all([
      document.fonts.load('500 16px "JetBrains Mono"'), document.fonts.load('600 16px "Montserrat Alternates"'), document.fonts.load('500 16px Inter'),
    ]);
  } catch { /* fallback fonts */ }
}

function pill(ctx, x, y, text, color, size, align = 'left') {
  ctx.font = `500 ${size}px "JetBrains Mono", ui-monospace, monospace`;
  const w = ctx.measureText(text).width + size * 1.2, hgt = size * 1.75;
  const x0 = align === 'right' ? x - w : x;
  ctx.fillStyle = 'rgba(8,7,11,0.62)';
  ctx.strokeStyle = 'rgba(255,255,255,0.10)';
  ctx.lineWidth = Math.max(1, size / 14);
  ctx.beginPath();
  ctx.roundRect(x0, y - hgt, w, hgt, size * 0.45);
  ctx.fill(); ctx.stroke();
  ctx.fillStyle = color;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x0 + size * 0.6, y - hgt / 2 + size * 0.04);
  return w;
}

/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} W
 * @param {number} H
 * @param {{settings: any, grid: {x: number, y: number, w: number, h: number}, scale: number, info: any, meas: any,
 *   session?: string, when?: Date, status?: any}} o grid in output pixels
 */
export function drawLabels(ctx, W, H, o) {
  const s = o.settings, g = o.grid, k = o.scale;
  const pal = palette(s.disp.palette);
  const size = Math.max(10, Math.round(12.5 * k));
  const gap = 8 * k;
  ctx.save();
  // top-left: source and time
  const when = o.when || new Date();
  const src = o.info ? `${o.info.label}${o.info.fs ? ` · ${formatSI(o.info.fs, 'S/s')}` : ''}` : 'Osscie';
  pill(ctx, g.x + gap, g.y + gap + size * 1.75, `${src} · ${when.toLocaleString()}`, '#cfc7bc', size);
  // top-right: wordmark
  ctx.font = `600 ${Math.round(size * 1.35)}px "Montserrat Alternates", Inter, sans-serif`;
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = pal.accent;
  ctx.shadowColor = pal.accent; ctx.shadowBlur = 10 * k;
  const mark = 'Osscie';
  ctx.fillText(mark, g.x + g.w - gap - ctx.measureText(mark).width, g.y + gap + size * 1.4);
  ctx.shadowBlur = 0;
  // bottom-left: channel scales
  let x = g.x + gap;
  const yb = g.y + g.h - gap;
  if (s.mode === 'yt' || s.mode === '3d') {
    for (let c = 0; c < 4; c++) {
      if (!s.ch[c].on || (o.info && c >= (o.info.channels || 2))) continue;
      x += pill(ctx, x, yb, `${chLabel(c)} ${formatSI(s.ch[c].vdiv, 'V')}/div`, pal.traces[c], size) + gap;
    }
    if (s.math.on) x += pill(ctx, x, yb, `MATH ${formatSI(s.math.vdiv, 'V')}/div`, pal.traces[4], size) + gap;
    const edge = { rise: '↑', fall: '↓', any: '↕' }[s.trig.edge];
    let xr = g.x + g.w - gap;
    xr -= pill(ctx, xr, yb, `${chLabel(s.trig.src)} ${edge} ${formatSI(s.trig.level, 'V')}`, pal.traces[s.trig.src] || pal.traces[0], size, 'right') + gap;
    pill(ctx, xr, yb, `${formatSI(s.time.tdiv, 's')}/div`, '#eee8de', size, 'right');
  } else if (s.mode === 'xy') {
    x += pill(ctx, x, yb, `X ${chLabel(s.xy.x)} ${formatSI(s.xy.x === MATH ? s.math.vdiv : s.ch[s.xy.x].vdiv, 'V')}/div`, pal.traces[s.xy.x], size) + gap;
    pill(ctx, x, yb, `Y ${chLabel(s.xy.y)} ${formatSI(s.xy.y === MATH ? s.math.vdiv : s.ch[s.xy.y].vdiv, 'V')}/div`, pal.traces[s.xy.y], size);
  } else if (s.mode === 'fft' || s.mode === 'waterfall') {
    pill(ctx, x, yb, `Spectrum · ${s.fft.size} points · ${s.fft.window}`, '#eee8de', size);
  } else if (s.mode === 'ring') {
    pill(ctx, x, yb, `Ring · ${chLabel(s.ring.src)} · ${s.ring.lock === 'strobe' ? `strobe ${formatSI(s.ring.ref, 'Hz', 5)}` : 'locked'}`, pal.traces[s.ring.src], size);
  }
  // readings, above the scales
  if (o.meas && s.meas.items.length) {
    let y = yb - size * 2.4;
    for (let c = 0; c < 5; c++) {
      const m = o.meas.ch[c];
      if (!m) continue;
      const parts = s.meas.items.map((it) => `${MEAS_INFO[it].name} ${formatMeas(it, m)}`).join('   ');
      pill(ctx, g.x + gap, y, `${chLabel(c)}  ${parts}`, pal.traces[c], size);
      y -= size * 2.2;
    }
  }
  if (o.session) {
    ctx.font = `500 ${Math.round(size * 0.85)}px Inter, sans-serif`;
    ctx.fillStyle = 'rgba(238,232,222,0.45)';
    ctx.textBaseline = 'alphabetic';
    const t = o.session;
    ctx.fillText(t, g.x + g.w - gap - ctx.measureText(t).width, g.y + gap + size * 3.4);
  }
  ctx.restore();
}
