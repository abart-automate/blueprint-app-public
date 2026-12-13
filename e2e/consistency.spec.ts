import type { Page } from '@playwright/test';
import { test, expect } from './fixtures.js';
import { readRecord, readStore, seed, type Rec } from './helpers/db.js';
import { syntheticPlant, IDS } from './fixtures/synthetic-plant.js';

/**
 * Cross-record consistency: changes that must ripple to OTHER records
 * (panel area → its assets, slot reorder → switch ports wired to a card,
 * delete → every reference to the deleted record, undo → the right card).
 * The automatic integrity check (fixtures.ts) runs after each test as well.
 */

const POLL = { timeout: 5_000 };
const nameInput = (page: Page) => page.locator('#detail-panel #det-name-input');

async function goTo(page: Page, navPage: string): Promise<void> {
  await page.locator(`.nav-btn[data-page="${navPage}"]`).click();
}

async function openFromList(page: Page, navPage: string, id: string): Promise<void> {
  await goTo(page, navPage);
  const card = navPage === 'areas' ? page.locator(`.area-card[data-id="${id}"]`) : page.locator(`#app-main .card[data-id="${id}"]`);
  await card.click();
  await expect(nameInput(page)).toBeVisible();
}

async function deleteFromList(page: Page, navPage: string, id: string): Promise<void> {
  await goTo(page, navPage);
  const btn = navPage === 'areas'
    ? page.locator(`.area-card-delete[data-id="${id}"]`)
    : page.locator(`#app-main .card-delete-btn[data-id="${id}"]`);
  await btn.click();
  await page.locator('#confirm-yes').click();
  await expect(page.locator('#confirm-backdrop')).not.toHaveClass(/open/);
}

const slotNames = async (page: Page) => (await readRecord(page, 'assets', IDS.rack))?.slots?.map((s: any) => s.name);
const switchPort = async (page: Page) => (await readRecord(page, 'assets', IDS.switch))?.switchPorts?.[0];

test.beforeEach(async ({ seedData }) => {
  await seedData(syntheticPlant);
});

test.describe('panel area cascade (#7)', () => {
  test('changing a panel\'s area in the detail panel moves its assets too', async ({ app }) => {
    await openFromList(app, 'panels', IDS.panel);
    await app.locator('#detail-panel [data-edit-field="areaId"]').selectOption(IDS.area2);

    await expect.poll(async () => (await readStore(app, 'assets')).map(a => a.areaId), POLL)
      .toEqual([IDS.area2, IDS.area2, IDS.area2]);
    expect((await readRecord(app, 'panels', IDS.panel))?.areaId).toBe(IDS.area2);
  });

  test('undoing a panel area change moves its assets back', async ({ app }) => {
    await openFromList(app, 'panels', IDS.panel);
    await app.locator('#detail-panel [data-edit-field="areaId"]').selectOption(IDS.area2);
    await expect.poll(async () => (await readRecord(app, 'panels', IDS.panel))?.areaId, POLL).toBe(IDS.area2);

    await app.locator('#history-toggle').click();
    await app.locator('#history-panel-list .history-entry-undo').first().click();

    await expect.poll(async () => (await readStore(app, 'assets')).map(a => a.areaId), POLL)
      .toEqual([IDS.area, IDS.area, IDS.area]);
  });
});

test.describe('PLC slot identity (#9)', () => {
  test('undoing a slot edit after reordering restores the edited card, not whichever card moved into its place', async ({ app }) => {
    await openFromList(app, 'assets', IDS.rack);
    await app.locator('#detail-panel .rack-slot-row[data-slot-num="1"] .rack-slot-hdr').click();
    await nameInput(app).fill('Test Spare Card (edited)');
    await expect.poll(() => slotNames(app), POLL).toEqual(['Test CPU', 'Test Spare Card (edited)']);

    await app.locator('#detail-panel #det-back').click();
    await app.locator('#detail-panel .rack-slot-up[data-slot-num="1"]').click();
    await expect.poll(() => slotNames(app), POLL).toEqual(['Test Spare Card (edited)', 'Test CPU']);

    await app.locator('#history-toggle').click();
    await app.locator('#history-panel-list .history-entry-undo').first().click();
    await expect.poll(() => slotNames(app), POLL).toEqual(['Test Spare Card', 'Test CPU']);
  });

  test('a switch port wired to a card follows that card when slots are reordered', async ({ app }) => {
    await openFromList(app, 'assets', IDS.rack);
    await app.locator('#detail-panel .rack-slot-dn[data-slot-num="0"]').click();
    await expect.poll(() => slotNames(app), POLL).toEqual(['Test Spare Card', 'Test CPU']);
    expect(await switchPort(app)).toMatchObject({ assetId: IDS.rack, slotNumber: 1 });
  });

  test('a switch port wired to a deleted card is unwired', async ({ app }) => {
    await openFromList(app, 'assets', IDS.rack);
    await app.locator('#detail-panel .rack-slot-clear[data-slot-num="0"]').click();
    await app.locator('#confirm-yes').click();
    await expect.poll(() => slotNames(app), POLL).toEqual(['Test Spare Card']);
    expect(await switchPort(app)).toMatchObject({ assetId: '', slotNumber: null });
  });
});

test.describe('delete leaves no stale references (#12)', () => {
  test('deleting a network unlinks it from network ports, switch VLANs and switch ports', async ({ app }) => {
    await deleteFromList(app, 'networks', IDS.network);
    await expect.poll(async () => (await readRecord(app, 'assets', IDS.hmi))?.networkPorts?.[0]?.networkId, POLL).toBe('');
    const sw = await readRecord(app, 'assets', IDS.switch);
    expect(sw?.switchNetworks).toEqual([]);
    expect(sw?.switchPorts?.[0]?.networkId).toBe('');
  });

  test('deleting a power supply clears it from networks that reference it', async ({ app }) => {
    await deleteFromList(app, 'power', IDS.power);
    await expect.poll(async () => (await readRecord(app, 'networks', IDS.network))?.powerId, POLL).toBe('');
  });

  test('deleting a record removes its entries from the undo history', async ({ app }) => {
    await seed(app, {
      settings: [{
        id: 'editHistory',
        value: [{ type: 'areas', id: IDS.area2, field: 'name', prevValue: 'Old', label: 'Test Area South — Name', ts: '2026-01-01T00:00:00.000Z' }],
      } as Rec],
    });
    await deleteFromList(app, 'areas', IDS.area2);
    await expect(app.locator('#history-badge')).toBeHidden();
    await expect.poll(async () => (await readRecord(app, 'settings', 'editHistory'))?.value, POLL).toEqual([]);
  });

  test('undoing an entry whose record no longer exists says so and drops the entry', async ({ app }) => {
    await seed(app, {
      settings: [{
        id: 'editHistory',
        value: [{ type: 'areas', id: 'area-gone', field: 'name', prevValue: 'Old', label: 'Gone — Name', ts: '2026-01-01T00:00:00.000Z' }],
      } as Rec],
    });
    await app.locator('#history-toggle').click();
    await app.locator('#history-panel-list .history-entry-undo').first().click();
    await expect(app.locator('#toast')).toContainText('no longer exists');
    await expect.poll(async () => (await readRecord(app, 'settings', 'editHistory'))?.value, POLL).toEqual([]);
  });
});
