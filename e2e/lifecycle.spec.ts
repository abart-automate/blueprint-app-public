import type { Page } from '@playwright/test';
import { test, expect } from './fixtures.js';
import { readRecord, seed } from './helpers/db.js';
import { waitForSwSettled } from './helpers/sw.js';
import { startVersionServer, type VersionServer } from './helpers/version-server.js';
import { syntheticPlant, IDS } from './fixtures/synthetic-plant.js';

/**
 * Phase 3 — app lifecycle: offline use, the service-worker update flow, the app
 * being backgrounded, and the same record open in two tabs. Each test gets a
 * fresh browser context, so no service-worker cache carries between tests.
 */

const POLL = { timeout: 5_000 };
const nameInput = (page: Page) => page.locator('#detail-panel #det-name-input');

async function openArea(page: Page, id: string): Promise<void> {
  await page.locator('.nav-btn[data-page="areas"]').click();
  await page.locator(`.area-card[data-id="${id}"]`).click();
  await expect(nameInput(page)).toBeVisible();
}

test.describe('with the service worker', () => {
  test.use({ serviceWorkers: 'allow' });

  test.beforeEach(async ({ app, seedData }) => {
    await waitForSwSettled(app);
    await seedData(syntheticPlant);
  });

  test('reloads and edits work offline', async ({ app, context }) => {
    await context.setOffline(true);
    await app.reload();
    await expect(app.locator('#offline-bar')).toBeVisible();

    await openArea(app, IDS.area);
    await nameInput(app).fill('Test Area North (edited offline)');
    await expect.poll(async () => (await readRecord(app, 'areas', IDS.area))?.name, POLL).toBe('Test Area North (edited offline)');
  });

});

test.describe('service-worker update', () => {
  test.use({ serviceWorkers: 'allow' });
  let server: VersionServer;
  test.beforeEach(async () => { server = await startVersionServer(); });
  test.afterEach(async () => { await server.close(); });

  /** Loads the app from the version server, ready for an update to be published. */
  async function loadFromServer(page: Page): Promise<void> {
    await page.goto(server.url);
    await waitForSwSettled(page);
    await seed(page, syntheticPlant);
  }

  /** Publishes a new build and has the open tab check for it, as on regaining focus. */
  async function publishNewVersion(page: Page): Promise<void> {
    server.publishNewVersion();
    await page.evaluate(async () => { await (await navigator.serviceWorker.getRegistration())?.update(); });
    await expect(page.locator('#update-banner')).toBeVisible({ timeout: 10_000 });
  }

  test('"Update Now" with an edit not yet saved keeps the edit and reloads once', async ({ page }) => {
    await loadFromServer(page);
    await publishNewVersion(page);
    await openArea(page, IDS.area);
    await nameInput(page).fill('Test Area North (edited before update)');

    const reloaded = page.waitForEvent('load');
    await page.locator('#update-now-btn').click(); // inside the 1.1 s autosave delay
    await reloaded;

    expect((await readRecord(page, 'areas', IDS.area))?.name).toBe('Test Area North (edited before update)');
  });
});

test.describe('service-worker update with HTTP-cached HTML', () => {
  // Regression: GitHub Pages sends HTML with max-age=600. The new worker's
  // precache used to take index.html from the browser's HTTP cache — the
  // previous build's copy — and serve it after "Update Now". That HTML points
  // at the previous build's bundle, which the deploy has deleted: blank app.
  test.use({ serviceWorkers: 'allow' });
  let server: VersionServer;
  test.beforeEach(async () => { server = await startVersionServer({ htmlCacheControl: 'max-age=600' }); });
  test.afterEach(async () => { await server.close(); });

  test('"Update Now" loads the new build, not a blank page', async ({ page }) => {
    // The installed app opens at manifest.json's start_url, index.html.
    await page.goto(server.url + 'index.html');
    await waitForSwSettled(page);
    await seed(page, syntheticPlant);

    server.publishNewVersion();
    await page.evaluate(async () => { await (await navigator.serviceWorker.getRegistration())?.update(); });
    await expect(page.locator('#update-banner')).toBeVisible({ timeout: 10_000 });

    const reloaded = page.waitForEvent('load');
    await page.locator('#update-now-btn').click();
    await reloaded;

    await openArea(page, IDS.area);
    // A later launch is served entirely from the new worker's cache.
    await page.reload();
    await openArea(page, IDS.area);
  });
});

