import type { Page } from '@playwright/test';

/** Layout checks and screenshot paths shared by the responsive UI specs. */

export function shotPath(testInfo: { project: { name: string } }, name: string): string {
  return `test-results/ui/${testInfo.project.name}/${name}.png`;
}

/** Returns a list of human-readable layout violations (empty = OK). */
export async function layoutProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const problems: string[] = [];
    const vw = window.innerWidth, vh = window.innerHeight;
    const tol = 1;
    const within = (sel: string, r: DOMRect) => {
      if (r.left < -tol || r.top < -tol || r.right > vw + tol || r.bottom > vh + tol)
        problems.push(`${sel} outside viewport: ${Math.round(r.left)},${Math.round(r.top)} → ${Math.round(r.right)},${Math.round(r.bottom)} (vp ${vw}×${vh})`);
    };
    if (document.documentElement.scrollWidth > vw + tol)
      problems.push(`horizontal overflow: scrollWidth ${document.documentElement.scrollWidth} > ${vw}`);

    const app = document.getElementById('app')!.getBoundingClientRect();
    if (Math.abs(app.height - vh) > tol) problems.push(`#app height ${app.height} ≠ viewport ${vh}`);
    within('#app', app);

    for (const sel of ['#app-header', '#bottom-nav']) {
      const r = document.querySelector(sel)!.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) problems.push(`${sel} not rendered`);
      else within(sel, r);
    }
    // Nav buttons must keep a usable touch target.
    for (const b of document.querySelectorAll<HTMLElement>('.nav-btn')) {
      const r = b.getBoundingClientRect();
      if (r.height < 40) problems.push(`.nav-btn[data-page=${b.dataset.page}] only ${Math.round(r.height)}px tall`);
      within(`.nav-btn[data-page=${b.dataset.page}]`, r);
    }
    for (const sel of ['.form-sheet.open', '.qa-modal.open', '.confirm-backdrop.open .confirm-box']) {
      const o = document.querySelector(sel);
      if (o) within(sel, o.getBoundingClientRect());
    }
    const detail = document.querySelector('#detail-panel.open, body[data-layout=desktop] #detail-panel');
    if (detail) within('#detail-panel', detail.getBoundingClientRect());
    return problems;
  });
}

/**
 * Waits for open/close transitions (sheet slide, detail slide-in) to finish.
 * Pass the selector the opener adds (via a double requestAnimationFrame) so the
 * wait can't start before the transition does.
 */
export async function settle(page: Page, openedSelector?: string) {
  if (openedSelector) await page.waitForSelector(openedSelector);
  else await page.waitForTimeout(60);
  await page.evaluate(() => Promise.all(document.getAnimations().map(a => a.finished.catch(() => undefined))));
}
