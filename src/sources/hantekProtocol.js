// Hantek 6022BE / 6022BL and SainSmart DDS120 over sigrok's open fx2lafw firmware. The values here come
// from the firmware source (hw/hantek-6022be/fw.c, include/scope.inc) and libsigrok's hantek-6xxx driver.
// Pure code: the WebUSB transport is in hantek.js.

export const PROFILES = [
  { vid: 0x04b4, pid: 0x6022, model: 'Hantek 6022BE', fw: 'fx2lafw-hantek-6022be.fw', fwVer: 0x0001, coupling: false },
  { vid: 0x04b5, pid: 0x6022, model: 'Hantek 6022BE', fw: 'fx2lafw-hantek-6022be.fw', fwVer: 0x0001, coupling: false },
  { vid: 0x04b4, pid: 0x602a, model: 'Hantek 6022BL', fw: 'fx2lafw-hantek-6022bl.fw', fwVer: 0x0003, coupling: false },
  { vid: 0x04b5, pid: 0x602a, model: 'Hantek 6022BL', fw: 'fx2lafw-hantek-6022bl.fw', fwVer: 0x0003, coupling: false },
  { vid: 0x8102, pid: 0x8102, model: 'SainSmart DDS120', fw: 'fx2lafw-sainsmart-dds120.fw', fwVer: 0x0002, coupling: true },
];

/** USB ID after the firmware is running. The model is told apart by bcdDevice. */
export const FX2LAFW = { vid: 0x1d50, pid: 0x608e };

export const FIRMWARE_SHA256 = {
  'fx2lafw-hantek-6022be.fw': '5a4df01996ec362b5f9956aa0eb0ba9d717d0d71b4e1b2e4ee730a5cb56132f9',
  'fx2lafw-hantek-6022bl.fw': 'e31eb54405e05073b39efb44968254305cd3442228f1f493a691015e04fa6c4b',
  'fx2lafw-sainsmart-dds120.fw': '2b09880e5b3c49d13dd7b0269eab8d4f1462679e918f74ede3a58a4d87b212db',
};

export const REQ = { VDIV_CH1: 0xe0, VDIV_CH2: 0xe1, RATE: 0xe2, START: 0xe3, CHANNELS: 0xe4, COUPLING: 0xe5, CAL: 0xe6 };
export const EP_IN = 6;          // bulk endpoint 0x86
export const FW_CHUNK = 4096;
export const CPUCS = 0xe600;     // FX2 CPU control register: 1 holds the 8051 in reset

/** Sample rates and their register values (firmware samplerates[] table). */
export const RATES = [
  { hz: 100e3, reg: 10 }, { hz: 200e3, reg: 20 }, { hz: 500e3, reg: 50 }, { hz: 1e6, reg: 1 }, { hz: 2e6, reg: 2 },
  { hz: 4e6, reg: 4 }, { hz: 8e6, reg: 8 }, { hz: 12e6, reg: 12 }, { hz: 16e6, reg: 16 }, { hz: 24e6, reg: 24 },
  { hz: 30e6, reg: 30 }, { hz: 48e6, reg: 48 },
];

/** Gain register values and the full-scale range (volts peak to peak) each gives, per libsigrok. */
export const GAINS = [
  { reg: 1, range: 10, label: '±5 V' }, { reg: 2, range: 5, label: '±2.5 V' },
  { reg: 5, range: 2, label: '±1 V' }, { reg: 10, range: 1, label: '±0.5 V' },
];

/** Calibration-output (probe compensation) settings for request 0xE6. */
export const CAL_OUT = [
  { reg: 0, label: '100 Hz' }, { reg: 1, label: '1 kHz' }, { reg: 10, label: '10 kHz' }, { reg: 50, label: '50 kHz' },
];

export function rateReg(hz) {
  const r = RATES.find((x) => x.hz === hz);
  if (!r) throw new Error(`unsupported sample rate ${hz}`);
  return r.reg;
}

export function rangeOf(gainReg) {
  const g = GAINS.find((x) => x.reg === gainReg);
  if (!g) throw new Error(`unsupported gain ${gainReg}`);
  return g.range;
}

/** Profile for a cold (firmware-less) device, or null. */
export function coldProfile(vid, pid) {
  return PROFILES.find((p) => p.vid === vid && p.pid === pid) || null;
}

/** Model for a running fx2lafw device from its bcdDevice. */
export function runningProfile(vid, pid, bcd) {
  if (vid !== FX2LAFW.vid || pid !== FX2LAFW.pid) return null;
  return PROFILES.find((p) => p.fwVer === bcd) || null;
}

/** The control transfers that load firmware into the FX2's RAM. */
export function firmwareSteps(fw) {
  const steps = [{ request: 0xa0, value: CPUCS, data: Uint8Array.of(1) }];
  for (let off = 0; off < fw.length; off += FW_CHUNK) {
    steps.push({ request: 0xa0, value: off, data: fw.subarray(off, Math.min(fw.length, off + FW_CHUNK)) });
  }
  steps.push({ request: 0xa0, value: CPUCS, data: Uint8Array.of(0) });
  return steps;
}

/** A bulk read size of about 1/30 s of data, a power of two between 512 B and 2 MiB. */
export function transferSize(rateHz) {
  const want = (rateHz * 2) / 30;
  let n = 512;
  while (n < want && n < 2 * 1024 * 1024) n *= 2;
  return n;
}

/** The lowest rate giving at least `samples` samples across a window of `windowSec`. */
export function autoRate(windowSec, samples = 1000) {
  const need = samples / Math.max(windowSec, 1e-9);
  return (RATES.find((r) => r.hz >= need) || RATES[RATES.length - 1]).hz;
}

/**
 * Interleaved bytes (CH1, CH2, CH1, CH2, ...) to volts, with clipping flags.
 * @param {Uint8Array} bytes
 * @param {[number, number]} gains gain register per channel
 * @param {[number, number]} [zero] zero offsets in volts per channel (from calibration)
 */
export function decode(bytes, gains, zero = [0, 0]) {
  const n = bytes.length >> 1;
  const a = new Float32Array(n), b = new Float32Array(n);
  const ra = rangeOf(gains[0]), rb = rangeOf(gains[1]);
  const ka = ra / 255, kb = rb / 255, ca = ra / 2 + zero[0], cb = rb / 2 + zero[1];
  let clipA = false, clipB = false, pa = 0, pb = 0;
  for (let i = 0; i < n; i++) {
    const x = bytes[2 * i], y = bytes[2 * i + 1];
    if (x === 0 || x === 255) clipA = true;
    if (y === 0 || y === 255) clipB = true;
    const va = x * ka - ca, vb = y * kb - cb;
    a[i] = va; b[i] = vb;
    if (va > pa) pa = va; else if (-va > pa) pa = -va;
    if (vb > pb) pb = vb; else if (-vb > pb) pb = -vb;
  }
  return { data: [a, b], clip: [clipA, clipB], peak: [pa, pb] };
}

/** Lowercase hex SHA-256 of bytes (WebCrypto). */
export async function sha256Hex(bytes) {
  const d = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(d), (x) => x.toString(16).padStart(2, '0')).join('');
}
