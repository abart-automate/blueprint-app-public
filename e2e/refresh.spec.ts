import { test, expect } from './fixtures.js';
import type { Page } from '@playwright/test';
import { networkPlant, NET } from './fixtures/network-plant.js';
import { syntheticPlant, IDS } from './fixtures/synthetic-plant.js';
import { goTo, openFromList } from './helpers/nav.js';
import { readRecord, type Dataset } from './helpers/db.js';

/**
 * Screen refresh: saving and re-rendering keeps what the user arranged on
 * screen (open sections, scroll, search, filter, focus), and new records show
 * up where the user is looking. All data is synthetic (see fixtures/).
 */

const detail = (page: Page) => page.locator('#detail-panel');
const field = (page: Page, key: string) => detail(page).locator(`[data-edit-field="${key}"]`);
const sectionToggle = (page: Page, key: string) =>
  detail(page).locator(`.det-collapsible[data-section-key="${key}"] > .det-section-toggle`);
const detailScroll = (page: Page) => detail(page).locator('.det-panel-scroll');
const scrollTopOf = (loc: import('@playwright/test').Locator) => loc.evaluate(e => e.scrollTop);
const main = (page: Page) => page.locator('#app-main');

/** A plant with enough assets that the Assets list scrolls on every viewport. */
const T = '2026-01-01T00:00:00.000Z';
function manyAssetsPlant(n: number): Dataset {
  const pad = (i: number) => String(i).padStart(3, '0');
  return {
    ...syntheticPlant,
    assets: [
      ...(syntheticPlant.assets || []),
      ...Array.from({ length: n }, (_, i) => ({
        id: `asset-many-${pad(i)}`, name: `Test Field Device ${pad(i)}`, assetClass: 'Field Device',
        areaId: IDS.area, panelId: i % 2 ? IDS.panel : '', createdAt: T, updatedAt: T,
      })),
    ],
  };
}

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

  test('the field being edited keeps focus when a network type change re-renders the page', async ({ app }) => {
    await openFromList(app, 'networks', NET.cnet);
    await field(app, 'networkType').focus();
    await field(app, 'networkType').selectOption('DH+');
    await expect(field(app, 'dhChannel')).toBeVisible({ timeout: 3_000 });
    await expect(field(app, 'networkType')).toBeFocused();
  });
});

test.describe('adding a child from the detail panel', () => {
  test.beforeEach(async ({ seedData }) => { await seedData(syntheticPlant); });

  test('keeps open sections and scroll, and shows the new child in its section', async ({ app }) => {
    await openFromList(app, 'panels', IDS.panel);
    await sectionToggle(app, 'child:safety').click();
    await sectionToggle(app, 'Nameplate Data').click();
    // Scroll the panel to the Safety section, as a user would to reach its Add button.
    const addBtn = detail(app).locator('[data-add-child="safety"]');
    await addBtn.scrollIntoViewIfNeeded();
    const before = await scrollTopOf(detailScroll(app));

    await addBtn.click();
    await app.locator('#form-body #f-name').fill('Test Safety Added');
    await app.locator('#form-save').click();

    const safety = detail(app).locator('.det-collapsible[data-section-key="child:safety"]');
    await expect(safety.locator('.card', { hasText: 'Test Safety Added' })).toBeVisible();
    await expect(sectionToggle(app, 'child:safety')).toHaveAttribute('aria-expanded', 'true');
    await expect(sectionToggle(app, 'Nameplate Data')).toHaveAttribute('aria-expanded', 'true');
    expect(Math.abs((await scrollTopOf(detailScroll(app))) - before)).toBeLessThan(80);
  });

  test('the rest of the panel is not rebuilt: a field being typed in keeps its text and is saved', async ({ app }) => {
    await openFromList(app, 'panels', IDS.panel);
    await field(app, 'name').fill('Test Panel 1 (renamed)');
    await field(app, 'name').evaluate(e => e.setAttribute('data-kept', '1'));
    await sectionToggle(app, 'child:safety').click();

    await detail(app).locator('[data-add-child="safety"]').click();
    await app.locator('#form-body #f-name').fill('Test Safety Added');
    await app.locator('#form-save').click();

    await expect(detail(app).locator('.child-card-list .card', { hasText: 'Test Safety Added' })).toHaveClass(/card-flash/);
    await expect(field(app, 'name')).toHaveAttribute('data-kept', '1'); // same input element
    await expect(field(app, 'name')).toHaveValue('Test Panel 1 (renamed)');
    await expect(sectionToggle(app, 'child:safety')).toContainText('Safety Circuits (1)');
    await expect.poll(async () => (await readRecord(app, 'panels', IDS.panel))?.name, { timeout: 5_000 })
      .toBe('Test Panel 1 (renamed)');
  });

  test('Back from a child returns to the parent scrolled where the user left it', async ({ app }) => {
    await openFromList(app, 'panels', IDS.panel);
    await sectionToggle(app, 'child:power').click();
    const child = detail(app).locator(`.child-card-list .card[data-id="${IDS.power}"]`);
    await child.scrollIntoViewIfNeeded();
    const before = await scrollTopOf(detailScroll(app));

    await child.click();
    await expect(field(app, 'name')).toHaveValue('Test Power 1');
    await detail(app).locator('#det-back').click();

    await expect(field(app, 'name')).toHaveValue('Test Panel 1');
    await expect(sectionToggle(app, 'child:power')).toHaveAttribute('aria-expanded', 'true');
    expect(Math.abs((await scrollTopOf(detailScroll(app))) - before)).toBeLessThan(5);
  });
});

