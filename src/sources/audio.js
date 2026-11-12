// Audio sources: microphone or audio interface, audio files, tab or system audio, and CSV data files.

import { scriptURL } from '../app/trust.js';

const WORKLET_URL = new URL('./capture.worklet.js', import.meta.url);

/** Builds an AudioContext with the capture worklet, delivering scaled blocks to onBlock. */
async function captureGraph(ctx, channels, onSamples) {
  await ctx.audioWorklet.addModule(scriptURL(WORKLET_URL));
  const node = new AudioWorkletNode(ctx, 'spanda-capture', {
    numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
    channelCount: channels, channelCountMode: 'explicit', channelInterpretation: 'discrete',
    processorOptions: { channels, block: ctx.sampleRate > 96000 ? 2048 : 1024 },
  });
  node.port.onmessage = (e) => onSamples(e.data.data);
  // keep the graph running without making sound
  const sink = ctx.createGain();
  sink.gain.value = 0;
  node.connect(sink).connect(ctx.destination);
  return node;
}

/** One-pole DC blocker per channel. */
class DcBlock {
  constructor(n, fs) { this.x = new Float64Array(n); this.y = new Float64Array(n); this.a = Math.exp((-2 * Math.PI * 2) / fs); }
  run(c, buf) {
    let x = this.x[c], y = this.y[c];
    const a = this.a;
    for (let i = 0; i < buf.length; i++) { const v = buf[i]; y = a * (y + v - x); x = v; buf[i] = y; }
    this.x[c] = x; this.y[c] = y;
  }
}

export class AudioInputSource {
  /**
   * @param {() => any} getSettings sources.audio settings
   * @param {string} [deviceId]
   */
  constructor(getSettings, deviceId) {
    this.kind = 'audio';
    this.getSettings = getSettings;
    this.deviceId = deviceId || '';
  }

  /** Lists audio inputs (labels appear once permission has been given). */
  static async devices() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return [];
    const all = await navigator.mediaDevices.enumerateDevices();
    return all.filter((d) => d.kind === 'audioinput').map((d, i) => ({ id: d.deviceId, label: d.label || `Input ${i + 1}` }));
  }

  async start(onBlock, onEvent = () => {}) {
    const s = this.getSettings();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('This browser cannot open audio inputs.');
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: this.deviceId ? { exact: this.deviceId } : undefined,
        echoCancellation: false, noiseSuppression: false, autoGainControl: false,
        channelCount: { ideal: 2 },
        sampleRate: s.rate ? { ideal: s.rate } : undefined,
      },
    });
    const track = this.stream.getAudioTracks()[0];
    const ts = track.getSettings ? track.getSettings() : {};
    this.ctx = new AudioContext(s.rate ? { sampleRate: s.rate, latencyHint: 'interactive' } : { latencyHint: 'interactive' });
    const src = this.ctx.createMediaStreamSource(this.stream);
    const channels = Math.max(1, Math.min(2, ts.channelCount || src.channelCount || 1));
    this.channels = channels;
    const fs = this.ctx.sampleRate;
    this.dc = new DcBlock(channels, fs);
    this.node = await captureGraph(this.ctx, channels, (data) => {
      const cfg = this.getSettings();
      const clip = [];
      for (let c = 0; c < data.length; c++) {
        const d = data[c];
        let clipped = false;
        for (let i = 0; i < d.length; i++) if (d[i] >= 0.999 || d[i] <= -0.999) { clipped = true; break; }
        clip.push(clipped);
        if (cfg.dcBlock) this.dc.run(c, d);
        const k = cfg.fullScale[c] ?? 1;
        if (k !== 1) for (let i = 0; i < d.length; i++) d[i] *= k;
      }
      onBlock({ fs, data, clip });
    });
    src.connect(this.node);
    this.monitor = this.ctx.createGain();
    this.monitor.gain.value = s.monitor ? 1 : 0;
    src.connect(this.monitor).connect(this.ctx.destination);
    await this.ctx.resume();
    track.addEventListener('ended', () => onEvent({ type: 'ended', message: 'The audio input stopped.' }));
    this.info = {
      kind: 'audio', label: track.label || 'Audio input',
      detail: `${(fs / 1000).toFixed(1)} kHz · ${channels === 1 ? 'mono' : 'stereo'}`,
      channels, fs, device: { label: track.label || '' },
    };
    return this.info;
  }

  configure(s) {
    if (this.monitor) this.monitor.gain.value = s.monitor ? 1 : 0;
  }

  /** The input as a MediaStream (for recordings with sound). */
  get mediaStream() {
    return this.stream || null;
  }

  stop() {
    try { this.node && this.node.disconnect(); } catch { /* already gone */ }
    if (this.stream) for (const t of this.stream.getTracks()) t.stop();
    if (this.ctx) this.ctx.close().catch(() => {});
    this.node = null; this.stream = null; this.ctx = null;
  }
}

