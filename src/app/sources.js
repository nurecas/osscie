// Starts and stops inputs and routes their samples to the engine and the session recorder.

import { DemoSource } from '../sources/demo.js';
import { AudioInputSource, AudioFileSource, TabAudioSource, DataFileSource } from '../sources/audio.js';
import { SerialSource, BleSource, HantekSource } from '../sources/devices.js';
import { ReplaySource } from '../sources/replay.js';
import { toast } from '../ui/toast.js';

const SETTINGS_KEY = { audio: 'audio', file: 'file', usb: 'hantek', serial: 'serial', ble: 'ble', demo: 'demo' };

/** A sentence for an error, or null when the user simply cancelled a picker. */
function friendly(err, kind) {
  const n = err && err.name;
  if (n === 'NotFoundError' && (kind === 'usb' || kind === 'serial' || kind === 'ble')) return null;
  if (n === 'AbortError') return null;
  if (n === 'NotAllowedError') {
    return kind === 'audio' || kind === 'tab' ? 'Permission was not given. Allow it in the browser\'s address bar and try again.' : 'The browser did not allow access to the device.';
  }
  if (n === 'NotReadableError') return 'That input is busy in another app, or it could not be opened.';
  if (n === 'SecurityError') return 'The browser refused access. This needs the secure (https) page.';
  if (n === 'NetworkError' && kind === 'usb') return 'The scope could not be opened. On Windows install the WinUSB driver with Zadig; on Linux add the udev rule (see the setup guide). Close any other app using the scope.';
  if (n === 'InvalidStateError' && kind === 'serial') return 'That port is already open in another tab or app.';
  return String((err && err.message) || err);
}

export class Sources {
  constructor(app) {
    this.app = app;
    this.current = null;
    this.pending = null;
    this.info = null;
    this.state = 'idle';
    this.lastBlock = 0;
    this.warned = 0;
  }

  create(kind, arg) {
    const st = this.app.store;
    switch (kind) {
      case 'demo': return new DemoSource(() => st.get('sources.demo'));
      case 'audio': return new AudioInputSource(() => st.get('sources.audio'), arg.deviceId);
      case 'file': return new AudioFileSource(arg.file, () => st.get('sources.file'));
      case 'tab': return new TabAudioSource();
      case 'data': return new DataFileSource(arg.file);
      case 'usb': return new HantekSource(() => st.get('sources.hantek'), () => 10 * st.get('time.tdiv'));
      case 'serial': return new SerialSource(() => st.get('sources.serial'));
      case 'ble': return new BleSource(() => st.get('sources.ble'));
      case 'replay': return new ReplaySource(arg.sessionId, arg.name || 'session');
      default: throw new Error(`unknown input ${kind}`);
    }
  }

  /**
   * @param {string} kind
   * @param {any} [arg]
   */
  async connect(kind, arg = {}) {
    const app = this.app;
    await this.disconnect(true);
    this.state = 'connecting';
    app.ui.onSource();
    let src;
    try {
      src = this.create(kind, arg);
      const res = await src.start((b) => this.onBlock(b), (e) => this.onEvent(e, src));
      if (res && res.needsReselect) {
        this.pending = src;
        app.session.log('source', `Loaded the open firmware into the ${res.model}; waiting for it to be selected again`);
        app.ui.showReselect(res.model);
        app.ui.onSource();
        return;
      }
      this.adopt(src, res);
    } catch (err) {
      try { if (src) await src.stop(); } catch { /* not started */ }
      this.state = 'idle';
      this.current = null;
      this.info = null;
      const msg = friendly(err, kind);
      if (msg) {
        toast(msg, { kind: 'err', action: { label: 'Back to the demo', run: () => this.connect('demo') } });
        app.session.log('error', `Could not open the input: ${msg}`, { kind });
      }
      app.ui.onSource();
    }
  }

  adopt(src, info) {
    this.current = src;
    this.pending = null;
    this.info = info;
    this.state = 'live';
    this.app.ui.hideHint();
    this.app.session.log('source', `Input: ${info.label}${info.detail ? ` (${info.detail})` : ''}`, info);
    this.app.ui.onSource();
    this.app.onSourceChanged(info);
  }

  /** Second click after a USB firmware upload. */
  async resume() {
    const src = this.pending;
    if (!src) return;
    try {
      const info = await src.resume();
      this.adopt(src, info);
    } catch (err) {
      const msg = friendly(err, 'usb');
      if (msg) toast(msg, { kind: 'err' });
    }
  }

  onBlock(b) {
    const app = this.app;
    if (app.session.rec && app.session.rec.on) app.session.rec.push(b);
    if (app.renderer && app.renderer.busy) return; // a video render owns the engine for a moment
    app.engine.push(b);
    this.lastBlock = performance.now();
  }

  onEvent(e, src) {
    if (src !== this.current && src !== this.pending) return;
    const app = this.app;
    if (e.type === 'info') { toast(e.message); return; }
    if (e.type === 'warning') {
      app.session.log('warning', e.message);
      if (performance.now() - this.warned > 4000) { this.warned = performance.now(); toast(e.message, { kind: 'warn' }); }
      return;
    }
    if (e.type === 'disconnected' || e.type === 'ended') {
      app.session.log('warning', e.message);
      toast(e.message, { kind: 'warn', action: { label: 'Choose an input', run: () => app.ui.openConnect() } });
      if (e.type === 'disconnected') {
        const c = this.current;
        this.current = null;
        this.state = 'idle';
        if (this.info) this.info = { ...this.info, detail: 'disconnected' };
        Promise.resolve().then(() => c && c.stop()).catch(() => {});
        app.ui.onSource();
      }
    }
  }

  /** Passes changed source settings to the running input. */
  configure() {
    const c = this.current;
    if (!c || !c.configure) return;
    const key = SETTINGS_KEY[c.kind];
    c.configure(key ? this.app.store.get(`sources.${key}`) : undefined);
  }

  get mediaStream() {
    return this.current && this.current.mediaStream ? this.current.mediaStream : null;
  }

  async disconnect(quiet) {
    const c = this.current || this.pending;
    this.current = null;
    this.pending = null;
    this.info = null;
    this.state = 'idle';
    if (c) {
      try { await c.stop(); } catch { /* already stopped */ }
      if (!quiet) this.app.session.log('source', 'Input disconnected');
    }
    if (!quiet) this.app.ui.onSource();
  }
}