test.describe('without the service worker', () => {
  test.beforeEach(async ({ seedData }) => {
    await seedData(syntheticPlant);
  });

  test('backgrounding the app saves a pending edit right away', async ({ app }) => {
    await openArea(app, IDS.area);
    // Timed inside the page, so a slow test runner can't blur the result: note
    // when the edit happened and when its write committed (db.ts announces
    // every committed write on this channel to other listeners).
    await app.evaluate(() => {
      const w = window as any;
      document.addEventListener('input', () => { w.__editedAt = performance.now(); }, { once: true, capture: true });
      new BroadcastChannel('blueprint-db-writes').onmessage = e => {
        if ((e.data as string[]).includes('areas')) w.__savedAt ??= performance.now();
      };
    });
    await nameInput(app).fill('Test Area North (edited, then app hidden)');
    // What the browser does when the user switches apps or locks the phone.
    await app.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect.poll(async () => (await readRecord(app, 'areas', IDS.area))?.name, POLL)
      .toBe('Test Area North (edited, then app hidden)');
    // Saved before the 1.1 s autosave delay ran out: the hide itself saved it.
    const msAfterEdit = await app.evaluate(() => (window as any).__savedAt - (window as any).__editedAt);
    expect(msAfterEdit).toBeLessThan(1100);
  });

  test.describe('same record open in two tabs', () => {
    // Two pages per test: opening both takes much of the default 30 s on WebKit under a full parallel run.
    test.describe.configure({ timeout: 60_000 });
    const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const addPhoto = (page: Page, name: string) =>
      page.locator('#det-gallery input[type="file"][multiple]').setInputFiles({ name, mimeType: 'image/png', buffer: PNG_1PX });
    const imageCount = async (page: Page) => (await readRecord(page, 'panels', IDS.panel))?.images?.length ?? 0;

    async function openPanel(page: Page): Promise<void> {
      await page.locator('.nav-btn[data-page="panels"]').click();
      await page.locator(`#app-main .card[data-id="${IDS.panel}"]`).click();
      await expect(nameInput(page)).toBeVisible();
    }

    test('edits to different fields in each tab both persist', async ({ app, context }) => {
      const other = await context.newPage();
      await other.goto('/');
      await openPanel(app);
      await openPanel(other);

      await nameInput(app).fill('Test Panel 1 (tab A)');
      await expect.poll(async () => (await readRecord(app, 'panels', IDS.panel))?.name, POLL).toBe('Test Panel 1 (tab A)');
      await other.locator('#detail-panel [data-edit-field="description"]').fill('Edited in tab B');

      await expect.poll(async () => {
        const r = await readRecord(app, 'panels', IDS.panel);
        return { name: r?.name, description: r?.description };
      }, POLL).toEqual({ name: 'Test Panel 1 (tab A)', description: 'Edited in tab B' });
    });

    test('a photo added in each tab: both are kept', async ({ app, context }) => {
      const other = await context.newPage();
      await other.goto('/');
      await openPanel(app);
      await openPanel(other);

      await addPhoto(app, 'tab-a.png');
      await expect.poll(() => imageCount(app), POLL).toBe(1);
      await addPhoto(other, 'tab-b.png');
      await expect.poll(() => imageCount(app), POLL).toBe(2);
    });

    /* Tables (ports, wiring, I/O points) used to be rewritten whole on every
       save, so a save from one tab reverted table rows the other tab changed. */
    async function openAsset(page: Page, id: string): Promise<void> {
      await page.locator('.nav-btn[data-page="assets"]').click();
      await page.locator(`#app-main .card[data-id="${id}"]`).click();
      await expect(nameInput(page)).toBeVisible();
    }
    const hmiPorts = async (page: Page) => (await readRecord(page, 'assets', IDS.hmi))?.networkPorts ?? [];
    const portIp = (page: Page) => page.locator('#det-asset-network-ports-container input[data-key="ipAddress"]').first();

    test('a field saved in one tab keeps a port edit made in the other', async ({ app, context }) => {
      const other = await context.newPage();
      await other.goto('/');
      await openAsset(app, IDS.hmi);
      await openAsset(other, IDS.hmi);

      await portIp(other).fill('192.0.2.11');
      await expect.poll(async () => (await hmiPorts(app))[0]?.ipAddress, POLL).toBe('192.0.2.11');
      await app.locator('#detail-panel [data-edit-field="manufacturer"]').fill('Edited in tab A');

      await expect.poll(async () => {
        const r = await readRecord(app, 'assets', IDS.hmi);
        return { manufacturer: r?.manufacturer, ip: r?.networkPorts?.[0]?.ipAddress };
      }, POLL).toEqual({ manufacturer: 'Edited in tab A', ip: '192.0.2.11' });
    });

    test('a port added in one tab and a port edited in the other are both kept', async ({ app, context }) => {
      const other = await context.newPage();
      await other.goto('/');
      await openAsset(app, IDS.hmi);
      await openAsset(other, IDS.hmi);

      await other.locator('#det-asset-network-ports-container .np-add').click();
      await expect.poll(async () => (await hmiPorts(app)).length, POLL).toBe(2);
      await portIp(app).fill('192.0.2.12');

      await expect.poll(async () => (await hmiPorts(app)).map((p: { portNumber?: number, ipAddress?: string }) => [p.portNumber, p.ipAddress || '']), POLL)
        .toEqual([[1, '192.0.2.12'], [2, '']]);
      await expect(app.locator('#toast')).not.toContainText('another tab');
    });

    test('the same port edited in both tabs: the later edit wins and says so', async ({ app, context }) => {
      const other = await context.newPage();
      await other.goto('/');
      await openAsset(app, IDS.hmi);
      await openAsset(other, IDS.hmi);

      await portIp(other).fill('192.0.2.13');
      await expect.poll(async () => (await hmiPorts(app))[0]?.ipAddress, POLL).toBe('192.0.2.13');
      await portIp(app).fill('192.0.2.14');

      await expect.poll(async () => (await hmiPorts(app))[0]?.ipAddress, POLL).toBe('192.0.2.14');
      await expect(app.locator('#toast')).toContainText('also changed in another tab');
    });

    test('a PLC card field saved in one tab keeps a card port edit made in the other', async ({ app, context }) => {
      const other = await context.newPage();
      await other.goto('/');
      for (const page of [app, other]) {
        await openAsset(page, IDS.rack);
        await page.locator('#detail-panel .rack-slot-row[data-slot-num="0"] .rack-slot-hdr').click();
        await expect(nameInput(page)).toHaveValue('Test CPU');
      }

      await other.locator('#det-network-ports-container input[data-key="ipAddress"]').first().fill('192.0.2.21');
      await expect.poll(async () => (await readRecord(app, 'assets', IDS.rack))?.slots?.[0]?.networkPorts?.[0]?.ipAddress, POLL).toBe('192.0.2.21');
      await app.locator('#detail-panel [data-edit-field="partNumber"]').fill('PN-TAB-A');

      await expect.poll(async () => {
        const slot = (await readRecord(app, 'assets', IDS.rack))?.slots?.[0];
        return { partNumber: slot?.partNumber, ip: slot?.networkPorts?.[0]?.ipAddress };
      }, POLL).toEqual({ partNumber: 'PN-TAB-A', ip: '192.0.2.21' });
    });
  });
});
