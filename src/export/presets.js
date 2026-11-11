// Presets: JSON files, share links, and settings read back from Spanda images and session files.
// Everything read here is untrusted; the app applies it through the settings schema.

import { PRESET_KEYS } from '../app/schema.js';
import { pngReadText, deflateRaw, inflateRaw, base64url, fromBase64url, utf8, fromUtf8 } from './formats.js';

/** The shareable part of the settings. */
export function presetOf(settings) {
  const out = {};
  for (const k of PRESET_KEYS) out[k] = settings[k];
  return { format: 'spanda-preset', version: 1, settings: out };
}

/** Compact share-link payload: deflated JSON in base64url. */
export async function encodeShare(settings) {
  const json = utf8(JSON.stringify(presetOf(settings).settings));
  const d = await deflateRaw(json);
  if (!d) throw new Error('This browser cannot compress the link.');
  return base64url(d);
}

/** @param {string} str */
export async function decodeShare(str) {
  if (typeof str !== 'string' || str.length > 8000) throw new Error('link too long');
  const json = fromUtf8(await inflateRaw(fromBase64url(str), 256 * 1024));
  const obj = JSON.parse(json);
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('not a preset');
  return obj;
}

/** Settings from a dropped PNG (embedded text), preset JSON or session JSON, or null. */
export async function readSettingsFromFile(file) {
  if (file.size > 64 * 1024 * 1024) throw new Error('That file is too large to read settings from.');
  const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  if (head[0] === 0x89 && head[1] === 0x50) {
    const texts = pngReadText(new Uint8Array(await file.arrayBuffer()), 512 * 1024);
    if (!texts.spanda) return null;
    const obj = JSON.parse(texts.spanda);
    return obj && obj.settings && typeof obj.settings === 'object' ? obj.settings : null;
  }
  if (file.size > 32 * 1024 * 1024) throw new Error('That JSON file is too large.');
  const obj = JSON.parse(await file.text());
  if (!obj || typeof obj !== 'object') return null;
  if (obj.format === 'spanda-preset' || obj.format === 'spanda-image') return obj.settings || null;
  if (obj.format === 'spanda-session') return obj.settingsNow || obj.settingsAtStart || null;
  return null;
}
