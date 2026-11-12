// The Spanda stream protocol (binary frames, docs/PROTOCOL.md) and Arduino-plotter-style text lines.
// Shared by the USB serial and Bluetooth sources. Pure code: no browser APIs.

export const SYNC0 = 0xa5, SYNC1 = 0x5a, VERSION = 1, HEADER = 20;
export const TYPES = [
  { name: 'u8', size: 1 }, { name: 'i8', size: 1 }, { name: 'u16', size: 2 }, { name: 'i16', size: 2 }, { name: 'f32', size: 4 },
];
const MAX_N = 4096, MAX_RATE = 100e6, MAX_BUFFER = 1 << 20;

const CRC_TABLE = new Uint16Array(256);
for (let n = 0; n < 256; n++) {
  let c = n << 8;
  for (let b = 0; b < 8; b++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
  CRC_TABLE[n] = c;
}

/** CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF), table-driven. */
export function crc16(bytes, start = 0, end = bytes.length) {
  let crc = 0xffff;
  for (let i = start; i < end; i++) crc = ((crc << 8) ^ CRC_TABLE[((crc >> 8) ^ bytes[i]) & 0xff]) & 0xffff;
  return crc;
}

// Work allowed per push, in bytes checked by CRC: a stream of near-valid headers cannot stall the page
const WORK_PER_BYTE = 8, WORK_BASE = 1 << 18;
// a frame format (rate, channels) must repeat this often before the stream switches to it
const FORMAT_CONFIRM = 3;

/**
 * Builds a frame (used by tests and as a reference for firmware authors).
 * @param {{rate: number, type?: number, seq?: number, scale?: number, offset?: number, channels: number[][]}} f
 */
export function encodeFrame(f) {
  const type = f.type ?? 2, ch = f.channels.length, n = f.channels[0].length, size = TYPES[type].size;
  const len = HEADER + n * ch * size + 2;
  const buf = new Uint8Array(len), dv = new DataView(buf.buffer);
  buf[0] = SYNC0; buf[1] = SYNC1; buf[2] = VERSION; buf[3] = type | ((ch - 1) << 4);
  dv.setUint32(4, f.rate, true); dv.setUint16(8, n, true); dv.setUint16(10, (f.seq ?? 0) & 0xffff, true);
  dv.setFloat32(12, f.scale ?? 1, true); dv.setFloat32(16, f.offset ?? 0, true);
  let o = HEADER;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < ch; c++) {
      const v = f.channels[c][i];
      switch (type) {
        case 0: dv.setUint8(o, v); break;
        case 1: dv.setInt8(o, v); break;
        case 2: dv.setUint16(o, v, true); break;
        case 3: dv.setInt16(o, v, true); break;
        default: dv.setFloat32(o, v, true);
      }
      o += size;
    }
  }
  dv.setUint16(o, crc16(buf, 2, o), true);
  return buf;
}

/** Parses a byte stream into sample blocks. */
export class StreamParser {
  /** @param {{format?: 'auto'|'binary'|'text', textRate?: number, scale?: number}} [opts] */
  constructor(opts = {}) {
    this.format = opts.format || 'auto';
    this.textRate = opts.textRate || 0;
    this.scale = opts.scale ?? 1;
    this.buf = new Uint8Array(4096);
    this.len = 0;
    this.lastSeq = -1;
    this.mode = this.format === 'auto' ? null : this.format;
    this.stats = { frames: 0, crcErrors: 0, resyncs: 0, lines: 0, bytes: 0, skipped: 0 };
    this.work = 0;
    this.format = null;     // accepted [rate, channels]
    this.candidate = null;  // a new format and how often it has been seen
    this.text = { carry: '', chans: 0, t0: -1, lines: 0, rate: 0, labels: [] };
    this.decoder = new TextDecoder();
  }

  configure(opts) {
    if (opts.format && opts.format !== this.format) { this.format = opts.format; this.mode = opts.format === 'auto' ? null : opts.format; }
    if (opts.textRate !== undefined) this.textRate = opts.textRate;
    if (opts.scale !== undefined) this.scale = opts.scale;
  }

  append(bytes) {
    if (this.len + bytes.length > this.buf.length) {
      if (this.len + bytes.length > MAX_BUFFER) {
        // far too much unparsed data: keep the newest half
        const keep = Math.min(this.len, MAX_BUFFER >> 1);
        this.buf.copyWithin(0, this.len - keep, this.len);
        this.len = keep;
        this.stats.resyncs++;
      }
      const nb = new Uint8Array(Math.min(MAX_BUFFER * 2, Math.max(this.buf.length * 2, this.len + bytes.length)));
      nb.set(this.buf.subarray(0, this.len));
      this.buf = nb;
    }
    this.buf.set(bytes, this.len);
    this.len += bytes.length;
  }

