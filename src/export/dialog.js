// The Export dialog: image, video, data, session log and presets.

import { h, icon, download, stamp } from '../ui/dom.js';
import { openDialog, pickFile } from '../ui/dialogs.js';
import { toast } from '../ui/toast.js';
import { renderImage, renderSvg } from './image.js';
import { LiveRecorder, liveMime, renderVideo, recordedSeconds } from './video.js';
import { csv, wav, zip } from './formats.js';
import { presetOf, encodeShare, readSettingsFromFile } from './presets.js';
import { READING_COLUMNS } from '../session/session.js';
import { SETTINGS, PRESET_KEYS, defaults } from '../app/schema.js';

const PREFS_KEY = 'osscie.export.v1';
const SHAPES = {
  window: { label: 'As the display', ratio: null },
  '16:9': { label: 'Wide 16:9', ratio: 16 / 9 },
  '1:1': { label: 'Square', ratio: 1 },
  '4:5': { label: 'Portrait 4:5', ratio: 4 / 5 },
  '9:16': { label: 'Tall 9:16', ratio: 9 / 16 },
};

function loadPrefs() {
  const d = { imgStyle: 'lab', imgShape: 'window', imgSize: 2160, imgFormat: 'png', sidecar: false, names: true, vidStyle: 'art', vidShape: '16:9', vidSize: 1080, vidFps: 30, vidFormat: 'mp4', vidSound: true, liveStyle: 'lab', liveSound: true };
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    for (const k of Object.keys(d)) if (p && typeof p[k] === typeof d[k]) d[k] = p[k];
  } catch { /* defaults */ }
  return d;
}

function savePrefs(p) {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* ignore */ }
}

/** Pixel size for a shape and the size of its shorter side. */
function sizeFor(app, shape, short) {
  let ratio = SHAPES[shape] ? SHAPES[shape].ratio : null;
  if (!ratio) { const r = app.ui.stage.getBoundingClientRect(); ratio = r.width / Math.max(1, r.height); }
  const w = ratio >= 1 ? Math.round(short * ratio) : short, hh = ratio >= 1 ? short : Math.round(short / ratio);
  return [w - (w % 2), hh - (hh % 2)];
}

function seg(options, get, set) {
  const el = h('div.seg', { role: 'group' });
  const buttons = options.map(([v, label]) => h('button', { type: 'button', onclick: () => { set(v); paint(); } }, h('span', { text: label })));
  const paint = () => buttons.forEach((b, i) => { b.classList.toggle('on', options[i][0] === get()); b.setAttribute('aria-pressed', String(options[i][0] === get())); });
  el.append(...buttons);
  paint();
  return el;
}

function choose(options, get, set, label) {
  const el = h('select', { 'aria-label': label }, options.map(([, l]) => h('option', { text: l })));
  el.selectedIndex = Math.max(0, options.findIndex(([v]) => v === get()));
  el.addEventListener('change', () => set(options[el.selectedIndex][0]));
  return el;
}

const row = (label, control) => h('div.row', null, h('span.row-label', { text: label }), control);
const fname = (kind, ext) => `osscie-${stamp()}-${kind}.${ext}`;

function save(app, blob, name, kind, meta = {}) {
  download(blob, name);
  app.session.exported(kind, name, { bytes: blob.size, ...meta });
  toast(`Saved ${name}`, { kind: 'ok' });
}

