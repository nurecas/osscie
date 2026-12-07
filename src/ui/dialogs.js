// Modal dialogs: the input picker (Connect) and Help with setup guides, safety and privacy.

import { h, icon } from './dom.js';
import { availability } from '../app/capabilities.js';
import { DEMO_PRESETS } from '../sources/demo.js';
import { tour } from './tour.js';

/**
 * Opens a modal dialog. Returns {el, close, body, setFoot}.
 * @param {string} title
 * @param {string} iconName
 * @param {Node|Node[]} body
 * @param {{foot?: Node[], onClose?: () => void, tabs?: {label: string, icon: string, body: () => Node|Node[]}[], tab?: number}} [o]
 */
export function openDialog(title, iconName, body, o = {}) {
  const content = h('div.dlg-body');
  const foot = h('div.dlg-foot', { hidden: !o.foot }, o.foot || []);
  const close = () => { if (el.open) el.close(); };
  const head = h('div.dlg-head', null, icon(iconName, 20), h('h2', { text: title }),
    h('button.btn.icon-only.ghost', { type: 'button', 'aria-label': 'Close', onclick: close }, icon('x')));
  const el = h('dialog.dlg', { 'aria-label': title }, head);
  if (o.tabs) {
    const bar = h('div.tabs', { role: 'tablist' });
    const show = (i) => {
      [...bar.children].forEach((t, k) => { t.classList.toggle('on', k === i); t.setAttribute('aria-selected', String(k === i)); });
      content.replaceChildren(...[o.tabs[i].body()].flat());
      content.scrollTop = 0;
    };
    o.tabs.forEach((t, i) => bar.append(h('button', { type: 'button', role: 'tab', onclick: () => show(i) }, icon(t.icon, 15), h('span', { text: t.label }))));
    el.append(bar);
    show(o.tab || 0);
  } else {
    content.append(...[body].flat().filter(Boolean));
  }
  el.append(content, foot);
  el.addEventListener('close', () => { el.remove(); if (o.onClose) o.onClose(); });
  el.addEventListener('click', (e) => { if (e.target === el) close(); });
  document.body.append(el);
  el.showModal();
  return { el, close, body: content, setFoot: (nodes) => { foot.replaceChildren(...nodes); foot.hidden = !nodes.length; } };
}

/** File picker that resolves with the chosen file (or null). */
export function pickFile(accept) {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', accept, style: { display: 'none' } });
    input.addEventListener('change', () => { resolve(input.files && input.files[0] ? input.files[0] : null); input.remove(); });
    input.addEventListener('cancel', () => { resolve(null); input.remove(); });
    document.body.append(input);
    input.click();
  });
}

const INPUTS = [
  { kind: 'demo', icon: 'sparkles', title: 'Demo signals', text: 'Built-in signals: a breathing AM wave, a ringing square, Lissajous figures, a glitch to hunt, a torus knot.' },
  { kind: 'audio', icon: 'mic', title: 'Microphone or audio interface', text: 'Any input this device has: the built-in mic, a USB-C or USB audio interface, a headset adapter.', guide: 'audio' },
  { kind: 'file', icon: 'file-music', title: 'Audio file', text: 'WAV, MP3, FLAC or OGG. Oscilloscope music draws pictures in XY.' },
  { kind: 'tab', icon: 'monitor-speaker', title: 'Tab or system audio', text: 'The sound of another tab, such as a music video. Choose a tab and share its audio.' },
  { kind: 'usb', icon: 'usb', title: 'USB oscilloscope', text: 'Hantek 6022BE and 6022BL, SainSmart DDS120: 100 S/s to 48 MS/s. Osscie loads the open sigrok firmware into the scope.', guide: 'usb' },
  { kind: 'serial', icon: 'cpu', title: 'USB serial board', text: 'Raspberry Pi Pico, Arduino or ESP32 streaming Osscie frames or plotter-style text.', guide: 'diy' },
  { kind: 'ble', icon: 'bluetooth', title: 'Bluetooth', text: 'ESP32 or nRF52 boards with the Nordic UART service, for slow sensors without a cable.', guide: 'diy' },
  { kind: 'data', icon: 'file-spreadsheet', title: 'Data file', text: 'CSV from another scope or a logger: an optional time column and up to four channels.' },
];

