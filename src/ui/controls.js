// Controls bound to the settings store: segmented choices, switches, selects, 1-2-5 steppers, sliders,
// number fields. Each control writes with store.set() and redraws itself when its path changes.

import { h, icon, wheelSteps } from './dom.js';
import { formatSI, parseSI, stepIn } from '../engine/units.js';

/** Calls watchers when their store paths change. */
export class Binder {
  /** @param {import('../app/store.js').Store} store */
  constructor(store) {
    this.store = store;
    this.watchers = [];
    store.subscribe((changes) => this.notify(changes));
  }

  watch(path, fn) {
    this.watchers.push({ path, fn });
    fn(this.store.get(path));
  }

  notify(changes) {
    for (const w of this.watchers) {
      if (changes.some((c) => c.path === w.path || c.path.startsWith(`${w.path}.`) || w.path.startsWith(`${c.path}.`))) {
        w.fn(this.store.get(w.path));
      }
    }
  }

  /** Drops watchers whose elements left the document. */
  prune() {
    this.watchers = this.watchers.filter((w) => !w.el || w.el.isConnected);
  }

  own(el, path, fn) {
    this.watchers.push({ path, fn, el });
    fn(this.store.get(path));
    return el;
  }
}

let uid = 0;
const nextId = (p) => `${p}-${++uid}`;

/** A labelled row. */
export function row(label, control, hint) {
  const direct = /^(INPUT|SELECT)$/.test(control.tagName);
  if (direct && !control.id) control.id = nextId('c');
  const textId = nextId('l');
  // the visible label names the control (and the fields inside a composite control such as a stepper)
  const named = (el) => el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby')
    || (el.labels && [...el.labels].some((l) => l.textContent.trim()));
  if (!direct) {
    if (!named(control)) control.setAttribute('aria-labelledby', textId);
    for (const el of control.querySelectorAll('input, select')) if (!named(el)) el.setAttribute('aria-labelledby', textId);
  }
  if (hint) control.setAttribute('aria-description', hint);
  return h('div.row', null,
    h('label.row-label', { for: direct ? control.id : undefined }, h('span', { id: textId }, label),
      hint ? h('span.hint', { title: hint, 'aria-hidden': 'true' }, icon('info', 13)) : null),
    control);
}

/**
 * Segmented choice.
 * @param {Binder} b
 * @param {string} path
 * @param {{value: any, label?: string, icon?: string, title?: string}[]} options
 * @param {{label?: string, small?: boolean}} [o]
 */
export function segmented(b, path, options, o = {}) {
  const el = h('div.seg', { role: 'group', 'aria-label': o.label, class: o.small ? 'small' : '' });
  const buttons = options.map((opt) => h('button', {
    type: 'button', title: opt.title || opt.label || '', 'aria-label': opt.title || opt.label,
    onclick: () => b.store.set(path, opt.value),
  }, opt.icon ? icon(opt.icon, 16) : null, opt.label ? h('span', { text: opt.label }) : null));
  el.append(...buttons);
  return b.own(el, path, (v) => buttons.forEach((btn, i) => {
    const on = options[i].value === v;
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', String(on));
  }));
}

/** On/off switch. */
export function toggle(b, path, label, o = {}) {
  const input = h('input', { type: 'checkbox', role: 'switch', onchange: () => b.store.set(path, input.checked) });
  const el = h('label.switch', { title: o.hint || '' }, input, h('span.track', null, h('span.thumb')), label ? h('span.switch-label', { text: label }) : null);
  return b.own(el, path, (v) => { input.checked = !!v; });
}

/** Native select (values may be numbers). */
export function select(b, path, options, o = {}) {
  const el = h('select', { 'aria-label': o.label, onchange: () => b.store.set(path, options[el.selectedIndex].value) },
    options.map((opt) => h('option', { text: opt.label })));
  return b.own(el, path, (v) => {
    const i = options.findIndex((opt) => opt.value === v);
    el.selectedIndex = i >= 0 ? i : -1;
  });
}

/**
 * Stepper: − value + over a sequence (e.g. 1-2-5) or a numeric step; click the value to type one.
 * @param {Binder} b
 * @param {string} path
 * @param {{seq?: number[], step?: number, min?: number, max?: number, unit?: string, format?: (v: number) => string,
 *   label?: string, digits?: number, next?: (v: number, dir: number) => number}} o
 */