// ---------------------------------------------------------------- image
function imageTab(app, P) {
  const info = h('p.note');
  const update = () => {
    const [w, hh] = sizeFor(app, P.imgShape, P.imgSize);
    info.textContent = `${w} × ${hh} pixels${P.imgFormat === 'png' ? '. The PNG carries its settings inside; drop it back onto Osscie to restore them.' : ''}`;
    savePrefs(P);
  };
  const go = async (copy) => {
    const [w, hh] = sizeFor(app, P.imgShape, P.imgSize);
    try {
      if (P.imgFormat === 'svg') {
        const blob = renderSvg(app, { width: w, height: hh, style: P.imgStyle, plotter: P.plotter, names: P.names });
        save(app, blob, fname(P.plotter ? 'plotter' : 'traces', 'svg'), 'vector image', { width: w, height: hh });
        return;
      }
      if (copy) {
        // the clipboard call happens within the click (Safari requires it); the picture follows
        const made = renderImage(app, { width: w, height: hh, style: P.imgStyle, format: 'png', names: P.names }).then((r) => r.blob);
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': made })]);
        const blob = await made;
        app.session.exported('image to the clipboard', `${w}×${hh} PNG`, { bytes: blob.size });
        toast('Copied the image.', { kind: 'ok' });
        return;
      }
      const { blob, prov } = await renderImage(app, { width: w, height: hh, style: P.imgStyle, format: P.imgFormat, names: P.names });
      // a browser without a WebP encoder hands back PNG: name the file for what it is
      const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[blob.type] || 'png';
      if (P.imgFormat === 'webp' && ext !== 'webp') toast('This browser cannot write WebP, so the image is a PNG.');
      const name = fname(app.store.get('mode'), ext);
      save(app, blob, name, 'image', { width: w, height: hh, style: P.imgStyle });
      if (P.sidecar) download(new Blob([JSON.stringify(prov, null, 2)], { type: 'application/json' }), name.replace(/\.\w+$/, '.json'));
    } catch (err) { toast(String(err.message || err), { kind: 'err' }); }
  };
  const plotter = h('label.switch', null, h('input', { type: 'checkbox', role: 'switch', onchange: (e) => { P.plotter = e.target.checked; } }), h('span.track', null, h('span.thumb')), h('span.switch-label', { text: 'Plain strokes for a pen plotter' }));
  update();
  return h('div.form', null,
    row('Style', seg([['lab', 'Lab view'], ['art', 'Art view']], () => P.imgStyle, (v) => { P.imgStyle = v; update(); })),
    h('p.note', { text: 'Lab view adds scales, readings and the time; art view is the glow alone.' }),
    row('Shape', choose(Object.entries(SHAPES).map(([k, v]) => [k, v.label]), () => P.imgShape, (v) => { P.imgShape = v; update(); }, 'Shape')),
    row('Size', choose([[1080, '1080 (HD)'], [1440, '1440'], [2160, '2160 (4K)'], [4320, '4320 (8K)']], () => P.imgSize, (v) => { P.imgSize = v; update(); }, 'Shorter side')),
    row('Format', seg([['png', 'PNG'], ['jpeg', 'JPEG'], ['webp', 'WebP'], ['svg', 'SVG']], () => P.imgFormat, (v) => { P.imgFormat = v; update(); })),
    row('Vector', plotter),
    row('Names', h('label.switch', null, h('input', { type: 'checkbox', role: 'switch', checked: P.names, onchange: (e) => { P.names = e.target.checked; savePrefs(P); } }), h('span.track', null, h('span.thumb')), h('span.switch-label', { text: 'Include the session and input names' }))),
    row('Settings file', h('label.switch', null, h('input', { type: 'checkbox', role: 'switch', checked: P.sidecar, onchange: (e) => { P.sidecar = e.target.checked; savePrefs(P); } }), h('span.track', null, h('span.thumb')), h('span.switch-label', { text: 'Also save a .json beside it' }))),
    info,
    h('div.btn-row', null,
      h('button.btn.primary', { type: 'button', onclick: () => go(false) }, icon('camera', 16), h('span', { text: 'Save image' })),
      app.caps.clipboardImage ? h('button.btn', { type: 'button', onclick: () => go(true) }, icon('clipboard-copy', 16), h('span', { text: 'Copy' })) : null));
}

// ---------------------------------------------------------------- video
const previews = new Set();

/** Stops a live recording and saves it (also when the dialog closes, so it never runs unseen). */
async function stopLive(app) {
  const rec = app.liveRec;
  if (!rec) return;
  app.liveRec = null;
  try {
    const blob = await rec.stop();
    save(app, blob, fname('live', blob.type.includes('mp4') ? 'mp4' : 'webm'), 'live video', { seconds: rec.seconds });
  } catch (err) { toast(String(err.message || err), { kind: 'err' }); }
}