// Decoding expands a file to 32-bit samples at the device rate, often ten times its size or more
const MAX_PCM_FILE = 256 * 1024 * 1024;       // WAV, AIFF, FLAC
const MAX_COMPRESSED_FILE = 40 * 1024 * 1024; // MP3, AAC, Ogg, Opus: about 20 minutes or more

export class AudioFileSource {
  /**
   * @param {File} file
   * @param {() => any} getSettings sources.file settings
   */
  constructor(file, getSettings) {
    this.kind = 'file';
    this.file = file;
    this.getSettings = getSettings;
    this.offset = 0;
    this.startedAt = 0;
    this.playing = false;
  }

  async start(onBlock, onEvent = () => {}) {
    const pcm = /\.(wav|wave|aif|aiff|flac)$/i.test(this.file.name);
    const max = pcm ? MAX_PCM_FILE : MAX_COMPRESSED_FILE;
    if (this.file.size > max) throw new Error(`That file is larger than ${max / 1048576} MB, more than the browser can decode safely. Trim it first.`);
    this.ctx = new AudioContext({ latencyHint: 'interactive' });
    let audio;
    try {
      audio = await this.ctx.decodeAudioData(await this.file.arrayBuffer());
    } catch {
      this.ctx.close().catch(() => {});
      throw new Error('This browser could not decode that audio file.');
    }
    this.audio = audio;
    const channels = Math.max(1, Math.min(4, audio.numberOfChannels));
    const fs = this.ctx.sampleRate;
    this.node = await captureGraph(this.ctx, channels, (data) => {
      if (this.playing) onBlock({ fs, data });
    });
    this.out = this.ctx.createGain();
    this.out.connect(this.ctx.destination);
    this.recDest = this.ctx.createMediaStreamDestination();
    this.configure(this.getSettings());
    this.onEvent = onEvent;
    this.play(0);
    this.info = {
      kind: 'file', label: this.file.name,
      detail: `${audio.duration.toFixed(1)} s · ${(fs / 1000).toFixed(1)} kHz · ${channels} ch`,
      channels, fs, duration: audio.duration,
    };
    return this.info;
  }

  configure(s) {
    if (this.out) this.out.gain.value = s.audible ? 1 : 0;
    if (this.player) {
      this.player.loop = s.loop;
      if (s.speed !== this.rate) {
        // keep the position: time played so far counts at the old speed
        this.offset = this.position;
        this.startedAt = this.ctx.currentTime;
        this.rate = s.speed;
        this.player.playbackRate.value = s.speed;
      }
    }
  }

  play(at = this.position) {
    if (!this.audio) return;
    this.halt();
    const s = this.getSettings();
    const p = this.ctx.createBufferSource();
    p.buffer = this.audio;
    p.loop = s.loop;
    p.playbackRate.value = s.speed;
    p.connect(this.node);
    p.connect(this.out);
    p.connect(this.recDest);
    p.onended = () => {
      if (this.player === p && !p.loop) { this.playing = false; this.offset = 0; this.onEvent && this.onEvent({ type: 'ended', message: 'End of file.' }); }
    };
    const t = Math.max(0, Math.min(this.audio.duration - 0.01, at));
    p.start(0, t);
    this.player = p;
    this.rate = s.speed;
    this.offset = t;
    this.startedAt = this.ctx.currentTime;
    this.playing = true;
    this.ctx.resume();
  }

