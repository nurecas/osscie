// The session log: a timeline of what happened, readings every second, captures, notes and exports,
// kept in IndexedDB. Optional raw recording keeps the signal itself for replay and render-later video.

import * as DB from './db.js';
import { formatSI } from '../engine/units.js';
import { MATH } from '../engine/core.js';
import { GAINS } from '../sources/hantekProtocol.js';

const MAX_DATA_CHARS = 20000;
const SETTING_NAMES = {
  mode: 'Display mode', run: 'Run', 'time.tdiv': 'Time/div', 'time.pos': 'Trigger position', 'time.roll': 'Roll',
  'trig.mode': 'Trigger mode', 'trig.src': 'Trigger source', 'trig.edge': 'Trigger edge', 'trig.level': 'Trigger level',
  'trig.hyst': 'Noise reject', 'trig.holdoff': 'Holdoff', 'acq.avg': 'Averaging', 'disp.palette': 'Phosphor',
  'disp.persist': 'Persistence', 'disp.infinite': 'Infinite persistence', 'disp.grading': 'Intensity grading',
  'math.on': 'Math', 'math.op': 'Math operation', 'cursors.on': 'Cursors', 'fft.size': 'FFT points', 'fft.window': 'FFT window',
  'sources.hantek.gain': 'Scope range (CH1, CH2)', 'sources.hantek.autoRange': 'Auto range',
};
const UNITS = { vdiv: 'V', offset: 'V', 'time.tdiv': 's', 'trig.level': 'V', 'trig.holdoff': 's', 'disp.persist': 's', 'ring.ref': 'Hz', 'fft.fmax': 'Hz', bwl: 'Hz' };

function labelOf(path) {
  if (SETTING_NAMES[path]) return SETTING_NAMES[path];
  const col = path.match(/^disp\.colors\.(\d)$/);
  if (col) return `${['CH1', 'CH2', 'CH3', 'CH4', 'Math', 'Reference'][Number(col[1])]} colour`;
  const m = path.match(/^ch\.(\d)\.(\w+)$/);
  if (m) return `CH${Number(m[1]) + 1} ${{ vdiv: 'volts/div', offset: 'position', on: 'on', probe: 'probe', invert: 'invert', ac: 'AC coupling', bwl: 'bandwidth' }[m[2]] || m[2]}`;
  if (path.startsWith('sources.')) return path.slice(8).replace(/\./g, ' ');
  return path.replace(/\./g, ' ');
}

function valueText(path, v) {
  if (typeof v === 'boolean') return v ? 'on' : 'off';
  if (path === 'sources.hantek.gain' && Array.isArray(v)) return v.map((r) => (GAINS.find((g) => g.reg === r) || { label: String(r) }).label).join(', ');
  if (typeof v === 'number') {
    const key = Object.keys(UNITS).find((k) => path === k || path.endsWith(`.${k}`));
    return key ? formatSI(v, UNITS[key], 4) : String(Number(v.toPrecision(6)));
  }
  if (Array.isArray(v)) return v.join(', ');
  return String(v);
}

/** JSON-safe copy of small data, size-limited. */
function safeData(d) {
  if (d === undefined) return undefined;
  try {
    const s = JSON.stringify(d, (k, v) => (ArrayBuffer.isView(v) ? `[${v.length} samples]` : v));
    return s.length > MAX_DATA_CHARS ? { truncated: true } : JSON.parse(s);
  } catch {
    return undefined;
  }
}

/** Entry types that make a session worth keeping. */
const KEEP_TYPES = new Set(['note', 'bookmark', 'capture', 'export', 'record']);
const PRUNE_DAYS = 14;

export const READING_COLUMNS = ['pp', 'max', 'min', 'mean', 'rms', 'acrms', 'amp', 'freq', 'period', 'duty', 'rise', 'fall'];

export class Session {
  constructor(app) {
    this.app = app;
    this.entries = [];
    this.readings = [];      // rows: [t (s since start), wall (ms), ch, ...READING_COLUMNS]
    this.listeners = new Set();
    this.queue = [];
    this.pending = new Map();
    this.ok = false;
    this.lastReading = 0;
    this.clipAt = 0;
    this.rec = null;
  }

  /** Starts a new session. Storage failures leave the log in memory only. */
  async open() {
    const now = new Date();
    this.id = `s-${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    this.t0 = performance.now();
    this.started = now.getTime();
    this.meta = {
      id: this.id, name: `Session ${now.toLocaleDateString()} ${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
      started: this.started, ended: null, version: this.app.version, entries: 0, recorded: false, readings: 0,
    };
    try {
      await DB.put('sessions', this.meta);
      this.ok = true;
    } catch (err) {
      this.ok = false;
      this.storageError = String(err && err.message || err);
    }
    this.settingsAtStart = this.app.store.snapshot();
    const caps = this.app.caps || {};
    this.log('start', 'Session started', { browser: `${caps.browser || 'browser'} on ${caps.os || 'unknown system'}` });
    this.prune();
    this.flushTimer = setInterval(() => this.flush(), 2000);
    window.addEventListener('pagehide', () => { this.meta.ended = Date.now(); this.flush(true); });
    return this;
  }

