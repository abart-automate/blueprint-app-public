import type { Page } from '@playwright/test';
import { test, expect } from './fixtures.js';
import { readRecord, readStore, seed, type Rec } from './helpers/db.js';
import { goTo, nameInput, openFromList, POLL } from './helpers/nav.js';
import { networkPlant, NET, NIDS } from './fixtures/network-plant.js';

/**
 * The Network feature: network records and their type-specific fields,
 * network ports (HMI, Field Device, PLC card), switch VLANs and ports, the
 * network page's connected devices, and deleting a network.
 *
 * Tests marked test.fail() pin a confirmed defect, named by its finding id
 * in NETWORK_TEST_FINDINGS.md. They assert the CORRECT behaviour, so they
 * "fail as expected" today and Playwright reports them as unexpectedly
 * passing once the defect is fixed: remove the test.fail() then.
 *
 * SHOW_DEFECTS=1 runs them as ordinary tests, to see each one's actual error.
 */
const KNOWN = !process.env.SHOW_DEFECTS;

const asset = (page: Page, id: string) => readRecord(page, 'assets', id);
const network = (page: Page, id: string) => readRecord(page, 'networks', id);
const detail = (page: Page) => page.locator('#detail-panel');
const field = (page: Page, key: string) => detail(page).locator(`[data-edit-field="${key}"]`);
const toast = (page: Page) => page.locator('#toast');

/** Opens a collapsed detail section (e.g. the network page's "Assets") by its label. */
async function expandSection(page: Page, label: RegExp): Promise<void> {
  const toggle = detail(page).locator('.det-section-toggle', { hasText: label });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
}

/** Creates a network through Quick Add; `extra` sets any type-specific fields (e.g. a Serial protocol). */
async function quickAddNetwork(page: Page, name: string, type: string, extra: Record<string, string> = {}): Promise<void> {
  await goTo(page, 'networks');
  await page.locator('#add-btn').click();
  await expect(page.locator('#qa-modal')).toHaveClass(/open/);
  await page.locator('#qa-body #f-name').fill(name);
  await page.locator('#qa-body #f-networkType').selectOption(type);
  for (const [key, value] of Object.entries(extra)) await page.locator(`#qa-body #f-${key}`).selectOption(value);
  await page.locator('#qa-save').click();
}

test.beforeEach(async ({ seedData }) => {
  await seedData(networkPlant);
});

