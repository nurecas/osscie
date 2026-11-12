// Main-thread facade for the DSP worker.

import { scriptURL } from '../app/trust.js';
import { dspWorkerURL, DSP_WORKER_TYPE } from '../app/assets.js';

export class Engine {
  constructor() {
    this.seq = 0;
    this.waiters = new Map();
    this.pulling = null;
    this.onerror = null;
    this.cfg = null;
    this.stalls = 0;
    this.start();
  }

  start() {
    this.worker = new Worker(scriptURL(dspWorkerURL()), { type: DSP_WORKER_TYPE, name: 'osscie-dsp' });
    if (this.cfg) this.worker.postMessage({ type: 'config', cfg: this.cfg });
    this.worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'error') {
        if (this.onerror) this.onerror(m.message);
        const w = this.waiters.get(m.id);
        if (w) { this.waiters.delete(m.id); w.reject(new Error(m.message)); }
        return;
      }
      const w = this.waiters.get(m.id);
      if (!w) return;
      this.waiters.delete(m.id);
      w.resolve(m.type === 'frame' ? m.frame : m.result);
    };
    this.worker.onerror = (e) => {
      if (this.onerror) this.onerror(e.message || 'DSP worker failed');
      this.failAll(new Error('DSP worker failed'));
    };
  }

  /** Rejects every outstanding request, so callers waiting on the worker carry on. */
  failAll(err) {
    for (const w of this.waiters.values()) { clearTimeout(w.timer); w.reject(err); }
    this.waiters.clear();
  }

  /** A worker that stopped answering (crashed or out of memory) is replaced, with the same settings. */
  restart() {
    try { this.worker.terminate(); } catch { /* gone */ }
    this.failAll(new Error('engine restarted'));
    this.stalls = 0;
    this.start();
    if (this.onerror) this.onerror('the signal engine stopped answering and was restarted');
  }

  request(type, extra = {}, timeoutMs = 10000) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.waiters.has(id)) return;
        this.waiters.delete(id);
        reject(new Error('the signal engine did not answer'));
        if (++this.stalls >= 3) this.restart();
      }, timeoutMs);
      this.waiters.set(id, {
        timer,
        resolve: (v) => { clearTimeout(timer); this.stalls = 0; resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.worker.postMessage({ type, id, ...extra });
    });
  }

  /** @param {object} cfg engine configuration (see core.js defaultCoreConfig) */
  configure(cfg) {
    this.cfg = cfg;
    this.worker.postMessage({ type: 'config', cfg });
  }

  /**
   * Hands a block to the engine. Its sample buffers are transferred: do not reuse them afterwards.
   * @param {{fs: number, data: Float32Array[], gap?: boolean, clip?: boolean[]}} block
   */
  push(block) {
    const bufs = [];
    for (const d of block.data) if (d.buffer && !bufs.includes(d.buffer) && d.byteOffset === 0 && d.byteLength === d.buffer.byteLength) bufs.push(d.buffer);
    this.worker.postMessage({ type: 'block', block }, bufs);
  }

  /** The next frame; concurrent calls share one request. */
  pull(now) {
    if (!this.pulling) {
      this.pulling = this.request('pull', { now }).finally(() => { this.pulling = null; });
    }
    return this.pulling;
  }

  arm() { this.worker.postMessage({ type: 'arm' }); }
  clear() { this.worker.postMessage({ type: 'clear' }); }
  reset(fs, n) { this.worker.postMessage({ type: 'reset', fs, n }); }
  /** @param {number} [src] keep this trigger source */
  autoset(src) { return this.request('autoset', { src }); }
  snapshot() { return this.request('snapshot'); }

  terminate() {
    this.worker.terminate();
    this.failAll(new Error('engine stopped'));
  }
}
