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
const { resetDb, fakeImageBlob } = await import('./test/idb-setup.js');
const { upsert, getById, getAll, getSetting, setSetting, remove } = await import('./db.js');
const { state, refreshAll } = await import('./state.js');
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
    state.detailImages = [{ blob: fakeImageBlob('one'), mimeType: 'image/png' }];

    await persistDetailMedia('areas', area.id as string);

    const stored = await getById('areas', area.id as string);
    expect(stored?.notes).toBe('keep me');
    expect(stored?.images).toHaveLength(1);
    expect(stored?.images[0].mimeType).toBe('image/png');
  });
});
