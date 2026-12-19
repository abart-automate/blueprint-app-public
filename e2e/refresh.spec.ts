import { test, expect } from './fixtures.js';
import type { Page } from '@playwright/test';
import { networkPlant, NET } from './fixtures/network-plant.js';
import { openFromList } from './helpers/nav.js';

/**
 * Screen refresh: saving and re-rendering keeps what the user arranged on
 * screen (open sections, scroll, search, filter, focus), and new records show
 * up where the user is looking. All data is synthetic (see fixtures/).
 */

const detail = (page: Page) => page.locator('#detail-panel');
const field = (page: Page, key: string) => detail(page).locator(`[data-edit-field="${key}"]`);
const sectionToggle = (page: Page, key: string) =>
  detail(page).locator(`.det-collapsible[data-section-key="${key}"] > .det-section-toggle`);

test.describe('detail sections', () => {
  test.beforeEach(async ({ seedData }) => { await seedData(networkPlant); });

  test('a section the user opened stays open when a network type change re-renders the page', async ({ app }) => {
    await openFromList(app, 'networks', NET.cnet);
    await sectionToggle(app, 'child:assets').click();
    await expect(sectionToggle(app, 'child:assets')).toHaveAttribute('aria-expanded', 'true');

    await field(app, 'networkType').selectOption('DH+');
    await expect(field(app, 'dhChannel')).toBeVisible({ timeout: 3_000 }); // the re-render happened
    await expect(sectionToggle(app, 'child:assets')).toHaveAttribute('aria-expanded', 'true');
  });
});
