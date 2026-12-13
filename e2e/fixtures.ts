import { test as base, expect } from '@playwright/test';
import { readAll, seed, waitForAppReady, type Dataset } from './helpers/db.js';
import { findInvariantViolations } from './helpers/invariants.js';

/**
 * Shared test entry point — import { test, expect } from here, not from
 * @playwright/test, so every spec gets:
 *
 *  - `app`: the page, already loaded at '/' on a fresh, empty IndexedDB.
 *  - `seedData(dataset)`: write synthetic records straight into IndexedDB and reload.
 *  - an automatic integrity check after each test (findInvariantViolations).
 *    A test that deliberately leaves the DB inconsistent (e.g. reproducing a
 *    known bug with test.fail()) can opt out with test.use({ checkInvariants: false }).
 */
type Fixtures = {
  app: import('@playwright/test').Page;
  seedData: (data: Dataset) => Promise<void>;
  checkInvariants: boolean;
  _invariantGuard: void;
};

export const test = base.extend<Fixtures>({
  checkInvariants: [true, { option: true }],

  app: async ({ page }, use) => {
    await page.goto('/');
    await waitForAppReady(page);
    await use(page);
  },

  seedData: async ({ app }, use) => {
    await use(data => seed(app, data));
  },

  _invariantGuard: [async ({ page, checkInvariants }, use, testInfo) => {
    await use();
    // Skip when the test never loaded the app, or already failed for another reason.
    if (!checkInvariants || testInfo.status !== testInfo.expectedStatus || page.url() === 'about:blank') return;
    const violations = findInvariantViolations(await readAll(page));
    expect(violations, 'database integrity violations after test').toEqual([]);
  }, { auto: true }],
});

export { expect };
