// Main-thread facade for the DSP worker.

import { scriptURL } from '../app/trust.js';

export class Engine {
  constructor() {
    this.worker = new Worker(scriptURL(new URL('./dsp.worker.js', import.meta.url)), { type: 'module', name: 'spanda-dsp' });
    this.seq = 0;
    this.waiters = new Map();
    this.pulling = null;
    this.onerror = null;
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
    };
  }

  request(type, extra = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.waiters.set(id, { resolve, reject });
      this.worker.postMessage({ type, id, ...extra });
    });
  }

  /** @param {object} cfg engine configuration (see core.js defaultCoreConfig) */
  configure(cfg) {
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
  autoset() { return this.request('autoset'); }
  snapshot() { return this.request('snapshot'); }

  terminate() {
    this.worker.terminate();
    for (const w of this.waiters.values()) w.reject(new Error('engine stopped'));
    this.waiters.clear();
  }
}
