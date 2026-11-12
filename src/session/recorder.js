// Raw signal recording into the session database, in chunks of about a second, within a data-rate
// budget and the browser's storage quota. Recordings feed replay and render-later video.

import * as DB from './db.js';

const MAX_RATE = 4e6;       // bytes per second kept at most (faster sources are thinned)
const MAX_BYTES = 512e6;    // one session's recording at most (128 MB on phones), so replay and rendering fit in memory

export class Recorder {
  /** @param {import('./session.js').Session} session */
  constructor(session) {
    this.session = session;
    this.on = false;
  }

  async start() {
    const est = await DB.estimate();
    const free = Number.isFinite(est.quota) ? est.quota - (est.usage || 0) : 1e9;
    const app = this.session.app;
    const cap = app && app.caps && app.caps.mobile ? MAX_BYTES / 4 : MAX_BYTES;
    this.bytes = this.session.meta.recBytes || 0; // earlier takes in this session count too
    this.budget = Math.max(2e7, Math.min(cap, this.bytes + free * 0.5));
    this.startBytes = this.bytes;
    this.blocks = 0;
    this.thinned = false;
    this.chunk = null;
    this.startT = this.session.elapsed;
    this.on = true;
    this.session.meta.recorded = true;
    this.session.log('record', 'Started recording the signal');
  }

  /** Copies a block before the engine takes it. */
  push(block) {
    if (!this.on) return;
    if (this.bytes > this.budget) { this.stop('Recording stopped: it reached the size limit for one session.'); return; }
    const ch = block.data.length;
    const rate = block.fs * ch * 4;
    const keepEvery = Math.max(1, Math.ceil(rate / MAX_RATE));
    this.blocks++;
    if (keepEvery > 1) {
      this.thinned = true;
      if (this.blocks % keepEvery) { if (this.chunk) this.chunk.gapNext = true; return; }
    }
    const c = this.chunk;
    if (!c || c.fs !== block.fs || c.data.length !== ch || c.gapNext || block.gap) {
      this.flush();
      const info = this.session.app && this.session.app.sources ? this.session.app.sources.info : null;
      this.chunk = {
        t: this.session.elapsed / 1000, wall: Date.now(), // session time, so several takes stay in order
        src: info ? { label: info.label, detail: info.detail || '', fs: info.fs || block.fs, channels: info.channels || ch } : null,
        fs: block.fs, data: block.data.map(() => []), n: 0, gap: !!(block.gap || (c && c.gapNext)),
      };
    }
    const k = this.chunk;
    block.data.forEach((d, i) => k.data[i].push(d.slice()));
    k.n += block.data[0].length;
    this.bytes += block.data[0].length * ch * 4;
    if (k.n >= k.fs || k.n * ch * 4 >= 4e6) this.flush();
  }

  flush() {
    const k = this.chunk;
    this.chunk = null;
    if (!k || !k.n) return;
    const data = k.data.map((parts) => {
      const out = new Float32Array(k.n);
      let o = 0;
      for (const p of parts) { out.set(p, o); o += p.length; }
      return out.buffer;
    });
    const meta = this.session.meta;
    meta.recSeconds = (meta.recSeconds || 0) + k.n / k.fs;
    meta.recBytes = this.bytes;
    if (this.session.ok) {
      DB.add('blobs', { sessionId: this.session.id, kind: 'rec', t: k.t, wall: k.wall, src: k.src, fs: k.fs, n: k.n, gap: k.gap, data }).catch((err) => {
        this.stop(`Recording stopped: storage is full (${err && err.name}).`);
      });
    }
  }

  tick() {
    if (this.on && this.bytes > this.budget) this.stop('Recording stopped: it reached the storage budget for this browser.');
  }

  stop(why) {
    if (!this.on) return;
    this.flush();
    this.on = false;
    const secs = (this.session.elapsed - this.startT) / 1000;
    const bytes = this.bytes - this.startBytes;
    this.session.log('record', why || `Stopped recording: ${secs.toFixed(1)} s, ${(bytes / 1e6).toFixed(1)} MB${this.thinned ? ' (fast input thinned to fit)' : ''}`,
      { seconds: secs, bytes, thinned: this.thinned });
  }

  /** Recorded chunks of a session, in the order they were recorded. */
  static async load(sessionId) {
    const blobs = await DB.bySession('blobs', sessionId);
    return blobs.filter((b) => b.kind === 'rec').sort((a, b) => a.t - b.t); // stable: ties keep insertion order
  }
}