  halt() {
    if (this.player) {
      this.offset = this.position;
      this.player.onended = null;
      try { this.player.stop(); } catch { /* not started */ }
      this.player.disconnect();
      this.player = null;
    }
    this.playing = false;
  }

  pause() { this.halt(); }

  /** Current playback position in seconds. */
  get position() {
    if (!this.audio) return 0;
    if (!this.playing || !this.player) return this.offset;
    let t = this.offset + (this.ctx.currentTime - this.startedAt) * (this.rate || 1);
    if (this.player.loop) t %= this.audio.duration;
    return Math.min(t, this.audio.duration);
  }

  get duration() { return this.audio ? this.audio.duration : 0; }

  get mediaStream() { return this.recDest ? this.recDest.stream : null; }

  stop() {
    this.halt();
    try { this.node && this.node.disconnect(); } catch { /* gone */ }
    if (this.ctx) this.ctx.close().catch(() => {});
    this.ctx = null;
  }
}

export class TabAudioSource {
  constructor() { this.kind = 'tab'; }

  async start(onBlock, onEvent = () => {}) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) throw new Error('This browser cannot capture tab audio.');
    this.stream = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, suppressLocalAudioPlayback: false },
      systemAudio: 'include', selfBrowserSurface: 'exclude', surfaceSwitching: 'include',
    });
    const track = this.stream.getAudioTracks()[0];
    if (!track) {
      for (const t of this.stream.getTracks()) t.stop();
      throw new Error('No sound was shared. Choose a tab and turn on “Share tab audio”.');
    }
    this.ctx = new AudioContext({ latencyHint: 'interactive' });
    const src = this.ctx.createMediaStreamSource(new MediaStream([track]));
    const fs = this.ctx.sampleRate;
    this.node = await captureGraph(this.ctx, 2, (data) => onBlock({ fs, data }));
    src.connect(this.node);
    await this.ctx.resume();
    for (const t of this.stream.getTracks()) t.addEventListener('ended', () => onEvent({ type: 'ended', message: 'Sharing stopped.' }));
    this.info = { kind: 'tab', label: track.label || 'Shared audio', detail: `${(fs / 1000).toFixed(1)} kHz · stereo`, channels: 2, fs };
    return this.info;
  }

  get mediaStream() { return this.stream ? new MediaStream(this.stream.getAudioTracks()) : null; }

  stop() {
    try { this.node && this.node.disconnect(); } catch { /* gone */ }
    if (this.stream) for (const t of this.stream.getTracks()) t.stop();
    if (this.ctx) this.ctx.close().catch(() => {});
    this.ctx = null; this.stream = null;
  }
}

const MAX_DATA_FILE = 64 * 1024 * 1024;
const MAX_ROWS = 4_000_000;
const PLAY_RATE = 2e6;   // samples a second played at most: faster data (scope exports) plays slowed down
const MAX_BLOCK = 65536;

/**
 * Parses CSV or TSV numbers: an optional header, an optional time column, up to four value columns.
 * @param {string} text
 * @returns {{fs: number, data: Float32Array[], names: string[]}}
 */
