// Where the app's extra files come from: the signal worker, the audio worklet, the service worker and the
// scope firmware. The multi-file site loads them from the server. The single-file build
// (tools/build-single.mjs) replaces this module with one that carries them inline.

/** True in the single-file build. */
export const SINGLE_FILE = false;

/** How the DSP worker script loads: as a module here; as one classic script in the single file. */
export const DSP_WORKER_TYPE = 'module';

/** URL of the DSP worker. */
export function dspWorkerURL() {
  return new URL('../engine/dsp.worker.js', import.meta.url).href;
}

/** URL of the audio capture worklet. */
export function captureWorkletURL() {
  return new URL('../sources/capture.worklet.js', import.meta.url).href;
}

/** URL of the service worker that keeps the app offline, or null where there is none. */
export function serviceWorkerURL() {
  return new URL('../../sw.js', import.meta.url).href;
}

/**
 * The bytes of a scope firmware file (checked against its SHA-256 by the caller).
 * @param {string} name file name from hantekProtocol.js PROFILES
 * @returns {Promise<Uint8Array>}
 */
export async function firmwareBytes(name) {
  const res = await fetch(new URL(`../../assets/firmware/${name}`, import.meta.url));
  if (!res.ok) throw new Error('The scope firmware could not be loaded.');
  return new Uint8Array(await res.arrayBuffer());
}
