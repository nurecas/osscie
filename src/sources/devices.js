// Hardware sources: USB scopes (WebUSB), USB serial (Web Serial) and Bluetooth (Web Bluetooth).

import * as H from './hantekProtocol.js';
import { StreamParser } from './serialProtocol.js';
import { firmwareBytes } from '../app/assets.js';
import { memoryFor } from '../engine/core.js';

const KNOWN_SERIAL = {
  0x2e8a: 'Raspberry Pi Pico', 0x2341: 'Arduino', 0x2a03: 'Arduino', 0x303a: 'Espressif ESP32', 0x1a86: 'CH340 USB serial',
  0x0403: 'FTDI USB serial', 0x10c4: 'CP210x USB serial', 0x239a: 'Adafruit board', 0x16c0: 'Teensy', 0x0483: 'STM32',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- USB serial

export class SerialSource {
  /** @param {() => any} getSettings sources.serial settings */
  constructor(getSettings) {
    this.kind = 'serial';
    this.getSettings = getSettings;
    this.running = false;
  }

  async start(onBlock, onEvent = () => {}) {
    if (!('serial' in navigator)) throw new Error('This browser cannot open USB serial ports.');
    const s = this.getSettings();
    this.port = await navigator.serial.requestPort();
    await this.port.open({ baudRate: s.baud, bufferSize: 1 << 16 });
    try { await this.port.setSignals({ dataTerminalReady: true, requestToSend: true }); } catch { /* not supported */ }
    this.parser = new StreamParser({ format: s.format, textRate: s.textRate, scale: s.scale });
    const info = this.port.getInfo ? this.port.getInfo() : {};
    const name = (info.usbVendorId && KNOWN_SERIAL[info.usbVendorId]) || 'USB serial device';
    this.onDisconnect = (e) => {
      if (e.target === this.port) { this.running = false; onEvent({ type: 'disconnected', message: `${name} was unplugged.` }); }
    };
    navigator.serial.addEventListener('disconnect', this.onDisconnect);
    this.running = true;
    this.loop(onBlock, onEvent);
    this.info = {
      kind: 'serial', label: name,
      detail: `${s.baud.toLocaleString()} baud · ${s.format === 'auto' ? 'auto format' : s.format}`,
      channels: 2, fs: 0,
      device: { usbVendorId: info.usbVendorId ?? null, usbProductId: info.usbProductId ?? null },
    };
    return this.info;
  }

  async loop(onBlock, onEvent) {
    while (this.running && this.port && this.port.readable) {
      this.reader = this.port.readable.getReader();
      try {
        for (;;) {
          const { value, done } = await this.reader.read();
          if (done) break;
          if (value && value.length) for (const b of this.parser.push(value, performance.now())) onBlock(b);
        }
      } catch (err) {
        if (!this.running) break;
        if (err && err.name === 'NetworkError') { onEvent({ type: 'disconnected', message: 'The serial port closed.' }); break; }
        onEvent({ type: 'warning', message: `Serial read error: ${err && err.name}` });
      } finally {
        try { this.reader.releaseLock(); } catch { /* released */ }
      }
    }
  }

  configure(s) {
    if (this.parser) this.parser.configure({ format: s.format, textRate: s.textRate, scale: s.scale });
  }

  get stats() { return this.parser ? this.parser.stats : null; }

  async stop() {
    this.running = false;
    if (this.onDisconnect) navigator.serial.removeEventListener('disconnect', this.onDisconnect);
    try { if (this.reader) await this.reader.cancel(); } catch { /* closed */ }
    try { if (this.port) await this.port.close(); } catch { /* closed */ }
    this.port = null;
  }
}

// ---------------------------------------------------------------- Bluetooth (Nordic UART service)

export const NUS = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
export const NUS_TX = '6e400003-b5a3-f393-e0a9-e50e24dcca9e'; // notifications from the device

export class BleSource {
  /** @param {() => any} getSettings sources.ble settings */
  constructor(getSettings) {
    this.kind = 'ble';
    this.getSettings = getSettings;
  }

  async start(onBlock, onEvent = () => {}) {
    if (!('bluetooth' in navigator)) throw new Error('This browser cannot use Bluetooth devices.');
    const s = this.getSettings();
    this.device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [NUS] }, { namePrefix: 'Osscie' }], optionalServices: [NUS],
    });
    this.parser = new StreamParser({ format: s.format, textRate: s.textRate, scale: s.scale });
    this.onGone = () => onEvent({ type: 'disconnected', message: 'The Bluetooth device disconnected.' });
    this.device.addEventListener('gattserverdisconnected', this.onGone);
    const server = await this.device.gatt.connect();
    const service = await server.getPrimaryService(NUS);
    this.tx = await service.getCharacteristic(NUS_TX);
    this.onValue = (e) => {
      const v = e.target.value;
      for (const b of this.parser.push(new Uint8Array(v.buffer, v.byteOffset, v.byteLength), performance.now())) onBlock(b);
    };
    this.tx.addEventListener('characteristicvaluechanged', this.onValue);
    await this.tx.startNotifications();
    this.info = { kind: 'ble', label: this.device.name || 'Bluetooth device', detail: 'Nordic UART', channels: 2, fs: 0 };
    return this.info;
  }

  configure(s) {
    if (this.parser) this.parser.configure({ format: s.format, textRate: s.textRate, scale: s.scale });
  }

  async stop() {
    try {
      if (this.tx) { this.tx.removeEventListener('characteristicvaluechanged', this.onValue); await this.tx.stopNotifications(); }
    } catch { /* gone */ }
    if (this.device) {
      this.device.removeEventListener('gattserverdisconnected', this.onGone);
      if (this.device.gatt.connected) this.device.gatt.disconnect();
    }
  }
}

