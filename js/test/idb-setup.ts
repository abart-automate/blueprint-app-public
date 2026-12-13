/**
 * Shared harness for integration tests that need a real IndexedDB API.
 *
 * Usage — at the very top of a test file:
 *
 *   // @vitest-environment happy-dom
 *   import 'fake-indexeddb/auto';
 *   import { resetDb } from './test/idb-setup.js';
 *   beforeEach(resetDb);
 *
 * `fake-indexeddb/auto` installs an in-memory, spec-compliant indexedDB on
 * globalThis, so js/db.ts runs unmodified. Nothing touches disk and nothing
 * leaves the process: all test data is synthetic and lives only for the run.
 *
 * db.ts caches its connection in a module-level `_db` that tests can't
 * reassign, so instead of deleting the database between tests we open it
 * once and clear every store. The in-memory `state` caches are reset too so
 * no record leaks from one test into the next.
 */
import { initDB, clearStore, STORES } from '../db.js';
import { state } from '../state.js';
import type { MediaItem } from '../media.js';

export async function resetDb(): Promise<void> {
  await initDB();
  for (const name of STORES) await clearStore(name);
  state.cache = { partsLibrary: [] };
  state.refs = {};
  state.editHistory = [];
  state.hasPendingAutosave = false;
  state.detailType = null;
  state.detailId = null;
  state.detailSlotNumber = null;
  state.detailStack = [];
  state.detailChanges = {};
  state.detailImages = [];
  state.detailNamedPhotos = {};
}

/** A small, obviously-fake image blob for media tests (never real user content). */
export function fakeImageBlob(tag = 'test'): Blob {
  return new Blob([`fake-image:${tag}`], { type: 'image/png' });
}

/** An in-memory media item as the picker hands it to the detail panel (bytes already stored). */
export function fakeMediaItem(tag = 'test'): MediaItem {
  return { mediaId: `media-${tag}-${crypto.randomUUID()}`, mimeType: 'image/png', blob: fakeImageBlob(tag) };
}
