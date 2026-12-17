import { expect, type Page } from '@playwright/test';

/** UI navigation shared by specs: bottom-nav pages, opening and deleting records from a list. */

export const POLL = { timeout: 5_000 };

export const nameInput = (page: Page) => page.locator('#detail-panel #det-name-input');

export async function goTo(page: Page, navPage: string): Promise<void> {
  await page.locator(`.nav-btn[data-page="${navPage}"]`).click();
}

/** Opens a record's detail panel from its list page. */
export async function openFromList(page: Page, navPage: string, id: string): Promise<void> {
  await goTo(page, navPage);
  const card = navPage === 'areas' ? page.locator(`.area-card[data-id="${id}"]`) : page.locator(`#app-main .card[data-id="${id}"]`);
  await card.click();
  await expect(nameInput(page)).toBeVisible();
}

/** Deletes a record with its list card's delete button and confirms the dialog. */
export async function deleteFromList(page: Page, navPage: string, id: string): Promise<void> {
  await goTo(page, navPage);
  const btn = navPage === 'areas'
    ? page.locator(`.area-card-delete[data-id="${id}"]`)
    : page.locator(`#app-main .card-delete-btn[data-id="${id}"]`);
  await btn.click();
  await page.locator('#confirm-yes').click();
  await expect(page.locator('#confirm-backdrop')).not.toHaveClass(/open/);
}
