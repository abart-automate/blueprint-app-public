// @vitest-environment happy-dom
/// <reference types="node" />
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Screen refresh: re-renders keep what the user arranged (open sections,
 * scroll, focus, list search/filter) and single-record changes patch only the
 * DOM that shows that record. Real renderers into the real index.html markup
 * (happy-dom), real db.ts over fake-indexeddb. All records are synthetic.
 */
const indexHtml = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
document.body.innerHTML = indexHtml.slice(indexHtml.indexOf('<body'), indexHtml.lastIndexOf('</body>'))
  .replace(/^<body[^>]*>/, '')
  .replace(/<script[\s\S]*?<\/script>/g, '');

const { resetDb } = await import('../test/idb-setup.js');
const { upsert } = await import('../db.js');
const stateModule = await import('../state.js');
const { state, initEl } = stateModule;
const el = () => stateModule.el;
const { renderDetail } = await import('./detail.js');
const { _resetViewState } = await import('../view-state.js');
const { refreshViews, renderPage } = await import('../app.js');

initEl();

const AREA = 'area-r-1';
const PANEL = 'panel-r-1';

async function openInPanel(type: 'areas' | 'panels', id: string): Promise<void> {
  state.detailType = type;
  state.detailId = id;
  await renderDetail();
}

const section = (key: string) => el().detail.querySelector<HTMLElement>(`.det-collapsible[data-section-key="${key}"]`)!;
const isOpen = (key: string) => section(key).querySelector('.det-section-toggle')!.getAttribute('aria-expanded') === 'true';
const toggle = (key: string) => section(key).querySelector<HTMLElement>('.det-section-toggle')!.click();

beforeEach(async () => {
  await resetDb();
  _resetViewState();
  await upsert('areas', { id: AREA, name: 'Synthetic Area' });
  await upsert('areas', { id: 'area-r-2', name: 'Other Area' });
  await upsert('panels', { id: PANEL, name: 'Synthetic Panel', areaId: AREA });
});

describe('detail sections keep their open/closed state', () => {
  it('a section the user opened stays open across a re-render of the same record', async () => {
    await openInPanel('areas', AREA);
    expect(isOpen('child:panels')).toBe(false);
    toggle('child:panels');
    expect(isOpen('child:panels')).toBe(true);

    await renderDetail();
    expect(isOpen('child:panels')).toBe(true);
  });

  it('a section open by default that the user closed stays closed', async () => {
    await openInPanel('panels', PANEL);
    expect(isOpen('Other Media')).toBe(true);
    toggle('Other Media');
    await renderDetail();
    expect(isOpen('Other Media')).toBe(false);
  });

  it('another record starts from the defaults; the first keeps its choices when shown again', async () => {
    await openInPanel('areas', AREA);
    toggle('child:panels');
    await openInPanel('areas', 'area-r-2');
    expect(isOpen('child:panels')).toBe(false);
    await openInPanel('areas', AREA);
    expect(isOpen('child:panels')).toBe(true);
  });

  it('the section key stays the same when the child count in its title changes', async () => {
    await openInPanel('areas', AREA);
    toggle('child:panels');
    await upsert('panels', { id: 'panel-r-2', name: 'Second Panel', areaId: AREA });
    await renderDetail();
    expect(section('child:panels').textContent).toContain('Panels (2)');
    expect(isOpen('child:panels')).toBe(true);
  });
});

describe('detail re-render keeps the user\'s place', () => {
  it('the focused text field keeps focus and caret across a re-render of the same record', async () => {
    await openInPanel('areas', AREA);
    const input = el().detail.querySelector<HTMLInputElement>('[data-edit-field="name"]')!;
    input.focus();
    input.setSelectionRange(3, 5);

    await renderDetail();
    const after = el().detail.querySelector<HTMLInputElement>('[data-edit-field="name"]')!;
    expect(after).not.toBe(input);            // really re-rendered
    expect(document.activeElement).toBe(after);
    expect([after.selectionStart, after.selectionEnd]).toEqual([3, 5]);
  });

  it('a different record does not take over the previous record\'s focus', async () => {
    await openInPanel('areas', AREA);
    el().detail.querySelector<HTMLInputElement>('[data-edit-field="name"]')!.focus();
    await openInPanel('areas', 'area-r-2');
    expect(document.activeElement?.closest('#detail-panel')).toBeNull();
  });
});