function videoTab(app, P, sessionId) {
  const body = h('div.form');
  const mime = liveMime();
  // live recording
  const liveBtn = h('button.btn.primary', { type: 'button' });
  const liveInfo = h('p.note');
  let timer = 0;
  const paintLive = () => {
    if (!liveBtn.isConnected && timer) { clearInterval(timer); timer = 0; } // the dialog closed
    const on = !!app.liveRec;
    liveBtn.replaceChildren(icon(on ? 'square' : 'circle-dot', 16), h('span', { text: on ? 'Stop and save' : 'Start recording' }));
    liveInfo.textContent = on ? `Recording… ${app.liveRec.seconds.toFixed(1)} s` : mime ? `Records what you see, with sound when the input has it (${mime.split(';')[0]}).` : 'This browser cannot record video.';
  };
  liveBtn.disabled = !mime;
  liveBtn.addEventListener('click', async () => {
    if (app.liveRec) {
      clearInterval(timer);
      await stopLive(app);
      paintLive();
      return;
    }
    try {
      const rec = new LiveRecorder(app, { style: P.liveStyle, sound: P.liveSound });
      await rec.start();
      app.liveRec = rec;
      app.session.log('record', 'Started a live video recording');
      timer = setInterval(paintLive, 500);
      paintLive();
    } catch (err) { toast(String(err.message || err), { kind: 'err' }); }
  });
  paintLive();
  body.append(h('div.sub-title', { text: 'Record live' }),
    row('Style', seg([['lab', 'Lab view'], ['art', 'Art view']], () => P.liveStyle, (v) => { P.liveStyle = v; savePrefs(P); })),
    row('Sound', h('label.switch', null, h('input', { type: 'checkbox', role: 'switch', checked: P.liveSound, onchange: (e) => { P.liveSound = e.target.checked; savePrefs(P); } }), h('span.track', null, h('span.thumb')), h('span.switch-label', { text: 'Include the input\'s sound' }))),
    liveInfo, h('div.btn-row', null, liveBtn));

  // render from a recording
  const sid = sessionId || app.session.id;
  const recInfo = h('p.note', { text: 'Checking for a recording…' });
  const progress = h('div.progress', { hidden: true }, h('div'));
  const progText = h('p.note');
  const preview = h('video.preview', { controls: true, hidden: true, playsinline: true });
  const renderBtn = h('button.btn.primary', { type: 'button', disabled: true }, icon('film', 16), h('span', { text: 'Render video' }));
  const cancelBtn = h('button.btn', { type: 'button', hidden: true }, icon('x', 16), h('span', { text: 'Cancel' }));
  let secs = 0, token = null;
  const range = { start: 0, duration: 10 };
  const startIn = h('input.num', { type: 'number', min: 0, step: 0.1, value: 0, 'aria-label': 'Start (s)' });
  const durIn = h('input.num', { type: 'number', min: 0.2, step: 0.1, value: 10, 'aria-label': 'Length (s)' });
  startIn.addEventListener('change', () => { range.start = Math.max(0, Number(startIn.value) || 0); });
  durIn.addEventListener('change', () => { range.duration = Math.max(0.2, Number(durIn.value) || 1); });
  recordedSeconds(sid, app).then((s) => {
    secs = s;
    if (!s) {
      recInfo.textContent = 'Nothing recorded yet. Turn on “Record signal” in the session log, let it run, then render it here at any size and frame rate, frame by frame.';
      return;
    }
    recInfo.textContent = `${s.toFixed(1)} s of signal recorded${sid === app.session.id ? ' in this session' : ''}. Rendering replays it frame by frame, with the current display settings.`;
    range.duration = Math.min(s, 20);
    durIn.value = String(range.duration.toFixed(1));
    renderBtn.disabled = false;
  }).catch(() => { recInfo.textContent = 'Recordings need browser storage, which is unavailable here.'; });
  renderBtn.addEventListener('click', async () => {
    const [w, hh] = sizeFor(app, P.vidShape, P.vidFormat === 'gif' ? Math.min(P.vidSize, 480) : P.vidSize);
    token = { cancelled: false };
    progress.hidden = false; cancelBtn.hidden = false; renderBtn.disabled = true; preview.hidden = true;
    const bar = progress.firstChild;
    try {
      const res = await renderVideo(app, { sessionId: sid, start: range.start, duration: range.duration, fps: P.vidFormat === 'gif' ? Math.min(P.vidFps, 25) : P.vidFps, width: w, height: hh, style: P.vidStyle, format: P.vidFormat, sound: P.vidSound },
        (f, text) => { bar.style.width = `${Math.round(f * 100)}%`; progText.textContent = text; }, token);
      const ext = { mp4: 'mp4', webm: 'webm', gif: 'gif', png: 'zip' }[P.vidFormat];
      save(app, res.blob, fname(P.vidFormat === 'png' ? 'frames' : 'render', ext), P.vidFormat === 'png' ? 'PNG frames' : 'rendered video', { width: w, height: hh, fps: P.vidFps, frames: res.frames, seconds: res.duration });
      progText.textContent = `Done: ${res.frames} frames, ${(res.blob.size / 1e6).toFixed(1)} MB.${res.notes.length ? ` ${res.notes.join(' ')}` : ''}`;
      if (P.vidFormat === 'mp4' || P.vidFormat === 'webm') {
        if (preview.src) { URL.revokeObjectURL(preview.src); previews.delete(preview.src); }
        preview.src = URL.createObjectURL(res.blob);
        previews.add(preview.src);
        preview.hidden = false;
      }
    } catch (err) {
      progText.textContent = err.message === 'cancelled' ? 'Cancelled.' : String(err.message || err);
      if (err.message !== 'cancelled') toast(String(err.message || err), { kind: 'err' });
    } finally {
      cancelBtn.hidden = true; renderBtn.disabled = !secs;
    }
  });
  cancelBtn.addEventListener('click', () => { if (token) token.cancelled = true; });
  body.append(h('div.sub', null, h('div.sub-title', { text: 'Render a recording' }), recInfo,
    row('From (s)', startIn), row('Length (s)', durIn),
    row('Shape', choose(Object.entries(SHAPES).filter(([k]) => k !== 'window').map(([k, v]) => [k, v.label]), () => P.vidShape, (v) => { P.vidShape = v; savePrefs(P); }, 'Shape')),
    row('Size', choose([[720, '720'], [1080, '1080 (HD)'], [1440, '1440'], [2160, '2160 (4K)']], () => P.vidSize, (v) => { P.vidSize = v; savePrefs(P); }, 'Shorter side')),
    row('Frame rate', seg([[24, '24'], [30, '30'], [60, '60']], () => P.vidFps, (v) => { P.vidFps = v; savePrefs(P); })),
    row('Format', seg([['mp4', 'MP4'], ['webm', 'WebM'], ['gif', 'GIF'], ['png', 'PNG frames']], () => P.vidFormat, (v) => { P.vidFormat = v; savePrefs(P); })),
    row('Style', seg([['lab', 'Lab view'], ['art', 'Art view']], () => P.vidStyle, (v) => { P.vidStyle = v; savePrefs(P); })),
    row('Sound', h('label.switch', null, h('input', { type: 'checkbox', role: 'switch', checked: P.vidSound, onchange: (e) => { P.vidSound = e.target.checked; savePrefs(P); } }), h('span.track', null, h('span.thumb')), h('span.switch-label', { text: 'Add the recorded signal as sound' }))),
    h('p.note', { text: 'GIFs are made at up to 480 pixels and 25 frames a second to keep them small.' }),
    progress, progText, h('div.btn-row', null, renderBtn, cancelBtn), preview));
  return body;
}

