// DSP worker: runs the acquisition engine off the main thread. Messages are small commands; sample
// blocks and results move as transferred buffers.

import { Core } from './core.js';

const core = new Core();

/** Collects the ArrayBuffers in a frame so they are transferred rather than copied. */
function transferables(obj, out = [], seen = new Set()) {
  if (!obj || typeof obj !== 'object') return out;
  if (ArrayBuffer.isView(obj)) {
    if (!seen.has(obj.buffer)) { seen.add(obj.buffer); out.push(obj.buffer); }
    return out;
  }
  for (const v of Array.isArray(obj) ? obj : Object.values(obj)) transferables(v, out, seen);
  return out;
}

self.onmessage = (e) => {
  const m = e.data;
  try {
    switch (m && m.type) {
      case 'config': core.configure(m.cfg); break;
      case 'block': core.push(m.block); break;
      case 'arm': core.arm(); break;
      case 'clear': core.clearDisplay(); break;
      case 'reset': core.setFormat(m.fs, m.n); break;
      case 'pull': {
        const frame = core.pull(m.now);
        self.postMessage({ type: 'frame', id: m.id, frame }, transferables(frame));
        break;
      }
      case 'autoset':
        self.postMessage({ type: 'autoset', id: m.id, result: core.autoset(m.src) });
        break;
      case 'snapshot': {
        const result = core.snapshot();
        self.postMessage({ type: 'snapshot', id: m.id, result }, transferables(result));
        break;
      }
      default: break;
    }
  } catch (err) {
    self.postMessage({ type: 'error', id: m && m.id, message: String(err && err.message || err) });
  }
};