describe('list refresh patches one card', () => {
  const cards = () => [...el().main.querySelectorAll<HTMLElement>('#card-list .card')];
  const names = () => cards().map(c => c.dataset.id);

  beforeEach(async () => {
    for (const [id, name] of [['p-b', 'Bravo'], ['p-d', 'Delta'], ['p-f', 'Foxtrot']]) {
      await upsert('panels', { id, name, areaId: AREA });
    }
    state.page = 'panels';
    await renderPage();
  });

  it('a new record\'s card is inserted in name order; the other cards are the same nodes', async () => {
    const before = cards();
    const saved = await upsert('panels', { id: 'p-c', name: 'Charlie', areaId: AREA });
    await refreshViews({ type: 'panels', id: saved.id as string });

    expect(names()).toEqual(['p-b', 'p-c', 'p-d', 'p-f', PANEL]);
    for (const card of before) expect(card.isConnected).toBe(true);
  });

  it('an edit that renames a record moves only its card', async () => {
    const delta = cards().find(c => c.dataset.id === 'p-d')!;
    await upsert('panels', { id: 'p-d', name: 'Alpha', areaId: AREA });
    await refreshViews({ type: 'panels', id: 'p-d' });
    expect(names()[0]).toBe('p-d');
    expect(delta.isConnected).toBe(false); // that one card was rebuilt
  });

  it('the search stays applied: a new record that does not match gets no card', async () => {
    const search = el().main.querySelector<HTMLInputElement>('#list-search')!;
    search.value = 'o'; // Bravo, Foxtrot
    search.dispatchEvent(new Event('input'));
    await upsert('panels', { id: 'p-x', name: 'Xray', areaId: AREA });
    await refreshViews({ type: 'panels', id: 'p-x' });
    expect(search.value).toBe('o');
    expect(names()).toEqual(['p-b', 'p-f']);
  });

  it('reveal clears a search that hides the new record, then flashes its card', async () => {
    const search = el().main.querySelector<HTMLInputElement>('#list-search')!;
    search.value = 'Bravo';
    search.dispatchEvent(new Event('input'));
    await upsert('panels', { id: 'p-e', name: 'Echo', areaId: AREA });
    const revealed = await refreshViews({ type: 'panels', id: 'p-e' }, { reveal: true });
    expect(revealed).toBe(true);
    expect(search.value).toBe('');
    expect(cards().find(c => c.dataset.id === 'p-e')!.classList.contains('card-flash')).toBe(true);
  });

  it('re-rendering the list does not pile up listeners on #app-main', async () => {
    const live: Array<AbortSignal | undefined> = [];
    const main = el().main;
    const original = main.addEventListener;
    main.addEventListener = function (this: HTMLElement, type: string, fn: any, opts?: any) {
      if (type === 'chip-change') live.push(opts?.signal);
      return original.call(this, type, fn, opts);
    } as typeof main.addEventListener;
    try {
      for (let i = 0; i < 5; i++) await renderPage();
    } finally {
      main.addEventListener = original;
    }
    expect(live).toHaveLength(5);
    expect(live.filter(sig => !sig?.aborted)).toHaveLength(1);
  });
});

describe('a child change patches only its section of the open panel', () => {
  it('a new child appears in its section; the rest of the panel and the pending edit are untouched', async () => {
    await openInPanel('areas', AREA);
    toggle('child:panels');
    const nameInput = el().detail.querySelector<HTMLInputElement>('[data-edit-field="name"]')!;
    nameInput.value = 'Synthetic Area (typing)';
    nameInput.dispatchEvent(new Event('input'));
    expect(state.hasPendingAutosave).toBe(true);

    const saved = await upsert('panels', { id: 'panel-r-new', name: 'New Panel', areaId: AREA });
    const revealed = await refreshViews({ type: 'panels', id: saved.id as string }, { reveal: true });

    expect(revealed).toBe(true);
    expect(nameInput.isConnected).toBe(true);                  // panel not rebuilt
    expect(state.detailChanges.name).toBe('Synthetic Area (typing)');
    expect(state.hasPendingAutosave).toBe(true);               // still pending, not flushed or dropped
    expect(section('child:panels').textContent).toContain('Panels (2)');
    const card = section('child:panels').querySelector<HTMLElement>('.card[data-id="panel-r-new"]')!;
    expect(card.classList.contains('card-flash')).toBe(true);
    expect(isOpen('child:panels')).toBe(true);
  });

  it('a patched child card still opens on click (delegated)', async () => {
    await openInPanel('areas', AREA);
    await upsert('panels', { id: 'panel-r-new', name: 'New Panel', areaId: AREA });
    await refreshViews({ type: 'panels', id: 'panel-r-new' });
    section('child:panels').querySelector<HTMLElement>('.card[data-id="panel-r-new"]')!.click();
    await new Promise(r => setTimeout(r, 50));
    await expect.poll(() => state.detailId).toBe('panel-r-new');
  });
});
