import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';

/**
 * Excel export/import of network data: does what the exporter writes come
 * back in through the importer? Findings are named as in
 * NETWORK_TEST_FINDINGS.md. `it.fails` pins a confirmed defect: it asserts
 * the correct behaviour and starts "passing unexpectedly" once fixed.
 *
 * export.ts/import.ts reach `window` and the XLSX global at load time (see
 * the note in renderers/detail.test.ts), so both are stood in before the
 * dynamic import. XLSX is the same vendored build the app loads.
 */
(globalThis as any).window = (globalThis as any).window ?? {};
(globalThis as any).XLSX = createRequire(import.meta.url)('../public/js/vendor/xlsx.full.min.js');
const XLSX = (globalThis as any).XLSX;

/** A known defect: expected to fail. SHOW_DEFECTS=1 runs it as a normal test, to see the real error. */
const defect = process.env.SHOW_DEFECTS ? it : it.fails;

const { getFieldLabel, buildWorksheet, buildSwitchNetworksSheet, buildSwitchPortsSheet, buildMap } = await import('./export.js');
const { buildImportHeaderMap } = await import('./import.js');
const { ENTITY } = await import('./entity-config.js');

const T = '2026-01-01T00:00:00.000Z';
const net = (id: string, networkType: string, extra: Record<string, unknown> = {}) =>
  ({ id, name: `Test ${id}`, networkType, createdAt: T, updatedAt: T, ...extra });

/** Header row of a worksheet built by export.ts. */
const headersOf = (ws: any): string[] => (XLSX.utils.sheet_to_json(ws, { header: 1 })[0] as string[]) || [];
const rowsOf = (ws: any): Record<string, unknown>[] => XLSX.utils.sheet_to_json(ws, { defval: '' });

describe('Networks sheet: column headers the importer recognises [NET-07]', () => {
  const importable = new Set(Object.keys(buildImportHeaderMap('networks')));

  it('every type-specific field has an importable header when it is that type that comes first', () => {
    // Control: when the first network is of the field's own type, the label is right.
    for (const [type, fields] of Object.entries(ENTITY.networks.protocolFields || {})) {
      for (const f of fields) expect(importable, `${type}.${f.key}`).toContain(getFieldLabel('networks', f.key, net('n1', type)));
    }
  });

  defect('every type-specific field has an importable header whichever type comes first', () => {
    // The exporter labels ALL columns from the first network only (export.ts buildWorksheet → items[0]).
    const unrecognised: string[] = [];
    const typeField = ENTITY.networks.fields.find(f => f.key === 'networkType');
    const types = typeField && 'options' in typeField ? [...(typeField.options || [])] : [];
    expect(types.length).toBeGreaterThan(0);
    for (const first of types) {
      for (const fields of Object.values(ENTITY.networks.protocolFields || {})) {
        for (const f of fields) {
          const label = getFieldLabel('networks', f.key, net('n1', first));
          if (!importable.has(label)) unrecognised.push(`first=${first}: ${f.key} → "${label}"`);
        }
      }
    }
    expect([...new Set(unrecognised)]).toEqual([]);
  });

  defect('a DeviceNet network\'s power supply survives when an Ethernet network is exported first', () => {
    const items = [net('a-eth', 'Ethernet', { ipRange: '192.0.2.0/24' }), net('b-dnet', 'DeviceNet', { powerId: 'power-1', baudRate: '250K' })];
    const refs = { networks: buildMap(items), power: buildMap([{ id: 'power-1', name: 'Test Power 1' }]) } as any;
    const headers = headersOf(buildWorksheet(items as any, 'networks', refs));
    const map = buildImportHeaderMap('networks');
    const keysBack = new Set(headers.map(h => map[h]?.key).filter(Boolean));
    expect([...keysBack]).toEqual(expect.arrayContaining(['powerId', 'baudRate', 'ipRange']));
  });
});

describe('Switch sheets keep what the switch tables hold [NET-07]', () => {
  const nets = [net('net-1', 'Ethernet')];
  const rack = { id: 'rack-1', name: 'Test PLC Rack 1', assetClass: 'PLC', slots: [{ slotNumber: 0, name: 'CPU' }, { slotNumber: 1, name: 'Comms' }] };
  const sw = {
    id: 'sw-1', name: 'Test Switch 1', assetClass: 'Network Switch', assetSubclass: 'Router',
    switchNetworks: [{ networkId: 'net-1', ipAddress: '192.0.2.1', subnetMask: '255.255.255.0', gateway: '192.0.2.254' }],
    switchPorts: [{ portName: 'Port 1', networkId: 'net-1', assetId: 'rack-1', slotNumber: 1 }],
  };
  const refs = { networks: buildMap(nets as any), assets: buildMap([rack, sw] as any) } as any;

  defect('the Switch Networks sheet carries each VLAN\'s IP address, subnet and gateway', () => {
    const [row] = rowsOf(buildSwitchNetworksSheet([sw] as any, refs));
    expect(row).toMatchObject({ 'IP Address': '192.0.2.1', 'Subnet Mask': '255.255.255.0', 'Gateway': '192.0.2.254' });
  });

  defect('the Switch Ports sheet says which PLC card a port is wired to', () => {
    const [row] = rowsOf(buildSwitchPortsSheet([sw] as any, refs));
    expect(Object.entries(row).some(([h, v]) => /slot/i.test(h) && String(v) === '1')).toBe(true);
  });
});
