// The high-voltage safety check: probe factors above ×10 are for high-voltage probes (mains and above).
// Choosing one the first time explains what keeps the person and their computer safe, and asks them to confirm.
// Also the help behind the clipping notice: why an input clips and what to do, mains included.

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

/** What to do for each kind of input, when it clips. */
function clipAdvice(app, chans) {
  const kind = app.sources.current ? app.sources.current.kind : '';
  const li = (...c) => h('li', null, ...c);
  const b = (t) => h('b', { text: t });
  const probe = li('Then set the channel\'s ', b('probe factor'), ' (under Channels) to the attenuation you used, so the readings show the real voltage.');
  if (kind === 'usb') {
    const s = app.store.get('sources.hantek');
    const widest = chans.every((c) => s.gain[Number(c.slice(2)) - 1] === 1);
    return [
      h('ul', null,
        li(widest ? 'The channel is on the scope\'s widest range already, ±5 V.'
          : s.autoRange ? 'Auto range is moving the channel to a wider range.'
            : ['Choose a wider range (up to ±5 V) under ', b('Input'), ', or turn on auto range below.']),
        li('For more than ±5 V, switch the probe to ', b('×10'), ': the scope then reads up to ±50 V (stay under its rated maximum input).'),
        probe),
    ];
  }
  if (kind === 'audio' || kind === 'tab') {
    return [
      h('ul', null,
        li('Turn the input level down: the gain knob on your audio interface, or the input volume in your computer\'s sound settings. A line input takes about ±1 V; a microphone input far less.'),
        li('For larger signals (under 30 V only), put a resistor divider in front, for example 9 kΩ and 1 kΩ for about ×10. The input\'s own resistance changes the factor a little, so check it against a known voltage.'),
        probe),
    ];
  }
  if (kind === 'file' || kind === 'replay' || kind === 'data') {
    return [h('ul', null, li('The recording itself is clipped: record it again with the level lower. Nothing here can restore the cut-off tops.'))];
  }
  return [
    h('ul', null,
      li('A microcontroller board reads from 0 V to its supply (3.3 V or 5 V). Outside that it clips, and above it the pin can be damaged: use a resistor divider.'),
      probe),
  ];
}

/**
 * Explains a clipping input: why it happens and what to do, with the probe factors for mains.
 * @param {any} app
 * @param {string[]} chans the clipping channels, as "CH1"
 */
export function explainClipping(app, chans) {
  const kind = app.sources.current ? app.sources.current.kind : '';
  const usbManual = kind === 'usb' && !app.store.get('sources.hantek.autoRange');
  const names = chans.length ? chans.join(' and ') : 'The input';
  const th = (t) => h('th', { text: t });
  const td = (t) => h('td', { text: t });
  const close = h('button.btn', { type: 'button', text: 'Close', onclick: () => dlg.close() });
  const auto = usbManual && h('button.btn.primary', {
    type: 'button',
    onclick: () => { app.store.set('sources.hantek.autoRange', true); dlg.close(); },
  }, icon('gauge', 16), h('span', { text: 'Turn on auto range' }));
  const dlg = openDialog('The input is clipping', 'triangle-alert', [
    h('div.prose', null,
      h('p', null, `${names} ${chans.length > 1 ? 'are' : 'is'} past the range of the input, so the tops of the wave are cut off and the readings are wrong. `
        + 'It happens in the input hardware, before Osscie sees the signal, so a larger V/div cannot fix it.'),
      h('h3', { text: 'What to do' }),
      ...clipAdvice(app, chans),
      h('p.note', null, 'If the trace only runs off the top or bottom of the screen and this notice is gone, the input is fine: raise V/div or press Auto-set.'),
      h('h3', { text: 'Measuring mains: 100 to 120 V, or 230 V' }),
      h('p', null, 'Only through an ', h('b', { text: 'isolated high-voltage differential probe' }), ' rated for mains (CAT II or better). Never connect mains to a USB scope, an audio input or a board, directly or through a homemade divider: they share ground with your computer. Set the probe to at least:'),
      h('table.clip-table', null,
        h('thead', null, h('tr', null, th('Input'), th('120 V (170 V peak)'), th('230 V (325 V peak)'))),
        h('tbody', null,
          h('tr', null, td('USB scope, ±5 V'), td('×50'), td('×100')),
          h('tr', null, td('Audio line input, about ±1 V'), td('×200'), td('×500')))),
      h('p', null, 'Choose the same factor as the channel\'s probe in Osscie, then 50 V/div or 100 V/div. The Mains demo shows what to expect.')),
  ], { foot: [close, auto].filter(Boolean) });
  dlg.el.classList.add('dlg-warn');
  return dlg;
}
