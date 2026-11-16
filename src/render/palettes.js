// Phosphor palettes: trace colours for CH1-CH4, MATH and REF, background, graticule and accent.

const hex = (h) => {
  const v = parseInt(h.slice(1), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
};
const lin = (c) => c.map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));

const RAW = {
  gold: {
    name: 'Pūrṇam gold', traces: ['#ffb347', '#47d6c8', '#ff6f9f', '#a493ff', '#f4ead8', '#7f93a8'],
    bg: '#07060a', grid: '#c9a46a', accent: '#ffb347',
  },
  phosphor: {
    name: 'P31 green', traces: ['#5dff8c', '#b4ff7a', '#5ff0ff', '#ffe36b', '#e8fff0', '#5f8a6a'],
    bg: '#020604', grid: '#5dbb7c', accent: '#5dff8c',
  },
  ice: {
    name: 'Ice', traces: ['#7fd6ff', '#c7a6ff', '#7dffd1', '#ffd27f', '#f0f6ff', '#7c8aa0'],
    bg: '#04060b', grid: '#7a9cc4', accent: '#7fd6ff',
  },
  amber: {
    name: 'P3 amber', traces: ['#ffab1f', '#ff6a2b', '#ffd36b', '#ff8f6b', '#fff1d6', '#8d7660'],
    bg: '#080503', grid: '#b98a3c', accent: '#ffab1f',
  },
  plasma: {
    name: 'Plasma', traces: ['#ff5fd2', '#5fa8ff', '#ffd25f', '#5fffb4', '#f6eaff', '#8a7fa0'],
    bg: '#06040a', grid: '#9a7cc4', accent: '#ff5fd2',
  },
  mono: {
    name: 'White', traces: ['#f2f2f2', '#b9c4d0', '#d9d0c4', '#c4d0b9', '#ffffff', '#7a7a7a'],
    bg: '#050505', grid: '#9a9a9a', accent: '#f2f2f2',
  },
};

/**
 * @param {string} key
 * @returns {{key: string, name: string, traces: string[], tracesLin: number[][], bg: string, bgLin: number[],
 *   grid: string, gridLin: number[], accent: string}}
 */
export function palette(key) {
  const p = RAW[key] || RAW.gold;
  return {
    key: RAW[key] ? key : 'gold',
    ...p,
    tracesLin: p.traces.map((h) => lin(hex(h))),
    bgLin: lin(hex(p.bg)),
    gridLin: lin(hex(p.grid)),
  };
}

/**
 * A palette with custom trace colours laid over it (empty or invalid entries keep the palette's own).
 * @param {ReturnType<typeof palette>} p
 * @param {string[]} [colors] CH1-CH4, math, reference as #rrggbb
 */
export function withColors(p, colors) {
  if (!colors || !colors.some((c) => /^#[0-9a-f]{6}$/i.test(c || ''))) return p;
  const traces = p.traces.map((c, i) => (/^#[0-9a-f]{6}$/i.test(colors[i] || '') ? colors[i].toLowerCase() : c));
  return { ...p, traces, tracesLin: traces.map((h) => lin(hex(h))) };
}

/** The palette the settings ask for, custom colours included. @param {any} s settings */
export function paletteFor(s) {
  return withColors(palette(s.disp.palette), s.disp.colors);
}

export const PALETTE_KEYS = Object.keys(RAW);
export const PALETTE_NAMES = Object.fromEntries(Object.entries(RAW).map(([k, v]) => [k, v.name]));
