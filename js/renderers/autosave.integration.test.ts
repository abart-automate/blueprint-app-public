// @vitest-environment happy-dom
/// <reference types="node" />
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Detail-panel autosave timing tests — the races Playwright can't hit
 * deterministically. Real renderDetail() into the real index.html markup
 * (happy-dom), real db.ts over fake-indexeddb. Only setTimeout/clearTimeout
 * are faked (to fire the 1100ms debounce on demand); fake-indexeddb schedules
 * its own work with setImmediate, which stays real.
 *
 * All records are synthetic.
 */
const indexHtml = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8') // vitest runs from the repo root;
document.body.innerHTML = indexHtml.slice(indexHtml.indexOf('<body'), indexHtml.lastIndexOf('</body>'))
  .replace(/^<body[^>]*>/, '')
  .replace(/<script[\s\S]*?<\/script>/g, '');

const { resetDb, fakeImageBlob } = await import('../test/idb-setup.js');
const { upsert, getById } = await import('../db.js');
const stateModule = await import('../state.js');
const { state, initEl } = stateModule;
// `el` is a live `export let` assigned by initEl() — read it via the module, not a destructured copy.
const el = () => stateModule.el;
const { renderDetail, flushOrBlockPendingAutosave, persistDetailMedia, resetAutosaveSession } = await import('./detail.js');

initEl();

const AREA = 'area-test-1';
const PANEL = 'panel-test-1';

/** Opens `type/id` in the detail panel exactly as openDetail() would, minus layout animation. */
async function openInPanel(type: 'areas' | 'panels', id: string): Promise<void> {
  state.detailType = type;
  state.detailId = id;
  await renderDetail();
}

function typeInto(field: string, value: string): void {
  const input = el().detail.querySelector(`[data-edit-field="${field}"]`) as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event('input'));
}

/** Resolves once every IndexedDB request queued so far has settled. */
const idbIdle = () => new Promise(r => setTimeout(r, 0));

/** Calls `hook` synchronously the first time a record is put into `store` (i.e. mid-write). */
function onFirstPut(store: string, hook: () => void): () => void {
  const proto = (globalThis as any).IDBObjectStore.prototype;
  const original = proto.put;
  let fired = false;
  proto.put = function (this: IDBObjectStore, ...args: any[]) {
    const req = original.apply(this, args);
    if (!fired && this.name === store) { fired = true; hook(); }
    return req;
  };
  return () => { proto.put = original; };
}

beforeEach(async () => {
  await resetDb();
  await upsert('areas', { id: AREA, name: 'Test Area North' });
  await upsert('panels', { id: PANEL, name: 'Test Panel 1', areaId: AREA });
});

afterEach(() => {
  resetAutosaveSession(); // no debounce timer may outlive its test
  vi.useRealTimers();
});

describe('autosave pending-state tracking', () => {
  it('an edit typed while a save is mid-write is still tracked as pending (bug #3)', async () => {
    await openInPanel('areas', AREA);
    typeInto('name', 'Test Area North A');

    // Second keystroke lands after the tick built its record but before the write finished.
    const restore = onFirstPut('areas', () => typeInto('name', 'Test Area North AB'));
    try {
      await flushOrBlockPendingAutosave();
    } finally { restore(); }

    const stored = (await getById('areas', AREA))?.name;
    // Either the later keystroke made it to storage, or the app still knows it hasn't.
    expect(stored === 'Test Area North AB' || state.hasPendingAutosave).toBe(true);
  });

  it('flushing while the debounced tick is already running writes one history entry, not two (bug #4)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await openInPanel('areas', AREA);
    typeInto('name', 'Test Area North (edited)');

    vi.advanceTimersByTime(1100);       // debounced tick starts (its read is in flight)
    await flushOrBlockPendingAutosave(); // user navigates away at the same moment
    vi.useRealTimers();
    await idbIdle();
    await flushOrBlockPendingAutosave();

    expect((await getById('areas', AREA))?.name).toBe('Test Area North (edited)');
    expect(state.editHistory.filter(h => h.id === AREA && h.field === 'name')).toHaveLength(1);
  });
});

describe('autosave vs immediate media saves', () => {
  it('a photo added while a field save is in flight keeps both the photo and the field (bug #5)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await openInPanel('panels', PANEL);
    typeInto('name', 'Test Panel 1 (edited)');

    vi.advanceTimersByTime(1100); // field tick starts
    state.detailImages.push({ blob: fakeImageBlob('photo'), mimeType: 'image/png' });
    const media = persistDetailMedia('panels', PANEL); // gallery onAdd fires
    vi.useRealTimers();
    await media;
    await flushOrBlockPendingAutosave();

    const stored = await getById('panels', PANEL);
    expect(stored?.name).toBe('Test Panel 1 (edited)');
    expect(stored?.images).toHaveLength(1);
  });

  it('two quick photo adds both survive, whichever save finishes first (bug #5)', async () => {
    await openInPanel('panels', PANEL);
    state.detailImages.push({ blob: fakeImageBlob('first'), mimeType: 'image/png' });
    const first = persistDetailMedia('panels', PANEL);
    state.detailImages.push({ blob: fakeImageBlob('second'), mimeType: 'image/png' });
    const second = persistDetailMedia('panels', PANEL);
    await Promise.all([first, second]);

    expect((await getById('panels', PANEL))?.images).toHaveLength(2);
    expect(state.detailImages).toHaveLength(2);
  });
});
