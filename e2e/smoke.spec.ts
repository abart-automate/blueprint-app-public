import { test, expect } from './fixtures.js';
import type { Page } from '@playwright/test';
import { readRecord, waitForAppReady } from './helpers/db.js';
import { syntheticPlant, IDS } from './fixtures/synthetic-plant.js';

/**
 * Harness smoke tests: prove the app boots, seeding works, and an autosaved
 * edit lands in IndexedDB and survives a reload. The save-path regression
 * specs (autosave, undo, media, forms, import/export) build on these.
 */

test.describe('boot', () => {
  // Real service-worker registration, as users get it. (With the config's
  // default 'block', Playwright hands index.html's registration script a stub
  // registration whose updatefound has no `installing` worker, which throws —
  // an artifact of blocking, not an app bug.) Each test has its own fresh
  // context, so no SW cache carries over between tests.
  test.use({ serviceWorkers: 'allow' });

  /** Waits until the service worker controls the page and any reload it caused has settled. */
  async function waitForSwSettled(page: Page): Promise<void> {
    await expect.poll(async () => {
      try { return await page.evaluate(() => !!navigator.serviceWorker.controller); }
      catch { return false; } // context destroyed mid-reload — try again
    }, { timeout: 10_000 }).toBe(true);
    await page.waitForLoadState('load');
    await waitForAppReady(page);
  }

  test('boots on an empty database without console errors', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto('/');
    await waitForSwSettled(page);
    await expect(page.locator('#app-main')).not.toContainText('Storage Error');
    expect(errors).toEqual([]);
  });

  test('first visit does not reload the page on its own', async ({ page }) => {
    // Regression: on first install sw.js's activate handler calls
    // clients.claim(), which fires `controllerchange`; index.html used to
    // reload on it unconditionally, discarding anything typed in the first
    // second of a first visit. It now reloads only for a consented update.
    // Count full document loads — framenavigated would also count the app's
    // own same-document hash change to #home on startup.
    let loads = 0;
    page.on('load', () => { loads++; });
    await page.goto('/');
    await waitForSwSettled(page);
    await page.waitForTimeout(500); // give a claim-triggered reload time to start
    expect(loads).toBe(1);
  });
});

test('seeded areas render in the Areas list', async ({ app, seedData }) => {
  await seedData(syntheticPlant);
  await app.locator('.nav-btn[data-page="areas"]').click();
  await expect(app.locator('.area-card')).toHaveCount(2);
  await expect(app.locator(`.area-card[data-id="${IDS.area}"]`)).toContainText('Test Area North');
});

test('a detail-panel edit autosaves to IndexedDB and survives reload', async ({ app, seedData }) => {
  await seedData(syntheticPlant);
  await app.locator('.nav-btn[data-page="areas"]').click();
  await app.locator(`.area-card[data-id="${IDS.area}"]`).click();

  const name = app.locator('#detail-panel [data-edit-field="name"]');
  await name.fill('Test Area North (renamed)');

  // Autosave is debounced (1100ms); poll storage rather than sleeping.
  await expect.poll(async () => (await readRecord(app, 'areas', IDS.area))?.name, { timeout: 5_000 })
    .toBe('Test Area North (renamed)');

  await app.reload();
  await app.locator('.nav-btn[data-page="areas"]').click();
  await expect(app.locator(`.area-card[data-id="${IDS.area}"]`)).toContainText('Test Area North (renamed)');
});
