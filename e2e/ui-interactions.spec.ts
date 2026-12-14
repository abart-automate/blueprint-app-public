import type { Page } from '@playwright/test';
import { test, expect } from './fixtures.js';
import { readRecord } from './helpers/db.js';
import { syntheticPlant, IDS } from './fixtures/synthetic-plant.js';

/**
 * UI interaction regressions found on phones in the field: PLC slot reordering
 * (arrows + drag), the photo viewer's loading sequence, field text colours and
 * the Recent Changes dropdown. Each test names the bug it guards against.
 */

const POLL = { timeout: 5_000 };

/** The synthetic plant with a third card in the PLC rack, so a card can move two places. */
const plantWith3Slots = {
  ...syntheticPlant,
  assets: syntheticPlant.assets!.map(a => a.id !== IDS.rack ? a : {
    ...a,
    slots: [...a.slots, { slotNumber: 2, name: 'Test Third Card', cardType: 'Specialty', terminalWiring: [] }],
  }),
};

const savedSlotNames = async (page: Page) => (await readRecord(page, 'assets', IDS.rack))?.slots?.map((s: any) => s.name);
const shownSlotNames = (page: Page) => page.locator('#detail-panel .rack-slot-row')
  .evaluateAll(rows => rows.map(r => r.querySelector('.sn-det-fields strong')?.textContent));

async function openRack(page: Page): Promise<void> {
  await page.locator('.nav-btn[data-page="assets"]').click();
  await page.locator(`#app-main .card[data-id="${IDS.rack}"]`).click();
  await expect(page.locator('#detail-panel .rack-slot-row')).toHaveCount(3);
}

test.describe('PLC slot reordering', () => {
  test.beforeEach(async ({ seedData }) => { await seedData(plantWith3Slots); });

  test('arrow taps move the row on screen at once, and quick taps follow the card', async ({ app }) => {
    await openRack(app);
    // Two taps in the same task, faster than any save + re-render: tap "down" on the
    // CPU, then "down" again on the row the CPU now shows in. Before, each tap kept
    // its row's index until a re-render, and nothing moved on screen in between.
    const shownAfterFirstTap = await app.evaluate(() => {
      const dn = (n: number) => document.querySelector<HTMLButtonElement>(`#detail-panel .rack-slot-dn[data-slot-num="${n}"]`)!;
      dn(0).click();
      const shown = [...document.querySelectorAll('#detail-panel .rack-slot-row')].map(r => r.querySelector('.sn-det-fields strong')?.textContent);
      dn(1).click();
      return shown;
    });
    expect(shownAfterFirstTap).toEqual(['Test Spare Card', 'Test CPU', 'Test Third Card']);

    const expected = ['Test Spare Card', 'Test Third Card', 'Test CPU'];
    await expect.poll(() => savedSlotNames(app), POLL).toEqual(expected);
    await expect.poll(() => shownSlotNames(app), POLL).toEqual(expected);
    // Labels, indices and the first/last arrow states follow the position.
    await expect(app.locator('#detail-panel .rack-slot-row .sn-det-name')).toHaveText(['Slot 0', 'Slot 1', 'Slot 2']);
    await expect(app.locator('#detail-panel .rack-slot-up[data-slot-num="0"]')).toBeDisabled();
    await expect(app.locator('#detail-panel .rack-slot-dn[data-slot-num="2"]')).toBeDisabled();
  });

  test('the CPU\'s switch port still follows it after a burst of moves', async ({ app }) => {
    await openRack(app);
    await app.evaluate(() => {
      const dn = (n: number) => document.querySelector<HTMLButtonElement>(`#detail-panel .rack-slot-dn[data-slot-num="${n}"]`)!;
      dn(0).click(); dn(1).click();
    });
    await expect.poll(() => savedSlotNames(app), POLL).toEqual(['Test Spare Card', 'Test Third Card', 'Test CPU']);
    expect((await readRecord(app, 'assets', IDS.switch))?.switchPorts?.[0]).toMatchObject({ assetId: IDS.rack, slotNumber: 2 });
  });

  test('a touch drag on the grip reorders and leaves no ghost behind', async ({ app, browserName }) => {
    test.skip(browserName !== 'chromium', 'needs CDP to send a real touch drag');
    await openRack(app);
    const grip = app.locator('#detail-panel .rack-slot-grip[data-slot-num="0"]');
    await grip.scrollIntoViewIfNeeded();
    const g = (await grip.boundingBox())!;
    const target = (await app.locator('#detail-panel .rack-slot-row[data-slot-num="1"]').boundingBox())!;
    const x = g.x + g.width / 2, y0 = g.y + g.height / 2, y1 = target.y + target.height * 0.9;

    // A real touch sequence: without touch-action: none on the grip, the browser
    // turned this into a scroll, cancelled the drag and left the ghost on screen
    // (it stayed there even after navigating away).
    const cdp = await app.context().newCDPSession(app);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: y0 }] });
    for (let i = 1; i <= 10; i++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y0 + (y1 - y0) * i / 10 }] });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

    await expect.poll(() => savedSlotNames(app), POLL).toEqual(['Test Spare Card', 'Test CPU', 'Test Third Card']);
    await expect(app.locator('.rack-slot-ghost, .rack-slot-drop-indicator, .rack-slot-dragging')).toHaveCount(0);
  });

  test('a drag the browser cancels ends cleanly, moving nothing', async ({ app, browserName }) => {
    test.skip(browserName !== 'chromium', 'needs CDP to send a real touch drag');
    await openRack(app);
    const grip = app.locator('#detail-panel .rack-slot-grip[data-slot-num="0"]');
    await grip.scrollIntoViewIfNeeded();
    const g = (await grip.boundingBox())!;
    const cdp = await app.context().newCDPSession(app);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: g.x + 5, y: g.y + 5 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: g.x + 5, y: g.y + 40 }] });
    await expect(app.locator('.rack-slot-ghost')).toHaveCount(1);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });

    await expect(app.locator('.rack-slot-ghost, .rack-slot-drop-indicator, .rack-slot-dragging')).toHaveCount(0);
    await app.locator('.nav-btn[data-page="areas"]').click();
    await expect(app.locator('.rack-slot-ghost')).toHaveCount(0);
    expect(await savedSlotNames(app)).toEqual(['Test CPU', 'Test Spare Card', 'Test Third Card']);
  });
});