/* ------------------------------------------------------------------ */
test.describe('network records', () => {
  for (const type of ['Ethernet', 'ControlNet', 'DeviceNet', 'DH+', 'Remote-IO', 'Other']) {
    test(`Quick Add creates a ${type} network`, async ({ app }) => {
      await quickAddNetwork(app, `Test QA ${type}`, type);
      await expect.poll(async () => (await readStore(app, 'networks')).find(n => n.name === `Test QA ${type}`)?.networkType, POLL).toBe(type);
    });
  }

  test('Quick Add creates a Serial network [NET-02]', async ({ app }) => {
    // Picking Serial adds its required Protocol field to Quick Add.
    await quickAddNetwork(app, 'Test QA Serial', 'Serial', { protocol: 'RS485' });
    await expect.poll(async () => (await readStore(app, 'networks')).find(n => n.name === 'Test QA Serial')?.protocol, POLL).toBe('RS485');
  });

  test('Quick Add drops the Serial-only Protocol field when the type changes back [NET-02]', async ({ app }) => {
    await goTo(app, 'networks');
    await app.locator('#add-btn').click();
    await app.locator('#qa-body #f-networkType').selectOption('Serial');
    await expect(app.locator('#qa-body #f-protocol')).toBeVisible();
    await app.locator('#qa-body #f-networkType').selectOption('Ethernet');
    await expect(app.locator('#qa-body #f-protocol')).toHaveCount(0);
  });

  test('the network page shows the fields for its type', async ({ app }) => {
    await openFromList(app, 'networks', NET.ethB);
    await expect(field(app, 'ipRange')).toHaveValue('198.51.100.0/24');
    await expect(field(app, 'vlanId')).toHaveValue('20');
    await openFromList(app, 'networks', NET.dhp);
    await expect(field(app, 'dhChannel')).toHaveValue('A');
    await expect(field(app, 'ipRange')).toHaveCount(0);
  });

  test('changing the type on the network page shows the new type\'s fields [NET-03]', async ({ app }) => {
    await openFromList(app, 'networks', NET.cnet);
    await field(app, 'networkType').selectOption('DH+');
    await expect(field(app, 'dhChannel')).toBeVisible({ timeout: 3_000 });
  });

  test('changing the type to Serial on the network page can be saved [NET-03]', async ({ app }) => {
    await openFromList(app, 'networks', NET.cnet);
    await field(app, 'networkType').selectOption('Serial');
    // The required Protocol appears at once; the type change saves once it is filled.
    await field(app, 'protocol').selectOption('RS485');
    await expect.poll(async () => (await network(app, NET.cnet))?.protocol, POLL).toBe('RS485');
    expect((await network(app, NET.cnet))?.networkType).toBe('Serial');
  });

  test('an unsaved name edit survives a type change on the network page [NET-03]', async ({ app }) => {
    await openFromList(app, 'networks', NET.cnet);
    await nameInput(app).fill('Test ControlNet 2');
    await field(app, 'networkType').selectOption('DH+');
    await expect(field(app, 'dhChannel')).toBeVisible();
    await expect(nameInput(app)).toHaveValue('Test ControlNet 2');
    await expect.poll(async () => (await network(app, NET.cnet))?.name, POLL).toBe('Test ControlNet 2');
    expect((await network(app, NET.cnet))?.networkType).toBe('DH+');
  });

  test('changing a network away from Ethernet drops its Ethernet-only settings [NET-08]', async ({ app }) => {
    // A network no switch uses as a VLAN (see NET-18 for one that is).
    const id = 'network-test-eth-c';
    const stamp = { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
    await seed(app, { networks: [{ id, name: 'Test Network Ethernet C', networkType: 'Ethernet', ipRange: '203.0.113.0/24', gateway: '203.0.113.1', vlanId: '30', ...stamp }] });
    await openFromList(app, 'networks', id);
    await field(app, 'networkType').selectOption('ControlNet');
    await expect.poll(async () => (await network(app, id))?.networkType, POLL).toBe('ControlNet');
    const rec = await network(app, id);
    expect({ ipRange: rec?.ipRange, gateway: rec?.gateway, vlanId: rec?.vlanId }).toEqual({ ipRange: undefined, gateway: undefined, vlanId: undefined });
  });

  test('a network a switch uses as a VLAN can\'t be changed away from Ethernet [NET-18]', async ({ app }) => {
    await openFromList(app, 'networks', NET.ethB);
    await field(app, 'networkType').selectOption('ControlNet');
    await expect(toast(app)).toContainText('VLANs must be Ethernet', { timeout: 5_000 });
    expect((await network(app, NET.ethB))?.networkType).toBe('Ethernet');
  });

  test('renaming a network keeps its links and shows the new name on device cards', async ({ app }) => {
    await openFromList(app, 'networks', NET.ethB);
    await nameInput(app).fill('Test Network Ethernet B (renamed)');
    await expect.poll(async () => (await network(app, NET.ethB))?.name, POLL).toBe('Test Network Ethernet B (renamed)');
    await detail(app).locator('#det-back').click();
    await goTo(app, 'assets');
    await expect(app.locator(`#app-main .card[data-id="${NIDS.fieldDevice}"] .card-network`)).toContainText('Test Network Ethernet B (renamed)');
  });

  test('a network cannot take another network\'s name', async ({ app }) => {
    await openFromList(app, 'networks', NET.ethB);
    await nameInput(app).fill('Test Network 1');
    await expect(toast(app)).toContainText('already in use', POLL);
    expect((await network(app, NET.ethB))?.name).toBe('Test Network Ethernet B');
  });
});

/* ------------------------------------------------------------------ */
test.describe('network ports', () => {
  const ports = (page: Page) => detail(page).locator('#det-asset-network-ports-container');

  test('a port\'s address fields follow its network\'s type', async ({ app }) => {
    await openFromList(app, 'assets', NIDS.hmi);
    await ports(app).locator('.np-add').click();
    const row = ports(app).locator('.np-port-row').nth(1);

    await row.locator('.np-network').selectOption(NET.dnet);
    await expect(row.locator('.sn-addr')).toHaveCount(1);
    await expect(row.locator('[data-key="nodeAddress"]')).toBeVisible();

    await row.locator('.np-network').selectOption(NET.ethB);
    await expect(row.locator('.sn-addr')).toHaveCount(3);

    await row.locator('.np-network').selectOption(NET.other);
    await expect(row.locator('.sn-addr')).toHaveCount(0);
  });

  test('a new port gets the next number and is saved', async ({ app }) => {
    await openFromList(app, 'assets', NIDS.fieldDevice);
    await ports(app).locator('.np-add').click();
    await expect.poll(async () => (await asset(app, NIDS.fieldDevice))?.networkPorts?.map((p: Rec) => p.portNumber), POLL).toEqual([1, 2, 3]);
  });

  test('a node address is saved on a non-Ethernet port', async ({ app }) => {
    await openFromList(app, 'assets', NIDS.fieldDevice);
    await ports(app).locator('.np-port-row').nth(1).locator('[data-key="nodeAddress"]').fill('7');
    await expect.poll(async () => (await asset(app, NIDS.fieldDevice))?.networkPorts?.[1]?.nodeAddress, POLL).toBe('7');
  });

  test('the network\'s IP range is offered as a hint, not shown as a typed value [NET-13]', async ({ app }) => {
    test.fail(KNOWN, 'NET-13: the prefix is put in the input as its value, but never saved');
    await openFromList(app, 'assets', NIDS.fieldDevice);
    await ports(app).locator('.np-add').click();
    const row = ports(app).locator('.np-port-row').nth(2);
    await row.locator('.np-network').selectOption(NET.ethB);
    const ip = row.locator('[data-key="ipAddress"]');
    await expect(ip).toHaveValue('');
    await expect(ip).toHaveAttribute('placeholder', /198\.51\.100\./);
  });

  test('an IP already used on the network is refused, even with a stray space [NET-09]', async ({ app }) => {
    test.fail(KNOWN, 'NET-09: inputs are not trimmed, so " 192.0.2.20" passes the duplicate check');
    await openFromList(app, 'assets', NIDS.hmi);
    await ports(app).locator('[data-key="ipAddress"]').first().fill('192.0.2.20 ');
    await expect(toast(app)).toContainText('already used', POLL);
  });

  test('an exact duplicate IP is refused', async ({ app }) => {
    await openFromList(app, 'assets', NIDS.hmi);
    await ports(app).locator('[data-key="ipAddress"]').first().fill('192.0.2.20');
    await expect(toast(app)).toContainText('already used by: Test PLC Rack 1 Slot 0', POLL);
    expect((await asset(app, NIDS.hmi))?.networkPorts?.[0]?.ipAddress).toBe('192.0.2.10');
  });

  test('the same IP twice on one device is refused [NET-09]', async ({ app }) => {
    test.fail(KNOWN, 'NET-09: the uniqueness check skips the device\'s own other ports');
    await openFromList(app, 'assets', NIDS.fieldDevice);
    await ports(app).locator('.np-add').click();
    const row = ports(app).locator('.np-port-row').nth(2);
    await row.locator('.np-network').selectOption(NET.ethB);
    await row.locator('[data-key="ipAddress"]').fill('198.51.100.30');
    await expect(toast(app)).toContainText('already used', POLL);
  });

  test('a malformed IP address is flagged [NET-09]', async ({ app }) => {
    test.fail(KNOWN, 'NET-09: IP addresses are not checked for format');
    await openFromList(app, 'assets', NIDS.hmi);
    const ip = ports(app).locator('[data-key="ipAddress"]').first();
    await ip.fill('999.1.1');
    await expect(ip).toHaveClass(/field-invalid/, { timeout: 3_000 });
  });

  test('duplicating a device does not duplicate its IP addresses [NET-09]', async ({ app }) => {
    test.fail(KNOWN, 'NET-09: the copy keeps every port IP, so two devices share an address');
    await openFromList(app, 'assets', NIDS.hmi);
    await detail(app).locator('#det-duplicate').click();
    await app.locator('#prompt-ok').click();
    await expect.poll(async () => (await readStore(app, 'assets')).length, POLL).toBe((networkPlant.assets || []).length + 1);
    const copy = (await readStore(app, 'assets')).find(a => a.name !== 'Test HMI 1' && a.assetClass === 'HMI' && a.id !== NIDS.legacyHmi);
    expect(copy?.networkPorts?.[0]?.ipAddress || '').not.toBe('192.0.2.10');
  });
});

/* ------------------------------------------------------------------ */
test.describe('legacy single-network records', () => {
  // The fixture seeds these records in the pre-Network-Ports shape; the app's
  // startup pass (js/network-migration.ts) moves them into networkPorts[].
  test('startup moves old-style links into network ports without touching updatedAt [NET-01, NET-14]', async ({ app }) => {
    const hmi = await asset(app, NIDS.legacyHmi);
    expect(hmi?.networkId).toBeUndefined();
    expect(hmi?.networkPorts).toEqual([{ portNumber: 1, networkId: NET.eth, ipAddress: '192.0.2.40', subnetMask: '255.255.255.0' }]);
    const seeded = networkPlant.assets!.find(a => a.id === NIDS.legacyHmi)!;
    expect(hmi?.updatedAt).toBe(seeded.updatedAt);   // a shape upgrade is not a user edit
    const slot = (await asset(app, NIDS.legacyRack))?.slots?.[0];
    expect(slot?.networkId).toBeUndefined();
    expect(slot?.networkPorts).toEqual([{ portNumber: 1, networkId: NET.cnet, nodeAddress: '3' }]);
  });

  test('editing another field on an old-style HMI keeps its network link [NET-01]', async ({ app }) => {
    await openFromList(app, 'assets', NIDS.legacyHmi);
    await field(app, 'manufacturer').fill('Test Maker');
    await expect.poll(async () => (await asset(app, NIDS.legacyHmi))?.manufacturer, POLL).toBe('Test Maker');
    const rec = await asset(app, NIDS.legacyHmi);
    const ports = rec?.networkPorts?.length ? rec.networkPorts : rec?.networkId ? [{ networkId: rec.networkId, ipAddress: rec.ipAddress }] : [];
    expect(ports).toMatchObject([{ networkId: NET.eth, ipAddress: '192.0.2.40' }]);
  });

  test('editing an old-style HMI\'s port does not warn about another tab [NET-01]', async ({ app }) => {
    await openFromList(app, 'assets', NIDS.legacyHmi);
    await detail(app).locator('#det-asset-network-ports-container [data-key="ipAddress"]').first().fill('192.0.2.41');
    await expect.poll(async () => (await asset(app, NIDS.legacyHmi))?.networkPorts?.[0]?.ipAddress, POLL).toBe('192.0.2.41');
    await expect(toast(app)).not.toContainText('another tab');
  });

  test('an old-style PLC card shows its network on its ports list [NET-14]', async ({ app }) => {
    await openFromList(app, 'assets', NIDS.legacyRack);
    await detail(app).locator('.rack-slot-row[data-slot-num="0"] .rack-slot-hdr').click();
    await expect(detail(app).locator('#det-network-ports-container .np-port-row')).toHaveCount(1);
  });

  test('editing an old-style PLC card keeps its network link [NET-14]', async ({ app }) => {
    await openFromList(app, 'assets', NIDS.legacyRack);
    await detail(app).locator('.rack-slot-row[data-slot-num="0"] .rack-slot-hdr').click();
    await expect(nameInput(app)).toHaveValue('Test Legacy Comms');
    await field(app, 'partNumber').fill('PN-TEST');
    await expect.poll(async () => (await asset(app, NIDS.legacyRack))?.slots?.[0]?.partNumber, POLL).toBe('PN-TEST');
    const slot = (await asset(app, NIDS.legacyRack))?.slots?.[0];
    const linked = slot?.networkId === NET.cnet || slot?.networkPorts?.some((p: Rec) => p.networkId === NET.cnet);
    expect(linked).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
test.describe('switches', () => {
  const vlans = (page: Page) => detail(page).locator('#det-switch-networks-container');
  const swPorts = (page: Page) => detail(page).locator('#det-switch-ports-container');

  test('VLANs offer only Ethernet networks, each once', async ({ app }) => {
    await openFromList(app, 'assets', NIDS.switch);
    const opts = await vlans(app).locator('.sn-network').first().locator('option').allTextContents();
    expect(opts.filter(o => !o.startsWith('—')).sort()).toEqual(['Test Network 1', 'Test Network Ethernet B']);

    await openFromList(app, 'assets', NIDS.router);
    const routerOpts = await vlans(app).locator('.sn-network').first().locator('option').allTextContents();
    expect(routerOpts).not.toContain('Test Network Ethernet B'); // taken by the other row
  });

  test('a Router stops at 2 VLANs and an Unmanaged switch at 1', async ({ app }) => {
    await openFromList(app, 'assets', NIDS.router);
    await expect(vlans(app).locator('.sn-network')).toHaveCount(2);
    await expect(vlans(app).locator('.sn-add')).toHaveCount(0);
    await openFromList(app, 'assets', NIDS.unmanaged);
    await expect(vlans(app).locator('.sn-add')).toHaveCount(0);
  });

  test('changing a Router to Unmanaged leaves at most one VLAN [NET-06]', async ({ app, }) => {
    test.fail(KNOWN, 'NET-06: the VLAN limit only hides the Add button; existing rows are kept');
    await openFromList(app, 'assets', NIDS.router);
    await field(app, 'assetSubclass').selectOption('Unmanaged');
    await expect.poll(async () => (await asset(app, NIDS.router))?.assetSubclass, POLL).toBe('Unmanaged');
    expect((await asset(app, NIDS.router))?.switchNetworks?.length).toBeLessThanOrEqual(1);
  });

  test('on an Unmanaged switch, changing the VLAN moves every port to it', async ({ app }) => {
    await openFromList(app, 'assets', NIDS.unmanaged);
    await vlans(app).locator('.sn-network').first().selectOption(NET.eth);
    await expect.poll(async () => (await asset(app, NIDS.unmanaged))?.switchPorts?.map((p: Rec) => p.networkId), POLL).toEqual([NET.eth, NET.eth]);
  });

  test('on an Unmanaged switch, a VLAN change unwires devices that are not on the new network [NET-06]', async ({ app }) => {
    test.fail(KNOWN, 'NET-06: the cascade changes the port network but keeps the device');
    await openFromList(app, 'assets', NIDS.unmanaged);
    await vlans(app).locator('.sn-network').first().selectOption(NET.eth);
    await expect.poll(async () => (await asset(app, NIDS.unmanaged))?.switchPorts?.[0]?.networkId, POLL).toBe(NET.eth);
    expect((await asset(app, NIDS.unmanaged))?.switchPorts?.[0]?.assetId).toBe('');
  });

  test('on a Managed switch, changing a VLAN updates the ports that used it [NET-06]', async ({ app }) => {
    test.fail(KNOWN, 'NET-06: ports keep pointing at the old network, which is no longer a VLAN');
    await openFromList(app, 'assets', NIDS.switch);
    await vlans(app).locator('.sn-network').first().selectOption(NET.ethB);
    await expect.poll(async () => (await asset(app, NIDS.switch))?.switchNetworks?.[0]?.networkId, POLL).toBe(NET.ethB);
    const sw = await asset(app, NIDS.switch);
    expect(sw?.switchPorts?.[0]?.networkId).not.toBe(NET.eth);
  });

  test('the device list offers only devices on the port\'s Ethernet network', async ({ app }) => {
    await openFromList(app, 'assets', NIDS.switch);
    const values = await swPorts(app).locator('.sp-device').first().locator('option').evaluateAll(os => os.map(o => (o as HTMLOptionElement).value));
    expect(values.sort()).toEqual(['', `${NIDS.rack}|0`, NIDS.hmi, NIDS.legacyHmi, NIDS.router].sort());
  });

  test('a device already wired to one port is not offered for another [NET-15]', async ({ app }) => {
    test.fail(KNOWN, 'NET-15: the same device can be wired to any number of ports');
    await openFromList(app, 'assets', NIDS.switch);
    await swPorts(app).locator('.sp-add').click();
    const row = swPorts(app).locator('.sp-port-row').nth(1);
    await row.locator('.sp-network').selectOption(NET.eth);
    const values = await row.locator('.sp-device option:not([disabled])').evaluateAll(os => os.map(o => (o as HTMLOptionElement).value));
    expect(values).not.toContain(`${NIDS.rack}|0`);
  });

  test('a port added after deleting one gets a name not already in use [NET-15]', async ({ app }) => {
    test.fail(KNOWN, 'NET-15: new ports are named "Port <count+1>", which can repeat');
    await openFromList(app, 'assets', NIDS.unmanaged);
    await swPorts(app).locator('.sp-rm').first().click();
    await swPorts(app).locator('.sp-add').click();
    // Wait for the autosave of both steps: "Port 1" gone AND the new port there (a save
    // can land between the remove and the add, leaving just ["Port 2"] for a moment).
    await expect.poll(async () => {
      const names = (await asset(app, NIDS.unmanaged))?.switchPorts?.map((p: Rec) => p.portName) || [];
      return names.length === 2 && !names.includes('Port 1');
    }, POLL).toBe(true);
    const names = (await asset(app, NIDS.unmanaged))?.switchPorts?.map((p: Rec) => p.portName);
    expect(new Set(names).size).toBe(names?.length);
  });
});

/* ------------------------------------------------------------------ */
test.describe('network page and cards', () => {
  const cardCount = (page: Page, id: string) => page.locator(`#app-main .card[data-id="${id}"] .card-count-item span`).first();

  test('the network page lists every connected device, and the list card agrees', async ({ app }) => {
    await goTo(app, 'networks');
    await expect(cardCount(app, NET.eth)).toHaveText('5');
    await openFromList(app, 'networks', NET.eth);
    await expandSection(app, /Assets/);
    await expect(detail(app).locator('.det-section-toggle', { hasText: 'Assets' })).toContainText('Assets (5)');
  });

  test('a network used only by an old-style PLC card counts it on the list card [NET-14]', async ({ app }) => {
    await openFromList(app, 'networks', NET.cnet);
    await expect(detail(app).locator('.det-section-toggle', { hasText: 'Assets' })).toContainText('Assets (1)');
    await detail(app).locator('#det-back').click();
    await goTo(app, 'networks');
    await expect(cardCount(app, NET.cnet)).toHaveText('1');
  });

  test('a device card shows only this network\'s address on the network page', async ({ app }) => {
    await openFromList(app, 'networks', NET.dnet);
    await expandSection(app, /Assets/);
    const line = detail(app).locator(`.card[data-id="${NIDS.fieldDevice}"] .card-network`);
    await expect(line).toHaveText('Test DeviceNet — 5');
  });

  test('"+ Add Assets" on a network page connects the new device through a network port [NET-04]', async ({ app }) => {
    await openFromList(app, 'networks', NET.ethB);
    await expandSection(app, /Assets/);
    await detail(app).locator('[data-add-child="assets"]').click();
    await app.locator('#picker-create-new').click();
    const sheet = app.locator('#form-sheet');
    await sheet.locator('#f-name').fill('Test HMI From Network');
    await sheet.locator('#f-assetClass').selectOption('HMI');
    await app.locator('#form-save').click();
    await expect.poll(async () => (await readStore(app, 'assets')).find(a => a.name === 'Test HMI From Network'), POLL).toBeTruthy();
    const created = (await readStore(app, 'assets')).find(a => a.name === 'Test HMI From Network');
    expect({ networkId: created?.networkId, ports: created?.networkPorts?.map((p: Rec) => p.networkId) })
      .toEqual({ networkId: undefined, ports: [NET.ethB] });
  });

  test('"+ Add Assets" on a network page offers existing devices and adds a port to the one picked [NET-04]', async ({ app }) => {
    await openFromList(app, 'networks', NET.ethB);
    await expandSection(app, /Assets/);
    await detail(app).locator('[data-add-child="assets"]').click();
    // The Field Device is already on this network, so only the HMIs are offered.
    await expect(app.locator(`.picker-item[data-id="${NIDS.fieldDevice}"]`)).toHaveCount(0);
    await app.locator(`.picker-item[data-id="${NIDS.hmi}"]`).click();
    await app.locator('#form-save').click();
    await expect.poll(async () => (await asset(app, NIDS.hmi))?.networkPorts?.map((p: Rec) => p.networkId), POLL)
      .toEqual([NET.eth, NET.ethB]);
    expect((await asset(app, NIDS.hmi))?.networkPorts?.[1]?.portNumber).toBe(2);
  });
});

/* ------------------------------------------------------------------ */
test.describe('two tabs', () => {
  test('a port added in each tab gets its own port number [NET-10]', async ({ app, context }) => {
    test.fail(KNOWN, 'NET-10: both tabs number the new port max+1, and the merge keeps both rows');
    const other = await context.newPage();
    await other.goto('/');
    await openFromList(app, 'assets', NIDS.hmi);
    await openFromList(other, 'assets', NIDS.hmi);
    const ports = (page: Page) => detail(page).locator('#det-asset-network-ports-container');

    // Tab B adds port 2 on a network; tab A, still holding the old table, adds its own port 2.
    await ports(other).locator('.np-add').click();
    await ports(other).locator('.np-port-row').nth(1).locator('.np-network').selectOption(NET.dnet);
    await expect.poll(async () => (await asset(app, NIDS.hmi))?.networkPorts?.[1]?.networkId, POLL).toBe(NET.dnet);
    await ports(app).locator('.np-add').click();

    await expect.poll(async () => (await asset(app, NIDS.hmi))?.networkPorts?.length, POLL).toBe(3);
    const numbers = (await asset(app, NIDS.hmi))?.networkPorts?.map((p: Rec) => p.portNumber);
    expect(new Set(numbers).size).toBe(3);
  });
});

/* ------------------------------------------------------------------ */
test.describe('deleting a network', () => {
  test('the delete dialog counts every connected device [NET-05]', async ({ app }) => {
    await goTo(app, 'networks');
    await app.locator(`#app-main .card-delete-btn[data-id="${NET.eth}"]`).click();
    // Same count as the network's list card (5): ports, VLANs and the old-style HMI.
    await expect(app.locator('#confirm-msg')).toContainText('5 assets will be disconnected');
  });

  test('deleting a network never offers to delete the devices on it [NET-05]', async ({ app }) => {
    await goTo(app, 'networks');
    await app.locator(`#app-main .card-delete-btn[data-id="${NET.eth}"]`).click();
    await app.locator('#confirm-yes').click();
    await expect.poll(async () => (await readStore(app, 'networks')).some(n => n.id === NET.eth), POLL).toBe(false);
  });

  test('deleting a network keeps its devices and disconnects them [NET-05]', async ({ app }) => {
    await goTo(app, 'networks');
    await app.locator(`#app-main .card-delete-btn[data-id="${NET.eth}"]`).click();
    await expect(app.locator('#confirm-msg')).toContainText('disconnected, not deleted');
    await app.locator('#confirm-yes').click();
    await expect.poll(async () => (await readStore(app, 'networks')).some(n => n.id === NET.eth), POLL).toBe(false);
    // The device survives; its port stays but no longer points at the network.
    expect((await asset(app, NIDS.legacyHmi))?.networkPorts?.[0]?.networkId).toBe('');
  });

  test('deleting a network used by an old-style PLC card unlinks the card', async ({ app }) => {
    await goTo(app, 'networks');
    await app.locator(`#app-main .card-delete-btn[data-id="${NET.cnet}"]`).click();
    await app.locator('#confirm-yes').click();
    await expect.poll(async () => (await asset(app, NIDS.legacyRack))?.slots?.[0]?.networkPorts?.[0]?.networkId, POLL).toBe('');
  });
});
