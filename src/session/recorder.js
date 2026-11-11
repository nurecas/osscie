// Raw signal recording into the session database, in chunks of about a second, within a data-rate
// budget and the browser's storage quota. Recordings feed replay and render-later video.

import * as DB from './db.js';

const MAX_RATE = 4e6;       // bytes per second kept at most (faster sources are thinned)

export class Recorder {
  /** @param {import('./session.js').Session} session */
  constructor(session) {
    this.session = session;
    this.on = false;
  }

  async start() {
    const est = await DB.estimate();
    const free = Number.isFinite(est.quota) ? est.quota - (est.usage || 0) : 1e9;
    this.budget = Math.max(5e7, Math.min(1.5e9, free * 0.6));
    this.bytes = 0;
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
      this.chunk = { t: (this.session.elapsed - this.startT) / 1000, fs: block.fs, data: block.data.map(() => []), n: 0, gap: !!(block.gap || (c && c.gapNext)) };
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
    if (this.session.ok) {
      DB.add('blobs', { sessionId: this.session.id, kind: 'rec', t: k.t, fs: k.fs, n: k.n, gap: k.gap, data }).catch((err) => {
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
    this.session.log('record', why || `Stopped recording: ${secs.toFixed(1)} s, ${(this.bytes / 1e6).toFixed(1)} MB${this.thinned ? ' (fast input thinned to fit)' : ''}`,
      { seconds: secs, bytes: this.bytes, thinned: this.thinned });
  }

  /** Recorded chunks of a session, in time order. */
  static async load(sessionId) {
    const blobs = await DB.bySession('blobs', sessionId);
    return blobs.filter((b) => b.kind === 'rec').sort((a, b) => a.t - b.t);
  }
}
