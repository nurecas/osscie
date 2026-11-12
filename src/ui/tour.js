// A short welcome tour on the first visit: what Osscie is, how to connect something, how to read and
// adjust the display, the views, and the session log. It can be skipped, and Help opens it again.

import { h, icon } from './dom.js';
import { openDialog } from './dialogs.js';

const KEY = 'osscie.welcome.v1';

const kbd = (t) => h('kbd', { text: t });
const STEPS = [
  {
    icon: 'activity', title: 'Welcome to Osscie',
    body: () => [
      h('p', { text: 'An oscilloscope in your browser. What you see is a demo signal: a breathing AM wave and a ringing square.' }),
      h('p.tour-quiet', { text: 'Nothing you do here leaves this device.' }),
    ],
  },
  {
    icon: 'plug-zap', title: 'Connect something real',
    body: () => [
      h('p', null, 'Press the ', h('b', { text: 'input chip' }), ' at the top left. Osscie reads USB oscilloscopes (Hantek 6022), microphones and audio interfaces, audio and CSV files, and USB serial or Bluetooth boards.'),
      h('p.tour-quiet', { text: 'USB scopes on Windows need a one-time driver step: Help → Inputs and setup walks you through it.' }),
    ],
  },
  {
    icon: 'hand', title: 'Read and adjust',
    body: () => [
      h('div.tour-keys', null,
        kbd('Scroll'), h('span', { text: 'time per division' }),
        kbd('Shift + scroll'), h('span', { text: 'volts per division' }),
        kbd('Drag'), h('span', { text: 'move the trace or the trigger point' }),
        kbd('Double-click'), h('span', { text: 'auto-set: Osscie finds a good view' })),
      h('p.tour-quiet', { text: 'Readings run along the bottom. The sliders button opens every control.' }),
    ],
  },
  {
    icon: 'box', title: 'Look at it another way',
    body: () => [
      h('p', null, 'Switch views at the top: ', h('b', { text: 'Time' }), ', ', h('b', { text: 'XY' }), ' for Lissajous figures and oscilloscope art, ',
        h('b', { text: 'Ring' }), ', ', h('b', { text: 'Spectrum' }), ', ', h('b', { text: 'Waterfall' }), ' and ', h('b', { text: '3D' }), '.'),
      h('p.tour-quiet', { text: 'Display settings change the glow, persistence and colours.' }),
    ],
  },
  {
    icon: 'notebook-pen', title: 'Keep a record',
    body: () => [
      h('p', { text: 'Each session is logged: inputs, settings, readings every second, your notes and bookmarks. Export pictures, video, data or the whole log.' }),
      h('p.tour-quiet', null, 'Press ', kbd('?'), ' any time for help and keyboard shortcuts.'),
    ],
  },
];

/** True until the tour has been seen (or skipped) once in this browser. */
export function shouldWelcome() {
  try { return !localStorage.getItem(KEY); } catch { return false; }
}

function markSeen() {
  try { localStorage.setItem(KEY, String(Date.now())); } catch { /* storage blocked: shows again next time */ }
}

/** Opens the tour. */
export function tour() {
  let i = 0;
  const art = h('div.tour-art', { 'aria-hidden': 'true' });
  const title = h('h3.tour-title', { id: 'tour-title' });
  const body = h('div.tour-body');
  const dots = h('div.tour-dots', { 'aria-hidden': 'true' }, STEPS.map(() => h('span')));
  const count = h('span.tour-count', { 'aria-live': 'polite' });
  const back = h('button.btn', { type: 'button', onclick: () => show(i - 1) }, icon('chevron-left', 16), h('span', { text: 'Back' }));
  // remembered at once (the dialog's close event comes a moment later, after a quick reload it would not)
  const finish = () => { markSeen(); dlg.close(); };
  const nextLabel = h('span');
  const next = h('button.btn.primary', { type: 'button', onclick: () => (i < STEPS.length - 1 ? show(i + 1) : finish()) }, nextLabel);
  const skip = h('button.btn.ghost', { type: 'button', text: 'Skip', onclick: finish });
  const card = h('div.tour', { role: 'group', 'aria-roledescription': 'slide', 'aria-labelledby': 'tour-title' }, art, title, body);
  const dlg = openDialog('Welcome', 'sparkles', [card], {
    foot: [skip, h('span.spacer'), dots, count, back, next],
    onClose: markSeen,
  });
  dlg.el.classList.add('dlg-tour');
  function show(k) {
    i = Math.max(0, Math.min(STEPS.length - 1, k));
    const s = STEPS[i];
    art.replaceChildren(icon(s.icon, 34));
    title.textContent = s.title;
    body.replaceChildren(...s.body());
    [...dots.children].forEach((d, n) => d.classList.toggle('on', n === i));
    count.textContent = `${i + 1} of ${STEPS.length}`;
    back.disabled = i === 0;
    nextLabel.textContent = i === STEPS.length - 1 ? 'Start' : 'Next';
    card.classList.remove('enter');
    void card.offsetWidth; // restart the entrance animation
    card.classList.add('enter');
    next.focus();
  }
  dlg.el.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight' && i < STEPS.length - 1) { e.preventDefault(); show(i + 1); }
    if (e.key === 'ArrowLeft' && i > 0) { e.preventDefault(); show(i - 1); }
  });
  show(0);
  return dlg;
}
