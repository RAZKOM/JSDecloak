/**
 * Tiny IndexedDB wrapper for autosave. One DB, one object store. "current" is
 * what's on the bench; the other keys hold daily puzzles, and your own file,
 * set aside while something else is open. Async API, no external dependencies.
 *
 * We deliberately keep this dumb: one record holds the entire serialized
 * project (input + output + renames + annotations + config). The whole-blob
 * write is fine here because saves are debounced (see useAutosave) and even a
 * 5 MB session is far below IndexedDB practical limits.
 */

const DB_NAME = 'jsdecloak';
const DB_VERSION = 1;
const STORE = 'session';
const CURRENT_KEY = 'current';

/** Where a session is kept while it's off the bench. Everything that isn't a puzzle shares one slot. */
export const shelfKey = (puzzleId: number | null | undefined): string =>
  puzzleId == null ? 'own-file' : `puzzle:${puzzleId}`;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('indexedDB open failed'));
  });
  return dbPromise;
}

/**
 * Rejects if `work` hasn't finished in time. Browsers can be slow to answer IndexedDB, and now and
 * then never do. The work itself carries on, so a caller can still await it later.
 */
export function within<T>(ms: number, work: Promise<T>): Promise<T> {
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      window.setTimeout(() => reject(new Error('browser storage is not responding')), ms);
    }),
  ]);
}

export async function saveSession(payload: unknown, key = CURRENT_KEY): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(payload, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('indexedDB write failed'));
    tx.onabort = () => reject(tx.error ?? new Error('indexedDB write aborted'));
  });
}

export async function loadSession<T = unknown>(key = CURRENT_KEY): Promise<T | null> {
  let db: IDBDatabase;
  try {
    db = await openDb();
  } catch {
    return null;
  }
  return new Promise<T | null>((resolve) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).get(key);
    req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
    req.onerror = () => resolve(null);
  });
}

export async function clearSession(key = CURRENT_KEY): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('indexedDB clear failed'));
  });
}