test.describe('deleting from the detail panel', () => {
  test.beforeEach(async ({ seedData }) => { await seedData(syntheticPlant); });

  test('deleting a child card keeps its parent open, with the section still open', async ({ app }) => {
    await openFromList(app, 'panels', IDS.panel);
    await sectionToggle(app, 'child:power').click();
    await detail(app).locator(`.child-card-list .card-delete-btn[data-id="${IDS.power}"]`).click();
    await app.locator('#confirm-yes').click();

    await expect(detail(app).locator(`.child-card-list .card[data-id="${IDS.power}"]`)).toHaveCount(0);
    await expect(field(app, 'name')).toHaveValue('Test Panel 1');
    await expect(sectionToggle(app, 'child:power')).toHaveAttribute('aria-expanded', 'true');
  });

  test('deleting the open record from its list card closes the panel (desktop)', async ({ app }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'only desktop shows the list beside an open record');
    await openFromList(app, 'power', IDS.power);
    await app.locator(`#app-main .card-delete-btn[data-id="${IDS.power}"]`).click();
    await app.locator('#confirm-yes').click();

    await expect(app.locator(`#app-main .card[data-id="${IDS.power}"]`)).toHaveCount(0);
    await expect(field(app, 'name')).toHaveCount(0); // placeholder shown instead
  });
});

test.describe('list pages', () => {
  test.beforeEach(async ({ seedData }) => { await seedData(manyAssetsPlant(80)); });

  test('closing a record returns to the list where the user left it', async ({ app }) => {
    await goTo(app, 'assets');
    const card = main(app).locator('.card[data-id="asset-many-060"]');
    await card.scrollIntoViewIfNeeded();
    const before = await scrollTopOf(main(app));
    expect(before).toBeGreaterThan(200);

    await card.click();
    await expect(field(app, 'name')).toHaveValue('Test Field Device 060');
    await detail(app).locator('#det-back').click();

    await expect(main(app).locator('.card[data-id="asset-many-060"]')).toBeVisible();
    expect(Math.abs((await scrollTopOf(main(app))) - before)).toBeLessThan(5);
  });

  test('a refresh keeps the list search and filter chip', async ({ app }) => {
    await goTo(app, 'assets');
    // Asset lists filter by Device Class.
    await main(app).locator('#filter-chips .chip[data-val="Field Device"]').click();
    await main(app).locator('#list-search').fill('Device 06');
    await expect(main(app).locator('.card')).toHaveCount(10); // 060–069

    await main(app).locator('.card[data-id="asset-many-061"]').click();
    await expect(field(app, 'name')).toHaveValue('Test Field Device 061');
    await detail(app).locator('#det-back').click();

    await expect(main(app).locator('#list-search')).toHaveValue('Device 06');
    await expect(main(app).locator('#filter-chips .chip[data-val="Field Device"]')).toHaveClass(/active/);
    await expect(main(app).locator('.card')).toHaveCount(10);
  });

  test('a nav tap starts the page fresh', async ({ app }) => {
    await goTo(app, 'assets');
    await main(app).locator('#list-search').fill('Device 06');
    await goTo(app, 'assets');
    await expect(main(app).locator('#list-search')).toHaveValue('');
  });
});

test.describe('Quick Add', () => {
  test.beforeEach(async ({ seedData }) => { await seedData(manyAssetsPlant(80)); });

  async function quickAddAsset(page: Page, name: string): Promise<void> {
    await page.locator('#add-btn').click();
    await expect(page.locator('#qa-modal')).toHaveClass(/open/);
    await page.locator('#qa-type-bar .qa-type-chip[data-qa-type="assets"]').click();
    await page.locator('#qa-body #f-name').fill(name);
    await page.locator('#qa-body #f-assetClass').selectOption('Field Device');
    await page.locator('#qa-save').click();
  }

  test('the new record appears on the list in place, scrolled to and flashed, without a View prompt', async ({ app }) => {
    await goTo(app, 'assets');
    await main(app).locator('#list-search').fill('Test Field');
    const anchor = main(app).locator('.card[data-id="asset-many-040"]');
    await anchor.scrollIntoViewIfNeeded();
    // Mark every card now on screen: an in-place patch keeps these exact nodes.
    await main(app).evaluate(m => m.querySelectorAll('.card').forEach(c => c.setAttribute('data-kept', '1')));

    await quickAddAsset(app, 'Test Field Device 040b'); // sorts right after 040

    const added = main(app).locator('.card', { hasText: 'Test Field Device 040b' });
    await expect(added).toBeVisible();
    await expect(added).toBeInViewport();
    await expect(added).toHaveClass(/card-flash/);
    await expect(main(app).locator('#list-search')).toHaveValue('Test Field');
    await expect(main(app).locator('.card[data-id="asset-many-040"]')).toHaveAttribute('data-kept', '1');
    await expect(app.locator('#toast')).toContainText('Asset created');
    await expect(app.locator('#toast .toast-action-btn')).toHaveCount(0);
  });

  test('a new area is flashed on the Areas page', async ({ app }) => {
    await goTo(app, 'areas');
    await app.locator('#add-btn').click();
    await app.locator('#qa-body #f-name').fill('Test Area West');
    await app.locator('#qa-save').click();
    const card = main(app).locator('.area-card', { hasText: 'Test Area West' });
    await expect(card).toHaveClass(/card-flash/);
    await expect(app.locator('#toast .toast-action-btn')).toHaveCount(0);
  });

  test('from another page, counts update in place and the toast offers View', async ({ app }) => {
    await goTo(app, 'home');
    await quickAddAsset(app, 'Test Field Device New');
    await expect(app.locator('#toast .toast-action-btn')).toHaveText('View');
    await expect(app.locator('.stat-card[data-nav="assets"] .stat-count')).toHaveText(String(3 + 80 + 1));

    await app.locator('#toast .toast-action-btn').click();
    await expect(field(app, 'name')).toHaveValue('Test Field Device New');
  });
});
