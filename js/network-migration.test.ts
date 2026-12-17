import { describe, it, expect } from 'vitest';
import { upgradeLegacyNetworkLinks } from './network-migration.js';

/* ============================================================
   upgradeLegacyNetworkLinks() — moves pre-Network-Ports scalar
   links into networkPorts[] (NET-01 / NET-14 in
   NETWORK_TEST_FINDINGS.md). Test data is fictional (RFC 5737 IPs).
   ============================================================ */
describe('upgradeLegacyNetworkLinks', () => {
  it('moves an HMI\'s scalar link into a Port 1 row and drops the scalar keys', () => {
    const out = upgradeLegacyNetworkLinks({ id: 'h', assetClass: 'HMI', networkId: 'n1', ipAddress: '192.0.2.40', subnetMask: '255.255.255.0' });
    expect(out).toEqual({ id: 'h', assetClass: 'HMI', networkPorts: [{ portNumber: 1, networkId: 'n1', ipAddress: '192.0.2.40', subnetMask: '255.255.255.0' }] });
  });

  it('keeps existing ports and only drops leftover scalar keys', () => {
    const ports = [{ portNumber: 1, networkId: 'n2', ipAddress: '192.0.2.5' }];
    const out = upgradeLegacyNetworkLinks({ id: 'h', assetClass: 'Field Device', networkId: 'n1', ipAddress: '192.0.2.40', networkPorts: ports });
    expect(out).toEqual({ id: 'h', assetClass: 'Field Device', networkPorts: ports });
  });

  it('upgrades a Communication card\'s link and drops its card-level protocol', () => {
    const rack = { id: 'r', assetClass: 'PLC', slots: [
      { slotNumber: 0, cardType: 'Communication', networkId: 'cn', nodeAddress: '3', protocol: 'ControlNet' },
      { slotNumber: 1, cardType: 'Digital', ioPointCount: '16' },
    ] };
    const out = upgradeLegacyNetworkLinks(rack);
    expect(out?.slots[0]).toEqual({ slotNumber: 0, cardType: 'Communication', networkPorts: [{ portNumber: 1, networkId: 'cn', nodeAddress: '3' }] });
    expect(out?.slots[1]).toBe(rack.slots[1]);   // untouched card is the same object
  });

  it('returns null when nothing needs upgrading, so no write happens', () => {
    expect(upgradeLegacyNetworkLinks({ id: 'h', assetClass: 'HMI', networkPorts: [] })).toBeNull();
    // Only HMI / Field Device own ports; other classes keep their scalar fields.
    expect(upgradeLegacyNetworkLinks({ id: 'v', assetClass: 'VFD', networkId: 'n1' })).toBeNull();
    expect(upgradeLegacyNetworkLinks({ id: 'r', assetClass: 'PLC', slots: [{ cardType: 'Controller', networkPorts: [] }] })).toBeNull();
  });

  it('is idempotent', () => {
    const once = upgradeLegacyNetworkLinks({ id: 'h', assetClass: 'HMI', networkId: 'n1', ipAddress: '192.0.2.40' });
    expect(upgradeLegacyNetworkLinks(once!)).toBeNull();
  });
});
