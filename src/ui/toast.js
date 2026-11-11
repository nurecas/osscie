// Non-blocking notifications.

import { h, icon } from './dom.js';

let host = null;

/**
 * @param {string} message
 * @param {{kind?: 'info'|'ok'|'warn'|'err', ms?: number, action?: {label: string, run: () => void}}} [o]
 */
export function toast(message, o = {}) {
  if (!host) {
    host = h('div.toasts', { role: 'status', 'aria-live': 'polite' });
    document.body.append(host);
  }
  const kind = o.kind || 'info';
  const name = { ok: 'circle-check', warn: 'triangle-alert', err: 'triangle-alert', info: 'info' }[kind];
  const body = h('div.t-body', null, h('div.t-msg', { text: message }));
  if (o.action) {
    body.append(h('div', null, h('button.btn.small', { type: 'button', onclick: () => { o.action.run(); el.remove(); } }, o.action.label)));
  }
  const el = h('div.toast', { class: kind }, icon(name, 17), body);
  host.append(el);
  const ms = o.ms ?? (kind === 'err' ? 8000 : o.action ? 9000 : 3800);
  setTimeout(() => {
    el.style.transition = 'opacity .4s, transform .4s';
    el.style.opacity = '0';
    el.style.transform = 'translateY(6px)';
    setTimeout(() => el.remove(), 420);
  }, ms);
  while (host.children.length > 4) host.firstChild.remove();
  return el;
}
