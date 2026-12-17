import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { layoutProblems, settle, shotPath } from './layout';

/**
 * Network views on every UI project (phones, tablets, desktop, both
 * orientations): the network page, switch VLAN and port tables, network
 * ports on an HMI, a Field Device and a PLC card, and Quick Add.
 *
 * For each view it saves a screenshot, asserts the shared layout rules, and
 * writes an audit (test-results/ui/<project>/network-audit.json) of
 *  - controls smaller than a 44 px touch target, and
 *  - controls with no accessible name (no <label>, aria-label or title).
 * Findings are named as in NETWORK_TEST_FINDINGS.md.
 *
 * Fictional data only; IPs from the RFC 5737 documentation range.
 */

type Audit = { view: string, small: string[], unnamed: string[] };

async function seedNetworks(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForSelector('.nav-btn.active');
  await page.evaluate(async () => {
    const db = await import(/* @vite-ignore */ '/js/db.ts');
    const put = (store: string, item: Record<string, unknown>) => db.upsert(store, item);
    await put('areas',    { id: 'a1', name: 'Packaging Hall North' });
    await put('panels',   { id: 'p1', name: 'MCC-101 Motor Control Centre', areaId: 'a1' });
    await put('power',    { id: 'w1', name: '24VDC Supply 1', panelId: 'p1' });
    await put('networks', { id: 'n-eth', name: 'Control LAN', networkType: 'Ethernet', ipRange: '192.0.2.0/24', gateway: '192.0.2.1', vlanId: '10' });
    await put('networks', { id: 'n-eth2', name: 'Plant Floor LAN with a long descriptive name', networkType: 'Ethernet', ipRange: '198.51.100.0/24' });
    await put('networks', { id: 'n-dnet', name: 'DeviceNet Trunk A', networkType: 'DeviceNet', baudRate: '500K', powerId: 'w1' });
    await put('assets', { id: 'x-plc', name: 'Line 1 PLC Rack', assetClass: 'PLC', areaId: 'a1', panelId: 'p1',
      slots: [
        { slotNumber: 0, name: 'CPU', cardType: 'Controller', networkPorts: [
          { portNumber: 1, networkId: 'n-eth', ipAddress: '192.0.2.20', subnetMask: '255.255.255.0', gateway: '192.0.2.1' },
          { portNumber: 2, networkId: 'n-eth2', ipAddress: '198.51.100.20' },
        ] },
        { slotNumber: 1, name: 'DNet Scanner', cardType: 'Communication', networkPorts: [{ portNumber: 1, networkId: 'n-dnet', nodeAddress: '0' }] },
      ] });
    await put('assets', { id: 'x-hmi', name: 'Operator HMI PanelView', assetClass: 'HMI', areaId: 'a1', panelId: 'p1',
      networkPorts: [
        { portNumber: 1, networkId: 'n-eth', ipAddress: '192.0.2.30', subnetMask: '255.255.255.0', gateway: '192.0.2.1' },
        { portNumber: 2, networkId: 'n-eth2', ipAddress: '198.51.100.30' },
      ] });
    await put('assets', { id: 'x-fd', name: 'Conveyor 3 VFD', assetClass: 'Field Device', areaId: 'a1', panelId: 'p1',
      networkPorts: [{ portNumber: 1, networkId: 'n-dnet', nodeAddress: '12' }] });
    await put('assets', { id: 'x-rtr', name: 'Edge Router', assetClass: 'Network Switch', assetSubclass: 'Router', areaId: 'a1', panelId: 'p1',
      switchNetworks: [
        { networkId: 'n-eth', ipAddress: '192.0.2.1', subnetMask: '255.255.255.0' },
        { networkId: 'n-eth2', ipAddress: '198.51.100.1' },
      ],
      switchPorts: [
        { portName: 'Gi1/0/1', networkId: 'n-eth', assetId: 'x-plc', slotNumber: 0 },
        { portName: 'Gi1/0/2', networkId: 'n-eth', assetId: 'x-hmi', slotNumber: null },
        { portName: 'Gi1/0/3', networkId: 'n-eth2', assetId: '', slotNumber: null },
      ] });
  });
  await page.reload();
  await page.waitForSelector('.nav-btn.active');
}

