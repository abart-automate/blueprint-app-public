// IndexedDB layer for Plant Asset Manager
export const DB_NAME = 'PlantAssetDB';
// v4 added the `media` store (see media.ts): photo/video bytes live there,
// written once and never rewritten; records hold only MediaRef pointers.
export const DB_VERSION = 4;
export const STORES = ['areas', 'panels', 'power', 'safety', 'networks', 'assets', 'settings', 'partsLibrary', 'media'] as const;

/** Stores whose records can carry media (images / namedPhotos). Checklist media lives in the `checklistItems` setting. */
export const ENTITY_STORES = ['areas', 'panels', 'power', 'safety', 'networks', 'assets'] as const;

export type StoreName = typeof STORES[number];

/**
 * A stored record. Every store's records are plain objects keyed by `id`
 * (IndexedDB keyPath); beyond that, shape varies per store — see
 * entity-config.js for the field definitions that give each store's records
 * their actual (still runtime-untyped) shape. `any` here is an honest
 * placeholder for "whatever entity-config.js says this store holds", not a
 * shortcut — replacing it is exactly the entity-config.ts work described in
 * the TypeScript migration plan.
 */
export type DbRecord = Record<string, any> & { id?: string, createdAt?: string, updatedAt?: string };

export let _db: IDBDatabase | null = null;

export async function initDB(): Promise<IDBDatabase> {
  if (_db) return _db;
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const d = (e.target as IDBOpenDBRequest).result;
      STORES.forEach(name => {
        if (!d.objectStoreNames.contains(name)) {
          d.createObjectStore(name, { keyPath: 'id' });
        }
      });
    };
    req.onsuccess  = (e) => { _db = (e.target as IDBOpenDBRequest).result; resolve(_db); };
    req.onerror    = ()  => reject(req.error);
    req.onblocked  = ()  => reject(new Error('IndexedDB blocked'));
  });
}

/* ---- Write generations ----
   A per-store counter that changes whenever the store may have changed, so
   loadCache() (state.ts) can skip re-reading stores nothing wrote to — on a
   large plant each full read of `assets` is a noticeable cost, and it used to
   happen on every navigation and every detail-panel open. Bumped when a
   read-write transaction starts (so a read racing a write is never treated as
   current) and again when it settles; other tabs' commits arrive over a
   BroadcastChannel. invalidateAllStores() covers anything else (e.g. a page
   restored from the back/forward cache, which may have missed messages). */
const _generation: Partial<Record<StoreName, number>> = {};
const _writeChannel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('blueprint-db-writes');

function bumpGeneration(stores: StoreName | StoreName[], announce = false): void {
  const list = Array.isArray(stores) ? stores : [stores];
  for (const s of list) _generation[s] = (_generation[s] || 0) + 1;
  if (announce) _writeChannel?.postMessage(list);
}
if (_writeChannel) _writeChannel.onmessage = e => { if (Array.isArray(e.data)) bumpGeneration(e.data as StoreName[]); };

/** Changes whenever `name` may have been written (here or in another tab). */
export function storeGeneration(name: StoreName): number {
  return _generation[name] || 0;
}

/** Treat every store as changed: the next loadCache() re-reads all of them. */
export function invalidateAllStores(): void {
  bumpGeneration([...STORES]);
}

/** Opens a read-write transaction and keeps the write generations in step with it. */
function writeTransaction(stores: StoreName | StoreName[]): IDBTransaction {
  const t = (_db as IDBDatabase).transaction(stores, 'readwrite');
  bumpGeneration(stores);
  const settle = (announce: boolean) => () => bumpGeneration(stores, announce);
  t.addEventListener('complete', settle(true));
  t.addEventListener('abort', settle(false));
  return t;
}

export function tx(name: StoreName, mode: IDBTransactionMode = 'readonly'): IDBObjectStore {
  const t = mode === 'readwrite' ? writeTransaction(name) : (_db as IDBDatabase).transaction(name, mode);
  return t.objectStore(name);
}

export async function getAll(name: StoreName): Promise<DbRecord[]> {
  return new Promise((res, rej) => {
    const req = tx(name).getAll();
    req.onsuccess = () => res(req.result ?? []);
    req.onerror   = () => rej(req.error);
  });
}

export async function getById(name: StoreName, id: string): Promise<DbRecord | null> {
  return new Promise((res, rej) => {
    const req = tx(name).get(id);
    req.onsuccess = () => res(req.result ?? null);
    req.onerror   = () => rej(req.error);
  });
}

/**
 * Runs `work` against a fresh read-write transaction on `stores` and resolves
 * only when the transaction COMMITS — not when an individual request
 * succeeds. A request can succeed and its transaction still abort afterwards
 * (e.g. storage quota exceeded at commit); resolving early reported those
 * lost writes as saved. Rejects on error or abort.
 */
