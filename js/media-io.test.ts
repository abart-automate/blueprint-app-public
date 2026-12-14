import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Export/import paths for photos, run against an in-memory stand-in for db.ts
 * (vitest's "node" environment has no IndexedDB). Covers the plan's matrix:
 * JSON export → import round trip, pre-v4 inline data (migration and old JSON
 * exports), ZIP/Excel export media handling, Excel import preserving refs, backup
 * restore planning, and orphan cleanup.
 *
 * Same `window = {}` stand-in as utils.test.ts / detail.test.ts: the operations/
 * export import graph assigns a few window.* globals at module load.
 * FileReader isn't in Node; the minimal stand-in below covers blobToDataUrl()
 * (and so encodeBase64Parts() and the streaming JSON writer).
 * Image decoding is unavailable here too, so stored items simply get no
 * thumbnail — the pipeline treats that as best-effort, exactly as on a device
 * that can't decode a format.
 */
(globalThis as any).window = (globalThis as any).window ?? {};
(globalThis as any).FileReader = class {
  result: string | null = null;
  onload: (() => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  readAsDataURL(blob: Blob) {
    blob.arrayBuffer().then(buf => {
      this.result = `data:${blob.type};base64,${btoa(String.fromCharCode(...new Uint8Array(buf)))}`;
      this.onload?.();
    }, err => this.onerror?.(err));
  }
};

/* ---- In-memory db.ts ---- */
const stores = new Map<string, Map<string, any>>();
/** Mimics WebKit builds that refuse Blobs in IndexedDB (see storeMediaRow). */
let rejectBlobs = false;
const storeOf = (name: string) => {
  if (!stores.has(name)) stores.set(name, new Map());
  return stores.get(name)!;
};
vi.mock('./db.js', async importOriginal => {
  const actual = await importOriginal<typeof import('./db.js')>();
  return {
    ...actual,
    getAll: async (name: string) => [...storeOf(name).values()],
    getById: async (name: string, id: string) => storeOf(name).get(id) ?? null,
    getMany: async (name: string, ids: string[]) => ids.map(id => storeOf(name).get(id) ?? null),
    insert: async (name: string, item: any) => {
      if (rejectBlobs && item.blob instanceof Blob) throw new DOMException('Error preparing Blob/File data to be stored in object store', 'UnknownError');
      if (storeOf(name).has(item.id)) throw new Error('ConstraintError');
      storeOf(name).set(item.id, item);
    },
    putRaw: async (name: string, item: any) => { storeOf(name).set(item.id, item); },
    upsert: async (name: string, item: any) => {
      item.id ??= crypto.randomUUID();
      item.updatedAt = 'now';
      storeOf(name).set(item.id, item);
      return item;
    },
    removeMany: async (name: string, ids: string[]) => { ids.forEach(id => storeOf(name).delete(id)); },
    clearStore: async (name: string) => { storeOf(name).clear(); },
    getSetting: async (key: string) => storeOf('settings').get(key)?.value ?? null,
    setSetting: async (key: string, value: any) => { storeOf('settings').set(key, { id: key, value }); },
  };
});

const media = await import('./media.js');
const { _deserializeEntityMedia } = await import('./operations.js');
const { estimateMediaBytes, getDefaultHeaders, getExportHeaders, _exportMedia } = await import('./export.js');
const { mergeUpsert } = await import('./import.js');
const { migrateInlineMedia, collectOrphanMedia, collectOrphanMediaIfDue, findOrphanMediaIds, ORPHAN_GRACE_MS, MEDIA_MIGRATION_DONE_KEY } = await import('./media-migration.js');
const { planMediaRestore } = await import('./media-restore.js');
const { buildJsonExportBlob, forEachMediaRecord, isJsonExportPayload } = await import('./json-format.js');
const { readJsonExportFile } = await import('./json-export-reader.js');
const { _isSameAsExisting } = await import('./json-merge.js');

const jpeg = (text: string) => new Blob([text], { type: 'image/jpeg' });
const stored = (text: string, mimeType = 'image/jpeg') =>
  media.saveNewMedia({ blob: new Blob([text], { type: mimeType }), mimeType, width: 4, height: 3 });

beforeEach(() => stores.clear());

describe('media store basics', () => {
  it('saveNewMedia inserts an insert-only row and loadMedia resolves it', async () => {
    const item = await stored('photo-bytes');
    expect(storeOf('media').size).toBe(1);
    const [loaded] = await media.loadMedia([media.toMediaRef(item)]);
    expect(await loaded.blob!.text()).toBe('photo-bytes');
    expect(loaded.missing).toBeFalsy();
  });

  it('loadMedia preserves order/count and flags missing rows and damaged refs', async () => {
    const ok = media.toMediaRef(await stored('a'));
    const gone = { mediaId: 'no-such-row', mimeType: 'image/jpeg' };
    const damaged = { mediaId: 'x', mimeType: 'image/jpeg', damaged: true as const };
    const items = await media.loadMedia([ok, gone, damaged]);
    expect(items.map(i => Boolean(i.missing))).toEqual([false, true, true]);
  });
});

describe('JSON export → import round trip', () => {
  it('keeps slot names, order, bytes and MIME types', async () => {
    const a = await stored('gallery-1');
    const b = await stored('nameplate-1');
    const v = await stored('video-1', 'video/mp4');
    const record = { id: 'r1', name: 'Pump', images: media.toMediaRefs([a, v]), namedPhotos: { Nameplate: media.toMediaRefs([b]) } };

    // Export with the streaming writer, then read back with the low-memory reader.
    const { blob, missing } = await buildJsonExportBlob({ assets: [record] });
    expect(missing).toBe(0);
    // Same file format as before the media store: base64 data URLs.
    expect(JSON.parse(await blob.text()).data.assets[0].images.every((x: unknown) => typeof x === 'string' && x.startsWith('data:'))).toBe(true);
    const payload = await readJsonExportFile(blob);

    stores.clear(); // import into an empty database (Replace All)
    const imported = await _deserializeEntityMedia(payload.data.assets[0]);
    const { images, slots } = await media.loadEntityMedia(imported);
    expect(await Promise.all(images.map(i => i.blob!.text()))).toEqual(['gallery-1', 'video-1']);
    expect(images.map(i => i.mimeType)).toEqual(['image/jpeg', 'video/mp4']);
    expect(slots[0][0]).toBe('Nameplate');
    expect(await slots[0][1][0].blob!.text()).toBe('nameplate-1');
    // Records hold refs only.
    expect(imported.images.every(media.isMediaRef)).toBe(true);
  });

  it('leaves out unavailable photos and counts them', async () => {
    const record = { id: 'r1', images: [{ mediaId: 'gone', mimeType: 'image/jpeg', damaged: true }] };
    const { blob, missing } = await buildJsonExportBlob({ assets: [record] });
    expect(JSON.parse(await blob.text()).data.assets[0].images).toEqual([]);
    expect(missing).toBe(1);
  });

  it('imports a JSON export made before the media store (inline base64)', async () => {
    const legacy = { id: 'r2', images: ['data:image/png;base64,' + btoa('old-png')] };
    const imported = await _deserializeEntityMedia(legacy);
    const [item] = await media.loadMedia(imported.images);
    expect(await item.blob!.text()).toBe('old-png');
    expect(item.mimeType).toBe('image/png');
  });

  it('stores unreadable photo data as a damaged ref instead of dropping it', async () => {
    const imported = await _deserializeEntityMedia({ id: 'r3', images: ['data:image/jpeg;base64,'] });
    expect(imported.images).toHaveLength(1);
    expect(imported.images[0].damaged).toBe(true);
  });
});

describe('base64 codec', () => {
  /** Binary bytes 0..n-1 (not just ASCII) so encoding is exercised for real. */
  const bytesOf = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 37 + 11) % 256);
  const b64Of = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

  it('encodeBase64Parts joins to exactly the one-shot base64, across slice boundaries', async () => {
    // Sizes around the 3-byte slice: empty, partial final slice, exact multiples, multiple ± 1.
    for (const size of [0, 1, 2, 3, 4, 5, 6, 7, 10, 11, 12]) {
      const bytes = bytesOf(size);
      const parts = await media.encodeBase64Parts(new Blob([bytes]), 3);
      expect(await new Blob(parts).text(), `size ${size}`).toBe(b64Of(bytes));
      expect(parts).toHaveLength(Math.ceil(size / 3));
    }
  });

  it('encodeBase64Parts rejects a slice size that is not a multiple of 3 (would put padding mid-stream)', async () => {
    await expect(media.encodeBase64Parts(new Blob(['abcd']), 4)).rejects.toThrow(/multiple of 3/);
  });

  it('base64ToBlob keeps decoding data URLs (now via the shared base64ToBytes core)', async () => {
    const bytes = bytesOf(9);
    const { blob, mimeType } = media.base64ToBlob(`data:image/png;base64,${b64Of(bytes)}`);
    expect(mimeType).toBe('image/png');
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(bytes);
    expect(media.base64ToBytes(b64Of(bytes))).toEqual(bytes);
  });
});

