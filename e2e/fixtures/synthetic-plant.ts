import type { Dataset } from '../helpers/db.js';

/**
 * Small, entirely fictional plant dataset for e2e tests. No real site,
 * equipment, network or personal data — keep it that way: names use the
 * "Test" prefix and IPs come from the RFC 5737 documentation range
 * (192.0.2.0/24), which is never routable.
 *
 * Fixed ids make assertions readable; timestamps are fixed so diffs are stable.
 */
const T = '2026-01-01T00:00:00.000Z';
const stamp = { createdAt: T, updatedAt: T };

export const IDS = {
  area: 'area-test-1',
  area2: 'area-test-2',
  panel: 'panel-test-1',
  power: 'power-test-1',
  network: 'network-test-1',
  hmi: 'asset-test-hmi',
  rack: 'asset-test-plc',
  switch: 'asset-test-switch',
} as const;

export const syntheticPlant: Dataset = {
  areas: [
    { id: IDS.area,  name: 'Test Area North', ...stamp },
    { id: IDS.area2, name: 'Test Area South', ...stamp },
  ],
  panels: [
    { id: IDS.panel, name: 'Test Panel 1', areaId: IDS.area, ...stamp },
  ],
  power: [
    { id: IDS.power, name: 'Test Power 1', panelId: IDS.panel, ...stamp },
  ],
  networks: [
    { id: IDS.network, name: 'Test Network 1', networkType: 'Ethernet', powerId: IDS.power, ...stamp },
  ],
  assets: [
    {
      id: IDS.hmi, name: 'Test HMI 1', assetClass: 'HMI',
      areaId: IDS.area, panelId: IDS.panel,
      networkPorts: [{ portNumber: 1, networkId: IDS.network, ipAddress: '192.0.2.10' }],
      ...stamp,
    },
    {
      id: IDS.rack, name: 'Test PLC Rack 1', assetClass: 'PLC',
      areaId: IDS.area, panelId: IDS.panel,
      slots: [
        { slotNumber: 0, name: 'Test CPU',       cardType: 'Controller', networkPorts: [{ portNumber: 1, networkId: IDS.network, ipAddress: '192.0.2.20' }] },
        { slotNumber: 1, name: 'Test Spare Card', cardType: 'Specialty',  terminalWiring: [] },
      ],
      ...stamp,
    },
    {
      // Port 1 is wired to the rack's CPU card, addressed as (rack id, slotNumber 0).
      id: IDS.switch, name: 'Test Switch 1', assetClass: 'Network Switch', assetSubclass: 'Managed',
      areaId: IDS.area, panelId: IDS.panel,
      switchNetworks: [{ networkId: IDS.network }],
      switchPorts: [{ portName: 'Port 1', networkId: IDS.network, assetId: IDS.rack, slotNumber: 0 }],
      ...stamp,
    },
  ],
};