function writeTx<T>(stores: StoreName | StoreName[], work: (t: IDBTransaction) => T): Promise<T> {
  return new Promise((res, rej) => {
    let result: T;
    let t: IDBTransaction;
    try {
      t = writeTransaction(stores);
      result = work(t);
    } catch (err) { rej(err); return; }
    t.oncomplete = () => res(result);
    t.onerror    = () => rej(t.error);
    t.onabort    = () => rej(t.error ?? new DOMException('Transaction aborted', 'AbortError'));
  });
}

/**
 * Inserts or replaces a record. Auto-assigns `id` (if missing) and
 * `createdAt`/`updatedAt` timestamps; mutates and returns the same object.
 * Resolves once the write has committed.
 */
export async function upsert(name: StoreName, item: DbRecord): Promise<DbRecord> {
  if (!item.id)        item.id        = crypto.randomUUID();
  if (!item.createdAt) item.createdAt = new Date().toISOString();
  item.updatedAt = new Date().toISOString();
  return writeTx(name, t => { t.objectStore(name).put(item); return item; });
}

/**
 * Writes a record exactly as given — no id/timestamp changes. For maintenance
 * writes (e.g. the media-storage migration) that must not alter "last modified".
 */
export async function putRaw(name: StoreName, item: DbRecord): Promise<void> {
  return new Promise((res, rej) => {
    const req = tx(name, 'readwrite').put(item);
    req.onsuccess = () => res();
    req.onerror   = () => rej(req.error);
  });
}

/**
 * Inserts a new record, failing if the id already exists (IDBObjectStore.add).
 * Used for media rows, which are insert-only by design.
 */
export async function insert(name: StoreName, item: DbRecord): Promise<void> {
  return new Promise((res, rej) => {
    const req = tx(name, 'readwrite').add(item);
    req.onsuccess = () => res();
    req.onerror   = () => rej(req.error);
  });
}

/** Reads several records by id in one transaction; missing ids resolve to null (order preserved). */
export async function getMany(name: StoreName, ids: string[]): Promise<(DbRecord | null)[]> {
  if (!ids.length) return [];
  return new Promise((res, rej) => {
    const store = tx(name);
    const out: (DbRecord | null)[] = new Array(ids.length).fill(null);
    let pending = ids.length;
    ids.forEach((id, i) => {
      const req = store.get(id);
      req.onsuccess = () => { out[i] = req.result ?? null; if (--pending === 0) res(out); };
      req.onerror   = () => rej(req.error);
    });
  });
}

/** Every key in a store, without reading the values (photo Blobs stay on disk). */
export async function getAllKeys(name: StoreName): Promise<string[]> {
  return new Promise((res, rej) => {
    const req = tx(name).getAllKeys();
    req.onsuccess = () => res(req.result as string[]);
    req.onerror   = () => rej(req.error);
  });
}

/** Deletes several records by id in one transaction. */
export async function removeMany(name: StoreName, ids: string[]): Promise<void> {
  if (!ids.length) return;
  return new Promise((res, rej) => {
    const t = writeTransaction(name);
    const store = t.objectStore(name);
    ids.forEach(id => store.delete(id));
    t.oncomplete = () => res();
    t.onerror    = () => rej(t.error);
  });
}

export async function remove(name: StoreName, id: string): Promise<void> {
  return writeTx(name, t => { t.objectStore(name).delete(id); });
}

export async function clearStore(name: StoreName): Promise<void> {
  return writeTx(name, t => { t.objectStore(name).clear(); });
}

export async function getSetting(key: string): Promise<any> {
  const s = await getById('settings', key);
  return s?.value ?? null;
}

export async function setSetting(key: string, value: any): Promise<void> {
  return writeTx('settings', t => { t.objectStore('settings').put({ id: key, value }); });
}

/**
 * Atomically replaces the contents of `stores` with `data`: every store is
 * cleared and refilled in ONE transaction, so either the whole replacement
 * commits or nothing changes (a failure part-way leaves the existing data
 * intact). Records missing an id get one; createdAt is kept if present.
 * A record IndexedDB rejects (e.g. not storable) is skipped and counted
 * rather than aborting the whole replace. Resolves with the skipped count.
 */
export async function replaceStores(stores: StoreName[], data: Partial<Record<StoreName, DbRecord[]>>): Promise<{ skipped: number }> {
  let skipped = 0;
  const now = new Date().toISOString();
  await writeTx(stores, t => {
    for (const name of stores) {
      const store = t.objectStore(name);
      store.clear();
      for (const rec of data[name] || []) {
        const item = { ...rec, id: rec.id || crypto.randomUUID(), createdAt: rec.createdAt || now, updatedAt: rec.updatedAt || now };
        try {
          const req = store.put(item);
          // preventDefault keeps one bad record from aborting the transaction.
          req.onerror = e => { e.preventDefault(); e.stopPropagation(); skipped++; console.warn(`replaceStores: skipped ${name} ${item.id}:`, req.error); };
        } catch (err) {
          skipped++;
          console.warn(`replaceStores: skipped ${name} ${item.id}:`, err);
        }
      }
    }
  });
  return { skipped };
}
