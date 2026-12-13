import type { Page } from '@playwright/test';

/**
 * Direct IndexedDB access from tests — reads/writes the app's own database
 * (PlantAssetDB, see js/db.ts) inside the page. Tests assert against what is
 * actually persisted, not just what the UI shows, because the bugs this suite
 * targets are UI-vs-storage inconsistencies.
 *
 * Keep DB_NAME / DB_VERSION / STORES in step with js/db.ts.
 */
export const DB_NAME = 'PlantAssetDB';
export const DB_VERSION = 4;
export const STORES = ['areas', 'panels', 'power', 'safety', 'networks', 'assets', 'settings', 'partsLibrary', 'media'] as const;
export type StoreName = typeof STORES[number];

export type Rec = Record<string, any> & { id: string };
export type Dataset = Partial<Record<StoreName, Rec[]>>;

/** Writes `data` into IndexedDB (creating stores if the app hasn't yet), then reloads so the app reads it. */
export async function seed(page: Page, data: Dataset): Promise<void> {
  await page.evaluate(async ({ dbName, version, stores, data }) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbName, version);
      req.onupgradeneeded = () => {
        for (const s of stores) if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s, { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const names = Object.keys(data);
    if (names.length) {
      await new Promise<void>((resolve, reject) => {
        const t = db.transaction(names, 'readwrite');
        for (const name of names) for (const rec of (data as any)[name]) t.objectStore(name).put(rec);
        t.oncomplete = () => resolve();
        t.onerror = () => reject(t.error);
      });
    }
    db.close();
  }, { dbName: DB_NAME, version: DB_VERSION, stores: [...STORES], data });
  await page.reload();
  await waitForAppReady(page);
}

/** Reads every record in one store, straight from IndexedDB. Blobs are reported as `{ __blob: size }`. */
export async function readStore(page: Page, name: StoreName): Promise<Rec[]> {
  return page.evaluate(async ({ dbName, name }) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbName);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    if (!db.objectStoreNames.contains(name)) { db.close(); return []; }
    const rows = await new Promise<any[]>((resolve, reject) => {
      const req = db.transaction(name).objectStore(name).getAll();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    db.close();
    // Blobs don't survive page.evaluate serialization; replace with their size.
    const strip = (v: any): any =>
      v instanceof Blob ? { __blob: v.size }
      : Array.isArray(v) ? v.map(strip)
      : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, strip(x)]))
      : v;
    return rows.map(strip);
  }, { dbName: DB_NAME, name });
}

export async function readAll(page: Page): Promise<Record<StoreName, Rec[]>> {
  const out = {} as Record<StoreName, Rec[]>;
  for (const s of STORES) out[s] = await readStore(page, s);
  return out;
}

export async function readRecord(page: Page, name: StoreName, id: string): Promise<Rec | undefined> {
  // One get() by key — not readStore(), which would pull the whole store on every poll.
  return page.evaluate(async ({ dbName, name, id }) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbName);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    if (!db.objectStoreNames.contains(name)) { db.close(); return undefined; }
    const row = await new Promise<any>((resolve, reject) => {
      const req = db.transaction(name).objectStore(name).get(id);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    db.close();
    const strip = (v: any): any =>
      v instanceof Blob ? { __blob: v.size }
      : Array.isArray(v) ? v.map(strip)
      : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, strip(x)]))
      : v;
    return row === undefined ? undefined : strip(row);
  }, { dbName: DB_NAME, name, id });
}

/** Resolves once init() has finished and the first page has rendered. */
export async function waitForAppReady(page: Page): Promise<void> {
  await page.locator('#app-main').waitFor();
  await page.waitForFunction(() => {
    const main = document.querySelector('#app-main');
    return !!main && main.children.length > 0 && !main.textContent?.includes('Storage Error');
  });
}