// ---------------------------------------------------------------- USB scope (Hantek 6022 family)

const CAL_KEY = 'osscie.hantek.zero.v1';

function loadZero(model) {
  try {
    const all = JSON.parse(localStorage.getItem(CAL_KEY) || '{}');
    const m = all && typeof all === 'object' ? all[model] : null;
    const out = {};
    for (const g of H.GAINS) {
      const v = m && Array.isArray(m[g.reg]) ? m[g.reg] : [0, 0];
      out[g.reg] = [Number.isFinite(v[0]) ? Math.max(-1, Math.min(1, v[0])) : 0, Number.isFinite(v[1]) ? Math.max(-1, Math.min(1, v[1])) : 0];
    }
    return out;
  } catch {
    return Object.fromEntries(H.GAINS.map((g) => [g.reg, [0, 0]]));
  }
}

export class HantekSource {
  /** @param {() => any} getSettings sources.hantek settings @param {() => number} getWindow display window in s */
  constructor(getSettings, getWindow) {
    this.kind = 'usb';
    this.rangeWait = -Infinity;
    this.widenedAt = [-Infinity, -Infinity];
    this.getSettings = getSettings;
    this.getWindow = getWindow;
    this.running = false;
    this.restart = false;
    this.pendingDevice = null;
  }

  static filters() {
    return [...H.PROFILES.map((p) => ({ vendorId: p.vid, productId: p.pid })), { vendorId: H.FX2LAFW.vid, productId: H.FX2LAFW.pid }];
  }

  /**
   * Opens the scope. A scope without firmware gets it uploaded; it then restarts under a new USB ID and
   * the browser needs the user to pick it again, so start() returns {needsReselect: true} and the app
   * calls resume() from a second click.
   */
  async start(onBlock, onEvent = () => {}) {
    if (!('usb' in navigator)) throw new Error('This browser cannot reach USB devices.');
    this.onBlock = onBlock;
    this.onEvent = onEvent;
    const known = (await navigator.usb.getDevices()).find((d) => H.runningProfile(d.vendorId, d.productId, bcd(d)));
    const device = known || await navigator.usb.requestDevice({ filters: HantekSource.filters() });
    const cold = H.coldProfile(device.vendorId, device.productId);
    if (cold) {
      onEvent({ type: 'info', message: `Loading the open firmware into the ${cold.model}…` });
      await this.uploadFirmware(device, cold);
      this.coldModel = cold.model;
      // the scope disconnects and comes back as 1d50:608e within about a second
      await sleep(1500);
      const again = (await navigator.usb.getDevices()).find((d) => H.runningProfile(d.vendorId, d.productId, bcd(d)));
      if (again) return this.open(again);
      return { needsReselect: true, model: cold.model };
    }
    return this.open(device);
  }

  /** Second step after a firmware upload: the user picks the restarted scope. */
  async resume() {
    const device = await navigator.usb.requestDevice({ filters: [{ vendorId: H.FX2LAFW.vid, productId: H.FX2LAFW.pid }] });
    return this.open(device);
  }

