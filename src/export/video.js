// Video: live recording of the display (MediaRecorder, with the input's sound), and frame-perfect
// rendering of a recorded session (WebCodecs to MP4 or WebM with audio, GIF, or PNG frames in a ZIP).

import { Engine } from '../engine/engine.js';
import { Scope } from '../render/scope.js';
import { toCoreConfig } from '../app/coreconfig.js';
import { Recorder } from '../session/recorder.js';
import { drawLabels, fontsReady } from './labels.js';
import { palette } from '../render/palettes.js';
import { zip } from './formats.js';
import * as DB from '../session/db.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- live recording

export function liveMime() {
  if (typeof MediaRecorder === 'undefined') return null;
  const options = [
    'video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a', 'video/mp4',
    'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm',
  ];
  return options.find((m) => MediaRecorder.isTypeSupported(m)) || null;
}

export class LiveRecorder {
  /**
   * @param {any} app
   * @param {{style: 'lab'|'art', sound: boolean, maxWidth?: number}} o
   */
  constructor(app, o) {
    this.app = app;
    this.o = o;
    this.chunks = [];
  }

  async start() {
    const mime = liveMime();
    if (!mime) throw new Error('This browser cannot record video.');
    await fontsReady();
    const src = this.app.store.get('mode') === '3d' ? this.app.ui.canvas3d : this.app.ui.canvas;
    const max = this.o.maxWidth || 1920;
    const r = Math.min(1, max / src.width);
    this.canvas = document.createElement('canvas');
    this.canvas.width = Math.round((src.width * r) / 2) * 2;
    this.canvas.height = Math.round((src.height * r) / 2) * 2;
    this.ctx = this.canvas.getContext('2d');
    const stream = this.canvas.captureStream(60);
    const audio = this.o.sound ? this.app.sources.mediaStream : null;
    if (audio) for (const t of audio.getAudioTracks()) stream.addTrack(t);
    this.mime = mime;
    this.rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 12e6, audioBitsPerSecond: 192e3 });
    this.rec.ondataavailable = (e) => { if (e.data && e.data.size) this.chunks.push(e.data); };
    this.done = new Promise((res) => { this.rec.onstop = () => res(new Blob(this.chunks, { type: mime.split(';')[0] })); });
    this.rec.start(1000);
    this.started = performance.now();
    this.frame();
    return mime;
  }

  /** Copies the display (and labels) into the recording canvas; called after each drawn frame. */
  frame() {
    if (!this.ctx) return;
    const app = this.app, s = app.store.get();
    const src = s.mode === '3d' ? app.ui.canvas3d : app.ui.canvas;
    const { width: W, height: H } = this.canvas;
    this.ctx.drawImage(src, 0, 0, W, H);
    if (this.o.style === 'lab' && s.mode !== '3d') {
      const k = W / app.scope.cssW, g = app.scope.grid;
      drawLabels(this.ctx, W, H, { settings: s, grid: { x: g.x * k, y: g.y * k, w: g.w * k, h: g.h * k }, scale: k, info: app.sources.info, meas: app.lastMeas });
    }
  }

  get seconds() { return (performance.now() - this.started) / 1000; }

  async stop() {
    this.frame(); // the newest picture, even if the display has not drawn since
    this.rec.stop();
    const blob = await this.done;
    this.ctx = null;
    for (const t of this.rec.stream.getVideoTracks()) t.stop();
    if (!blob.size) throw new Error('The recording came out empty: the display drew no frames while it ran. Try recording for longer.');
    return blob;
  }
}

// ---------------------------------------------------------------- offline rendering

/** Feeds recorded chunks in time order, cut at any time. */
class Tape {
  constructor(chunks) {
    this.chunks = chunks;
    this.ci = 0; this.pos = 0;
    let t = 0;
    this.starts = chunks.map((c) => { const s = t; t += c.n / c.fs; return s; });
    this.duration = t;
  }

