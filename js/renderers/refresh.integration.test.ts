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
