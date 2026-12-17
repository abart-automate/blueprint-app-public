import type { Dataset, Rec } from '../helpers/db.js';
import { syntheticPlant, IDS } from './synthetic-plant.js';

/**
 * syntheticPlant plus what the Network feature tests need and the base
 * fixture lacks: one network of every type, a Field Device with two ports,
 * a Router and an Unmanaged switch, and records still in the old shape (a
 * single scalar networkId on an HMI and on a PLC card).
 *
 * Fictional data only: "Test" names, IPs from the RFC 5737 documentation
 * ranges (192.0.2.0/24, 198.51.100.0/24), which are never routable.
 */
const T = '2026-01-01T00:00:00.000Z';
const stamp = { createdAt: T, updatedAt: T };

export const NET = {
  eth: IDS.network,                 // 'Test Network 1', Ethernet, no ipRange
  ethB: 'network-test-eth-b',       // Ethernet with ipRange 198.51.100.0/24
  cnet: 'network-test-controlnet',
  dnet: 'network-test-devicenet',
  dhp: 'network-test-dhplus',
  rio: 'network-test-remoteio',
  serial: 'network-test-serial',
  other: 'network-test-other',
} as const;

export const NIDS = {
  ...IDS,
  fieldDevice: 'asset-test-field-device',
  legacyHmi: 'asset-test-hmi-legacy',
  legacyRack: 'asset-test-plc-legacy',
  router: 'asset-test-router',
  unmanaged: 'asset-test-unmanaged',
} as const;

const base = syntheticPlant;

export const networkPlant: Dataset = {
  ...base,
  networks: [
    ...(base.networks || []),
    { id: NET.ethB,   name: 'Test Network Ethernet B', networkType: 'Ethernet', ipRange: '198.51.100.0/24', gateway: '198.51.100.1', vlanId: '20', ...stamp },
    { id: NET.cnet,   name: 'Test ControlNet',  networkType: 'ControlNet', ...stamp },
    { id: NET.dnet,   name: 'Test DeviceNet',   networkType: 'DeviceNet', baudRate: '250K', powerId: IDS.power, ...stamp },
    { id: NET.dhp,    name: 'Test DH Plus',     networkType: 'DH+', dhChannel: 'A', baudRate: '57.6K', ...stamp },
    { id: NET.rio,    name: 'Test Remote IO',   networkType: 'Remote-IO', baudRate: '115.2K', ...stamp },
    { id: NET.serial, name: 'Test Serial',      networkType: 'Serial', protocol: 'RS485', baudRate: '9600', ...stamp },
    { id: NET.other,  name: 'Test Other Net',   networkType: 'Other', ...stamp },
  ],
  assets: [
    ...(base.assets || []),
    {
      id: NIDS.fieldDevice, name: 'Test Field Device 1', assetClass: 'Field Device',
      areaId: IDS.area, panelId: IDS.panel,
      networkPorts: [
        { portNumber: 1, networkId: NET.ethB, ipAddress: '198.51.100.30', subnetMask: '255.255.255.0' },
        { portNumber: 2, networkId: NET.dnet, nodeAddress: '5' },
      ],
      ...stamp,
    },
    {
      // Old shape: one network link stored on the asset itself, no networkPorts.
      id: NIDS.legacyHmi, name: 'Test HMI Legacy', assetClass: 'HMI',
      areaId: IDS.area, panelId: IDS.panel,
      networkId: IDS.network, ipAddress: '192.0.2.40', subnetMask: '255.255.255.0',
      ...stamp,
    },
    {
      // Old shape on a PLC card: networkId on the slot, no networkPorts.
      id: NIDS.legacyRack, name: 'Test PLC Rack Legacy', assetClass: 'PLC',
      areaId: IDS.area, panelId: IDS.panel,
      slots: [{ slotNumber: 0, name: 'Test Legacy Comms', cardType: 'Communication', networkId: NET.cnet, nodeAddress: '3' }],
      ...stamp,
    },
    {
      id: NIDS.router, name: 'Test Router 1', assetClass: 'Network Switch', assetSubclass: 'Router',
      areaId: IDS.area, panelId: IDS.panel,
      switchNetworks: [{ networkId: IDS.network, ipAddress: '192.0.2.1' }, { networkId: NET.ethB, ipAddress: '198.51.100.1' }],
      switchPorts: [{ portName: 'WAN', networkId: IDS.network, assetId: '', slotNumber: null }],
      ...stamp,
    },
    {
      id: NIDS.unmanaged, name: 'Test Unmanaged Switch', assetClass: 'Network Switch', assetSubclass: 'Unmanaged',
      areaId: IDS.area, panelId: IDS.panel,
      switchNetworks: [{ networkId: NET.ethB }],
      switchPorts: [
        { portName: 'Port 1', networkId: NET.ethB, assetId: NIDS.fieldDevice, slotNumber: null },
        { portName: 'Port 2', networkId: NET.ethB, assetId: '', slotNumber: null },
      ],
      ...stamp,
    },
  ] as Rec[],
};