describe('streaming JSON export writer', () => {
  /** A small plant with gallery + slot photos, an unavailable photo, a checklist item photo, and a plain setting. */
  async function fixture() {
    const a = await stored('gallery-1');
    const v = await stored('video-1', 'video/mp4');
    const n = await stored('nameplate-1');
    const c = await stored('checklist-1');
    return {
      areas: [{ id: 'A1', name: 'Area "1" \\ é' }], // quotes, a backslash and non-ASCII survive the token splice
      panels: [],
      assets: [
        { id: 'r1', name: 'Pump', images: media.toMediaRefs([a, v]), namedPhotos: { Nameplate: media.toMediaRefs([n]) } },
        { id: 'r2', name: 'Valve', images: [{ mediaId: 'gone', mimeType: 'image/jpeg' }] },
      ],
      settings: [
        { id: 'checklistItems', value: [{ id: 'c1', label: 'Walkdown', images: media.toMediaRefs([c]) }] },
        { id: 'plantName', value: 'Plant @@bp-media-0@@' }, // look-alike text is not mistaken for a token
      ],
    };
  }

  it('produces the same payload as the old in-memory exporter, without building it in memory', async () => {
    const data = await fixture();
    let photos = 0;
    const { blob, missing } = await buildJsonExportBlob(data, {}, () => photos++);
    const payload = JSON.parse(await blob.text());

    // What the previous in-memory exporter built: each photo as its FileReader data
    // URL, unavailable photos left out, checklist item photos included.
    const url = (text: string, type = 'image/jpeg') => media.blobToDataUrl(new Blob([text], { type }));
    const expected = {
      areas: data.areas,
      panels: [],
      assets: [
        { ...data.assets[0], images: [await url('gallery-1'), await url('video-1', 'video/mp4')], namedPhotos: { Nameplate: [await url('nameplate-1')] } },
        { ...data.assets[1], images: [] },
      ],
      settings: [
        { id: 'checklistItems', value: [{ ...(data.settings[0].value as any[])[0], images: [await url('checklist-1')] }] },
        data.settings[1],
      ],
    };
    expect(payload.data).toEqual(expected);
    expect(isJsonExportPayload(payload)).toBe(true);
    expect(payload).toMatchObject({ appName: 'blueprint', version: 1 });
    expect(typeof payload.exportedAt).toBe('string');
    expect(blob.type).toBe('application/json');
    expect(missing).toBe(1);
    expect(photos).toBe(5); // 4 written + 1 unavailable: every entry reports progress
  });

  it('round-trips through the low-memory reader and Replace All import path into a fresh database', async () => {
    const { blob } = await buildJsonExportBlob(await fixture());
    const payload = await readJsonExportFile(blob, { chunkBytes: 7 }); // tiny chunks: every boundary case
    stores.clear();
    const imported = await _deserializeEntityMedia(payload.data.assets[0]);
    const { images, slots } = await media.loadEntityMedia(imported);
    expect(await Promise.all(images.map(i => i.blob!.text()))).toEqual(['gallery-1', 'video-1']);
    expect(images.map(i => i.mimeType)).toEqual(['image/jpeg', 'video/mp4']);
    expect(await slots[0][1][0].blob!.text()).toBe('nameplate-1');
  });

  it('adds the scope tag for "Selected items" exports and omits stores that were not passed', async () => {
    const { blob } = await buildJsonExportBlob({ areas: [{ id: 'A1' }] }, { scope: { roots: [{ store: 'areas', id: 'A1', name: 'Area 1' }] } });
    const payload = JSON.parse(await blob.text());
    expect(payload.scope).toEqual({ roots: [{ store: 'areas', id: 'A1', name: 'Area 1' }] });
    expect(Object.keys(payload.data)).toEqual(['areas']);
  });

  it('forEachMediaRecord visits entity rows and checklist items, not other settings', async () => {
    const visited: string[] = [];
    forEachMediaRecord(await fixture(), (record, store) => visited.push(`${store}:${record.id}`));
    expect(visited).toEqual(['areas:A1', 'assets:r1', 'assets:r2', 'settings:c1']);
  });

  it('isJsonExportPayload rejects files that are not Blueprint exports', () => {
    expect(isJsonExportPayload(null)).toBe(false);
    expect(isJsonExportPayload({ appName: 'other', version: 1, data: {} })).toBe(false);
    expect(isJsonExportPayload({ appName: 'blueprint', data: {} })).toBe(false);
    expect(isJsonExportPayload({ appName: 'blueprint', version: 1, data: null })).toBe(false);
  });
});

