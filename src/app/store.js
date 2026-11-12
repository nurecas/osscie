// A small settings store with validation, change lists and subscriptions.

import { validate, specAt } from './schema.js';

function isObj(v) {
  return v !== null && typeof v === 'object';
}

/** Leaf-level differences between two validated settings trees. */
export function diff(a, b, prefix = '', out = []) {
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length && !a.every((x) => !isObj(x))) {
    for (let i = 0; i < a.length; i++) diff(a[i], b[i], prefix ? `${prefix}.${i}` : String(i), out);
    return out;
  }
  if (isObj(a) && isObj(b) && !Array.isArray(a) && !Array.isArray(b)) {
    for (const k of Object.keys(b)) diff(a[k], b[k], prefix ? `${prefix}.${k}` : k, out);
    return out;
  }
  const same = Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((x, i) => x === b[i]) : Object.is(a, b);
  if (!same) out.push({ path: prefix, value: b, prev: a });
  return out;
}

function getPath(o, path) {
  let v = o;
  for (const k of path.split('.')) {
    if (!isObj(v) || !Object.prototype.hasOwnProperty.call(v, k)) return undefined;
    v = v[k];
  }
  return v;
}

export class Store {
  /**
   * @param {object} schema
   * @param {object} [initial] untrusted initial values
   */
  constructor(schema, initial) {
    this.schema = schema;
    this.state = validate(schema, initial ?? {});
    this.listeners = new Set();
  }

  /** @param {string} [path] */
  get(path) {
    return path ? getPath(this.state, path) : this.state;
  }

  /**
   * Sets one value by dotted path, validated against its spec.
   * @param {string} path
   * @param {any} value
   * @param {string} [origin] who made the change ("user", "autoset", "preset", ...)
   */
  set(path, value, origin = 'user') {
    const spec = specAt(this.schema, path);
    if (!spec) throw new Error(`unknown setting ${path}`);
    const keys = path.split('.');
    const next = structuredClone(this.state);
    let o = next;
    for (const k of keys.slice(0, -1)) o = o[k];
    o[keys.at(-1)] = validate(spec, value);
    this.commit(next, origin);
  }

  /**
   * Applies several values at once; nested objects merge into the current state.
   * @param {object} partial
   * @param {string} [origin]
   */
  patch(partial, origin = 'user') {
    // objects and fixed tuples (channels) merge; variable-length lists (readings) are replaced whole
    const merge = (base, p, spec) => {
      if (spec && spec.t === 'list') return Array.isArray(p) ? p : base;
      if (!isObj(p) || Array.isArray(p) && !Array.isArray(base)) return p;
      if (Array.isArray(base)) {
        return base.map((v, i) => (Array.isArray(p) && i < p.length && p[i] !== undefined
          ? merge(v, p[i], spec && spec.t === 'arr' ? spec.items[i] : null) : v));
      }
      const o = { ...base };
      for (const k of Object.keys(p)) {
        if (Object.prototype.hasOwnProperty.call(base, k)) {
          o[k] = merge(base[k], p[k], spec && spec.t === 'obj' && Object.prototype.hasOwnProperty.call(spec.fields, k) ? spec.fields[k] : null);
        }
      }
      return o;
    };
    this.commit(validate(this.schema, merge(structuredClone(this.state), partial, this.schema)), origin);
  }

  /** Replaces the whole state (validated). */
  replace(full, origin = 'load') {
    this.commit(validate(this.schema, full), origin);
  }

  commit(next, origin) {
    const changes = diff(this.state, next);
    if (!changes.length) return;
    this.state = next;
    for (const fn of this.listeners) fn(changes, origin);
  }

  /** @param {(changes: {path: string, value: any, prev: any}[], origin: string) => void} fn */
  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  snapshot() {
    return structuredClone(this.state);
  }
}
