import type { Page } from '@playwright/test';
import { test, expect } from './fixtures.js';
import { readRecord, seed, type Rec } from './helpers/db.js';
import { syntheticPlant, IDS } from './fixtures/synthetic-plant.js';

/**
 * Detail-panel autosave regressions. Every test makes a field edit and then,
 * INSIDE the 1100ms autosave debounce, does something else that touches the
 * same record or panel. Before the save-queue fix each of these silently
 * dropped the field edit (or the other write). Assertions read IndexedDB
 * directly — the UI can look right while storage is wrong.
 */

const POLL = { timeout: 5_000 };

async function openFromList(page: Page, navPage: string, id: string): Promise<void> {
  await page.locator(`.nav-btn[data-page="${navPage}"]`).click();
  const card = navPage === 'areas' ? page.locator(`.area-card[data-id="${id}"]`) : page.locator(`#app-main .card[data-id="${id}"]`);
  await card.click();
  await expect(page.locator('#detail-panel [data-edit-field="name"]')).toBeVisible();
}

const nameInput = (page: Page) => page.locator('#detail-panel #det-name-input');

test.beforeEach(async ({ seedData }) => {
  await seedData(syntheticPlant);
});

test('drilling into a child card keeps the parent edit made just before', async ({ app }) => {
  await openFromList(app, 'areas', IDS.area);
  // Expand the Panels child section, then edit and immediately drill in.
  await app.locator('#detail-panel .det-section-toggle', { hasText: 'Panels' }).click();
  await nameInput(app).fill('Test Area North (edited)');
  await app.locator(`#detail-panel .child-card-list .card[data-id="${IDS.panel}"]`).click();
  await expect(nameInput(app)).toHaveValue('Test Panel 1'); // the drill-in itself still happened

  await expect.poll(async () => (await readRecord(app, 'areas', IDS.area))?.name, POLL)
    .toBe('Test Area North (edited)');
});

test('drilling into a PLC slot keeps the rack edit made just before', async ({ app }) => {
  await openFromList(app, 'assets', IDS.rack);
  await nameInput(app).fill('Test PLC Rack 1 (edited)');
  await app.locator('#detail-panel .rack-slot-row[data-slot-num="1"] .rack-slot-hdr').click();
  await expect(nameInput(app)).toHaveValue('Test Spare Card'); // the slot detail opened

  await expect.poll(async () => (await readRecord(app, 'assets', IDS.rack))?.name, POLL)
    .toBe('Test PLC Rack 1 (edited)');
});

test('reordering slots keeps the rack edit made just before, and the reorder', async ({ app }) => {
  await openFromList(app, 'assets', IDS.rack);
  await nameInput(app).fill('Test PLC Rack 1 (edited)');
  await app.locator('#detail-panel .rack-slot-dn[data-slot-num="0"]').click();

  await expect.poll(async () => {
    const r = await readRecord(app, 'assets', IDS.rack);
    return { name: r?.name, first: r?.slots?.[0]?.name };
  }, POLL).toEqual({ name: 'Test PLC Rack 1 (edited)', first: 'Test Spare Card' });
});

test('undoing a history entry keeps an unrelated edit made just before', async ({ app }) => {
  // One prior change on the OTHER area, ready to undo.
  await seed(app, {
    settings: [{
      id: 'editHistory',
      value: [{ type: 'areas', id: IDS.area2, field: 'name', prevValue: 'Test Area South (old)', label: 'Test Area South — Name', ts: '2026-01-01T00:00:00.000Z' }],
    } as Rec],
  });
  await openFromList(app, 'areas', IDS.area);
  await nameInput(app).fill('Test Area North (edited)');
  await app.locator('#history-toggle').click();
  await app.locator('#history-panel-list .history-entry-undo').first().click();

  await expect.poll(async () => ({
    north: (await readRecord(app, 'areas', IDS.area))?.name,
    south: (await readRecord(app, 'areas', IDS.area2))?.name,
  }), POLL).toEqual({ north: 'Test Area North (edited)', south: 'Test Area South (old)' });
});

// 1×1 transparent PNG — synthetic, contains no image data of anything.
const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

test('adding a photo right after a field edit keeps both', async ({ app }) => {
  await openFromList(app, 'panels', IDS.panel);
  await nameInput(app).fill('Test Panel 1 (edited)');
  await app.locator('#det-gallery input[type="file"][multiple]') /* "Choose Photo / Video" */.setInputFiles({ name: 'test.png', mimeType: 'image/png', buffer: PNG_1PX });

  await expect.poll(async () => {
    const r = await readRecord(app, 'panels', IDS.panel);
    return { name: r?.name, images: r?.images?.length ?? 0 };
  }, POLL).toEqual({ name: 'Test Panel 1 (edited)', images: 1 });
});