test.describe('photo viewer', () => {
  test.beforeEach(async ({ seedData }) => { await seedData(syntheticPlant); });

  /** Opens the test panel and uploads `count` camera-sized JPEGs (slow to decode, as on a phone). */
  async function uploadLargePhotos(app: Page, count: number) {
    await app.locator('.nav-btn[data-page="panels"]').click();
    await app.locator(`#app-main .card[data-id="${IDS.panel}"]`).click();
    const jpeg = await app.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = 4000; c.height = 3000;
      const ctx = c.getContext('2d')!;
      for (let i = 0; i < 400; i++) {
        ctx.fillStyle = `hsl(${i * 37 % 360} 70% 50%)`;
        ctx.fillRect((i * 97) % 4000, (i * 53) % 3000, 300, 200);
      }
      const blob = await new Promise<Blob>(r => c.toBlob(b => r(b!), 'image/jpeg', 0.92));
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(s);
    });
    const buffer = Buffer.from(jpeg, 'base64');
    await app.locator('#det-gallery input[type="file"][multiple]')
      .setInputFiles(Array.from({ length: count }, (_, i) => ({ name: `big-${i}.jpg`, mimeType: 'image/jpeg', buffer })));
    await expect(app.locator('#det-gallery .img-thumb img')).toHaveCount(count, { timeout: 15_000 });
  }

  /**
   * Reproduces a phone's timing, which a desktop CPU hides: a camera original
   * finishes loading only after the viewer has opened (1.5 s late here), then
   * takes seconds to decode (4 s here). PhotoSwipe listens with img.onload.
   */
  async function slowDownImageLoading(app: Page) {
    await app.evaluate(() => {
      const decode = HTMLImageElement.prototype.decode;
      HTMLImageElement.prototype.decode = function () {
        return decode.call(this).then(() => new Promise<void>(r => setTimeout(r, 4000)));
      };
      const onload = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'onload')!;
      Object.defineProperty(HTMLImageElement.prototype, 'onload', {
        configurable: true,
        get() { return onload.get!.call(this); },
        set(fn: ((ev: Event) => void) | null) {
          onload.set!.call(this, fn && function (this: HTMLImageElement, ev: Event) { setTimeout(() => fn.call(this, ev), 1500); });
        },
      });
    });
  }

  /**
   * Samples every frame until the open slide shows its full image, counting the
   * frames in which that slide holds no <img> at all: either the placeholder is
   * gone before the full image is added, or the placeholder is PhotoSwipe's blank
   * box instead of the thumbnail. Both showed as a black screen on iPhone.
   * Resolves with the count.
   */
  async function countFramesWithoutPicture(app: Page, open: () => Promise<void>) {
    await app.evaluate(() => {
      const w = window as any;
      w.__emptyFrames = 0; w.__fullShown = false;
      const tick = () => {
        const slide = document.querySelector('.pswp__item[aria-hidden="false"] .pswp__zoom-wrap');
        if (slide) {
          const imgs = slide.querySelectorAll('img');
          if (!imgs.length) w.__emptyFrames++;
          if ([...imgs].some(i => !i.classList.contains('pswp__img--placeholder')) && !slide.querySelector('.pswp__img--placeholder')) w.__fullShown = true;
        }
        if (!w.__fullShown) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await open();
    await expect.poll(() => app.evaluate(() => (window as any).__fullShown), { timeout: 20_000 }).toBe(true);
    return app.evaluate(() => (window as any).__emptyFrames as number);
  }

  test('the slide always shows a picture while a large photo loads — never a black gap', async ({ app }) => {
    test.setTimeout(60_000);
    await uploadLargePhotos(app, 1);
    await slowDownImageLoading(app);
    expect(await countFramesWithoutPicture(app, () => app.locator('#det-gallery .img-thumb img').first().click())).toBe(0);
  });

  test('swiping to the next photo shows its thumbnail while it loads, not a black box', async ({ app }) => {
    test.setTimeout(60_000);
    await uploadLargePhotos(app, 2);
    await slowDownImageLoading(app);
    await app.locator('#det-gallery .img-thumb img').first().click();
    // Next photo straight away, while it is still loading. PhotoSwipe gives only
    // the photo you open a thumbnail placeholder; the rest got a blank box.
    // (Arrow key: the arrow buttons are hidden on touch screens. PhotoSwipe
    // ignores it until its opening animation ends, hence the retry.)
    await expect(app.locator('.pswp__counter')).toHaveText('1 / 2');
    expect(await countFramesWithoutPicture(app, () => expect(async () => {
      await app.keyboard.press('ArrowRight');
      await expect(app.locator('.pswp__counter')).toHaveText('2 / 2', { timeout: 200 });
    }).toPass({ timeout: 5_000 }))).toBe(0);
  });
});

test.describe('field text colours', () => {
  test.beforeEach(async ({ seedData }) => { await seedData(syntheticPlant); });

  const color = (page: Page, sel: string) => page.locator(sel).evaluate(e => getComputedStyle(e).color);

  test('typed text in Quick Add shows in the value colour, not the placeholder grey', async ({ app }) => {
    await app.locator('.nav-btn[data-page="areas"]').click();
    await app.locator('#add-btn').click();
    const name = app.locator('#qa-body #f-name');
    await name.fill('Test Area Typed');
    // Before, Quick Add rendered every control with a .field-empty class it never removed.
    const valueColor = await app.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--field-text').trim());
    const rgb = await app.evaluate(hex => { const d = document.createElement('div'); d.style.color = hex; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; }, valueColor);
    expect(await color(app, '#qa-body #f-name')).toBe(rgb);
  });

  test('an unset select is dimmed, and shows in the value colour once chosen', async ({ app }) => {
    await app.locator('.nav-btn[data-page="assets"]').click();
    await app.locator(`#app-main .card[data-id="${IDS.hmi}"]`).click();
    const power = '#detail-panel select[data-edit-field="powerId"]';
    const area  = '#detail-panel select[data-edit-field="areaId"]';
    const unset = await color(app, power);
    const set   = await color(app, area);
    expect(unset).not.toBe(set);
    await app.locator(power).selectOption(IDS.power);
    expect(await color(app, power)).toBe(set);
  });
});

test.describe('Recent Changes dropdown', () => {
  test.beforeEach(async ({ seedData }) => { await seedData(syntheticPlant); });

  test('closes on a tap outside it or Escape, but not on a tap inside', async ({ app }) => {
    const panel = app.locator('#history-panel');
    await app.locator('#history-toggle').click();
    await expect(panel).toBeVisible();

    await panel.locator('.history-panel-hdr').click();
    await expect(panel).toBeVisible();

    await app.locator('#app-main').click({ position: { x: 20, y: 200 } });
    await expect(panel).toBeHidden();
    await expect(app.locator('#history-toggle')).toHaveAttribute('aria-expanded', 'false');

    await app.locator('#history-toggle').click();
    await expect(panel).toBeVisible();
    await app.keyboard.press('Escape');
    await expect(panel).toBeHidden();

    // The toggle itself still closes it (not closed by the outside handler, then reopened).
    await app.locator('#history-toggle').click();
    await app.locator('#history-toggle').click();
    await expect(panel).toBeHidden();
  });
});