export function parseCsv(text) {
  const lines = text.split(/\r\n|\r|\n/);
  const split = (l) => l.split(/[,;\t]|\s{2,}/).map((x) => x.trim());
  const blank = (l) => { const t = l.trim(); return !t || t[0] === '#'; };
  let i = 0;
  while (i < lines.length && blank(lines[i])) i++;
  if (i >= lines.length) throw new Error('The file has no rows of data.');
  let header = null;
  const head = split(lines[i]);
  if (head.some((x) => x && Number.isNaN(Number(x)))) { header = head; i++; }
  // columns grow as rows arrive (no array per row: large files stay small in memory)
  let cols = 0, n = 0, cap = 0;
  let columns = [];
  const row = new Float64Array(5);
  for (; i < lines.length && n < MAX_ROWS; i++) {
    const l = lines[i];
    if (blank(l)) continue;
    const parts = split(l);
    if (!cols) { cols = Math.min(5, parts.length); columns = Array.from({ length: cols }, () => new Float64Array(0)); }
    if (parts.length < cols) continue;
    let ok = true;
    for (let c = 0; c < cols && ok; c++) { const v = Number(parts[c]); row[c] = v; ok = Number.isFinite(v); }
    if (!ok) continue;
    if (n === cap) {
      cap = Math.max(4096, cap * 2);
      columns = columns.map((col) => { const d = new Float64Array(cap); d.set(col.subarray(0, n)); return d; });
    }
    for (let c = 0; c < cols; c++) columns[c][n] = row[c];
    n++;
  }
  if (n < 2) throw new Error('No numeric rows were found.');
  // a time column: named like one, or rising steadily
  const timeLike = header ? /^(t|time|timestamp|sec|secs|seconds|s|x-axis)\b/i.test(header[0] || '') : false;
  let monotonic = cols > 1;
  for (let k = 1; k < Math.min(n, 1000) && monotonic; k++) if (!(columns[0][k] > columns[0][k - 1])) monotonic = false;
  const hasTime = cols > 1 && (timeLike || monotonic);
  let fs = 1000;
  if (hasTime) {
    const dt = (columns[0][n - 1] - columns[0][0]) / (n - 1);
    if (dt > 0 && Number.isFinite(1 / dt)) fs = 1 / dt;
  }
  const first = hasTime ? 1 : 0;
  const m = Math.min(4, cols - first);
  if (m < 1) throw new Error('The file has a time column but no values.');
  const data = Array.from({ length: m }, (_, c) => Float32Array.from(columns[first + c].subarray(0, n)));
  const names = Array.from({ length: m }, (_, c) => (header && header[first + c]) || `CH${c + 1}`);
  return { fs, data, names };
}

export class DataFileSource {
  /** @param {File} file */
  constructor(file) {
    this.kind = 'data';
    this.file = file;
    this.timer = 0;
  }

  async start(onBlock) {
    if (this.file.size > MAX_DATA_FILE) throw new Error('That file is larger than 64 MB.');
    const { fs, data, names } = parseCsv(await this.file.text());
    this.fs = fs; this.data = data; this.pos = 0;
    const n = data[0].length;
    const rate = Math.min(fs, PLAY_RATE);
    let t0 = performance.now(), made = 0, wrapped = false;
    const emit = (k) => {
      while (k > 0) {
        const take = Math.min(k, n - this.pos);
        onBlock({ fs, data: data.map((d) => d.slice(this.pos, this.pos + take)), gap: wrapped && this.pos === 0 });
        this.pos += take;
        k -= take;
        if (this.pos >= n) { this.pos = 0; wrapped = true; } // loops, with a gap at the seam
      }
    };
    this.timer = setInterval(() => {
      let due = Math.floor(((performance.now() - t0) / 1000) * rate) - made;
      if (due > rate * 0.25) { t0 = performance.now(); made = 0; due = Math.ceil(rate * 0.015); } // after a pause: carry on, no rush
      const k = Math.min(due, MAX_BLOCK);
      if (k <= 0) return;
      made += k;
      emit(k);
    }, 15);
    const slow = fs / rate;
    this.info = {
      kind: 'data', label: this.file.name,
      detail: `${n.toLocaleString()} samples · ${names.join(', ')} · loops${slow > 1.01 ? ` · ${Math.round(slow).toLocaleString()}× slowed` : ''}`,
      channels: data.length, fs, names,
    };
    return this.info;
  }

  stop() { clearInterval(this.timer); }
}