describe('lazy photos from the low-memory JSON reader', () => {
  /** A lazy entry exactly as json-export-reader.ts builds one: base64 TEXT in a Blob. */
  const lazy = (text: string, mimeType = 'image/jpeg') =>
    ({ blob: new Blob([btoa(text)]), mimeType, size: text.length, base64: true as const });
  const bytesOf = (n: number) => String.fromCharCode(...Array.from({ length: n }, (_, i) => (i * 41 + 5) % 256));

  it('decodeBase64Blob matches base64ToBlob across slice boundaries and rejects bad slice sizes', async () => {
    for (let size = 0; size <= 13; size++) {
      const text = bytesOf(size);
      const decoded = await media.decodeBase64Blob(new Blob([btoa(text)]), 'image/png', 4); // 4 chars = 3 bytes per slice
      expect(decoded.type).toBe('image/png');
      expect(new Uint8Array(await decoded.arrayBuffer()), `size ${size}`)
        .toEqual(new Uint8Array(await media.base64ToBlob(`data:image/png;base64,${btoa(text)}`).blob.arrayBuffer()));
    }
    await expect(media.decodeBase64Blob(new Blob(['AAAA']), 'image/png', 6)).rejects.toThrow(/multiple of 4/);
  });

  it('base64 size helpers give exact decoded sizes', () => {
    for (let size = 0; size <= 7; size++) {
      const b64 = btoa(bytesOf(size));
      expect(media.base64DecodedSize(b64.length, media.base64Padding(b64))).toBe(size);
      expect(media.dataUrlDecodedSize(`data:image/png;base64,${b64}`)).toBe(size);
    }
  });

  it('inlineEntryToBlob is the one decoder for strings, embedded Blobs and lazy entries', async () => {
    const fromString = await media.inlineEntryToBlob(`data:image/png;base64,${btoa('png')}`);
    expect([fromString.mimeType, await fromString.blob.text()]).toEqual(['image/png', 'png']);
    const embedded = jpeg('emb');
    expect((await media.inlineEntryToBlob({ blob: embedded })).blob).toBe(embedded);          // as-is by default
    const detached = await media.inlineEntryToBlob({ blob: embedded }, true);
    expect(detached.blob).not.toBe(embedded);                                                 // fresh copy for storing
    expect(await detached.blob.text()).toBe('emb');
    const fromLazy = await media.inlineEntryToBlob(lazy('lazy-bytes', 'video/mp4'));
    expect([fromLazy.mimeType, await fromLazy.blob.text()]).toEqual(['video/mp4', 'lazy-bytes']);
  });

  it('readMediaForExport decodes lazy entries instead of passing base64 text off as photo bytes', async () => {
    const [item] = await media.readMediaForExport([lazy('real-bytes')]);
    expect(await item.blob!.text()).toBe('real-bytes');
    expect(item.size).toBe(10);
  });

  it('importInlineMedia stores a lazy photo, and an unreadable one becomes a damaged ref', async () => {
    const ok = await media.importInlineMedia(lazy('stored-bytes'));
    const [row] = await media.loadMedia([media.toMediaRef(ok)]);
    expect(await row.blob!.text()).toBe('stored-bytes');
    const bad = await media.importInlineMedia({ blob: new Blob(['@@not base64@@']), mimeType: 'image/jpeg', base64: true });
    expect(bad.damaged).toBe(true);
  });

  it('estimateMediaBytes counts lazy entries at their decoded size, not their base64 length', () => {
    expect(estimateMediaBytes([{ images: [lazy('123456789')] }])).toBe(9);
  });

  it('mediaFingerprint compares by type and size, drops damaged entries, and fails safe on unknown sizes', () => {
    const ref = { mediaId: 'm', mimeType: 'image/jpeg', size: 9 };
    expect(media.mediaFingerprint(ref)).toBe('image/jpeg:9');
    expect(media.mediaFingerprint(lazy('123456789'))).toBe('image/jpeg:9');
    expect(media.mediaFingerprint(`data:image/jpeg;base64,${btoa('123456789')}`)).toBe('image/jpeg:9');
    expect(media.mediaFingerprint({ ...ref, damaged: true })).toBeNull();
    expect(media.mediaFingerprint('not media')).toBeNull();
    const unknown = { mediaId: 'm', mimeType: 'image/jpeg' };
    expect(media.mediaFingerprint(unknown)).not.toBe(media.mediaFingerprint(unknown)); // never matches, even itself
  });

  it('merge treats a lazy photo of the same type and size as the existing photo', async () => {
    const existing = { id: 'e', name: 'Pump', images: [{ mediaId: 'm', mimeType: 'image/jpeg', size: 9 }] };
    expect(_isSameAsExisting({ id: 'i', name: 'Pump', images: [lazy('123456789')] }, existing)).toBe(true);
    expect(_isSameAsExisting({ id: 'i', name: 'Pump', images: [lazy('12345678')] }, existing)).toBe(false);
    expect(_isSameAsExisting({ id: 'i', name: 'Pump 2', images: [lazy('123456789')] }, existing)).toBe(false);
    // Existing photo of unknown size: reported as different (a conflict), never silently "same".
    expect(_isSameAsExisting({ id: 'i', name: 'Pump', images: [lazy('123456789')] }, { ...existing, images: [{ mediaId: 'm', mimeType: 'image/jpeg' }] })).toBe(false);
  });

  it('planMediaRestore uses lazy backup photos, so only the photos actually restored get decoded', () => {
    const backupPhoto = lazy('backup');
    const steps = planMediaRestore({ images: [true], slots: {} }, { images: [backupPhoto] });
    expect(steps).toEqual([{ slot: null, index: 0, source: backupPhoto }]);
  });
});

