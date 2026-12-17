import type { DbRecord } from './db.js';

import { getAll, putRaw } from './db.js';
import { ASSET_CLASS_NETWORK_PORTS, CARD_TYPE_NET_TYPES, LEGACY_ASSET_NETWORK_KEYS, LEGACY_SLOT_NETWORK_KEYS } from './entity-config.js';
import { buildLegacyNetworkPortRow } from './utils.js';
/* ============================================================
   LEGACY NETWORK LINK MIGRATION
   Records saved before Network Ports existed hold one connection as
   scalar fields (networkId + ipAddress/subnetMask/gateway/nodeAddress)
   on an HMI / Field Device asset or on a PLC Controller/Communication
   card. Every editor now reads and writes networkPorts[] only, so a
   legacy record that reaches an editor loses its link on the first
   save (NET-01, NET-14 in NETWORK_TEST_FINDINGS.md).

   upgradeLegacyNetworkLinks() rewrites one asset into the current
   shape. It runs:
     1. at startup over every asset (migrateLegacyNetworkLinks), and
     2. when a record is opened in the detail panel, for records that
        arrived (e.g. by import) after this launch's startup pass.
   Both write with putRaw: a shape upgrade is not a user edit, so
   updatedAt and the undo history are left alone. Idempotent.
   ============================================================ */

/**
 * Moves a legacy scalar connection into networkPorts[] on one record (asset or
 * PLC slot) and deletes the scalar keys. Returns the rewritten copy, or null when
 * the record has nothing to upgrade.
 *
 * A record that already has ports keeps them; its leftover scalar keys are just
 * dropped, matching what every editor already does on save.
 */
function upgradeOne<T extends Record<string, any>>(rec: T, keys: readonly string[]): T | null {
  if (!keys.some(k => k in rec)) return null;
  const out: Record<string, any> = { ...rec };
  if (!out.networkPorts?.length && out.networkId) out.networkPorts = [buildLegacyNetworkPortRow(out)];
  for (const k of keys) delete out[k];
  return out as T;
}

/**
 * Pure: the asset with every legacy network link (its own, if it is an HMI /
 * Field Device, and its Controller/Communication cards') moved into
 * networkPorts[]. Returns null when nothing changes, so callers can skip the write.
 */
export function upgradeLegacyNetworkLinks(asset: DbRecord): DbRecord | null {
  let changed = false;
  let out: DbRecord = asset;

  if (ASSET_CLASS_NETWORK_PORTS.has(asset.assetClass)) {
    const upgraded = upgradeOne(asset, LEGACY_ASSET_NETWORK_KEYS);
    if (upgraded) { out = upgraded; changed = true; }
  }

  if (Array.isArray(asset.slots)) {
    const slots = asset.slots.map((s: any) =>
      (s && CARD_TYPE_NET_TYPES.has(s.cardType) && upgradeOne(s, LEGACY_SLOT_NETWORK_KEYS)) || s);
    if (slots.some((s: any, i: number) => s !== asset.slots[i])) { out = { ...out, slots }; changed = true; }
  }

  return changed ? out : null;
}

/**
 * Startup pass: upgrades every legacy asset in the database. Runs on each launch
 * (no "done" flag) because a JSON or Excel import from an older file can bring
 * legacy records back; the scan is one read of the assets store.
 * @returns How many assets were rewritten.
 */
export async function migrateLegacyNetworkLinks(): Promise<number> {
  let migrated = 0;
  for (const asset of await getAll('assets')) {
    const upgraded = upgradeLegacyNetworkLinks(asset);
    if (!upgraded) continue;
    await putRaw('assets', upgraded);
    migrated++;
  }
  return migrated;
}
