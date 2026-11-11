// IndexedDB storage for sessions: session records, log entries and binary blobs (thumbnails, captures,
// readings, recordings).

const NAME = 'spanda';
const VERSION = 1;
let dbp = null;

/** @returns {Promise<IDBDatabase>} */
export function db() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(NAME, VERSION);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains('sessions')) d.createObjectStore('sessions', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('entries')) d.createObjectStore('entries', { autoIncrement: true }).createIndex('session', 'sessionId');
        if (!d.objectStoreNames.contains('blobs')) d.createObjectStore('blobs', { autoIncrement: true }).createIndex('session', 'sessionId');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('The session database is open in another tab with an older version.'));
    });
  }
  return dbp;
}

const done = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });

/**
 * Runs fn inside a transaction and resolves when it completes.
 * @param {string[]} stores
 * @param {IDBTransactionMode} mode
 * @param {(t: IDBTransaction) => any} fn
 */
export async function tx(stores, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(stores, mode);
    let out;
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('transaction aborted'));
    Promise.resolve(fn(t)).then((v) => { out = v; }, (e) => { try { t.abort(); } catch { /* done */ } reject(e); });
  });
}

export const put = (store, value) => tx([store], 'readwrite', (t) => done(t.objectStore(store).put(value)));
export const add = (store, value) => tx([store], 'readwrite', (t) => done(t.objectStore(store).add(value)));
export const get = (store, key) => tx([store], 'readonly', (t) => done(t.objectStore(store).get(key)));
export const all = (store) => tx([store], 'readonly', (t) => done(t.objectStore(store).getAll()));

/** Adds many records in one transaction; resolves with their keys. */
export function addMany(store, values) {
  return tx([store], 'readwrite', async (t) => {
    const os = t.objectStore(store);
    return Promise.all(values.map((v) => done(os.add(v))));
  });
}

/** Records of a session from an indexed store, in key order. */
export function bySession(store, sessionId) {
  return tx([store], 'readonly', (t) => done(t.objectStore(store).index('session').getAll(IDBKeyRange.only(sessionId))));
}

/** Records of a session with their keys (for blobs). */
export function bySessionWithKeys(store, sessionId) {
  return tx([store], 'readonly', (t) => new Promise((resolve, reject) => {
    const out = [];
    const req = t.objectStore(store).index('session').openCursor(IDBKeyRange.only(sessionId));
    req.onsuccess = () => {
      const c = req.result;
      if (!c) { resolve(out); return; }
      out.push({ key: c.primaryKey, value: c.value });
      c.continue();
    };
    req.onerror = () => reject(req.error);
  }));
}

/** Deletes a session and everything that belongs to it. */
export function removeSession(sessionId) {
  return tx(['sessions', 'entries', 'blobs'], 'readwrite', (t) => {
    t.objectStore('sessions').delete(sessionId);
    for (const name of ['entries', 'blobs']) {
      const req = t.objectStore(name).index('session').openKeyCursor(IDBKeyRange.only(sessionId));
      req.onsuccess = () => {
        const c = req.result;
        if (c) { t.objectStore(name).delete(c.primaryKey); c.continue(); }
      };
    }
  });
}

/** Deletes everything. */
export function clearAll() {
  return tx(['sessions', 'entries', 'blobs'], 'readwrite', (t) => {
    for (const s of ['sessions', 'entries', 'blobs']) t.objectStore(s).clear();
  });
}

/** Storage used and available (bytes), when the browser reports it. */
export async function estimate() {
  try {
    if (navigator.storage && navigator.storage.estimate) return await navigator.storage.estimate();
  } catch { /* not available */ }
  return { usage: NaN, quota: NaN };
}
