import type { Page } from '@playwright/test';
import { test, expect } from './fixtures.js';
import { readRecord, readStore, seed, type Rec } from './helpers/db.js';
import { syntheticPlant, IDS } from './fixtures/synthetic-plant.js';

/**
 * Robustness: duplicate submits, whole-database replace, and validation
 * parity between PLC cards and other assets.
 */

const POLL = { timeout: 5_000 };
const nameInput = (page: Page) => page.locator('#detail-panel #det-name-input');

async function openFromList(page: Page, navPage: string, id: string): Promise<void> {
  await page.locator(`.nav-btn[data-page="${navPage}"]`).click();
  const card = navPage === 'areas' ? page.locator(`.area-card[data-id="${id}"]`) : page.locator(`#app-main .card[data-id="${id}"]`);
  await card.click();
  await expect(nameInput(page)).toBeVisible();
}

/** Picks a JSON export file and answers the Merge / Replace All dialog with Replace All. */
async function importReplaceAll(page: Page, data: Record<string, Rec[]>): Promise<void> {
  const payload = { appName: 'blueprint', version: 1, data };
  await page.locator('#import-file-input').setInputFiles({
    name: 'test-import.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(payload)),
  });
  await page.locator('#confirm-yes').click(); // "Replace All"
  await expect(page.locator('#toast')).toContainText('imported');
}

test.beforeEach(async ({ seedData }) => {
  await seedData(syntheticPlant);
});

test('double-clicking Save in Quick Add creates the record once (#10)', async ({ app }) => {
  await app.locator('.nav-btn[data-page="areas"]').click();
  await app.locator('#add-btn').click(); // opens Quick Add with Areas preselected
  await app.locator('#qa-body #f-name').fill('Test Area East');
  await app.locator('#qa-save').dblclick();

  await expect(app.locator('#qa-modal')).not.toHaveClass(/open/);
  await expect.poll(async () => (await readStore(app, 'areas')).filter(a => a.name === 'Test Area East').length, POLL).toBe(1);
});

test.describe('Replace All import (#11)', () => {
  const imported = { areas: [{ id: IDS.area, name: 'Imported Area' }] as Rec[] };

  test('replaces everything, and an edit pending at the time does not reappear afterwards', async ({ app }) => {
    await openFromList(app, 'areas', IDS.area);
    await nameInput(app).fill('Local edit, made just before importing');
    await importReplaceAll(app, imported);

    await app.waitForTimeout(1_500); // past the autosave debounce
    expect(await readStore(app, 'areas')).toEqual([expect.objectContaining({ id: IDS.area, name: 'Imported Area' })]);
    expect(await readStore(app, 'assets')).toEqual([]);
  });

  test('the in-memory undo history is reset to the imported one', async ({ app }) => {
    await seed(app, {
      settings: [{ id: 'editHistory', value: [{ type: 'areas', id: IDS.area2, field: 'name', prevValue: 'Old', label: 'Test Area South — Name', ts: '2026-01-01T00:00:00.000Z' }] } as Rec],
    });
    await expect(app.locator('#history-badge')).toBeVisible();
    await importReplaceAll(app, imported);
    await expect(app.locator('#history-badge')).toBeHidden();
  });

  test('photos the imported data no longer uses are deleted; imported photos are stored and linked', async ({ app }) => {
    // An existing photo row, referenced by the area that the import replaces.
    await seed(app, {
      media: [{ id: 'media-test-old', mimeType: 'image/png', size: 1, createdAt: '2026-01-01T00:00:00.000Z' } as Rec],
      areas: [{ ...syntheticPlant.areas![0], images: [{ mediaId: 'media-test-old', mimeType: 'image/png' }] } as Rec],
    });
    const PNG_1PX_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    await importReplaceAll(app, { areas: [{ id: IDS.area, name: 'Imported Area', images: [PNG_1PX_DATA_URL] } as Rec] });

    const media = await readStore(app, 'media');
    expect(media.map(m => m.id)).not.toContain('media-test-old');
    const area = await readRecord(app, 'areas', IDS.area);
    expect(area?.images).toHaveLength(1);
    expect(media.map(m => m.id)).toEqual([area!.images[0].mediaId]); // the integrity check also verifies the link
  });
});

test.describe('PLC card IP addresses are checked like any other asset\'s (#8)', () => {
  test('a card cannot take an IP already used by an HMI on the same network', async ({ app }) => {
    await openFromList(app, 'assets', IDS.rack);
    await app.locator('#detail-panel .rack-slot-row[data-slot-num="0"] .rack-slot-hdr').click();
    await expect(nameInput(app)).toHaveValue('Test CPU');
    await app.locator('#det-network-ports-container input[data-key="ipAddress"]').fill('192.0.2.10'); // the HMI's IP

    await expect(app.locator('#toast')).toContainText('already used');
    const rack = await readRecord(app, 'assets', IDS.rack);
    expect(rack?.slots?.[0]?.networkPorts?.[0]?.ipAddress).toBe('192.0.2.20');
  });

  test('an HMI cannot take an IP already used by a PLC card on the same network', async ({ app }) => {
    await openFromList(app, 'assets', IDS.hmi);
    await app.locator('#det-asset-network-ports-container input[data-key="ipAddress"]').fill('192.0.2.20'); // the CPU card's IP

    await expect(app.locator('#toast')).toContainText('already used');
    const hmi = await readRecord(app, 'assets', IDS.hmi);
    expect(hmi?.networkPorts?.[0]?.ipAddress).toBe('192.0.2.10');
  });
});
