// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';

/**
 * Integration tests: real js/db.ts + js/renderers/detail.ts persistence code
 * running against fake-indexeddb (in-memory, spec-compliant) under happy-dom.
 * This is the Phase 0 harness proving the save paths can be exercised
 * end-to-end below the UI; the race/regression cases from the review build
 * on it.
 */
const { resetDb, fakeMediaItem } = await import('./test/idb-setup.js');
const { upsert, getById, getAll, getSetting, setSetting, remove, replaceStores } = await import('./db.js');
const { validateSlotUniqueIp, validateUniqueIp } = await import('./operations.js');
const { state, refreshAll, loadCache } = await import('./state.js');
const { storeGeneration } = await import('./db.js');
const { persistDetailItem, persistDetailMedia } = await import('./renderers/detail.js');

beforeEach(resetDb);

describe('db.ts against fake-indexeddb', () => {
  it('upsert assigns id + timestamps and round-trips the record', async () => {
    const saved = await upsert('areas', { name: 'Test Area A' });
    expect(saved.id).toBeTruthy();
    expect(saved.createdAt).toBeTruthy();
    expect(saved.updatedAt).toBeTruthy();
    expect(await getById('areas', saved.id as string)).toMatchObject({ name: 'Test Area A' });
  });

  it('upsert on an existing id replaces it and keeps createdAt', async () => {
    const first = await upsert('areas', { name: 'Test Area A' });
    const createdAt = first.createdAt;
    await upsert('areas', { ...first, name: 'Test Area B' });
    const all = await getAll('areas');
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ name: 'Test Area B', createdAt });
  });

  it('remove deletes the record', async () => {
    const saved = await upsert('panels', { name: 'Test Panel' });
    await remove('panels', saved.id as string);
    expect(await getById('panels', saved.id as string)).toBeNull();
  });

  it('settings round-trip (as used for the persisted undo history)', async () => {
    expect(await getSetting('editHistory')).toBeNull();
    await setSetting('editHistory', [{ field: 'name', prevValue: 'x' }]);
    expect(await getSetting('editHistory')).toEqual([{ field: 'name', prevValue: 'x' }]);
  });

  it('resetDb isolates tests (no records leak from earlier tests)', async () => {
    expect(await getAll('areas')).toEqual([]);
    expect(await getAll('panels')).toEqual([]);
  });
});

describe('detail-panel persistence against fake-indexeddb', () => {
  it('persistDetailItem writes to IndexedDB and patches state.cache/refs in place', async () => {
    const area = await upsert('areas', { name: 'Test Area' });
    await refreshAll();

    await persistDetailItem('areas', { ...area, name: 'Renamed Area' });

    expect(await getById('areas', area.id as string)).toMatchObject({ name: 'Renamed Area' });
    expect(state.refs.areas?.[area.id as string]).toMatchObject({ name: 'Renamed Area' });
    expect(state.cache.areas).toHaveLength(1);
  });

  it('persistDetailMedia commits state.detailImages without touching other fields', async () => {
    const area = await upsert('areas', { name: 'Test Area', notes: 'keep me' });
    await refreshAll();
    state.detailImages = [fakeMediaItem('one')];

    await persistDetailMedia('areas', area.id as string);

    const stored = await getById('areas', area.id as string);
    expect(stored?.notes).toBe('keep me');
    expect(stored?.images).toHaveLength(1);
    expect(stored?.images[0].mimeType).toBe('image/png');
  });
});

/**
 * Makes the next transaction that puts into `store` abort right after its put
 * request has already succeeded — what a commit-time failure (e.g. storage
 * quota exceeded) looks like to the app.
 */
function abortAfterNextPut(store: string): () => void {
  const proto = (globalThis as any).IDBObjectStore.prototype;
  const original = proto.put;
  let armed = true;
  proto.put = function (this: IDBObjectStore, ...args: any[]) {
    const req: IDBRequest = original.apply(this, args);
    if (armed && this.name === store) {
      armed = false;
      const t = this.transaction;
      req.addEventListener('success', () => t.abort());
    }
    return req;
  };
  return () => { proto.put = original; };
}

describe('writes report failure when the transaction does not commit (#13)', () => {
  it('upsert rejects if its transaction aborts after the put succeeded', async () => {
    const restore = abortAfterNextPut('areas');
    try {
      await expect(upsert('areas', { id: 'a1', name: 'Never saved' })).rejects.toBeTruthy();
    } finally { restore(); }
    expect(await getById('areas', 'a1')).toBeNull();
  });

  it('setSetting rejects the same way', async () => {
    const restore = abortAfterNextPut('settings');
    try {
      await expect(setSetting('editHistory', [1])).rejects.toBeTruthy();
    } finally { restore(); }
  });
});