describe('migration of pre-v4 inline media', () => {
  it('moves inline Blobs and base64 into media rows, keeping timestamps', async () => {
    storeOf('assets').set('a1', {
      id: 'a1', updatedAt: 'yesterday',
      images: [{ blob: jpeg('inline-1'), mimeType: 'image/jpeg' }],
      namedPhotos: { Nameplate: 'data:image/jpeg;base64,' + btoa('b64-1') },
    });
    storeOf('assets').set('a2', { id: 'a2', images: [{ blob: new Blob([]), mimeType: 'image/jpeg' }] });

    const progress: number[] = [];
    const result = await migrateInlineMedia(p => progress.push(p.done));
    expect(result).toEqual({ migrated: 3, damaged: 1 });
    expect(progress.at(-1)).toBe(3);

    const a1 = storeOf('assets').get('a1');
    expect(a1.updatedAt).toBe('yesterday');
    expect(media.hasInlineMedia(a1)).toBe(false);
    const { images, slots } = await media.loadEntityMedia(a1);
    expect(await images[0].blob!.text()).toBe('inline-1');
    expect(await slots[0][1][0].blob!.text()).toBe('b64-1');
    expect(storeOf('assets').get('a2').images[0].damaged).toBe(true);

    // Idempotent: a second run finds nothing to do.
    expect(await migrateInlineMedia(() => {})).toEqual({ migrated: 0, damaged: 0 });
  });

  it('after a completed pass, later launches skip the scan', async () => {
    expect(await migrateInlineMedia(() => {})).toEqual({ migrated: 0, damaged: 0 });
    expect(storeOf('settings').get(MEDIA_MIGRATION_DONE_KEY)?.value).toBe(true);
    // Not scanned again (records are never written inline any more).
    storeOf('assets').set('late', { id: 'late', images: [{ blob: jpeg('late'), mimeType: 'image/jpeg' }] });
    expect(await migrateInlineMedia(() => {})).toEqual({ migrated: 0, damaged: 0 });
    // Clearing settings (Replace All / Clear All) brings the scan back.
    storeOf('settings').delete(MEDIA_MIGRATION_DONE_KEY);
    expect(await migrateInlineMedia(() => {})).toEqual({ migrated: 1, damaged: 0 });
  });

  it('migrates checklist item media in the settings store', async () => {
    storeOf('settings').set('checklistItems', { id: 'checklistItems', value: [{ id: 'c1', label: 'Walkdown', images: [{ blob: jpeg('cl'), mimeType: 'image/jpeg' }] }] });
    await migrateInlineMedia(() => {});
    const [item] = storeOf('settings').get('checklistItems').value;
    expect(media.isMediaRef(item.images[0])).toBe(true);
  });
});