/** The input picker. */
export function connectDialog(app) {
  const caps = app.caps;
  const cards = INPUTS.map((inp) => {
    const av = availability(inp.kind, caps);
    const badge = av.ok
      ? h('span.badge.ok', null, icon('check', 12), av.note ? 'Works here, with setup' : 'Works here')
      : h('span.badge.no', null, icon('info', 12), 'Not available here');
    let demoSel = null;
    const run = async () => {
      dlg.close();
      if (inp.kind === 'demo') {
        const preset = demoSel ? demoSel.value : 'showcase';
        await app.sources.connect('demo', {});
        app.applyDemoPreset(preset);
      } else if (inp.kind === 'file') {
        const f = await pickFile('audio/*,.wav,.mp3,.flac,.ogg,.oga,.m4a,.aac,.opus,.webm');
        if (f) app.sources.connect('file', { file: f });
      } else if (inp.kind === 'data') {
        const f = await pickFile('.csv,.tsv,.txt,text/csv,text/plain');
        if (f) app.sources.connect('data', { file: f });
      } else {
        app.sources.connect(inp.kind, {});
      }
    };
    const actions = h('div.btn-row', null,
      h('button.btn.small', { type: 'button', class: av.ok ? 'primary' : '', disabled: !av.ok, onclick: run },
        icon(inp.kind === 'file' || inp.kind === 'data' ? 'folder-open' : 'plug-zap', 15), h('span', { text: inp.kind === 'file' || inp.kind === 'data' ? 'Choose file' : 'Connect' })),
      inp.guide ? h('button.btn.small.ghost', { type: 'button', onclick: () => { dlg.close(); app.ui.openHelp(1, inp.guide); } }, 'Setup guide') : null);
    if (inp.kind === 'demo') {
      demoSel = h('select', { 'aria-label': 'Demo preset' }, Object.entries(DEMO_PRESETS).map(([k, p]) => h('option', { value: k, text: p.label })));
      demoSel.value = DEMO_PRESETS[app.store.get('sources.demo.preset')] ? app.store.get('sources.demo.preset') : 'showcase';
      actions.prepend(demoSel);
    }
    return h('div.card', { class: av.ok ? '' : 'unavailable' },
      h('div.card-icon', null, icon(inp.icon, 20)), h('h3', { text: inp.title }), h('p', { text: inp.text }), badge,
      av.why ? h('p', { text: av.why }) : null, av.note ? h('p', { text: av.note }) : null, actions);
  });
  const dlg = openDialog('Choose an input', 'plug-zap', [
    h('p.note', { style: { marginTop: '0' }, text: 'Everything stays in this browser. Nothing is uploaded.' }),
    h('div.cards', null, cards),
  ]);
  return dlg;
}

// ---------------------------------------------------------------- help

const p = (...c) => h('p', null, ...c);
const code = (t) => h('code', { text: t });
const pre = (t) => h('pre', { text: t });
const li = (...c) => h('li', null, ...c);

