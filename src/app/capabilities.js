// What this browser and OS can reach, and plain-language reasons when something is unavailable.

/** @returns {{os: string, browser: string, mobile: boolean, usb: boolean, serial: boolean, bluetooth: boolean,
 *  mic: boolean, display: boolean, webcodecs: boolean, recorder: boolean, clipboardImage: boolean, secure: boolean,
 *  webgl2: boolean}} */
export function detect() {
  const nav = navigator;
  const ua = nav.userAgent || '';
  const uaData = /** @type {any} */ (nav).userAgentData;
  const platform = (uaData && uaData.platform) || nav.platform || '';
  const iOS = /iPhone|iPad|iPod/.test(ua) || (/Mac/.test(platform) && nav.maxTouchPoints > 1);
  const android = /Android/.test(ua);
  const firefox = /Firefox\//.test(ua);
  const edge = /Edg\//.test(ua);
  const brands = uaData && Array.isArray(uaData.brands) ? uaData.brands.map((b) => b.brand).join(' ') : '';
  const chromium = /Chromium|Google Chrome|Microsoft Edge|Opera|Brave/.test(brands) || (/Chrome\//.test(ua) && !firefox && !iOS);
  const safari = /Safari\//.test(ua) && !chromium && !firefox;
  let os = 'other';
  if (iOS) os = 'ios';
  else if (android) os = 'android';
  else if (/Win/.test(platform)) os = 'windows';
  else if (/Mac/.test(platform)) os = 'mac';
  else if (/CrOS/.test(ua)) os = 'chromeos';
  else if (/Linux/.test(platform)) os = 'linux';
  let webgl2 = false;
  try { webgl2 = !!document.createElement('canvas').getContext('webgl2'); } catch { webgl2 = false; }
  return {
    os,
    browser: edge ? 'edge' : chromium ? 'chrome' : firefox ? 'firefox' : safari ? 'safari' : 'other',
    mobile: iOS || android,
    usb: 'usb' in nav,
    serial: 'serial' in nav,
    bluetooth: 'bluetooth' in nav,
    mic: !!(nav.mediaDevices && nav.mediaDevices.getUserMedia),
    // sharing a tab's sound is a Chrome and Edge feature on computers; Firefox and Safari share pictures only
    display: !!(nav.mediaDevices && nav.mediaDevices.getDisplayMedia) && !(iOS || android) && chromium,
    webcodecs: typeof VideoEncoder !== 'undefined',
    recorder: typeof MediaRecorder !== 'undefined',
    clipboardImage: typeof ClipboardItem !== 'undefined' && !!(nav.clipboard && nav.clipboard.write),
    secure: window.isSecureContext,
    webgl2,
  };
}

/**
 * Whether a source can be used here, and if not, why.
 * @param {string} kind
 * @param {ReturnType<typeof detect>} c
 * @returns {{ok: boolean, why: string, note?: string}}
 */
export function availability(kind, c) {
  switch (kind) {
    case 'usb':
      if (c.usb) {
        const note = c.os === 'windows' ? 'Windows needs the WinUSB driver once (see the setup guide).'
          : c.os === 'linux' ? 'Linux needs a udev rule once (see the setup guide).' : '';
        return { ok: true, why: '', note };
      }
      if (c.os === 'ios') return { ok: false, why: 'iPhone and iPad browsers cannot reach USB scopes. Use an audio interface instead.' };
      return { ok: false, why: 'Needs Chrome or Edge on a computer or on Android.' };
    case 'serial':
      if (c.serial) return { ok: true, why: '' };
      if (c.os === 'ios') return { ok: false, why: 'Not available on iPhone or iPad.' };
      if (c.os === 'android') return { ok: false, why: 'Needs Chrome 148 or newer on Android.' };
      return { ok: false, why: 'Needs Chrome or Edge, or Firefox 151 or newer.' };
    case 'ble':
      if (c.bluetooth) return { ok: true, why: '' };
      if (c.os === 'ios') return { ok: false, why: 'iPhone browsers have no Web Bluetooth (the Bluefy browser does).' };
      return { ok: false, why: 'Needs Chrome or Edge on Windows, macOS, Android or ChromeOS.' };
    case 'tab':
      if (c.display) return { ok: true, why: '', note: c.os === 'mac' ? 'On a Mac, share a browser tab with its audio.' : '' };
      return { ok: false, why: 'Needs Chrome or Edge on a computer.' };
    case 'audio':
      if (!c.secure) return { ok: false, why: 'Audio inputs need a secure (https) page.' };
      return c.mic ? { ok: true, why: '' } : { ok: false, why: 'This browser cannot open audio inputs.' };
    default:
      return { ok: true, why: '' };
  }
}