  /**
   * @param {Uint8Array} bytes
   * @param {number} [now] milliseconds, for text-mode rate estimation
   * @returns {{fs: number, data: Float32Array[], gap: boolean, labels?: string[]}[]}
   */
  push(bytes, now = Date.now()) {
    this.stats.bytes += bytes.length;
    this.work = WORK_BASE + WORK_PER_BYTE * bytes.length;
    if (!this.mode) {
      this.append(bytes);
      this.detect();
      if (!this.mode) return [];
      bytes = new Uint8Array(0);
    }
    if (this.mode === 'binary') {
      if (bytes.length) this.append(bytes);
      return this.parseBinary();
    }
    // text: hand everything buffered so far to the line parser
    let chunk = bytes;
    if (this.len) { chunk = new Uint8Array(this.len + bytes.length); chunk.set(this.buf.subarray(0, this.len)); chunk.set(bytes, this.len); this.len = 0; }
    return this.parseText(this.decoder.decode(chunk, { stream: true }), now);
  }

  detect() {
    const b = this.buf, n = this.len;
    for (let i = 0; i + HEADER + 2 <= n; i++) {
      if (b[i] === SYNC0 && b[i + 1] === SYNC1 && this.headerOk(i)) {
        const total = this.frameLength(i);
        if (i + total <= n) {
          if ((this.work -= total) < 0) break;
          const end = i + total - 2;
          if (crc16(b, i + 2, end) === (b[end] | (b[end + 1] << 8))) { this.mode = 'binary'; return; }
        }
      }
    }
    if (n >= 64) {
      let printable = 0, newlines = 0;
      for (let i = 0; i < n; i++) {
        const c = b[i];
        if (c === 10) newlines++;
        if ((c >= 32 && c < 127) || c === 9 || c === 10 || c === 13) printable++;
      }
      if (printable / n > 0.95 && newlines >= 2) this.mode = 'text';
      else if (n > 8192) this.mode = 'binary'; // keep hunting for frames
    }
  }

  headerOk(i) {
    const b = this.buf;
    if (b[i + 2] !== VERSION) return false;
    const type = b[i + 3] & 0x0f;
    if (type >= TYPES.length || b[i + 3] & 0xc0) return false;
    const dv = new DataView(b.buffer, b.byteOffset + i);
    const rate = dv.getUint32(4, true), n = dv.getUint16(8, true);
    const scale = dv.getFloat32(12, true), off = dv.getFloat32(16, true);
    return rate >= 1 && rate <= MAX_RATE && n >= 1 && n <= MAX_N && Number.isFinite(scale) && scale !== 0 && Number.isFinite(off);
  }

  frameLength(i) {
    const b = this.buf;
    const type = b[i + 3] & 0x0f, ch = ((b[i + 3] >> 4) & 3) + 1;
    const n = b[i + 8] | (b[i + 9] << 8);
    return HEADER + n * ch * TYPES[type].size + 2;
  }

  parseBinary() {
    const out = [];
    const b = this.buf;
    let i = 0;
    while (i + HEADER + 2 <= this.len) {
      if (b[i] !== SYNC0 || b[i + 1] !== SYNC1 || !this.headerOk(i)) { i++; this.stats.resyncs++; continue; }
      const total = this.frameLength(i);
      if (i + total > this.len) break; // wait for the rest
      if ((this.work -= total) < 0) {
        // too much checking for this much input: drop what was scanned and carry on with new data
        this.stats.skipped += i;
        break;
      }
      const end = i + total - 2;
      if (crc16(b, i + 2, end) !== (b[end] | (b[end + 1] << 8))) { this.stats.crcErrors++; i++; continue; }
      const f = this.decodeFrame(i);
      if (this.acceptFormat(f)) out.push(f);
      i += total;
    }
    if (i > 0) { b.copyWithin(0, i, this.len); this.len -= i; }
    // merge consecutive frames with the same format into one block
    const merged = [];
    for (const f of out) {
      const last = merged[merged.length - 1];
      if (last && !f.gap && last.fs === f.fs && last.data.length === f.data.length) {
        last.parts.push(f.data);
      } else merged.push({ fs: f.fs, gap: f.gap, data: f.data, parts: [f.data] });
    }
    return merged.map((m) => {
      if (m.parts.length === 1) return { fs: m.fs, data: m.data, gap: m.gap };
      const n = m.parts.reduce((s, p) => s + p[0].length, 0);
      const data = m.data.map(() => new Float32Array(n));
      let o = 0;
      for (const p of m.parts) { p.forEach((d, c) => data[c].set(d, o)); o += p[0].length; }
      return { fs: m.fs, data, gap: m.gap };
    });
  }

