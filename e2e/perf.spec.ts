import type { Page, TestInfo } from '@playwright/test';
import { test, expect } from './fixtures.js';
import { readRecord } from './helpers/db.js';
import { largePlant, LARGE_IDS } from './fixtures/large-plant.js';

/**
 * Phase 4 — performance on a large synthetic plant (≈2,900 assets, see
 * fixtures/large-plant.ts). Runs as the `perf` project, alone, after the other
 * projects (npm run test:perf runs it by itself); wall-clock timings from the
 * test runner plus a count of full-store IndexedDB reads (getAll) per step,
 * which is the main thing that grows with data size.
 *
 * PERF_CPU_THROTTLE=4 approximates a mid-range phone (Chromium CPU throttling).
 * Budgets are deliberately loose — they catch regressions of a different
 * magnitude, not noise. Results print as a table and attach to the report.
 */

// Chromium only: CPU throttling (PERF_CPU_THROTTLE) uses the Chrome DevTools Protocol.
test.skip(({ browserName }) => browserName !== 'chromium');
test.describe.configure({ mode: 'serial' });
test.setTimeout(120_000);

const THROTTLE = Number(process.env.PERF_CPU_THROTTLE || 1);
const nameInput = (page: Page) => page.locator('#detail-panel #det-name-input');

/**
 * Waits for a CSS selector with a native querySelector on each animation frame.
 * (locator.waitFor() runs Playwright's selector engine, which on a page with
 * thousands of cards costs hundreds of ms itself and would skew the timings.)
 */
const appears = (page: Page, selector: string) =>
  page.waitForFunction(sel => !!document.querySelector(sel), selector, { polling: 'raf', timeout: 30_000 });

/** Waits (natively, as above) until the detail panel's name field shows `value`. */
const nameIs = (page: Page, value: string) =>
  page.waitForFunction(v => (document.querySelector('#detail-panel #det-name-input') as HTMLInputElement | null)?.value === v,
    value, { polling: 'raf', timeout: 30_000 });

type Row = { step: string, ms: number, getAll: number, budget: number };

/** Counts IDBObjectStore.getAll() calls in the page (installed before any app code runs). */
const COUNT_GETALL = () => {
  const orig = IDBObjectStore.prototype.getAll;
  (window as any).__getAll = 0;
  IDBObjectStore.prototype.getAll = function (...args: any[]) { (window as any).__getAll++; return orig.apply(this, args as any); };
};

async function measure(page: Page, rows: Row[], step: string, budget: number, action: () => Promise<void>): Promise<void> {
  await page.evaluate(() => { (window as any).__getAll = 0; });
  const t0 = performance.now();
  await action();
  const ms = Math.round(performance.now() - t0);
  const getAll = await page.evaluate(() => (window as any).__getAll as number);
  rows.push({ step, ms, getAll, budget });
}

function report(rows: Row[], testInfo: TestInfo): void {
  const table = rows.map(r => `${r.step.padEnd(44)} ${String(r.ms).padStart(6)} ms  ${String(r.getAll).padStart(3)} getAll  (budget ${r.budget} ms)`).join('\n');
  console.log(`\n[${testInfo.project.name}, CPU ×${THROTTLE}]\n${table}\n`);
  void testInfo.attach('perf.txt', { body: table, contentType: 'text/plain' });
  for (const r of rows) expect.soft(r.ms, `${r.step} within budget`).toBeLessThan(r.budget * THROTTLE);
}

