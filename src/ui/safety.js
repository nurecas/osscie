// The high-voltage safety check: probe factors above ×10 are for high-voltage probes (mains and above).
// Choosing one the first time explains what keeps the person and their computer safe, and asks them to confirm.

import { h, icon } from './dom.js';
import { openDialog } from './dialogs.js';

const KEY = 'osscie.hv.v1';

function acknowledged() {
  try { return !!localStorage.getItem(KEY); } catch { return false; }
}

/**
 * Runs onYes once the person has confirmed (now, or before in this browser); onNo when they cancel.
 * @param {() => void} onYes
 * @param {() => void} [onNo]
 */
export function confirmHighVoltage(onYes, onNo = () => {}) {
  if (acknowledged()) { onYes(); return; }
  let answered = false;
  // answered at once (the dialog's close event comes a moment later): the selector never lingers on a refused value
  const answer = (ok) => {
    if (answered) return;
    answered = true;
    if (ok) { try { localStorage.setItem(KEY, String(Date.now())); } catch { /* asks again next time */ } }
    if (dlg.el.open) dlg.close();
    if (ok) onYes(); else onNo();
  };
  const li = (...c) => h('li', null, ...c);
  const cancel = h('button.btn', { type: 'button', text: 'Cancel', onclick: () => answer(false) });
  const yes = h('button.btn.primary', { type: 'button', onclick: () => answer(true) },
    icon('shield-check', 16), h('span', { text: 'My probe is isolated and rated for this' }));
  const dlg = openDialog('Measuring high voltage', 'triangle-alert', [
    h('div.prose', null,
      h('p', null, 'Probe factors above ×10 are for ', h('b', { text: 'high-voltage probes' }), ': mains (100 to 240 V) and above.'),
      h('ul', null,
        li('Use an ', h('b', { text: 'isolated differential probe' }), ' rated for the voltage and its category (CAT II at a socket, CAT III at a distribution board), or a high-voltage probe made for your scope.'),
        li(h('b', { text: 'Never connect mains directly' }), ' to a USB scope\'s input or ground clip, an audio input or a microcontroller board. They share ground with your computer: one wrong clip can short through it, start a fire or give a lethal shock.'),
        li('Set the probe factor to the probe\'s attenuation (for example ×100) so the readings show the real voltage.'),
        li('If you are not trained to work on mains, do not.'))),
  ], { foot: [cancel, yes], onClose: () => answer(false) });
  dlg.el.classList.add('dlg-warn');
  return dlg;
}