// ---------------------------------------------------------------- data
function dataTab(app) {
  const note = h('p.note', { text: 'The samples behind the display: the latest captured window, in volts.' });
  const run = async (kind) => {
    try {
      const snap = await app.engine.snapshot();
      if (!snap || !snap.n) { toast('Nothing captured yet.'); return; }
      let blob, name;
      if (kind === 'csv') {
        if (snap.n > 2e6) { toast('That is over two million samples; use WAV for windows this long.', { kind: 'warn' }); return; }
        const rows = new Array(snap.n);
        for (let i = 0; i < snap.n; i++) rows[i] = [Number((snap.t0 + i / snap.fs).toPrecision(9)), ...snap.channels.map((c) => Number(c[i].toPrecision(7)))];
        blob = new Blob([csv(['time_s', ...snap.names.map((n) => `${n}_V`)], rows)], { type: 'text/csv' });
        name = fname('capture', 'csv');
      } else if (kind === 'wav') {
        blob = new Blob([wav(snap.channels, snap.fs, { bits: 32 })], { type: 'audio/wav' });
        name = fname('capture', 'wav');
      } else {
        const obj = { format: 'osscie-capture', version: 1, fs: snap.fs, t0: snap.t0, names: snap.names, unit: 'V', data: Object.fromEntries(snap.names.map((n, i) => [n, Array.from(snap.channels[i].subarray(0, 1e6))])) };
        blob = new Blob([JSON.stringify(obj)], { type: 'application/json' });
        name = fname('capture', 'json');
      }
      save(app, blob, name, `data (${kind.toUpperCase()})`, { samples: snap.n, fs: snap.fs });
    } catch (err) { toast(String(err.message || err), { kind: 'err' }); }
  };
  return h('div.form', null, note,
    h('div.btn-row', null,
      h('button.btn.primary', { type: 'button', onclick: () => run('csv') }, icon('file-spreadsheet', 16), h('span', { text: 'CSV' })),
      h('button.btn', { type: 'button', onclick: () => run('wav') }, icon('file-music', 16), h('span', { text: 'WAV (32-bit float, volts)' })),
      h('button.btn', { type: 'button', onclick: () => run('json') }, icon('file-json', 16), h('span', { text: 'JSON' }))),
    h('p.note', { text: 'For longer stretches, turn on “Record signal” in the session log; the session ZIP then includes the captures.' }));
}