describe('ZIP / Excel export', () => {
  it('_exportMedia writes original bytes with correct names/extensions and reports gaps', async () => {
    const png = await media.saveNewMedia({ blob: new Blob(['png'], { type: 'image/png' }), mimeType: 'image/png' });
    const mov = await stored('mov', 'video/quicktime');
    const files: Record<string, Blob> = {};
    const folder = { file: (name: string, blob: Blob) => { files[name] = blob; } };
    const missing = await _exportMedia({
      images: media.toMediaRefs([png, mov]),
      namedPhotos: { 'Name/plate': [media.toMediaRef(await stored('np')), { mediaId: 'gone', mimeType: 'image/jpeg' }] },
    }, folder);
    expect(Object.keys(files).sort()).toEqual(['1.png', '2.mov', 'Name_plate-1.jpg']);
    expect(await files['1.png'].text()).toBe('png');
    expect(missing).toBe(1);
  });

  it('estimates ZIP size from ref sizes without loading media', () => {
    expect(estimateMediaBytes([
      { images: [{ mediaId: 'a', mimeType: 'image/jpeg', size: 1000 }, { mediaId: 'b', mimeType: 'image/jpeg', size: 5, damaged: true }] },
    ])).toBe(1000);
  });

  it('Excel sheets never get media columns, with refs or legacy data', () => {
    const items = [{ id: '1', name: 'Pump', images: [{ mediaId: 'a', mimeType: 'image/jpeg' }], namedPhotos: { X: [] } }];
    expect(getExportHeaders(items as any, 'assets')).not.toContain('images');
    expect(getExportHeaders(items as any, 'assets')).not.toContain('namedPhotos');
    expect(getDefaultHeaders('assets')).not.toContain('images');
  });
});