test('large plant: common interactions stay responsive', async ({ app, seedData, context }, testInfo) => {
  await context.addInitScript(COUNT_GETALL);
  if (THROTTLE > 1) {
    const cdp = await context.newCDPSession(app);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE });
  }
  const rows: Row[] = [];

  await measure(app, rows, 'seed ≈2,900 assets + reload (setup)', 60_000, () => seedData(largePlant()));
  await measure(app, rows, 'reload until the app responds to input', 3_000, async () => {
    await app.reload();
    await app.waitForFunction(() => !!(window as any).__beforeAppReload, null, { polling: 10 }); // set by wireEvents()
    await app.locator('#app-main > *').first().waitFor();
  });

  // Regression: a nav tap made while the app was still starting used to be dropped.
  await measure(app, rows, 'tap Assets during startup → Assets list', 4_000, async () => {
    await app.reload({ waitUntil: 'commit' });
    await app.locator('.nav-btn[data-page="assets"]').click();
    await appears(app, `#app-main .card[data-id="${LARGE_IDS.fieldDevice}"]`);
  });

  // Regression: a tap while the start page was still rendering let that older
  // render finish last, leaving Home on screen under the "Assets" title.
  await measure(app, rows, 'tap Assets as the start page renders → Assets list', 4_000, async () => {
    await app.reload();
    await app.waitForFunction(() => !!(window as any).__beforeAppReload, null, { polling: 5 }); // handlers wired
    await app.locator('.nav-btn[data-page="assets"]').click();
    await appears(app, `#app-main .card[data-id="${LARGE_IDS.fieldDevice}"]`);
  });

  await measure(app, rows, 'open Assets list (from Panels)', 3_000, async () => {
    await app.locator('.nav-btn[data-page="panels"]').click();
    await appears(app, `#app-main .card[data-id="${LARGE_IDS.panel}"]`);
    await app.locator('.nav-btn[data-page="assets"]').click();
    await appears(app, `#app-main .card[data-id="${LARGE_IDS.fieldDevice}"]`);
  });
  // Cards render in batches as the list scrolls; scrolling to the end must reach every record.
  await measure(app, rows, 'scroll to the end of the Assets list', 5_000, async () => {
    await app.evaluate(async () => {
      for (let i = 0; i < 100 && document.querySelector('.card-list-sentinel'); i++) {
        document.querySelector('.card-list-sentinel')!.scrollIntoView();
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      }
    });
    await expect.poll(() => app.evaluate(() => document.querySelectorAll('#card-list .card').length)).toBe(2880);
    await appears(app, '#app-main .card[data-id="asset-perf-sw-119"]'); // last by name
  });

  await measure(app, rows, 'search Assets (one match)', 1_500, async () => {
    await app.locator('#list-search').fill('Test Field Device 000-00');
    await expect(app.locator('#app-main .card')).toHaveCount(1);
  });
  await measure(app, rows, 'open a field device', 1_500, async () => {
    await app.locator(`#app-main .card[data-id="${LARGE_IDS.fieldDevice}"]`).click();
    await nameIs(app, 'Test Field Device 000-00');
  });
  await measure(app, rows, 'edit name → saved (incl. 1.1 s debounce)', 3_000, async () => {
    await nameInput(app).fill('Test Field Device 000-00 (edited)');
    await expect.poll(async () => (await readRecord(app, 'assets', LARGE_IDS.fieldDevice))?.name, { timeout: 10_000, intervals: [50] })
      .toBe('Test Field Device 000-00 (edited)');
  });

  await app.locator('#list-search').fill('Test PLC Rack 000'); // untimed: a search is measured above
  await measure(app, rows, 'open a PLC rack (12 cards)', 1_500, async () => {
    await app.locator(`#app-main .card[data-id="${LARGE_IDS.rack}"]`).click();
    await nameIs(app, 'Test PLC Rack 000');
  });
  await measure(app, rows, 'open a card in the rack', 1_500, async () => {
    await app.locator('#detail-panel .rack-slot-row[data-slot-num="1"] .rack-slot-hdr').click();
    await nameIs(app, 'Test DI Card 000-1');
  });
  await measure(app, rows, 'back to the rack', 1_500, async () => {
    await app.locator('#detail-panel #det-back').click();
    await nameIs(app, 'Test PLC Rack 000');
  });
  await measure(app, rows, 'move a card down (rewires switch ports)', 2_000, async () => {
    await app.locator('#detail-panel .rack-slot-dn[data-slot-num="1"]').click();
    await expect(app.locator('#detail-panel .rack-slot-row[data-slot-num="2"]')).toContainText('Test DI Card 000-1');
  });

  await app.locator('#list-search').fill('Test Field Device 000-01'); // untimed
  await measure(app, rows, 'delete a field device (scrubs references)', 2_000, async () => {
    await app.locator('#app-main .card-delete-btn[data-id="asset-perf-fd-000-01"]').click();
    await app.locator('#confirm-yes').click();
    await expect(app.locator('#app-main .card[data-id="asset-perf-fd-000-01"]')).toHaveCount(0);
    await expect.poll(async () => !!(await readRecord(app, 'assets', 'asset-perf-fd-000-01')), { intervals: [50] }).toBe(false);
  });

  await measure(app, rows, 'open Areas page (completeness rollups)', 3_000, async () => {
    await app.locator('.nav-btn[data-page="areas"]').click();
    await appears(app, `.area-card[data-id="${LARGE_IDS.area}"]`);
  });
  await measure(app, rows, 'open an area', 1_500, async () => {
    await app.locator(`.area-card[data-id="${LARGE_IDS.area}"]`).click();
    await nameIs(app, 'Test Area 000');
  });

  report(rows, testInfo);
});