  async uploadFirmware(device, profile) {
    const fw = await firmwareBytes(profile.fw);
    if (await H.sha256Hex(fw) !== H.FIRMWARE_SHA256[profile.fw]) throw new Error('The scope firmware failed its integrity check.');
    await device.open();
    try {
      if (device.configuration === null) await device.selectConfiguration(1);
      for (const step of H.firmwareSteps(fw)) {
        const r = await device.controlTransferOut({ requestType: 'vendor', recipient: 'device', request: step.request, value: step.value, index: 0 }, step.data);
        if (r.status !== 'ok') throw new Error(`firmware upload failed (${r.status})`);
      }
    } finally {
      try { await device.close(); } catch { /* it already restarted */ }
      // The firmware-less scope accepts any firmware. Drop this site's permission for it, so nothing else
      // on this origin can load code into it later; the running scope is picked separately.
      try { if (device.forget) await device.forget(); } catch { /* not supported */ }
    }
  }

  async open(device) {
    const prof = H.runningProfile(device.vendorId, device.productId, bcd(device));
    if (!prof) throw new Error('That device is not a supported scope running the open firmware.');
    this.device = device;
    this.profile = prof;
    await device.open();
    if (device.configuration === null) await device.selectConfiguration(1);
    await device.claimInterface(0);
    try { await device.selectAlternateInterface(0, 0); } catch { /* single setting */ }
    this.zero = loadZero(prof.model);
    this.onDisconnect = (e) => {
      if (e.device === this.device) { this.running = false; this.onEvent({ type: 'disconnected', message: `The ${prof.model} was unplugged.` }); }
    };
    navigator.usb.addEventListener('disconnect', this.onDisconnect);
    this.running = true;
    this.loopDone = this.loop();
    this.info = {
      kind: 'usb', label: prof.model, detail: 'open firmware (sigrok fx2lafw)', channels: 2, fs: this.rate(),
      device: { vendorId: device.vendorId, productId: device.productId },
    };
    return this.info;
  }

  rate() {
    const s = this.getSettings();
    // following the timebase, a long window gets a slower (averaged) rate so that all of it fits in memory
    return s.auto ? H.autoRate(this.getWindow ? this.getWindow() : 0.01, 1000, (r) => 0.9 * memoryFor(r)) : s.rate;
  }

  async ctrl(request, value) {
    const r = await this.device.controlTransferOut({ requestType: 'vendor', recipient: 'device', request, value: 0, index: 0 }, Uint8Array.of(value));
    if (r.status !== 'ok') throw new Error(`USB request 0x${request.toString(16)} failed (${r.status})`);
  }

  async applySettings() {
    const s = this.getSettings();
    this.curRate = this.rate();
    this.setup = H.rateSetup(this.curRate); // below 100 kS/s: the scope runs at 100 kS/s and Osscie averages
    this.avg = this.setup.n > 1 ? new H.Averager(this.setup.n) : null;
    this.curGain = [s.gain[0], s.gain[1]];
    this.rangeWait = -Infinity; // auto range watches afresh from each (re)start
    this.rangeStat = null;
    await this.ctrl(H.REQ.RATE, this.setup.reg);
    await this.ctrl(H.REQ.VDIV_CH1, s.gain[0]);
    await this.ctrl(H.REQ.VDIV_CH2, s.gain[1]);
    if (this.profile.coupling) await this.ctrl(H.REQ.COUPLING, ((s.coupling[1] === 'dc' ? 1 : 0) << 4) | (s.coupling[0] === 'dc' ? 1 : 0));
    await this.ctrl(H.REQ.CAL, s.cal);
  }

  /** Called when settings change; the loop restarts the acquisition with them. */
  configure() {
    const s = this.getSettings();
    if (!this.running) return;
    if (this.curRate !== this.rate() || this.curGain[0] !== s.gain[0] || this.curGain[1] !== s.gain[1]) this.restart = true;
    else this.restart = this.restart || this.lastCoupling !== JSON.stringify([s.coupling, s.cal]);
    this.lastCoupling = JSON.stringify([s.coupling, s.cal]);
  }

