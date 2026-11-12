// File formats written by Osscie: PNG text chunks, ZIP, WAV, CSV, base64url and deflate helpers.
// Pure code (TextEncoder, CompressionStream where available), unit-tested in Node.

const enc = new TextEncoder();
const dec = new TextDecoder();

let CRC_TABLE = null;
/** CRC-32 (IEEE), as used by PNG and ZIP. */
export function crc32(bytes, crc = 0xffffffff) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c >>> 0;
    }
  }
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

const PNG_SIG = [137, 80, 78, 71, 13, 10, 26, 10];

/**
 * Adds iTXt chunks (UTF-8 text) to a PNG, before IEND.
 * @param {Uint8Array} png
 * @param {Record<string, string>} texts keyword -> text (keywords 1-79 Latin-1 characters)
 */
export function pngAddText(png, texts) {
  for (let i = 0; i < 8; i++) if (png[i] !== PNG_SIG[i]) throw new Error('not a PNG');
  const chunks = [];
  for (const [key, text] of Object.entries(texts)) {
    if (!/^[\x20-\x7e]{1,79}$/.test(key)) throw new Error(`bad PNG keyword ${key}`);
    const k = enc.encode(key), t = enc.encode(text);
    // keyword, null, compression flag 0, method 0, empty language tag + null, empty translated keyword + null, text
    const data = new Uint8Array(k.length + 5 + t.length);
    data.set(k, 0);
    let o = k.length;
    data[o++] = 0; data[o++] = 0; data[o++] = 0; data[o++] = 0; data[o++] = 0;
    data.set(t, o);
    chunks.push(chunk('iTXt', data));
  }
  // find IEND
  let p = 8, iend = -1;
  while (p + 8 <= png.length) {
    const len = readU32(png, p);
    const type = String.fromCharCode(png[p + 4], png[p + 5], png[p + 6], png[p + 7]);
    if (type === 'IEND') { iend = p; break; }
    p += 12 + len;
  }
  if (iend < 0) throw new Error('PNG has no IEND chunk');
  const extra = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(png.length + extra);
  out.set(png.subarray(0, iend), 0);
  let o = iend;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  out.set(png.subarray(iend), o);
  return out;
}

/**
 * Reads tEXt and iTXt chunks (uncompressed) from a PNG.
 * @param {Uint8Array} png
 * @param {number} [maxText] longest text kept
 * @returns {Record<string, string>}
 */
export function pngReadText(png, maxText = 1 << 20) {
  for (let i = 0; i < 8; i++) if (png[i] !== PNG_SIG[i]) throw new Error('not a PNG');
  const out = Object.create(null);
  let p = 8;
  while (p + 12 <= png.length) {
    const len = readU32(png, p);
    if (len > png.length - p - 12) break;
    const type = String.fromCharCode(png[p + 4], png[p + 5], png[p + 6], png[p + 7]);
    const data = png.subarray(p + 8, p + 8 + len);
    if (type === 'tEXt' || type === 'iTXt') {
      const z = data.indexOf(0);
      if (z > 0 && z < 80) {
        const key = dec.decode(data.subarray(0, z));
        let text = null;
        if (type === 'tEXt') text = new TextDecoder('latin1').decode(data.subarray(z + 1));
        else if (data[z + 1] === 0) {
          let q = z + 3;
          q = data.indexOf(0, q) + 1; // language tag
          q = data.indexOf(0, q) + 1; // translated keyword
          if (q > 0) text = dec.decode(data.subarray(q));
        }
        if (text !== null && text.length <= maxText && !(key in out)) out[key] = text;
      }
    }
    if (type === 'IEND') break;
    p += 12 + len;
  }
  return out;
}

function readU32(b, p) { return ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0; }