// ---------------------------------------------------------------- session
/** Text made inert for Markdown: one line, no links, images, emphasis, HTML or table breaks. */
const mdEsc = (t) => String(t)
  .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ')
  .replace(/[\\`*_{}[\]()!|~$]/g, '\\$&')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function notebook(log) {
  const s = log.session;
  const lines = [`# ${mdEsc(s.name)}`, '', `Osscie session · started ${new Date(s.started).toLocaleString()} · exported ${new Date(s.exportedAt).toLocaleString()}`, ''];
  const inputs = log.entries.filter((e) => e.type === 'source').map((e) => `- ${mdEsc(e.msg)}`);
  if (inputs.length) lines.push('## Inputs', '', ...inputs, '');
  const notes = log.entries.filter((e) => e.type === 'note' || e.type === 'bookmark' || e.type === 'capture');
  if (notes.length) lines.push('## Notes, bookmarks and captures', '', ...notes.map((e) => `- **${fmtT(e.t)}** ${mdEsc(e.msg)}`), '');
  const byCh = {};
  for (const r of log.readings.rows) (byCh[r[2]] ||= []).push(r);
  if (Object.keys(byCh).length) {
    lines.push('## Readings', '', '| Channel | Rows | Mean frequency | Mean RMS | Max pk-pk |', '|---|---|---|---|---|');
    for (const [ch, rows] of Object.entries(byCh)) {
      const col = (name) => rows.map((r) => r[3 + READING_COLUMNS.indexOf(name)]).filter((v) => Number.isFinite(v));
      const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
      const f = mean(col('freq')), rms = mean(col('rms')), pp = col('pp').reduce((a, b) => Math.max(a, b), -Infinity);
      lines.push(`| ${ch} | ${rows.length} | ${Number.isFinite(f) ? `${f.toPrecision(5)} Hz` : '—'} | ${Number.isFinite(rms) ? `${rms.toPrecision(4)} V` : '—'} | ${Number.isFinite(pp) ? `${pp.toPrecision(4)} V` : '—'} |`);
    }
    lines.push('');
  }
  lines.push('## Timeline', '', '| Time | Kind | What happened |', '|---|---|---|');
  for (const e of log.entries) lines.push(`| ${fmtT(e.t)} | ${e.type} | ${mdEsc(e.msg)} |`);
  lines.push('', '_Readings are in readings.csv; everything is in session.json._', '');
  return lines.join('\n');
}

function fmtT(ms) {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function readingsCsv(log) {
  return csv(log.readings.columns.map((c) => (c === 'wall' ? 'time_iso' : c)),
    log.readings.rows.map((r) => [r[0], new Date(r[1]).toISOString(), ...r.slice(2)]));
}

function sessionTab(app, sessionId) {
  const id = sessionId || app.session.id;
  const label = id === app.session.id ? 'this session' : 'the chosen session';
  const run = async (kind) => {
    try {
      const log = await app.session.build(id);
      const base = `osscie-${stamp(new Date(log.session.started))}-session`;
      let blob, name;
      if (kind === 'json') { blob = new Blob([JSON.stringify(log, null, 2)], { type: 'application/json' }); name = `${base}.json`; }
      else if (kind === 'csv') { blob = new Blob([readingsCsv(log)], { type: 'text/csv' }); name = `${base}-readings.csv`; }
      else if (kind === 'md') { blob = new Blob([notebook(log)], { type: 'text/markdown' }); name = `${base}.md`; }
      else {
        const att = await app.session.attachments(id);
        const files = [
          { name: 'session.json', data: JSON.stringify(log, null, 2) },
          { name: 'readings.csv', data: readingsCsv(log) },
          { name: 'notebook.md', data: notebook(log) },
          { name: 'preset.json', data: JSON.stringify(presetOf(log.settingsNow || app.store.get()), null, 2) },
          { name: 'README.txt', data: 'A Osscie session. notebook.md is the readable log, session.json holds everything, readings.csv the readings each second, captures/ the captured samples and images/ the pictures from bookmarks and captures. Drop preset.json onto Osscie to restore the display settings.\n' },
        ];
        for (const [i, c] of att.captures.entries()) {
          const n = c.n || 0;
          const chans = c.data.map((b) => new Float32Array(b));
          if (n > 200000) { // long captures as 32-bit WAV in volts: a CSV would be hundreds of megabytes
            files.push({ name: `captures/capture-${i + 1}.wav`, data: wav(chans, c.fs, { bits: 32 }) });
            continue;
          }
          const rows = [];
          for (let k = 0; k < n; k++) rows.push([Number((c.t0 + k / c.fs).toPrecision(9)), ...chans.map((x) => Number(x[k].toPrecision(7)))]);
          files.push({ name: `captures/capture-${i + 1}.csv`, data: csv(['time_s', ...c.names.map((x) => `${x}_V`)], rows) });
        }
        for (const [i, t] of att.thumbs.entries()) {
          files.push({ name: `images/${String(i + 1).padStart(2, '0')}-${t.type}.jpg`, data: new Uint8Array(await t.blob.arrayBuffer()) });
        }
        blob = new Blob([await zip(files)], { type: 'application/zip' });
        name = `${base}.zip`;
      }
      save(app, blob, name, `session log (${kind.toUpperCase()})`);
    } catch (err) { toast(String(err.message || err), { kind: 'err' }); }
  };
  return h('div.form', null,
    h('p.note', { text: `Everything that happened in ${label}: inputs, settings changes, readings every second, warnings, notes, captures and exports.` }),
    h('div.btn-row', null,
      h('button.btn.primary', { type: 'button', onclick: () => run('zip') }, icon('archive', 16), h('span', { text: 'Everything (ZIP)' })),
      h('button.btn', { type: 'button', onclick: () => run('md') }, icon('file-text', 16), h('span', { text: 'Notebook (Markdown)' })),
      h('button.btn', { type: 'button', onclick: () => run('csv') }, icon('file-spreadsheet', 16), h('span', { text: 'Readings (CSV)' })),
      h('button.btn', { type: 'button', onclick: () => run('json') }, icon('file-json', 16), h('span', { text: 'Log (JSON)' }))));
}

// ---------------------------------------------------------------- presets
function presetTab(app) {
  return h('div.form', null,
    h('p.note', { text: 'A preset is the display: channels, timebase, trigger, mode and look. It never includes devices or recordings.' }),
    h('div.btn-row', null,
      h('button.btn.primary', { type: 'button', onclick: () => {
        const blob = new Blob([JSON.stringify(presetOf(app.store.get()), null, 2)], { type: 'application/json' });
        save(app, blob, fname('preset', 'json'), 'preset');
      } }, icon('save', 16), h('span', { text: 'Save preset' })),
      h('button.btn', { type: 'button', onclick: async () => {
        const f = await pickFile('.json,.png,application/json,image/png');
        if (!f) return;
        try {
          const st = await readSettingsFromFile(f);
          if (!st) { toast('That file holds no Osscie settings.'); return; }
          app.applyPreset(st, `Loaded ${f.name}`);
        } catch (err) { toast(String(err.message || err), { kind: 'err' }); }
      } }, icon('folder-open', 16), h('span', { text: 'Load preset or image' })),
      h('button.btn', { type: 'button', onclick: async () => {
        try {
          // the page's own address (also right for a file opened from disk)
          const link = encodeShare(app.store.get()).then((code) => `${location.href.split('#')[0]}#s=${code}`);
          if (typeof ClipboardItem !== 'undefined' && navigator.clipboard.write) {
            // written within the click, as Safari requires; the text follows
            await navigator.clipboard.write([new ClipboardItem({ 'text/plain': link.then((u) => new Blob([u], { type: 'text/plain' })) })]);
          } else {
            await navigator.clipboard.writeText(await link);
          }
          const url = await link;
          app.session.exported('share link', `${url.length} characters`);
          toast('Copied a link that opens Osscie with these settings.', { kind: 'ok' });
        } catch (err) { toast(String(err.message || err), { kind: 'err' }); }
      } }, icon('link', 16), h('span', { text: 'Copy share link' })),
      h('button.btn.ghost', { type: 'button', onclick: () => {
        if (!confirm('Reset the display settings to their defaults?')) return;
        const d = defaults(SETTINGS);
        const reset = {};
        for (const k of PRESET_KEYS) reset[k] = d[k];
        app.store.patch(reset, 'preset');
        toast('Display settings reset.');
      } }, icon('rotate-ccw', 16), h('span', { text: 'Reset to defaults' }))));
}

/**
 * @param {any} app
 * @param {string} [tab] image|video|data|session|preset
 * @param {string} [sessionId] a past session to export
 */
export function exportDialog(app, tab, sessionId) {
  const P = loadPrefs();
  const tabs = [
    { key: 'image', label: 'Image', icon: 'camera', body: () => imageTab(app, P) },
    { key: 'video', label: 'Video', icon: 'film', body: () => videoTab(app, P, sessionId) },
    { key: 'data', label: 'Data', icon: 'file-spreadsheet', body: () => dataTab(app) },
    { key: 'session', label: 'Session log', icon: 'notebook-pen', body: () => sessionTab(app, sessionId) },
    { key: 'preset', label: 'Preset', icon: 'sliders-horizontal', body: () => presetTab(app) },
  ];
  const i = Math.max(0, tabs.findIndex((t) => t.key === tab));
  return openDialog('Export', 'download', null, {
    tabs, tab: i,
    onClose: () => {
      if (app.liveRec) stopLive(app);
      for (const u of previews) URL.revokeObjectURL(u);
      previews.clear();
    },
  });
}