describe('replaceStores is all-or-nothing (#11)', () => {
  it('replaces every listed store in one go', async () => {
    await upsert('areas', { id: 'old', name: 'Old Area' });
    await upsert('panels', { id: 'oldp', name: 'Old Panel' });
    await replaceStores(['areas', 'panels'], { areas: [{ id: 'new', name: 'New Area' }] });
    expect((await getAll('areas')).map(a => a.id)).toEqual(['new']);
    expect(await getAll('panels')).toEqual([]);
  });

  it('leaves existing data untouched if the replacement fails part-way', async () => {
    await upsert('areas', { id: 'old', name: 'Old Area' });
    const restore = abortAfterNextPut('panels'); // fails after areas were already cleared + refilled
    try {
      await expect(replaceStores(['areas', 'panels'], {
        areas:  [{ id: 'new', name: 'New Area' }],
        panels: [{ id: 'p', name: 'New Panel' }],
      })).rejects.toBeTruthy();
    } finally { restore(); }
    expect((await getAll('areas')).map(a => a.name)).toEqual(['Old Area']);
  });
});

describe('IP uniqueness includes PLC card ports (#8)', () => {
  const net = 'net-1';
  const hmi  = { id: 'hmi', name: 'Test HMI', networkPorts: [{ networkId: net, ipAddress: '192.0.2.10' }] };
  const rack = { id: 'rack', name: 'Test Rack', slots: [
    { slotNumber: 0, name: 'CPU', networkPorts: [{ networkId: net, ipAddress: '192.0.2.20' }] },
  ] };

  it('flags an asset reusing a card\'s IP, and a card reusing an asset\'s', () => {
    expect(validateUniqueIp({ id: 'x', networkPorts: [{ networkId: net, ipAddress: '192.0.2.20' }] }, [hmi, rack]))
      .toBe('IP 192.0.2.20 already used by: Test Rack Slot 0 (CPU)');
    expect(validateSlotUniqueIp('rack', { slotNumber: 0, networkPorts: [{ networkId: net, ipAddress: '192.0.2.10' }] }, [hmi, rack]))
      .toBe('IP 192.0.2.10 already used by: Test HMI');
  });

  it('does not flag a card against its own stored copy, or the same IP on another network', () => {
    expect(validateSlotUniqueIp('rack', rack.slots[0], [hmi, rack])).toBeNull();
    expect(validateUniqueIp({ id: 'x', networkPorts: [{ networkId: 'other', ipAddress: '192.0.2.20' }] }, [hmi, rack])).toBeNull();
  });
});

describe('loadCache skips stores nothing has written to', () => {
  /** Counts full-store reads made by `work`. */
  async function countGetAll(work: () => Promise<void>): Promise<number> {
    const orig = IDBObjectStore.prototype.getAll;
    let n = 0;
    IDBObjectStore.prototype.getAll = function (this: IDBObjectStore, ...args: any[]) { n++; return orig.apply(this, args as any); };
    try { await work(); } finally { IDBObjectStore.prototype.getAll = orig; }
    return n;
  }

  it('reads once, then not again until a write', async () => {
    await upsert('areas', { id: 'a1', name: 'Test Area A' });
    expect(await countGetAll(() => loadCache(['areas']))).toBe(1);
    expect(await countGetAll(() => loadCache(['areas']))).toBe(0);

    await upsert('areas', { id: 'a2', name: 'Test Area B' });
    expect(await countGetAll(() => loadCache(['areas']))).toBe(1);
    expect(state.cache.areas?.map(a => a.name).sort()).toEqual(['Test Area A', 'Test Area B']);
  });

  it('only the written store is re-read', async () => {
    await refreshAll();
    await upsert('panels', { name: 'Test Panel' });
    expect(await countGetAll(() => refreshAll())).toBe(1);
  });

  it("re-reads after another tab announces a write to that store", async () => {
    await loadCache(['areas']);
    const before = storeGeneration('areas');
    const otherTab = new BroadcastChannel('blueprint-db-writes');
    otherTab.postMessage(['areas']);
    await expect.poll(() => storeGeneration('areas')).not.toBe(before);
    otherTab.close();
    expect(await countGetAll(() => loadCache(['areas']))).toBe(1);
  });
});