function startTab(app, close) {
  const key = (k, d) => [h('span', null, h('kbd', { text: k })), h('span', { text: d })];
  return h('div.prose', null,
    h('div.btn-row', null, h('button.btn.small', { type: 'button', onclick: () => { close(); tour(); } }, icon('sparkles', 15), h('span', { text: 'Take the tour' }))),
    p('Osscie is an oscilloscope in your browser. It opens on a demo; press ', h('b', { text: 'Choose an input' }), ' (the chip at the top left) to connect something real.'),
    h('h3', { text: 'On the display' }),
    h('ul', null,
      li('Scroll to change the time per division; hold Shift to change volts per division.'),
      li('Drag to move: sideways moves the trigger point, up and down moves the active channel.'),
      li('Pinch on a touch screen: across for time, up and down for volts.'),
      li('Drag the coloured tabs: left edge for each channel\'s zero, right edge for the trigger level, top edge for the trigger position.'),
      li('Double-click or double-tap for auto-set.')),
    h('h3', { text: 'Keys' }),
    h('div.keys', null,
      key('Space', 'Run or stop'), key('S', 'Single capture'), key('A', 'Auto-set'), key('1 – 4', 'Channel on or off'),
      key('M', 'Next display mode'), key('← →', 'Time per division'), key('↑ ↓', 'Volts per division (active channel)'),
      key('C', 'Cursors'), key('B', 'Bookmark this moment'), key('N', 'Write a note'), key('L', 'Session log'),
      key('E', 'Export'), key('P', 'Controls'), key('F', 'Full screen'), key('?', 'This help')),
    h('h3', { text: 'Modes' }),
    h('ul', null,
      li(h('b', { text: 'Time: ' }), 'the classic view. Intensity grading (in Display) layers thousands of sweeps: rare paths show cold, common ones hot.'),
      li(h('b', { text: 'XY: ' }), 'CH1 against CH2 for phase, Lissajous figures and oscilloscope music.'),
      li(h('b', { text: 'Ring: ' }), 'each cycle around a circle. In strobe mode it turns at the difference from a reference frequency, like a strobe tuner.'),
      li(h('b', { text: 'Spectrum and Waterfall: ' }), 'frequency content, now and over time.'),
      li(h('b', { text: '3D: ' }), 'recent sweeps in depth, spectrum mountains, or an XY tunnel through time.')),
    h('h3', { text: 'Sessions' }),
    p('Every session is logged: inputs, settings, readings each second, warnings, your notes and every export. Open the log with the notebook button. Exported images carry their settings inside; drop one back onto Osscie to restore them.'));
}