  async loop() {
    let failures = 0;
    while (this.running) {
      try {
        this.restart = false;
        await this.applySettings();
        await this.ctrl(H.REQ.START, 1);
        await this.device.transferIn(H.EP_IN, 1024); // the first packet carries a glitch: drop it
        const size = H.transferSize(this.setup.hw);
        const highRate = this.setup.hw >= 16e6;
        const inflight = [this.device.transferIn(H.EP_IN, size), this.device.transferIn(H.EP_IN, size)];
        while (this.running && !this.restart) {
          const r = await inflight.shift();
          inflight.push(this.device.transferIn(H.EP_IN, size));
          if (r.status === 'stall') { await this.device.clearHalt('in', H.EP_IN); continue; }
          if (r.status !== 'ok' || !r.data || !r.data.byteLength) continue;
          const bytes = new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength);
          const zero = this.zero[this.curGain[0]] ? [this.zero[this.curGain[0]][0], this.zero[this.curGain[1]][1]] : [0, 0];
          const { data, clip, peak } = H.decode(bytes, this.curGain, zero);
          const out = this.avg ? this.avg.push(data, clip) : { data, clip };
          if (out) this.onBlock({ fs: this.curRate, data: out.data, clip: out.clip, gap: highRate });
          this.autoRange(peak, clip); // on the scope's own samples: clipping shows there, not in the averages
          failures = 0;
        }
        await Promise.allSettled(inflight);
        await this.ctrl(H.REQ.START, 0).catch(() => {});
      } catch (err) {
        if (!this.running) break;
        failures++;
        this.onEvent({ type: 'warning', message: `USB: ${err && err.message ? err.message : err}` });
        if (failures > 5) { this.running = false; this.onEvent({ type: 'disconnected', message: 'The scope stopped responding.' }); break; }
        await sleep(200);
      }
    }
  }

  /**
   * Auto range, like a meter's: a channel that clips moves to the next wider range at once; one whose peaks
   * stayed within 80 % of the next narrower range for 1.5 s moves there, for finer steps, but not within 5 s of
   * having to widen (so a bursty signal does not make the range hunt). The change goes to the settings
   * (onEvent 'range'), which restart the acquisition with it.
   * @param {number[]} peak largest |volts| per channel in this block @param {boolean[]} clip
   */
  autoRange(peak, clip) {
    const now = performance.now();
    if (!this.getSettings().autoRange || now - this.rangeWait < 3000) return;
    const order = H.GAINS.map((g) => g.reg); // widest first
    this.rangeStat ||= [{ peak: 0, since: now }, { peak: 0, since: now }];
    const want = [...this.curGain];
    for (let c = 0; c < 2; c++) {
      const i = order.indexOf(this.curGain[c]), st = this.rangeStat[c];
      if (clip[c]) {
        if (i > 0) want[c] = order[i - 1];
        this.widenedAt[c] = now;
        st.peak = 0; st.since = now;
        continue;
      }
      if (peak[c] > st.peak) st.peak = peak[c];
      if (now - st.since >= 1500) {
        const calm = now - this.widenedAt[c] >= 5000;
        if (calm && i < order.length - 1 && st.peak < 0.4 * H.rangeOf(order[i + 1])) want[c] = order[i + 1];
        st.peak = 0; st.since = now;
      }
    }
    if (want[0] !== this.curGain[0] || want[1] !== this.curGain[1]) {
      this.rangeWait = now; // until the acquisition restarts with the new ranges (3 s at most)
      this.rangeStat = null;
      this.onEvent({ type: 'range', gain: want });
    }
  }

  /** Measures the zero level of both channels at every gain (inputs must be grounded). */
  async calibrateZero(onProgress = () => {}) {
    if (!this.running) throw new Error('Connect the scope first.');
    const saved = this.getSettings;
    const result = {};
    this.running = false;
    await this.loopDone;
    try {
      for (const g of H.GAINS) {
        onProgress(`Measuring ${g.label}…`);
        this.getSettings = () => ({ ...saved(), gain: [g.reg, g.reg], auto: false, rate: 1e6 });
        await this.applySettings();
        await this.ctrl(H.REQ.START, 1);
        await this.device.transferIn(H.EP_IN, 1024);
        const r = await this.device.transferIn(H.EP_IN, 131072);
        await this.ctrl(H.REQ.START, 0);
        const { data } = H.decode(new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength), [g.reg, g.reg]);
        const mean = (d) => d.reduce((s, v) => s + v, 0) / Math.max(1, d.length);
        result[g.reg] = [mean(data[0]), mean(data[1])];
      }
      const all = (() => { try { return JSON.parse(localStorage.getItem(CAL_KEY) || '{}') || {}; } catch { return {}; } })();
      all[this.profile.model] = result;
      localStorage.setItem(CAL_KEY, JSON.stringify(all));
      this.zero = loadZero(this.profile.model);
      return result;
    } finally {
      this.getSettings = saved;
      this.running = true;
      this.loopDone = this.loop();
    }
  }

  async stop() {
    this.running = false;
    if (this.onDisconnect) navigator.usb.removeEventListener('disconnect', this.onDisconnect);
    try { await Promise.race([this.loopDone, sleep(1500)]); } catch { /* ended */ }
    try { if (this.device && this.device.opened) { await this.device.releaseInterface(0); await this.device.close(); } } catch { /* gone */ }
  }
}

/** bcdDevice as a number (e.g. 0x0003), from WebUSB's split version fields. */
function bcd(d) {
  return (d.deviceVersionMajor << 8) | (d.deviceVersionMinor << 4) | d.deviceVersionSubminor;
}
