// Plays a recorded session back as if it were live.

import { Recorder } from '../session/recorder.js';

export class ReplaySource {
  /** @param {string} sessionId @param {string} name */
  constructor(sessionId, name) {
    this.kind = 'replay';
    this.sessionId = sessionId;
    this.name = name;
    this.timer = 0;
  }

  async start(onBlock) {
    this.chunks = await Recorder.load(this.sessionId);
    if (!this.chunks.length) throw new Error('That session has no recorded signal.');
    const first = this.chunks[0];
    const total = this.chunks.reduce((s, c) => s + c.n / c.fs, 0);
    let ci = 0, pos = 0, made = 0, t0 = performance.now();
    let fs = first.fs;
    this.timer = setInterval(() => {
      let due = Math.floor(((performance.now() - t0) / 1000) * fs) - made;
      if (due > fs * 0.25) { t0 = performance.now(); made = 0; due = Math.ceil(fs * 0.015); } // after a pause: carry on, no rush
      while (due > 0) {
        const c = this.chunks[ci];
        if (c.fs !== fs) { fs = c.fs; t0 = performance.now(); made = 0; }
        const take = Math.min(due, c.n - pos);
        const data = c.data.map((buf) => new Float32Array(buf, pos * 4, take).slice());
        const prev = this.chunks[ci - 1];
        const gap = pos === 0 && (c.gap || (prev && c.t > prev.t + prev.n / prev.fs + 0.05) || ci === 0);
        onBlock({ fs: c.fs, data, gap });
        pos += take; made += take; due -= take;
        if (pos >= c.n) { pos = 0; ci = (ci + 1) % this.chunks.length; }
      }
    }, 15);
    this.info = {
      kind: 'replay', label: `Replay: ${this.name}`, detail: `${total.toFixed(1)} s recorded · loops`,
      channels: first.data.length, fs: first.fs,
    };
    return this.info;
  }

  stop() { clearInterval(this.timer); }
}