  get elapsed() { return performance.now() - this.t0; }

  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  /**
   * Adds a timeline entry.
   * @param {string} type start|source|settings|warning|error|note|bookmark|capture|export|record|measure
   * @param {string} msg
   * @param {any} [data]
   * @param {Blob} [blob] attachment (thumbnail, capture data)
   */
  log(type, msg, data, blob) {
    const e = { sessionId: this.id, t: Math.round(this.elapsed), wall: Date.now(), type, msg: String(msg).slice(0, 2000), data: safeData(data) };
    if (blob) e.blob = blob;
    this.entries.push(e);
    this.queue.push(e);
    this.meta.entries = this.entries.length;
    if (KEEP_TYPES.has(type)) this.meta.marks = (this.meta.marks || 0) + 1;
    for (const fn of this.listeners) fn(e);
    return e;
  }

  /** Stores what is new. Flushes run one after another, so entries keep their order. */
  flush(final) {
    this.flushing = (this.flushing || Promise.resolve()).then(() => this.flushNow(final));
    return this.flushing;
  }

  async flushNow(final) {
    if (!this.ok) return;
    const batch = this.queue.splice(0);
    try {
      if (batch.length) {
        const stored = [];
        for (const e of batch) {
          const rec = { ...e };
          if (e.blob) {
            const key = await DB.add('blobs', { sessionId: this.id, kind: e.type, blob: e.blob });
            rec.blobKey = key;
            delete rec.blob;
          }
          stored.push(rec);
        }
        await DB.addMany('entries', stored);
      }
      if (this.readings.length - (this.savedReadings || 0) >= 60 || (final && this.readings.length > (this.savedReadings || 0))) {
        const rows = this.readings.slice(this.savedReadings || 0);
        this.savedReadings = this.readings.length;
        await DB.add('blobs', { sessionId: this.id, kind: 'readings', rows });
      }
      this.meta.readings = this.readings.length;
      await DB.put('sessions', this.meta);
    } catch (err) {
      this.ok = false;
      this.storageError = String(err && err.message || err);
      this.log('warning', 'The session could not be saved to this browser\'s storage; it is kept in memory only.', { error: this.storageError });
    }
  }

  /** Groups settings changes made close together into one entry. */
  settingsChanged(changes, origin) {
    if (origin === 'load' || origin === 'dev') return;
    for (const c of changes) {
      if (c.path.startsWith('ui.') || c.path === 'cursors.x1' || c.path === 'cursors.x2' || c.path === 'cursors.y1' || c.path === 'cursors.y2') continue;
      const prev = this.pending.get(c.path);
      this.pending.set(c.path, { path: c.path, from: prev ? prev.from : c.prev, to: c.value, origin });
    }
    clearTimeout(this.settingsTimer);
    this.settingsTimer = setTimeout(() => {
      const list = [...this.pending.values()].filter((c) => JSON.stringify(c.from) !== JSON.stringify(c.to));
      this.pending.clear();
      if (!list.length) return;
      const text = list.slice(0, 4).map((c) => `${labelOf(c.path)} ${valueText(c.path, c.from)} → ${valueText(c.path, c.to)}`).join('; ')
        + (list.length > 4 ? `; and ${list.length - 4} more` : '');
      const origins = [...new Set(list.map((c) => c.origin))];
      this.log('settings', text, { changes: list.map(({ path, from, to }) => ({ path, from, to })), by: origins.join(',') });
    }, 900);
  }

  /** Keeps a row of readings each second and logs warnings. */
  onFrame(frame) {
    const now = performance.now();
    if (frame.meas && now - this.lastReading >= 1000) {
      this.lastReading = now;
      const t = Math.round(this.elapsed) / 1000;
      frame.meas.ch.forEach((m, c) => {
        if (!m) return;
        this.readings.push([t, Date.now(), c === MATH ? 'MATH' : `CH${c + 1}`, ...READING_COLUMNS.map((k) => (Number.isFinite(m[k]) ? Number(m[k].toPrecision(7)) : null))]);
      });
      if (this.readings.length > 2e6) this.readings.splice(0, 1e5);
    }
    if (frame.status && frame.status.clip.some(Boolean) && now - this.clipAt > 10000) {
      this.clipAt = now;
      const chs = frame.status.clip.map((v, c) => (v ? `CH${c + 1}` : '')).filter(Boolean).join(', ');
      this.log('warning', `${chs} clipping: the input went past its range`);
    }
    if (this.rec) this.rec.tick();
  }

  note(text) {
    const t = String(text || '').trim().slice(0, 2000);
    if (t) this.log('note', t);
  }

