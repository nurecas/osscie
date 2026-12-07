// Simulated hardware for the end-to-end tests, injected before the app loads (page.addInitScript).
// A Hantek 6022BE over WebUSB (cold boot, firmware upload, re-enumeration, streaming), a Raspberry Pi
// Pico over Web Serial (binary frames or text), and an ESP32 over Web Bluetooth (text lines). Device
// names carry HTML on purpose: the app must show them as text.

(() => {
  const M = (window.__mock = { usb: { log: [], fwBytes: 0, resets: [], state: 'cold', starts: 0, forgotten: [] }, serial: { opened: 0, baud: 0, mode: 'binary', cancel: false }, ble: { started: 0 } });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ------------------------------------------------------------- WebUSB: Hantek 6022BE
  const RATE_OF = { 10: 1e5, 20: 2e5, 50: 5e5, 1: 1e6, 2: 2e6, 4: 4e6, 8: 8e6, 12: 12e6, 16: 16e6, 24: 24e6, 30: 30e6, 48: 48e6 };
  const RANGE = { 1: 10, 2: 5, 5: 2, 10: 1 };
  const usbListeners = { connect: new Set(), disconnect: new Set() };
  const granted = new Set();
  let ph1 = 0, ph2 = 0;
  function usbDevice(kind) {
    return {
      vendorId: kind === 'cold' ? 0x04b4 : 0x1d50,
      productId: kind === 'cold' ? 0x6022 : 0x608e,
      deviceVersionMajor: 0, deviceVersionMinor: 0, deviceVersionSubminor: kind === 'cold' ? 0 : 1,
      productName: kind === 'cold' ? '<img src=x onerror="window.__xss=1">Hantek' : 'fx2lafw<script>window.__xss=2</script>',
      manufacturerName: 'test', serialNumber: '',
      opened: false, configuration: null, rate: 1e6, gains: [1, 1],
      async open() { this.opened = true; },
      async close() { this.opened = false; },
      async forget() { M.usb.forgotten.push(kind); },
      async selectConfiguration(v) { this.configuration = { configurationValue: v }; },
      async claimInterface() {}, async releaseInterface() {}, async selectAlternateInterface() {}, async clearHalt() {},
      async controlTransferOut(setup, data) {
        const bytes = data instanceof Uint8Array ? data : new Uint8Array(data.buffer || data, data.byteOffset || 0, data.byteLength);
        M.usb.log.push([setup.request, setup.value, bytes.length]);
        if (setup.request === 0xa0) {
          if (setup.value === 0xe600) {
            M.usb.resets.push(bytes[0]);
            if (bytes[0] === 0 && kind === 'cold') setTimeout(() => { M.usb.state = 'running'; }, 200);
          } else M.usb.fwBytes += bytes.length;
        } else if (setup.request === 0xe2) { this.rate = RATE_OF[bytes[0]]; M.usb.rate = this.rate; }
        else if (setup.request === 0xe0) this.gains[0] = bytes[0];
        else if (setup.request === 0xe1) this.gains[1] = bytes[0];
        else if (setup.request === 0xe3 && bytes[0] === 1) M.usb.starts++;
        return { status: 'ok', bytesWritten: bytes.length };
      },
      async transferIn(ep, len) {
        const n = len >> 1, out = new Uint8Array(n * 2), rate = this.rate;
        const r1 = RANGE[this.gains[0]], r2 = RANGE[this.gains[1]];
        for (let i = 0; i < n; i++) {
          const v1 = 2 * Math.sin(ph1); ph1 += (2 * Math.PI * 1000) / rate;
          const v2 = Math.sin(ph2) >= 0 ? 1 : -1; ph2 += (2 * Math.PI * 250) / rate;
          out[2 * i] = Math.max(0, Math.min(255, Math.round(((v1 + r1 / 2) * 255) / r1)));
          out[2 * i + 1] = Math.max(0, Math.min(255, Math.round(((v2 + r2 / 2) * 255) / r2)));
        }
        ph1 %= 2 * Math.PI; ph2 %= 2 * Math.PI;
        await sleep(Math.max(2, Math.min(30, (n / rate) * 1000)));
        return { status: 'ok', data: new DataView(out.buffer) };
      },
    };
  }
  const cold = usbDevice('cold');
  let running = null;
  Object.defineProperty(navigator, 'usb', {
    configurable: true,
    value: {
      async getDevices() { return M.usb.state === 'running' && running && granted.has(running) ? [running] : []; },
      async requestDevice() {
        if (M.usb.state === 'cold') { granted.add(cold); return cold; }
        running = running || usbDevice('running');
        granted.add(running);
        return running;
      },
      addEventListener(t, f) { if (usbListeners[t]) usbListeners[t].add(f); },
      removeEventListener(t, f) { if (usbListeners[t]) usbListeners[t].delete(f); },
    },
  });

  // ------------------------------------------------------------- Web Serial: Raspberry Pi Pico
  function crc16(b, s, e) {
    let c = 0xffff;
    for (let i = s; i < e; i++) { c ^= b[i] << 8; for (let k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff; }
    return c;
  }
  let seq = 0, sph = 0;
  function frame(n, fs) {
    const len = 20 + n * 4 + 2, b = new Uint8Array(len), dv = new DataView(b.buffer);
    b[0] = 0xa5; b[1] = 0x5a; b[2] = 1; b[3] = 2 | (1 << 4);
    dv.setUint32(4, fs, true); dv.setUint16(8, n, true); dv.setUint16(10, seq++ & 0xffff, true);
    dv.setFloat32(12, 3.3 / 4095, true); dv.setFloat32(16, 0, true);
    for (let i = 0; i < n; i++) {
      const a = 2048 + 1500 * Math.sin(sph), t = (sph / Math.PI) % 2;
      dv.setUint16(20 + 4 * i, Math.round(a), true);
      dv.setUint16(22 + 4 * i, Math.round(t < 1 ? t * 4000 : (2 - t) * 4000), true);
      sph += (2 * Math.PI * 2000) / fs;
    }
    dv.setUint16(len - 2, crc16(b, 2, len - 2), true);
    return b;
  }
  const port = {
    readable: null,
    getInfo: () => ({ usbVendorId: 0x2e8a, usbProductId: 0x000a }),
    async open(o) {
      M.serial.opened++; M.serial.baud = o.baudRate;
      let timer = 0, tl = 0;
      this.readable = new ReadableStream({
        start(ctrl) {
          timer = setInterval(() => {
            if (M.serial.mode === 'text') {
              let s = '';
              for (let i = 0; i < 4; i++, tl++) s += `volts:${(2.5 + Math.sin(tl / 4)).toFixed(3)},temp:${(20 + (tl % 10)).toFixed(1)}\n`;
              ctrl.enqueue(new TextEncoder().encode(s));
            } else {
              const f = frame(500, 50000);
              const cut = 1 + Math.floor(Math.random() * (f.length - 2));
              ctrl.enqueue(f.subarray(0, cut)); ctrl.enqueue(f.subarray(cut));
            }
          }, 10);
        },
        cancel() { clearInterval(timer); },
      });
    },
    async setSignals() {},
    async close() { this.readable = null; M.serial.closed = (M.serial.closed || 0) + 1; },
  };
  Object.defineProperty(navigator, 'serial', {
    configurable: true,
    value: {
      async requestPort() {
        if (M.serial.cancel) throw new DOMException('No port selected by the user.', 'NotFoundError');
        return port;
      },
      addEventListener() {}, removeEventListener() {},
    },
  });

  // ------------------------------------------------------------- Web Bluetooth: ESP32 with Nordic UART
  const handlers = new Set();
  let bt = 0, btimer = 0;
  const characteristic = {
    async startNotifications() {
      M.ble.started++;
      btimer = setInterval(() => {
        const s = new TextEncoder().encode(`${Math.sin(bt++ / 5).toFixed(3)} ${Math.cos(bt / 9).toFixed(3)}\n`);
        for (let i = 0; i < s.length; i += 20) {
          const part = s.slice(i, i + 20);
          for (const f of handlers) f({ target: { value: new DataView(part.buffer) } });
        }
      }, 5);
      return characteristic;
    },
    async stopNotifications() { clearInterval(btimer); },
    addEventListener(t, f) { handlers.add(f); },
    removeEventListener(t, f) { handlers.delete(f); },
  };
  const device = {
    name: 'Osscie <b onmouseover=alert(1)>ESP32</b>',
    gatt: {
      connected: false,
      async connect() { this.connected = true; return { async getPrimaryService() { return { async getCharacteristic() { return characteristic; } }; } }; },
      disconnect() { this.connected = false; },
    },
    addEventListener() {}, removeEventListener() {},
  };
  Object.defineProperty(navigator, 'bluetooth', {
    configurable: true,
    value: { async requestDevice() { return device; }, async getAvailability() { return true; } },
  });
})();
