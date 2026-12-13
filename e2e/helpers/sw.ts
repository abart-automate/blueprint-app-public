import { expect, type Page } from '@playwright/test';
import { waitForAppReady } from './db.js';

/** Waits until the service worker controls the page and any reload it caused has settled. */
export async function waitForSwSettled(page: Page): Promise<void> {
  await expect.poll(async () => {
    try { return await page.evaluate(() => !!navigator.serviceWorker.controller); }
    catch { return false; } // context destroyed mid-reload — try again
  }, { timeout: 10_000 }).toBe(true);
  await page.waitForLoadState('load');
  await waitForAppReady(page);
}