  /** Blocks from the current position up to time t (seconds from the start of the recording). */
  until(t) {
    const out = [];
    while (this.ci < this.chunks.length) {
      const c = this.chunks[this.ci];
      const end = Math.min(c.n, Math.floor((t - this.starts[this.ci]) * c.fs));
      if (end <= this.pos) break;
      const data = c.data.map((buf) => new Float32Array(buf, this.pos * 4, end - this.pos).slice());
      out.push({ fs: c.fs, data, gap: this.pos === 0 && (c.gap || this.ci === 0) });
      this.pos = end;
      if (this.pos >= c.n) { this.ci++; this.pos = 0; } else break;
    }
    return out;
  }

  /** Channels resampled to 48 kHz for an audio track, from t0 for dur seconds (first two channels). */
  audio(t0, dur, rate = 48000) {
    const n = Math.round(dur * rate);
    const out = [new Float32Array(n), new Float32Array(n)];
    const chunks = this.chunks;
    let peak = 0;
    for (let ci = 0; ci < chunks.length; ci++) {
      const c = chunks[ci];
      const cs = this.starts[ci];
      const a = Math.max(0, Math.ceil((cs - t0) * rate)), b = Math.min(n, Math.floor((cs + c.n / c.fs - t0) * rate));
      const chans = c.data.map((buf) => new Float32Array(buf));
      for (let i = a; i < b; i++) {
        const pos = (t0 + i / rate - cs) * c.fs;
        const j = Math.floor(pos), f = pos - j;
        for (let k = 0; k < 2; k++) {
          const x = chans[Math.min(k, chans.length - 1)];
          const v = j + 1 < x.length ? x[j] + (x[j + 1] - x[j]) * f : x[Math.min(j, x.length - 1)];
          out[k][i] = v;
          if (Math.abs(v) > peak) peak = Math.abs(v);
        }
      }
    }
    // normalise volts into a sensible audio level
    if (peak > 1) for (const ch of out) for (let i = 0; i < n; i++) ch[i] /= peak;
    return out;
  }
}

async function pickVideoConfig(format, width, height, fps) {
  const tries = format === 'mp4'
    ? ['avc1.640034', 'avc1.640033', 'avc1.640028', 'avc1.4d0028', 'avc1.42001f']
    : ['vp09.00.40.08', 'vp09.00.31.08', 'vp8'];
  for (const codec of tries) {
    const cfg = { codec, width, height, framerate: fps, bitrate: Math.min(60e6, Math.max(4e6, width * height * fps * 0.14)), latencyMode: 'quality' };
    if (codec.startsWith('avc1')) cfg.avc = { format: 'avc' };
    try {
      const r = await VideoEncoder.isConfigSupported(cfg);
      if (r.supported) return r.config;
    } catch { /* try the next */ }
  }
  return null;
}

async function pickAudioConfig(format) {
  const tries = format === 'mp4' ? [['mp4a.40.2', 'aac'], ['opus', 'opus']] : [['opus', 'opus']];
  for (const [codec, mux] of tries) {
    const cfg = { codec, sampleRate: 48000, numberOfChannels: 2, bitrate: 192000 };
    try {
      const r = await AudioEncoder.isConfigSupported(cfg);
      if (r.supported) return { cfg: r.config, mux };
    } catch { /* next */ }
  }
  return null;
}

/**
 * Renders a recorded session to video.
 * @param {any} app
 * @param {{sessionId: string, start?: number, duration?: number, fps: number, width: number, height: number,
 *   style: 'lab'|'art', format: 'mp4'|'webm'|'gif'|'png', sound: boolean}} o
 * @param {(fraction: number, text: string) => void} onProgress
 * @param {{cancelled: boolean}} token
 * @returns {Promise<{blob: Blob, notes: string[], frames: number, duration: number}>}
 */