export function stepper(b, path, o) {
  const fmt = o.format || ((v) => formatSI(v, o.unit || '', o.digits || 3));
  const clampV = (v) => Math.min(o.max ?? Infinity, Math.max(o.min ?? -Infinity, v));
  const move = (dir) => {
    const v = b.store.get(path);
    const next = o.next ? o.next(v, dir) : o.seq ? stepIn(o.seq, v, dir) : clampV(Number((v + dir * (o.step || 1)).toPrecision(12)));
    b.store.set(path, next);
  };
  const value = h('button.step-value', { type: 'button', title: 'Click to type a value' });
  const input = h('input.step-input', { type: 'text', inputmode: 'decimal', 'aria-label': o.label, hidden: true });
  let cancelled = false;
  const commit = () => {
    if (input.hidden) return;
    const raw = parseSI(input.value);
    if (!cancelled && Number.isFinite(raw)) b.store.set(path, clampV(raw));
    cancelled = false;
    input.hidden = true; value.hidden = false;
  };
  value.addEventListener('click', () => {
    input.value = fmt(b.store.get(path)).replace('−', '-');
    value.hidden = true; input.hidden = false; input.focus(); input.select();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') commit();
    if (e.key === 'Escape') { e.stopPropagation(); cancelled = true; commit(); value.focus(); }
  });
  input.addEventListener('blur', commit);
  const el = h('div.stepper', { role: 'group', 'aria-label': o.label },
    h('button.step-btn', { type: 'button', 'aria-label': o.label ? `Decrease ${o.label}` : 'Decrease', onclick: () => move(-1) }, icon('minus', 15)),
    value, input,
    h('button.step-btn', { type: 'button', 'aria-label': o.label ? `Increase ${o.label}` : 'Increase', onclick: () => move(1) }, icon('plus', 15)));
  const wheel = wheelSteps();
  el.addEventListener('wheel', (e) => { e.preventDefault(); const d = wheel(e); if (d) move(-d); }, { passive: false });
  return b.own(el, path, (v) => { value.textContent = fmt(v); });
}

/**
 * Slider with a live value. With log: true the track is logarithmic between min and max (> 0).
 * @param {Binder} b
 * @param {string} path
 * @param {{min: number, max: number, step?: number, log?: boolean, format?: (v: number) => string, label?: string,
 *   zero?: boolean}} o zero: the far left of a log slider means 0
 */
export function slider(b, path, o) {
  const N = 1000;
  const toPos = (v) => {
    if (!o.log) return v;
    if (o.zero && v <= 0) return 0;
    return (Math.log(v / o.min) / Math.log(o.max / o.min)) * N;
  };
  const fromPos = (p) => {
    if (!o.log) return p;
    if (o.zero && p <= 0) return 0;
    return Number((o.min * (o.max / o.min) ** (p / N)).toPrecision(3));
  };
  const input = h('input', {
    type: 'range', min: o.log ? 0 : o.min, max: o.log ? N : o.max, step: o.log ? 1 : o.step || 'any',
    'aria-label': o.label,
    oninput: () => b.store.set(path, fromPos(Number(input.value)), 'slider'),
  });
  const out = h('output.slider-value');
  const el = h('div.slider', null, input, out);
  return b.own(el, path, (v) => {
    input.value = String(toPos(v));
    out.textContent = o.format ? o.format(v) : String(v);
    input.style.setProperty('--fill', `${(100 * (toPos(v) - Number(input.min))) / (Number(input.max) - Number(input.min))}%`);
  });
}

/** Text field for a number with SI prefixes ("1.5k", "500m"). */
export function numberField(b, path, o = {}) {
  const fmt = o.format || ((v) => formatSI(v, o.unit || '', 4));
  const input = h('input.num', { type: 'text', inputmode: 'decimal', 'aria-label': o.label });
  const commit = () => {
    const v = parseSI(input.value);
    if (Number.isFinite(v)) b.store.set(path, v);
    input.value = fmt(b.store.get(path)); // the value as stored, after clamping
  };
  input.addEventListener('change', commit);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { commit(); input.blur(); } });
  return b.own(input, path, (v) => { if (document.activeElement !== input) input.value = fmt(v); });
}

/** A plain button. */
export function button(label, iconName, onClick, o = {}) {
  return h('button.btn', { type: 'button', class: o.variant || '', title: o.title || label, 'aria-label': o.title || label, onclick: onClick, disabled: o.disabled },
    iconName ? icon(iconName, o.iconSize || 16) : null, label ? h('span', { text: label }) : null);
}

/** Collapsible section card. */
export function section(title, iconName, body, o = {}) {
  const content = h('div.section-body', null, body);
  const head = h('button.section-head', { type: 'button', 'aria-expanded': String(!o.closed) },
    icon(iconName, 16), h('span.section-title', { text: title }), o.extra || null, h('span.chev', null, icon('chevron-down', 15)));
  const el = h('section.section', { class: o.closed ? 'closed' : '', dataset: { key: o.key || title } }, head, content);
  head.addEventListener('click', () => {
    const closed = el.classList.toggle('closed');
    head.setAttribute('aria-expanded', String(!closed));
    if (o.onToggle) o.onToggle(closed);
  });
  return el;
}