describe('Excel import', () => {
  it('mergeUpsert keeps the record’s photo refs untouched', async () => {
    const refs = media.toMediaRefs([await stored('keep-me')]);
    storeOf('assets').set('a1', { id: 'a1', name: 'Old', images: refs, namedPhotos: { Nameplate: refs } });
    const stats = { added: 0, updated: 0, errors: 0 } as any;
    await mergeUpsert('assets', { id: 'a1', name: 'New name' }, new Set(['a1']), stats);
    const saved = storeOf('assets').get('a1');
    expect(saved.name).toBe('New name');
    expect(saved.images).toEqual(refs);
    expect(saved.namedPhotos).toEqual({ Nameplate: refs });
  });
});

describe('restore from backup', () => {
  it('pairs each missing photo with the backup photo at the same position', () => {
    const steps = planMediaRestore(
      { images: [false, true], slots: { Nameplate: [true], Other: [true] } },
      { images: ['data:image/jpeg;base64,AA', 'data:image/jpeg;base64,BB'], namedPhotos: { Nameplate: ['data:image/jpeg;base64,CC'] } },
    );
    expect(steps).toEqual([
      { slot: null, index: 1, source: 'data:image/jpeg;base64,BB' },
      { slot: 'Nameplate', index: 0, source: 'data:image/jpeg;base64,CC' },
    ]);
  });

  it('ignores backups without data at that position', () => {
    expect(planMediaRestore({ images: [true], slots: {} }, { images: [] })).toEqual([]);
  });
});