export async function renderVideo(app, o, onProgress, token) {
  const chunks = await Recorder.load(o.sessionId);
  if (!chunks.length) throw new Error('There is no recorded signal. Press “Record signal” in the session log first.');
  const tape = new Tape(chunks);
  const start = Math.max(0, Math.min(o.start || 0, tape.duration));
  const duration = Math.max(0.2, Math.min(o.duration || tape.duration, tape.duration - start));
  const fps = o.fps;
  const total = Math.max(1, Math.round(duration * fps));
  const W = o.width - (o.width % 2), H = o.height - (o.height % 2);
  const notes = [];
  const s = { ...app.store.get(), run: true, disp: { ...app.store.get().disp, grain: false } };
  if (s.mode === '3d') { s.mode = 'yt'; notes.push('3D is rendered as the Time view.'); }
  if (s.trig.mode === 'single') s.trig = { ...s.trig, mode: 'auto' };
  await fontsReady();

  if ((o.format === 'mp4' || o.format === 'webm') && typeof VideoEncoder === 'undefined') {
    throw new Error('This browser cannot encode video frames; use a live recording instead.');
  }
  // display and engine of our own, so the live view keeps running
  const stage = app.ui.stage.getBoundingClientRect();
  const k = Math.max(0.25, Math.sqrt((W * H) / Math.max(1, stage.width * stage.height)));
  const glc = document.createElement('canvas');
  const sc = new Scope(glc, { preserve: true, maxPixels: Math.min(W * H, 3840 * 2160) });
  const engine = new Engine();
  let encoder = null, audioEnc = null, muxer = null, gif = null, media = null;
  try {
    sc.setSettings(s);
    sc.resize(W / k, H / k, k);
    engine.configure(toCoreConfig(s, sc));
    const out = document.createElement('canvas');
    out.width = W; out.height = H;
    const ctx = out.getContext('2d', { willReadFrequently: o.format === 'gif' });
    const pal = palette(s.disp.palette);
    // labels describe the recording: its input and when it was made
    const first = chunks[0];
    const info = first.src ? { ...first.src } : app.sources.info && { ...app.sources.info };
    const wallAt = (t) => {
      for (let i = tape.starts.length - 1; i >= 0; i--) {
        if (t >= tape.starts[i]) return chunks[i].wall ? new Date(chunks[i].wall + (t - tape.starts[i]) * 1000) : undefined;
      }
      return undefined;
    };

    // seek: run the signal up to the start without drawing
    for (const b of tape.until(start)) engine.push(b);

    const frames = [];
    if (o.format === 'mp4' || o.format === 'webm') {
      media = await import('../../vendor/media.min.js');
      const vcfg = await pickVideoConfig(o.format, W, H, fps);
      if (!vcfg) throw new Error(`This browser cannot encode ${o.format.toUpperCase()} at ${W}×${H}. Try a smaller size or the other format.`);
      const audioOk = o.sound && chunks[0].fs <= 384000 && typeof AudioEncoder !== 'undefined' ? await pickAudioConfig(o.format) : null;
      if (o.sound && !audioOk) notes.push('This browser cannot encode the sound for this format, so the video is silent.');
      const target = o.format === 'mp4' ? new media.Mp4Target() : new media.WebmTarget();
      const Muxer = o.format === 'mp4' ? media.Mp4Muxer : media.WebmMuxer;
      const videoTrack = o.format === 'mp4'
        ? { codec: 'avc', width: W, height: H, frameRate: fps }
        : { codec: vcfg.codec.startsWith('vp09') ? 'V_VP9' : 'V_VP8', width: W, height: H, frameRate: fps };
      const audioTrack = audioOk ? (o.format === 'mp4' ? { codec: audioOk.mux, sampleRate: 48000, numberOfChannels: 2 } : { codec: 'A_OPUS', sampleRate: 48000, numberOfChannels: 2 }) : undefined;
      muxer = new Muxer({ target, video: videoTrack, audio: audioTrack, firstTimestampBehavior: 'offset', ...(o.format === 'mp4' ? { fastStart: 'in-memory' } : {}) });
      let encErr = null;
      encoder = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: (e) => { encErr = e; } });
      encoder.configure(vcfg);
      encoder.errorRef = () => encErr;
      if (audioOk) {
        audioEnc = new AudioEncoder({ output: (chunk, meta) => muxer.addAudioChunk(chunk, meta), error: (e) => { encErr = e; } });
        audioEnc.configure(audioOk.cfg);
        const [l, r] = tape.audio(start, duration);
        const step = 4800;
        for (let i = 0; i < l.length; i += step) {
          const n = Math.min(step, l.length - i);
          const data = new Float32Array(n * 2);
          data.set(l.subarray(i, i + n), 0); data.set(r.subarray(i, i + n), n);
          const ad = new AudioData({ format: 'f32-planar', sampleRate: 48000, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round((i / 48000) * 1e6), data });
          audioEnc.encode(ad);
          ad.close();
        }
      }
    } else if (o.format === 'gif') {
      media = await import('../../vendor/media.min.js');
      gif = media.GIFEncoder();
    }

    for (let f = 0; f < total; f++) {
      if (token.cancelled) throw new Error('cancelled');
      const t = start + (f + 1) / fps;
      for (const b of tape.until(t)) engine.push(b);
      const frame = await engine.pull(Math.round((f * 1000) / fps));
      sc.draw(frame, 1 / fps, f / fps);
      ctx.fillStyle = pal.bg;
      ctx.fillRect(0, 0, W, H);
      ctx.drawImage(glc, 0, 0, W, H);
      if (o.style === 'lab') {
        drawLabels(ctx, W, H, { settings: s, grid: { x: sc.grid.x * k, y: sc.grid.y * k, w: sc.grid.w * k, h: sc.grid.h * k }, scale: k, info, meas: frame.meas || null, when: wallAt(t) });
      }
      if (encoder) {
        const err = encoder.errorRef();
        if (err) throw err;
        const vf = new VideoFrame(out, { timestamp: Math.round((f * 1e6) / fps), duration: Math.round(1e6 / fps) });
        encoder.encode(vf, { keyFrame: f % (fps * 2) === 0 });
        vf.close();
        while (encoder.encodeQueueSize > 6) await sleep(2);
      } else if (gif) {
        const { data } = ctx.getImageData(0, 0, W, H);
        const palette256 = media.quantize(data, 256);
        const index = media.applyPalette(data, palette256);
        gif.writeFrame(index, W, H, { palette: palette256, delay: Math.round(1000 / fps) });
      } else {
        frames.push(await new Promise((res) => out.toBlob(res, 'image/png')));
      }
      if (f % 3 === 0) { onProgress((f + 1) / total, `Frame ${f + 1} of ${total}`); await sleep(0); }
    }
    onProgress(1, 'Finishing…');
    let blob;
    if (encoder) {
      await encoder.flush();
      if (audioEnc) await audioEnc.flush();
      muxer.finalize();
      blob = new Blob([muxer.target.buffer], { type: o.format === 'mp4' ? 'video/mp4' : 'video/webm' });
    } else if (gif) {
      gif.finish();
      blob = new Blob([gif.bytes()], { type: 'image/gif' });
    } else {
      const files = await Promise.all(frames.map(async (b, i) => ({ name: `frame-${String(i + 1).padStart(5, '0')}.png`, data: new Uint8Array(await b.arrayBuffer()) })));
      blob = new Blob([await zip(files, { compress: false })], { type: 'application/zip' });
    }
    return { blob, notes, frames: total, duration };
  } finally {
    try { if (encoder && encoder.state !== 'closed') encoder.close(); } catch { /* closed */ }
    try { if (audioEnc && audioEnc.state !== 'closed') audioEnc.close(); } catch { /* closed */ }
    engine.terminate();
    sc.ph.dispose();
  }
}

/**
 * Seconds of signal recorded in a session, from its metadata (without loading the recording).
 * @param {string} sessionId
 * @param {any} [app]
 */
export async function recordedSeconds(sessionId, app) {
  const meta = app && app.session.id === sessionId ? app.session.meta : await DB.get('sessions', sessionId).catch(() => null);
  if (meta && Number.isFinite(meta.recSeconds)) return meta.recSeconds;
  if (meta && !meta.recorded) return 0;
  const chunks = await Recorder.load(sessionId); // sessions stored before the metadata existed
  return chunks.reduce((s, c) => s + c.n / c.fs, 0);
}
