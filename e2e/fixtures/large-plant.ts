import type { Dataset, Rec } from '../helpers/db.js';

/**
 * A large, entirely fictional plant for performance tests (Phase 4), generated
 * deterministically so runs are comparable. Same rules as synthetic-plant.ts:
 * "Test" names only, and IPs from 198.18.0.0/15 — the RFC 2544 benchmarking
 * range, reserved for exactly this and never routed (the RFC 5737 ranges are
 * too small for this many devices).
 *
 * Shape per panel (×120): 1 PLC rack of 12 cards (CPU + 11 digital cards with
 * 16 IO points and 16 terminal rows each), 1 managed switch with 24 wired
 * ports, 2 HMIs and 20 field devices, all networked. ≈2,900 assets in total.
 */
const T = '2026-01-01T00:00:00.000Z';
const stamp = { createdAt: T, updatedAt: T };
const pad = (n: number, w = 3) => String(n).padStart(w, '0');

export const LARGE = { areas: 12, panelsPerArea: 10, fieldDevicesPerPanel: 20, hmisPerPanel: 2, cardsPerRack: 12 } as const;

/** Ids the perf tests navigate to. */
export const LARGE_IDS = {
  area: 'area-perf-000',
  panel: 'panel-perf-000',
  rack: 'asset-perf-plc-000',
  switch: 'asset-perf-sw-000',
  fieldDevice: 'asset-perf-fd-000-00',
  network: 'network-perf-00',
} as const;

export function largePlant(): Dataset {
  let ipSeq = 0;
  const nextIp = () => { const n = ipSeq++; return `198.18.${Math.floor(n / 250)}.${(n % 250) + 1}`; };

  const areas: Rec[] = [], panels: Rec[] = [], power: Rec[] = [], safety: Rec[] = [], networks: Rec[] = [], assets: Rec[] = [];
  const panelCount = LARGE.areas * LARGE.panelsPerArea;

  for (let a = 0; a < LARGE.areas; a++) {
    areas.push({ id: `area-perf-${pad(a)}`, name: `Test Area ${pad(a)}`, description: 'Synthetic perf area', ...stamp });
  }
  for (let n = 0; n < panelCount / 5; n++) {
    networks.push({ id: `network-perf-${pad(n, 2)}`, name: `Test Network ${pad(n, 2)}`, networkType: 'Ethernet', ...stamp });
  }

  for (let p = 0; p < panelCount; p++) {
    const areaId = `area-perf-${pad(Math.floor(p / LARGE.panelsPerArea))}`;
    const panelId = `panel-perf-${pad(p)}`;
    const networkId = `network-perf-${pad(Math.floor(p / 5), 2)}`;
    const where = { areaId, panelId };
    panels.push({ id: panelId, name: `Test Panel ${pad(p)}`, areaId, description: 'Synthetic perf panel', ...stamp });
    power.push({ id: `power-perf-${pad(p)}`, name: `Test Power ${pad(p)}`, panelId, ...stamp });
    if (p % 2 === 0) safety.push({ id: `safety-perf-${pad(p)}`, name: `Test Safety ${pad(p)}`, panelId, ...stamp });

    const rackId = `asset-perf-plc-${pad(p)}`;
    const slots = Array.from({ length: LARGE.cardsPerRack }, (_, s) => s === 0
      ? { slotNumber: 0, uid: `${rackId}-s0`, name: `Test CPU ${pad(p)}`, cardType: 'Controller', networkPorts: [{ portNumber: 1, networkId, ipAddress: nextIp() }] }
      : {
          slotNumber: s, uid: `${rackId}-s${s}`, name: `Test DI Card ${pad(p)}-${s}`, cardType: 'Digital', ioPointCount: '16',
          ioPoints: Array.from({ length: 16 }, (_, i) => ({ label: `Test Point ${s}.${i}`, signalType: 'DI', wiringType: '' })),
          terminalWiring: Array.from({ length: 16 }, (_, i) => ({ terminal: `T${i + 1}`, label: `W${p}-${s}-${i}` })),
        });
    assets.push({ id: rackId, name: `Test PLC Rack ${pad(p)}`, assetClass: 'PLC', ...where, slots, ...stamp });

    const fdIds: string[] = [];
    for (let f = 0; f < LARGE.fieldDevicesPerPanel; f++) {
      const id = `asset-perf-fd-${pad(p)}-${pad(f, 2)}`;
      fdIds.push(id);
      assets.push({
        id, name: `Test Field Device ${pad(p)}-${pad(f, 2)}`, assetClass: 'Field Device', ...where,
        networkPorts: [{ portNumber: 1, networkId, ipAddress: nextIp() }],
        fieldDeviceWiring: Array.from({ length: 8 }, (_, i) => ({ terminal: `X${i + 1}`, label: `FD${p}-${f}-${i}` })),
        ...stamp,
      });
    }
    for (let h = 0; h < LARGE.hmisPerPanel; h++) {
      assets.push({
        id: `asset-perf-hmi-${pad(p)}-${h}`, name: `Test HMI ${pad(p)}-${h}`, assetClass: 'HMI', ...where,
        networkPorts: [{ portNumber: 1, networkId, ipAddress: nextIp() }], ...stamp,
      });
    }
    assets.push({
      id: `asset-perf-sw-${pad(p)}`, name: `Test Switch ${pad(p)}`, assetClass: 'Network Switch', assetSubclass: 'Managed', ...where,
      switchNetworks: [{ networkId }],
      switchPorts: [
        ...fdIds.map((assetId, i) => ({ portName: `Port ${i + 1}`, networkId, assetId })),
        { portName: `Port ${fdIds.length + 1}`, networkId, assetId: rackId, slotNumber: 0 },
      ],
      ...stamp,
    });
  }
  return { areas, panels, power, safety, networks, assets };
}