describe('orphan media cleanup', () => {
  it('findOrphanMediaIds keeps referenced and recent rows', () => {
    const now = Date.parse('2026-10-03T12:00:00Z');
    const old = new Date(now - ORPHAN_GRACE_MS - 1).toISOString();
    const recent = new Date(now - 1000).toISOString();
    const rows = [{ id: 'ref', createdAt: old }, { id: 'orphan', createdAt: old }, { id: 'fresh', createdAt: recent }];
    expect(findOrphanMediaIds(rows, new Set(['ref']), now)).toEqual(['orphan']);
  });

  it('collectOrphanMedia deletes only unreferenced old rows', async () => {
    const kept = await stored('kept');
    const orphan = await stored('orphan');
    storeOf('media').get(kept.mediaId).createdAt = '2000-01-01T00:00:00Z';
    storeOf('media').get(orphan.mediaId).createdAt = '2000-01-01T00:00:00Z';
    storeOf('assets').set('a1', { id: 'a1', images: [media.toMediaRef(kept)] });
    expect(await collectOrphanMedia()).toBe(1);
    expect(storeOf('media').has(kept.mediaId)).toBe(true);
    expect(storeOf('media').has(orphan.mediaId)).toBe(false);
  });

  it('collectOrphanMediaIfDue sweeps at most once per grace period', async () => {
    const orphan = await stored('orphan');
    storeOf('media').get(orphan.mediaId).createdAt = '2000-01-01T00:00:00Z';
    const t = Date.parse('2026-06-01T00:00:00Z');
    expect(await collectOrphanMediaIfDue(t)).toBe(1);
    const again = await stored('orphan-2');
    storeOf('media').get(again.mediaId).createdAt = '2000-01-01T00:00:00Z';
    expect(await collectOrphanMediaIfDue(t + 60_000)).toBeNull(); // too soon
    expect(await collectOrphanMediaIfDue(t + ORPHAN_GRACE_MS)).toBe(1);
  });
});

// Last in the file: once a Blob write fails, media.ts stores bytes for the rest of the session.
describe('browsers that cannot store Blobs in IndexedDB', () => {
  it('other write errors are not swallowed', async () => {
    const err = new DOMException('Quota exceeded', 'QuotaExceededError');
    const db = await import('./db.js');
    const spy = vi.spyOn(db, 'insert').mockRejectedValueOnce(err);
    await expect(media.saveNewMedia({ blob: jpeg('x'), mimeType: 'image/jpeg' })).rejects.toBe(err);
    spy.mockRestore();
  });

  it('stores the bytes instead and reads them back as the same photo', async () => {
    rejectBlobs = true;
    try {
      const item = await media.saveNewMedia({ blob: jpeg('safari-bytes'), mimeType: 'image/jpeg', thumb: new Blob(['t'], { type: 'image/webp' }) });
      const row = storeOf('media').get(item.mediaId);
      expect(row.blob).toBeUndefined();
      expect(row.bytes).toBeInstanceOf(ArrayBuffer);

      const [loaded] = await media.loadMedia([{ mediaId: item.mediaId, mimeType: 'image/jpeg' }]);
      expect(loaded.missing).toBeFalsy();
      expect(await loaded.blob!.text()).toBe('safari-bytes');
      expect(loaded.blob!.type).toBe('image/jpeg');
      expect(await loaded.thumb!.text()).toBe('t');
    } finally {
      rejectBlobs = false;
    }
  });
});