function inputsTab(app, focus) {
  const os = app.caps.os;
  const udev = [
    '# /etc/udev/rules.d/60-osscie.rules',
    'SUBSYSTEM=="usb", ATTR{idVendor}=="04b4", ATTR{idProduct}=="6022", MODE="0660", TAG+="uaccess"',
    'SUBSYSTEM=="usb", ATTR{idVendor}=="04b4", ATTR{idProduct}=="602a", MODE="0660", TAG+="uaccess"',
    'SUBSYSTEM=="usb", ATTR{idVendor}=="8102", ATTR{idProduct}=="8102", MODE="0660", TAG+="uaccess"',
    'SUBSYSTEM=="usb", ATTR{idVendor}=="1d50", ATTR{idProduct}=="608e", MODE="0660", TAG+="uaccess"',
  ].join('\n');
  const body = h('div.prose', null,
    h('h3#guide-usb', { text: 'USB oscilloscope (Hantek 6022BE, 6022BL, SainSmart DDS120)' }),
    p('Use Chrome or Edge on Windows, macOS, Linux, ChromeOS or Android (with a USB OTG adapter). Osscie uploads sigrok\'s open-source fx2lafw firmware into the scope\'s memory; the scope then restarts and you select it a second time. Nothing is written to the scope permanently.'),
    h('p', null, h('b', { text: 'Windows (once): ' }), 'browsers can only talk to devices that use the WinUSB driver.'),
    h('ol', null,
      li('Install Zadig (zadig.akeo.ie) and plug in the scope.'),
      li('In Zadig choose Options → List All Devices, pick the scope (USB ID 04B4 6022, or 04B4 602A for the BL), select WinUSB and press Install or Replace Driver.'),
      li('Connect the scope in Osscie: it loads the firmware and restarts as “fx2lafw” (USB ID 1D50 608E).'),
      li('In Zadig pick that new device, install WinUSB again, then select it in Osscie. Windows remembers both from then on.')),
    p('This replaces Hantek\'s own driver for that scope (OpenHantek6022 and sigrok PulseView use WinUSB too). To go back, uninstall the device in Device Manager.'),
    h('p', null, h('b', { text: 'macOS: ' }), 'nothing to install.'),
    h('p', null, h('b', { text: 'Linux: ' }), 'give your user access with a udev rule, then reload rules and replug:'),
    pre(udev), pre('sudo udevadm control --reload-rules && sudo udevadm trigger'),
    h('p', null, h('b', { text: 'Ranges: ' }), 'the 6022 measures about ±5 V on its widest range with a ×1 probe (±50 V with ×10). Set the channel\'s probe to match, and use Calibrate zero with the probes grounded for accurate DC levels. Auto range (on by default) moves a channel to a wider range as soon as it clips and to a finer one when the signal is small; choosing a range yourself turns it off.'),
    h('p', null, h('b', { text: 'Sample rates: ' }), '100 S/s to 48 MS/s. The scope\'s firmware goes no slower than 100 kS/s, so below that Osscie averages runs of its samples: less noise, windows of minutes and fine spectra of slow signals, but nothing faster than half the rate shows. Following the timebase picks a slower rate by itself when a long window would not fit in memory.'),
    h('p', null, h('b', { text: 'Mains and above: ' }), 'measure 100 to 240 V and higher only through an isolated high-voltage differential probe rated for it, never with the scope\'s own probe or ground clip. Set the channel\'s probe factor to the differential probe\'s attenuation (×20 to ×1000); volts per division go up to 1 kV.'),
    h('h3#guide-audio', { text: 'Microphone and audio interfaces' }),
    h('ul', null,
      li('Any browser, including Safari on iPhone and iPad. On USB-C phones and tablets a class-compliant audio interface or a headset adapter works.'),
      li('Audio inputs are AC-coupled: they show changes, not steady voltages, and roll off below about 20 Hz. DC-coupled interfaces such as the Expert Sleepers ES-8 and ES-9 show true DC (turn off DC block).'),
      li('Calibrate: feed a sine of known amplitude and set “full scale” until Pk-pk reads right.'),
      li('Line inputs take about ±1 V, microphone inputs far less. Probe circuits only through an attenuator, and never anything connected to mains.')),
    h('h3#guide-diy', { text: 'USB serial and Bluetooth boards' }),
    p('Any board can stream to Osscie: binary frames for speed, or simple text lines like the Arduino Serial Plotter. The format is in ', h('a', { href: 'docs/PROTOCOL.md', target: '_blank', rel: 'noopener', text: 'docs/PROTOCOL.md' }), ', and ready sketches for Arduino Uno, Raspberry Pi Pico and ESP32 Bluetooth are in the ', h('a', { href: 'firmware/README.md', target: '_blank', rel: 'noopener', text: 'firmware folder' }), '.'),
    h('ul', null,
      li('USB serial works in Chrome and Edge on computers, Chrome 148+ on Android and Firefox 151+ on computers. Windows and macOS need no driver for the Pico or ESP32-S3; CH340 boards may need the maker\'s driver.'),
      li(os === 'linux' ? h('span', null, 'On Linux add yourself to the serial group: ', code('sudo usermod -aG dialout $USER'), ', then log in again.') : 'On Linux, add yourself to the dialout group for serial ports.'),
      li('Bluetooth needs Chrome or Edge on Windows, macOS, Android or ChromeOS. On macOS allow the browser in System Settings → Privacy → Bluetooth.')),
    h('h3#guide-phone', { text: 'Phones and tablets' }),
    h('ul', null,
      li('Android with Chrome: everything above, with a USB OTG adapter for USB devices.'),
      li('iPhone and iPad: audio inputs, files and the demo. Apple\'s browsers cannot reach USB or Bluetooth devices.')));
  if (focus) setTimeout(() => { const t = body.querySelector(`#guide-${focus}`); if (t) t.scrollIntoView({ block: 'start' }); }, 30);
  return body;
}

