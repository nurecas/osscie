// The one Trusted Types policy: script URLs for workers, worklets and the service worker, same origin only.
// The page's CSP allows only this policy (trusted-types spanda), and no HTML sinks are ever used.

let policy = null;
const tt = /** @type {any} */ (globalThis).trustedTypes;
if (tt && tt.createPolicy) {
  policy = tt.createPolicy('spanda', {
    createScriptURL(input) {
      const url = new URL(input, location.href);
      if (url.origin !== location.origin) throw new TypeError(`Blocked a script from ${url.origin}`);
      return url.href;
    },
  });
}

/**
 * A script URL the page may load (a TrustedScriptURL where Trusted Types are enforced).
 * @param {string|URL} url
 * @returns {any}
 */
export function scriptURL(url) {
  const s = String(url);
  if (policy) return policy.createScriptURL(s);
  if (new URL(s, location.href).origin !== location.origin) throw new TypeError('Blocked a cross-origin script');
  return s;
}