async function openRecord(page: Page, navPage: string, id: string): Promise<void> {
  // On phone and tablet layouts the detail is an overlay: close it before navigating.
  if (await page.locator('#detail-panel.open').count() && (await page.locator('body').getAttribute('data-layout')) !== 'desktop') {
    while (await page.locator('#detail-panel.open').count()) {
      await page.click('#back-btn');
      await settle(page);
    }
  }
  await page.click(`.nav-btn[data-page="${navPage}"]`);
  await settle(page);
  await page.locator(`#app-main .card[data-id="${id}"]`).click();
  await settle(page, 'body[data-layout=desktop] #detail-panel .det-name-row, #detail-panel.open');
}

/** Small targets and unnamed controls inside `scope`. */
async function auditControls(page: Page, scope: string, view: string): Promise<Audit> {
  const { small, unnamed } = await page.evaluate((scopeSel) => {
    const small: string[] = [];
    const unnamed: string[] = [];
    const root = document.querySelector(scopeSel);
    if (!root) return { small, unnamed: [`(no ${scopeSel})`] };
    const describe = (el: Element) => {
      const cls = [...el.classList].filter(c => !c.startsWith('f-')).slice(0, 2).join('.');
      const key = (el as HTMLElement).dataset.key ? `[data-key=${(el as HTMLElement).dataset.key}]` : '';
      return `${el.tagName.toLowerCase()}${cls ? '.' + cls : ''}${key}`;
    };
    for (const el of root.querySelectorAll<HTMLElement>('button, select, input, textarea, [role=button]')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue; // hidden
      if (Math.min(r.width, r.height) < 44) small.push(`${describe(el)} ${Math.round(r.width)}×${Math.round(r.height)}`);
      const labelled = (el as HTMLInputElement).labels?.length || el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.title;
      const text = el.tagName === 'BUTTON' ? (el.textContent || '').trim() : '';
      if (!labelled && !text) unnamed.push(`${describe(el)}${el.getAttribute('placeholder') ? ' (placeholder only)' : ''}`);
    }
    return { small, unnamed };
  }, scope);
  // One entry per kind of control is enough for the report.
  const dedupe = (xs: string[]) => {
    const byKind = new Map<string, string>();
    for (const x of xs) { const kind = x.replace(/ \d+×\d+$/, ''); if (!byKind.has(kind)) byKind.set(kind, x); }
    return [...byKind.values()];
  };
  return { view, small: dedupe(small), unnamed: dedupe(unnamed) };
}

test.beforeEach(async ({ page }) => {
  await seedNetworks(page);
});