  /** A bookmark with a small picture of the display. */
  async bookmark(thumb) {
    this.log('bookmark', 'Bookmark', { readings: this.latestReadings() }, thumb || undefined);
  }

  latestReadings() {
    const rows = this.readings.slice(-8);
    return rows.map((r) => ({ ch: r[2], pp: r[3], rms: r[7], freq: r[10] }));
  }

  /** Stores a captured window of samples. */
  capture(snap, thumb, why = 'Captured a sweep') {
    if (!snap || !snap.n) return;
    const bufs = snap.channels.map((c) => c.buffer.slice(c.byteOffset, c.byteOffset + c.byteLength));
    const e = this.log('capture', why, { fs: snap.fs, n: snap.n, channels: snap.names, t0: snap.t0 }, thumb || undefined);
    if (this.ok) DB.add('blobs', { sessionId: this.id, kind: 'capture-data', entryWall: e.wall, meta: { fs: snap.fs, t0: snap.t0, n: snap.n, names: snap.names }, data: bufs }).catch(() => {});
    else this.memCaptures = [...(this.memCaptures || []), { wall: e.wall, fs: snap.fs, t0: snap.t0, n: snap.n, names: snap.names, data: bufs }].slice(-20);
  }

  exported(kind, name, meta) {
    this.log('export', `Exported ${kind}: ${name}`, { kind, name, ...meta });
  }

  async rename(name) {
    this.meta.name = String(name || '').trim().slice(0, 120) || this.meta.name;
    if (this.ok) await DB.put('sessions', this.meta).catch(() => {});
  }

  /** The whole log as an object (for JSON, Markdown and ZIP exports). */
  async build(id = this.id) {
    if (id === this.id) {
      await this.flush();
      return {
        format: 'osscie-session', version: 1, app: `Osscie ${this.app.version}`,
        session: { ...this.meta, ended: this.meta.ended || null, exportedAt: Date.now() },
        settingsAtStart: this.settingsAtStart, settingsNow: this.app.store.snapshot(),
        source: this.app.sources.info || null,
        entries: this.entries.map(({ blob, sessionId, ...e }) => e),
        readings: { columns: ['t', 'wall', 'channel', ...READING_COLUMNS], rows: this.readings },
      };
    }
    const meta = await DB.get('sessions', id);
    if (!meta) throw new Error('That session is no longer stored.');
    const entries = (await DB.bySession('entries', id)).map(({ sessionId, blobKey, ...e }) => e);
    const blobs = await DB.bySession('blobs', id);
    const rows = blobs.filter((b) => b.kind === 'readings').flatMap((b) => b.rows);
    return {
      format: 'osscie-session', version: 1, app: `Osscie ${meta.version}`, session: { ...meta, exportedAt: Date.now() },
      entries, readings: { columns: ['t', 'wall', 'channel', ...READING_COLUMNS], rows },
    };
  }

  /** Attachments (thumbnails and capture data) of a session. */
  async attachments(id = this.id) {
    if (!this.ok) return { thumbs: this.entries.filter((e) => e.blob).map((e) => ({ wall: e.wall, type: e.type, blob: e.blob })), captures: this.memCaptures || [] };
    await this.flush();
    const blobs = await DB.bySessionWithKeys('blobs', id);
    const entries = await DB.bySession('entries', id);
    const byKey = new Map(entries.filter((e) => e.blobKey !== undefined).map((e) => [e.blobKey, e]));
    const thumbs = blobs.filter((b) => b.value.blob).map((b) => ({ wall: (byKey.get(b.key) || {}).wall || 0, type: b.value.kind, blob: b.value.blob }));
    const captures = blobs.filter((b) => b.value.kind === 'capture-data').map((b) => ({ wall: b.value.entryWall, ...b.value.meta, data: b.value.data }));
    return { thumbs, captures };
  }

  async past() {
    if (!this.ok) return [];
    try {
      const list = await DB.all('sessions');
      return list.filter((s) => s.id !== this.id).sort((a, b) => b.started - a.started);
    } catch {
      return [];
    }
  }

  async remove(id) { await DB.removeSession(id); }

  /** Deletes every stored session except this one. */
  async clearAll() {
    for (const s of await this.past()) await DB.removeSession(s.id);
  }

  /**
   * Every visit starts a session. Old sessions where nothing was kept (no notes, bookmarks, captures,
   * exports or recordings) are removed after two weeks, so storage does not grow without end.
   */
  async prune() {
    if (!this.ok) return;
    try {
      const cutoff = Date.now() - PRUNE_DAYS * 864e5;
      for (const s of await this.past()) {
        const empty = !s.recorded && (s.marks === undefined ? (s.entries || 0) <= 3 : s.marks === 0);
        if (empty && s.started < cutoff) await DB.removeSession(s.id);
      }
    } catch { /* best effort */ }
  }

  usage() { return DB.estimate(); }
}