function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** Raw DEFLATE with CompressionStream, or null when the platform has none. */
export async function deflateRaw(bytes) {
  if (typeof CompressionStream === 'undefined') return null;
  const cs = new CompressionStream('deflate-raw');
  const stream = new Blob([bytes]).stream().pipeThrough(cs);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Inflates raw DEFLATE, refusing output larger than `limit` bytes. */
export async function inflateRaw(bytes, limit = 1 << 20) {
  if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot decompress data.');
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const parts = [];
  let n = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > limit) { reader.cancel(); throw new Error('decompressed data too large'); }
    parts.push(value);
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

function dosTime(d) {
  return {
    time: ((d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2)) & 0xffff,
    date: (((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xffff,
  };
}

/**
 * Builds a ZIP archive. Entries are deflated when that makes them smaller and the platform can.
 * @param {{name: string, data: Uint8Array|string}[]} files
 * @param {{compress?: boolean, date?: Date}} [o]
 * @returns {Promise<Uint8Array>}
 */
export async function zip(files, o = {}) {
  const date = dosTime(o.date || new Date());
  const local = [];
  const central = [];
  let offset = 0;
  const used = new Set();
  for (const f of files) {
    // no absolute paths, no "." or ".." segments: an archive must never write outside its folder
    let name = f.name.replace(/\\/g, '/').split('/').filter((seg) => seg && seg !== '.')
      .map((seg) => (seg === '..' ? '_' : seg)).join('/') || 'file';
    while (used.has(name)) name = name.replace(/(\.[^./]*)?$/, (m) => `-1${m}`);
    used.add(name);
    const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
    const crc = crc32(data);
    let method = 0, body = data;
    if (o.compress !== false && data.length > 64) {
      const d = await deflateRaw(data);
      if (d && d.length < data.length) { method = 8; body = d; }
    }
    const nameBytes = enc.encode(name);
    const h = new Uint8Array(30 + nameBytes.length);
    const dv = new DataView(h.buffer);
    dv.setUint32(0, 0x04034b50, true); dv.setUint16(4, 20, true); dv.setUint16(6, 0x0800, true); // UTF-8 names
    dv.setUint16(8, method, true); dv.setUint16(10, date.time, true); dv.setUint16(12, date.date, true);
    dv.setUint32(14, crc, true); dv.setUint32(18, body.length, true); dv.setUint32(22, data.length, true);
    dv.setUint16(26, nameBytes.length, true); dv.setUint16(28, 0, true);
    h.set(nameBytes, 30);
    local.push(h, body);
    const c = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(c.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, method, true); cv.setUint16(12, date.time, true); cv.setUint16(14, date.date, true);
    cv.setUint32(16, crc, true); cv.setUint32(20, body.length, true); cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true); cv.setUint32(42, offset, true);
    c.set(nameBytes, 46);
    central.push(c);
    offset += h.length + body.length;
  }
  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true); ev.setUint32(16, offset, true);
  const parts = [...local, ...central, end];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o2 = 0;
  for (const p of parts) { out.set(p, o2); o2 += p.length; }
  return out;
}

/**
 * WAV file from channels of volts. 32-bit float keeps the values exactly; 16-bit scales by fullScale.
 * @param {Float32Array[]} channels
 * @param {number} fs
 * @param {{bits?: 16|32, fullScale?: number}} [o]
 */
export function wav(channels, fs, o = {}) {
  const bits = o.bits || 32;
  const n = channels[0] ? channels[0].length : 0, ch = channels.length;
  const bps = bits / 8;
  const dataLen = n * ch * bps;
  const out = new Uint8Array(44 + dataLen);
  const dv = new DataView(out.buffer);
  const w = (o2, s) => { for (let i = 0; i < s.length; i++) out[o2 + i] = s.charCodeAt(i); };
  w(0, 'RIFF'); dv.setUint32(4, 36 + dataLen, true); w(8, 'WAVE'); w(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, bits === 32 ? 3 : 1, true); dv.setUint16(22, ch, true);
  dv.setUint32(24, Math.round(fs), true); dv.setUint32(28, Math.round(fs) * ch * bps, true);
  dv.setUint16(32, ch * bps, true); dv.setUint16(34, bits, true); w(36, 'data'); dv.setUint32(40, dataLen, true);
  let p = 44;
  const fsc = o.fullScale || 1;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < ch; c++) {
      const v = channels[c][i];
      if (bits === 32) dv.setFloat32(p, v, true);
      else dv.setInt16(p, Math.max(-32768, Math.min(32767, Math.round((v / fsc) * 32767))), true);
      p += bps;
    }
  }
  return out;
}

/** One CSV cell: quoted when needed, and neutralised when a spreadsheet could read it as a formula. */
export function csvCell(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** @param {string[]} header @param {any[][]} rows */
export function csv(header, rows) {
  const lines = [header.map(csvCell).join(',')];
  for (const r of rows) lines.push(r.map(csvCell).join(','));
  return `${lines.join('\r\n')}\r\n`;
}

export function base64url(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64url(str) {
  if (!/^[A-Za-z0-9_-]*$/.test(str)) throw new Error('bad base64url');
  const b = atob(str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4));
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
  return out;
}

export const utf8 = (s) => enc.encode(s);
export const fromUtf8 = (b) => dec.decode(b);