test('network views lay out within the viewport', async ({ page }, testInfo) => {
  test.setTimeout(120_000); // seven views, each opened through the UI
  const problems: string[] = [];
  const audits: Audit[] = [];
  const view = async (label: string, scope: string, scrollTo?: string) => {
    if (scrollTo) await page.locator(scrollTo).first().scrollIntoViewIfNeeded();
    await settle(page);
    await page.screenshot({ path: shotPath(testInfo, `network-${label}`) });
    problems.push(...(await layoutProblems(page)).map(p => `[${label}] ${p}`));
    // Nothing inside a table editor may stick out of its container (clipped selects, long names).
    problems.push(...(await page.evaluate((sel) => {
      const out: string[] = [];
      // Only the visible part counts: text cut off with an ellipsis inside a clipped box is fine.
      const visibleRight = (el: Element, stop: Element) => {
        let right = el.getBoundingClientRect().right;
        for (let a = el.parentElement; a && a !== stop; a = a.parentElement) {
          if (getComputedStyle(a).overflowX !== 'visible') right = Math.min(right, a.getBoundingClientRect().right);
        }
        return right;
      };
      for (const c of document.querySelectorAll(sel)) {
        const cr = c.getBoundingClientRect();
        for (const el of c.querySelectorAll<HTMLElement>('*')) {
          if (!el.getBoundingClientRect().width) continue;
          const right = visibleRight(el, c);
          if (right > cr.right + 1) out.push(`${el.tagName.toLowerCase()}.${el.className} sticks out of ${sel} by ${Math.round(right - cr.right)}px`);
        }
      }
      return out;
    }, scope)).map(p => `[${label}] ${p}`));
    audits.push(await auditControls(page, scope, label));
  };

  await openRecord(page, 'networks', 'n-eth');
  const assetsToggle = page.locator('#detail-panel .det-section-toggle', { hasText: 'Assets' });
  if ((await assetsToggle.getAttribute('aria-expanded')) !== 'true') await assetsToggle.click();
  await view('network-page', '#detail-panel', '#detail-panel .child-card-list');

  await openRecord(page, 'assets', 'x-rtr');
  await view('router-vlans', '#det-switch-networks-container', '#det-switch-networks-container');
  await view('router-ports', '#det-switch-ports-container', '#det-switch-ports-container');

  await openRecord(page, 'assets', 'x-hmi');
  await view('hmi-ports', '#det-asset-network-ports-container', '#det-asset-network-ports-container');

  await openRecord(page, 'assets', 'x-fd');
  await view('field-device-ports', '#det-asset-network-ports-container', '#det-asset-network-ports-container');

  await openRecord(page, 'assets', 'x-plc');
  await view('plc-card-list', '#detail-panel .sn-det-list', '#detail-panel .rack-slot-row');
  await page.locator('#detail-panel .rack-slot-row[data-slot-num="0"] .sn-det-fields').click();
  await settle(page);
  await view('plc-card-ports', '#det-network-ports-container', '#det-network-ports-container');

  await page.evaluate(async () => {
    const qa = await import(/* @vite-ignore */ '/js/renderers/quick-add.ts');
    qa.openQuickAdd('networks');
  });
  await settle(page, '#qa-modal.open');
  await page.locator('#qa-body #f-networkType').selectOption('Serial');
  await view('quick-add-serial', '#qa-modal');

  const file = `test-results/ui/${testInfo.project.name}/network-audit.json`;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(audits, null, 2));

  expect(problems).toEqual([]);
});

test('tapping the middle of a PLC card\'s header opens the card, not a reorder button [NET-16]', async ({ page }) => {
  await openRecord(page, 'assets', 'x-plc');
  // Slot 1: its "Move up" button is enabled, so a tap landing on it would move the card.
  const hdr = page.locator('#detail-panel .rack-slot-row[data-slot-num="1"] .rack-slot-hdr');
  await hdr.scrollIntoViewIfNeeded();
  const box = (await hdr.boundingBox())!;
  const hit = await page.evaluate(([x, y]) => {
    const el = document.elementFromPoint(x, y);
    return el?.closest('button')?.className || el?.className || '';
  }, [box.x + box.width / 2, box.y + box.height / 2] as const);
  expect(hit).not.toMatch(/slot-action-btn|wiring-rm-btn/);
});

test('every control in the network tables has an accessible name [NET-11]', async ({ page }) => {
  const unnamed: string[] = [];
  await openRecord(page, 'assets', 'x-rtr');
  for (const c of ['#det-switch-networks-container', '#det-switch-ports-container']) unnamed.push(...(await auditControls(page, c, c)).unnamed);
  await openRecord(page, 'assets', 'x-hmi');
  unnamed.push(...(await auditControls(page, '#det-asset-network-ports-container', 'hmi')).unnamed);
  expect(unnamed).toEqual([]);
});
