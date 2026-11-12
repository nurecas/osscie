// The one Trusted Types policy: exactly the app's own scripts (the DSP worker, the audio worklet and the
// service worker, wherever assets.js says they are). The page's CSP allows only this policy
// (trusted-types spanda); no HTML sinks are used.

import { dspWorkerURL, captureWorkletURL, serviceWorkerURL } from './assets.js';

const ALLOWED = new Set([dspWorkerURL(), captureWorkletURL(), serviceWorkerURL()].filter(Boolean));

function check(input) {
  const url = new URL(input, location.href);
  url.search = ''; url.hash = '';
  if (!ALLOWED.has(url.href)) throw new TypeError(`Blocked a script: ${url.pathname}`);
  return url.href;
}

let policy = null;
const tt = /** @type {any} */ (globalThis).trustedTypes;
if (tt && tt.createPolicy) policy = tt.createPolicy('spanda', { createScriptURL: check });

/**
 * A script URL the page may load (a TrustedScriptURL where Trusted Types are enforced).
 * @param {string|URL} url
 * @returns {any}
 */
export function scriptURL(url) {
  const s = String(url);
  return policy ? policy.createScriptURL(s) : check(s);
}