  /**
   * A change of rate or channel count is taken only once it repeats, so a corrupt or hostile stream
   * cannot make the engine rebuild its buffers on every frame.
   */
  acceptFormat(f) {
    const key = `${f.fs}:${f.data.length}`;
    if (!this.format || this.format === key) { this.format = key; this.candidate = null; return true; }
    if (!this.candidate || this.candidate.key !== key) this.candidate = { key, seen: 0 };
    if (++this.candidate.seen < FORMAT_CONFIRM) { this.stats.resyncs++; return false; }
    this.format = key;
    this.candidate = null;
    f.gap = true;
    return true;
  }

  decodeFrame(i) {
    const b = this.buf;
    const dv = new DataView(b.buffer, b.byteOffset + i);
    const type = b[i + 3] & 0x0f, ch = ((b[i + 3] >> 4) & 3) + 1;
    const rate = dv.getUint32(4, true), n = dv.getUint16(8, true), seq = dv.getUint16(10, true);
    const scale = dv.getFloat32(12, true) * this.scale, off = dv.getFloat32(16, true) * this.scale;
    const data = Array.from({ length: ch }, () => new Float32Array(n));
    const size = TYPES[type].size;
    let o = HEADER;
    for (let k = 0; k < n; k++) {
      for (let c = 0; c < ch; c++) {
        let v;
        switch (type) {
          case 0: v = dv.getUint8(o); break;
          case 1: v = dv.getInt8(o); break;
          case 2: v = dv.getUint16(o, true); break;
          case 3: v = dv.getInt16(o, true); break;
          default: v = dv.getFloat32(o, true);
        }
        data[c][k] = v * scale + off;
        o += size;
      }
    }
    const gap = this.lastSeq >= 0 && seq !== ((this.lastSeq + 1) & 0xffff);
    this.lastSeq = seq;
    this.stats.frames++;
    return { fs: rate, data, gap };
  }

  parseText(str, now) {
    const t = this.text;
    const all = t.carry + str;
    const lines = all.split(/\r?\n/);
    t.carry = lines.pop() || '';
    if (t.carry.length > 4096) t.carry = '';
    const rows = [];
    for (const line of lines) {
      if (line.length > 4096) continue;
      const nums = [];
      const labels = [];
      for (const tok of line.trim().split(/[\s,;]+/)) {
        if (!tok) continue;
        const m = tok.match(/^(?:([A-Za-z_][\w.\- ]{0,23})[:=])?([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)$/);
        if (m) { nums.push(Number(m[2])); labels.push(m[1] || ''); }
      }
      if (!nums.length) continue;
      if (!t.chans) { t.chans = Math.min(4, nums.length); t.labels = labels.slice(0, t.chans); }
      const row = new Array(t.chans).fill(NaN);
      for (let c = 0; c < t.chans && c < nums.length; c++) row[c] = nums[c];
      rows.push(row);
    }
    if (!rows.length) return [];
    this.stats.lines += rows.length;
    // sample rate: fixed if given, otherwise estimated from arrival over the first second and then held
    if (t.t0 < 0) { t.t0 = now; t.lines = 0; }
    t.lines += rows.length;
    let fs = this.textRate;
    if (!fs) {
      const elapsed = (now - t.t0) / 1000;
      if (!t.rate && elapsed >= 0.5) t.rate = Math.max(1, Number((t.lines / elapsed).toPrecision(2)));
      else if (t.rate && elapsed >= 4) {
        const est = t.lines / elapsed;
        if (Math.abs(est - t.rate) / t.rate > 0.25) t.rate = Math.max(1, Number(est.toPrecision(2)));
        t.t0 = now; t.lines = 0;
      }
      fs = t.rate || 100;
    }
    const data = Array.from({ length: t.chans }, (_, c) => Float32Array.from(rows, (r) => r[c] * this.scale));
    return [{ fs, data, gap: false, labels: t.labels }];
  }
}
