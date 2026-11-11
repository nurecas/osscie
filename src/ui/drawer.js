// The session drawer: the live timeline, notes and bookmarks, recording, and past sessions.

import { h, icon, clock } from './dom.js';
import { toast } from './toast.js';

const TYPE_ICON = {
  start: 'sparkles', source: 'plug-zap', settings: 'sliders-horizontal', warning: 'triangle-alert', error: 'triangle-alert',
  note: 'sticky-note', bookmark: 'bookmark', capture: 'camera', export: 'download', record: 'disc', measure: 'ruler',
};
const FILTERS = [
  { key: 'all', label: 'All', types: null },
  { key: 'notes', label: 'Notes', types: ['note', 'bookmark', 'capture'] },
  { key: 'events', label: 'Events', types: ['start', 'source', 'warning', 'error', 'record'] },
  { key: 'settings', label: 'Settings', types: ['settings'] },
  { key: 'exports', label: 'Exports', types: ['export'] },
];

export function drawer(app) {
  const session = app.session;
  const nameInput = h('input', { type: 'text', 'aria-label': 'Session name', maxlength: 120 });
  nameInput.value = session.meta.name;
  nameInput.addEventListener('change', () => session.rename(nameInput.value));
  const meta = h('div.drawer-meta');
  const recBtn = h('button.btn.small.rec', { type: 'button', title: 'Keep the raw signal in this session, for replay and render-later video' },
    h('span.rec-dot'), h('span', { text: 'Record signal' }));
  recBtn.addEventListener('click', () => app.toggleRecording());
  const closeBtn = h('button.btn.icon-only.ghost', { type: 'button', 'aria-label': 'Close the session log', onclick: () => close() }, icon('x'));
  let filter = 'all';
  const filterBar = h('div.filter', { role: 'group', 'aria-label': 'Show' }, FILTERS.map((f) => {
    const btn = h('button.chip-toggle', { type: 'button', text: f.label, onclick: () => { filter = f.key; render(); } });
    return btn;
  }));
  const list = h('div.drawer-list', { role: 'log', 'aria-label': 'Session timeline' });
  const noteInput = h('input', { type: 'text', placeholder: 'Write a note…', 'aria-label': 'Note', maxlength: 2000 });
  const addNote = () => { session.note(noteInput.value); noteInput.value = ''; };
  noteInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') addNote(); if (e.key === 'Escape') noteInput.blur(); });
  const past = h('div.past', { hidden: true });
  const pastBtn = h('button.btn.small.ghost', { type: 'button' }, icon('history', 15), h('span', { text: 'Past sessions' }));
  pastBtn.addEventListener('click', async () => { past.hidden = !past.hidden; if (!past.hidden) await renderPast(); });
  const usage = h('span');

  const el = h('aside.drawer', { 'aria-label': 'Session log', 'aria-hidden': 'true', inert: true },
    h('div.drawer-head', null,
      h('div.drawer-title', null, icon('notebook-pen', 18), nameInput, closeBtn),
      meta,
      h('div.btn-row', null, recBtn,
        h('button.btn.small', { type: 'button', onclick: () => app.ui.openExport('session') }, icon('download', 15), h('span', { text: 'Export log' }))),
      filterBar),
    list,
    h('div.drawer-foot', null,
      h('div.note-input', null, noteInput,
        h('button.btn.icon-only', { type: 'button', 'aria-label': 'Add note', title: 'Add note', onclick: addNote }, icon('plus')),
        h('button.btn.icon-only', { type: 'button', 'aria-label': 'Bookmark this moment', title: 'Bookmark with a picture (B)', onclick: () => app.bookmark() }, icon('bookmark'))),
      h('div.btn-row', null, pastBtn, h('span.spacer'), usage),
      past));

  const urls = new Set();
  function entryEl(e) {
    const detail = [];
    if (e.type === 'settings' && e.data && e.data.by && e.data.by !== 'user') detail.push(`by ${e.data.by}`);
    if (e.type === 'export' && e.data && e.data.bytes) detail.push(`${(e.data.bytes / 1024).toFixed(0)} KB`);
    if (e.type === 'capture' && e.data) detail.push(`${e.data.n} samples · ${(e.data.channels || []).join(', ')}`);
    if (e.type === 'bookmark' && e.data && e.data.readings) {
      detail.push(e.data.readings.filter((r) => r.ch).slice(-2).map((r) => `${r.ch} ${r.freq ? `${Number(r.freq).toPrecision(4)} Hz` : ''}`).join(' · '));
    }
    const node = h('div.entry', { class: e.type },
      h('span.e-icon', null, icon(TYPE_ICON[e.type] || 'dot', 15)),
      h('div', null, h('div.e-msg', { text: e.msg }), detail.length ? h('div.e-detail', { text: detail.join(' · ') }) : null),
      h('span.e-time', { text: clock(e.t), title: new Date(e.wall).toLocaleString() }));
    if (e.blob && e.blob.type && e.blob.type.startsWith('image/')) {
      const url = URL.createObjectURL(e.blob);
      urls.add(url);
      node.children[1].append(h('img', { src: url, alt: 'Display at this moment', loading: 'lazy' }));
    }
    return node;
  }

  function visible(e) {
    const f = FILTERS.find((x) => x.key === filter);
    return !f.types || f.types.includes(e.type);
  }

  function render() {
    for (const u of urls) URL.revokeObjectURL(u);
    urls.clear();
    [...filterBar.children].forEach((b, i) => { b.classList.toggle('on', FILTERS[i].key === filter); b.setAttribute('aria-pressed', String(FILTERS[i].key === filter)); });
    list.replaceChildren(...session.entries.filter(visible).slice(-400).map(entryEl));
    list.scrollTop = list.scrollHeight;
  }

  session.subscribe((e) => {
    if (!el.classList.contains('open') || !visible(e)) return;
    const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    list.append(entryEl(e));
    if (list.children.length > 400) list.firstChild.remove();
    if (atBottom) list.scrollTop = list.scrollHeight;
  });

  async function renderPast() {
    const items = await session.past();
    if (!items.length) { past.replaceChildren(h('p.note', { text: session.ok ? 'No earlier sessions in this browser.' : 'This browser is not storing sessions.' })); return; }
    past.replaceChildren(...items.slice(0, 40).map((s) => h('div.past-item', null,
      icon(s.recorded ? 'disc' : 'notebook-pen', 15),
      h('div.grow', null, h('div', { text: s.name }), h('div', { text: `${new Date(s.started).toLocaleString()} · ${s.entries || 0} entries${s.recorded ? ' · recorded' : ''}` })),
      s.recorded ? h('button.btn.small.ghost', { type: 'button', title: 'Replay the recorded signal', onclick: () => app.sources.connect('replay', { sessionId: s.id, name: s.name }) }, icon('play', 14)) : null,
      h('button.btn.small.ghost', { type: 'button', title: 'Export', onclick: () => app.ui.openExport('session', s.id) }, icon('download', 14)),
      h('button.btn.small.ghost.danger', { type: 'button', title: 'Delete', 'aria-label': `Delete ${s.name}`, onclick: async () => {
        if (!confirm(`Delete “${s.name}”? This cannot be undone.`)) return;
        await session.remove(s.id);
        toast('Session deleted.');
        renderPast();
      } }, icon('trash-2', 14)))),
    h('button.btn.small.danger', { type: 'button', onclick: async () => {
      if (!confirm('Delete every stored session and recording in this browser? The current session stays.')) return;
      await session.clearAll();
      toast('All stored sessions deleted.');
      renderPast();
    } }, icon('trash-2', 14), h('span', { text: 'Delete all stored sessions' })));
  }

  let metaTimer = 0;
  async function updateMeta() {
    meta.replaceChildren(
      h('span', { text: `Started ${new Date(session.started).toLocaleTimeString()}` }),
      h('span', { text: clock(session.elapsed) }),
      h('span', { text: `${session.entries.length} entries` }),
      h('span', { text: `${session.readings.length} readings` }));
    recBtn.classList.toggle('on', !!(session.rec && session.rec.on));
    recBtn.lastChild.textContent = session.rec && session.rec.on ? 'Recording…' : 'Record signal';
    if (!session.ok) usage.textContent = 'Not stored (storage unavailable)';
    else {
      const est = await session.usage();
      usage.textContent = Number.isFinite(est.usage) ? `${(est.usage / 1e6).toFixed(1)} MB stored` : '';
    }
  }

  function open(focusNote) {
    el.classList.add('open');
    el.removeAttribute('inert');
    el.setAttribute('aria-hidden', 'false');
    render();
    updateMeta();
    clearInterval(metaTimer);
    metaTimer = setInterval(updateMeta, 1000);
    if (focusNote) setTimeout(() => noteInput.focus(), 60);
  }
  function close() {
    el.classList.remove('open');
    el.setAttribute('inert', '');
    el.setAttribute('aria-hidden', 'true');
    clearInterval(metaTimer);
  }
  return { el, open, close, toggle: () => (el.classList.contains('open') ? close() : open()), isOpen: () => el.classList.contains('open') };
}