function safetyTab() {
  return h('div.prose', null,
    p(h('b', { text: 'Keep yourself and your computer safe.' }), ' A scope probe connects your circuit to your computer.'),
    h('ul', null,
      li(h('b', { text: 'Never connect mains directly' }), ' to a USB scope, an audio input or a board. They share ground with the computer; a ground clip on the wrong point can short a circuit through it, start a fire or give a lethal shock.'),
      li('To measure mains (100 to 240 V) or more, use an isolated high-voltage differential probe rated for the voltage and its category (CAT II at a socket, CAT III at a distribution board), and set the channel\'s probe factor to its attenuation. If you are not trained to work on mains, do not.'),
      li('Stay inside the input range: about ±5 V for the Hantek 6022 with a ×1 probe, about ±1 V for line inputs, 0 to 3.3 V for most microcontroller pins. When an input clips, the notice on the display explains what to do.'),
      li('For 120 V mains, set the high-voltage probe to at least ×50 on the USB scope (×200 into a line input); for 230 V, ×100 (×500 into a line input).'),
      li('For audio inputs and DIY boards, put a resistor divider, clamp diodes and a series resistor in front of the input.'),
      li('Battery-powered laptops are safer than desktops when you are unsure about grounds.')));
}

function aboutTab(app) {
  return h('div.prose', null,
    p(h('b', { text: 'Osscie' }), ' is a web oscilloscope. It runs entirely in your browser.'),
    h('h3', { text: 'Privacy' }),
    h('ul', null,
      li('Nothing is uploaded. Signals, sessions and exports stay on this device.'),
      li('Settings live in this browser\'s storage; sessions in its database. You can delete them from the session log.'),
      li('The page loads no third-party scripts, fonts or trackers, and a strict content security policy keeps it that way.')),
    h('h3', { text: 'Made with' }),
    p('three.js (MIT), mp4-muxer, webm-muxer and gifenc (MIT), Lucide icons (ISC), Inter, JetBrains Mono and Montserrat Alternates (SIL OFL), and sigrok\'s fx2lafw firmware (GPL-2.0-or-later) for the Hantek scopes. Licences are in ', h('a', { href: 'vendor/LICENSES.md', target: '_blank', rel: 'noopener', text: 'vendor/LICENSES.md' }), '.'),
    h('h3', { text: 'This browser' }),
    h('div.kv', null,
      h('span', { text: 'System' }), h('b', { text: app.caps.os }), h('span', { text: 'Browser' }), h('b', { text: app.caps.browser }),
      h('span', { text: 'USB / serial / Bluetooth' }), h('b', { text: [app.caps.usb, app.caps.serial, app.caps.bluetooth].map((x) => (x ? 'yes' : 'no')).join(' / ') }),
      h('span', { text: 'Video export' }), h('b', { text: app.caps.webcodecs ? 'frame-accurate (WebCodecs)' : app.caps.recorder ? 'live recording' : 'not available' }),
      h('span', { text: 'Version' }), h('b', { text: app.version })));
}

export function helpDialog(app, tab = 0, focus) {
  let dlg = null;
  dlg = openDialog('Help', 'circle-help', null, {
    tab,
    tabs: [
      { label: 'Start', icon: 'sparkles', body: () => startTab(app, () => dlg && dlg.close()) },
      { label: 'Inputs and setup', icon: 'plug-zap', body: () => inputsTab(app, focus) },
      { label: 'Safety', icon: 'shield-check', body: () => safetyTab() },
      { label: 'Privacy and about', icon: 'lock', body: () => aboutTab(app) },
    ],
  });
  return dlg;
}
