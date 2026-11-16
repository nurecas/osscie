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
  if (n === 'NotAllowedError' && kind === 'tab') return null; // the share picker was closed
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
    this.ticket = 0;
    this.starting = null;
    this.resuming = false;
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
   * Starts an input. A different kind of input starts while the current one keeps running, and replaces
   * it only once it works, so a cancelled picker or a failure changes nothing. The same kind of device is
   * stopped first, since a port or device cannot be opened twice.
   * @param {string} kind
   * @param {any} [arg]
   */
  async connect(kind, arg = {}) {
    const app = this.app;
    const ticket = ++this.ticket;
    this.dropPending();
    if (this.current && this.current.kind === kind && ['usb', 'serial', 'ble', 'audio', 'tab'].includes(kind)) await this.disconnect(true);
    if (ticket !== this.ticket) return;
    this.state = 'connecting';
    app.ui.onSource();
    let src = null;
    try {
      src = this.create(kind, arg);
      this.starting = src;
      const res = await src.start((b) => this.onBlock(b, src), (e) => this.onEvent(e, src));
      if (this.starting === src) this.starting = null;
      if (ticket !== this.ticket) { await src.stop(); return; } // another input was chosen meanwhile
      if (res && res.needsReselect) {
        this.pending = src;
        this.state = this.current ? 'live' : 'idle';
        app.session.log('source', `Loaded the open firmware into the ${res.model}; waiting for it to be selected again`);
        app.ui.showReselect(res.model);
        app.ui.onSource();
        return;
      }
      await this.replaceWith(src, res);
    } catch (err) {
      if (this.starting === src) this.starting = null;
      try { if (src) await src.stop(); } catch { /* not started */ }
      if (ticket !== this.ticket) return;
      const msg = friendly(err, kind);
      this.state = this.current ? 'live' : 'idle';
      if (msg) {
        toast(msg, { kind: 'err', action: this.current ? undefined : { label: 'Back to the demo', run: () => this.connect('demo') } });
        app.session.log('error', `Could not open the input: ${msg}`, { kind });
      } else if (!this.current) {
        toast('Cancelled. No input is running.', { action: { label: 'Back to the demo', run: () => this.connect('demo') } });
      }
      app.ui.onSource();
    }
  }

  /** Stops the running input (if any) and makes src the current one. */
  async replaceWith(src, info) {
    const old = this.current;
    this.current = null;
    if (old && old !== src) { try { await old.stop(); } catch { /* already stopped */ } }
    this.adopt(src, info);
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

  /** Forgets a scope that is waiting for its second pick. */
  dropPending() {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    this.app.ui.hideHint();
    Promise.resolve().then(() => p.stop()).catch(() => {});
  }

  /** Second click after a USB firmware upload. */
  async resume() {
    const src = this.pending;
    if (!src || this.resuming) return;
    this.resuming = true;
    const ticket = this.ticket;
    try {
      const info = await src.resume();
      if (ticket !== this.ticket || this.pending !== src) { await src.stop(); return; }
      await this.replaceWith(src, info);
    } catch (err) {
      const msg = friendly(err, 'usb');
      if (msg) toast(msg, { kind: 'err' });
      else toast('Select the scope that appears as “fx2lafw”. If you unplugged it, connect it again from the start.');
    } finally {
      this.resuming = false;
    }
  }

  onBlock(b, src) {
    if (src !== this.current) return; // a starting, replaced or leftover input
    const app = this.app;
    if (app.session.rec && app.session.rec.on) app.session.rec.push(b);
    app.engine.push(b);
    this.lastBlock = performance.now();
  }

  onEvent(e, src) {
    const app = this.app;
    const active = src === this.current;
    if (!active && src !== this.pending && src !== this.starting) return;
    if (e.type === 'info') { toast(e.message); return; }
    if (e.type === 'range') {
      if (active) app.store.patch({ sources: { hantek: { gain: e.gain } } }, 'auto range');
      return;
    }
    if (e.type === 'warning') {
      app.session.log('warning', e.message);
      if (performance.now() - this.warned > 4000) { this.warned = performance.now(); toast(e.message, { kind: 'warn' }); }
      return;
    }
    if (!active) return;
    if (e.type === 'disconnected' || e.type === 'ended') {
      app.session.log('warning', e.message);
      toast(e.message, { kind: 'warn', action: { label: 'Choose an input', run: () => app.ui.openConnect() } });
      // a microphone or a shared tab that ended is gone, like an unplugged device; a file just stops
      if (e.type === 'disconnected' || src.kind === 'audio' || src.kind === 'tab') {
        this.current = null;
        this.state = 'idle';
        if (this.info) this.info = { ...this.info, detail: e.type === 'ended' ? 'ended' : 'disconnected' };
        Promise.resolve().then(() => src.stop()).catch(() => {});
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
    const c = this.current;
    if (!quiet) { this.ticket++; if (this.starting) { const s = this.starting; this.starting = null; Promise.resolve().then(() => s.stop()).catch(() => {}); } }
    this.dropPending();
    this.current = null;
    this.info = null;
    this.state = 'idle';
    if (c) {
      try { await c.stop(); } catch { /* already stopped */ }
      if (!quiet) this.app.session.log('source', 'Input disconnected');
    }
    if (!quiet) this.app.ui.onSource();
  }
}
