import type { Rec, StoreName } from './db.js';

/**
 * Cross-store integrity rules checked after every e2e test (see fixtures.ts).
 * Each rule is a plain, pure function over a full DB snapshot, so the same
 * checks can be reused from unit tests. A violation means the app left the
 * database in a state the UI can't represent consistently.
 */
export type Snapshot = Record<StoreName, Rec[]>;

/** Scalar foreign-key fields and the store each must point into. */
const SCALAR_REFS: Record<string, StoreName> = {
  areaId: 'areas',
  panelId: 'panels',
  powerId: 'power',
  safetyId: 'safety',
  networkId: 'networks',
};

const ENTITY_STORES: StoreName[] = ['areas', 'panels', 'power', 'safety', 'networks', 'assets'];

export function findInvariantViolations(db: Snapshot): string[] {
  const errors: string[] = [];
  const ids = Object.fromEntries(
    ENTITY_STORES.map(s => [s, new Set((db[s] || []).map(r => r.id))])
  ) as Record<StoreName, Set<string>>;
  const assetsById = new Map((db.assets || []).map(a => [a.id, a]));
  const label = (store: string, r: Rec) => `${store}/${r.name ?? r.id}`;

  const checkRef = (where: string, field: string, value: unknown, store: StoreName) => {
    if (value && !ids[store].has(value as string)) errors.push(`${where}: ${field} → missing ${store} "${value}"`);
  };

  for (const store of ENTITY_STORES) {
    for (const r of db[store] || []) {
      const where = label(store, r);

      // Scalar foreign keys.
      for (const [field, target] of Object.entries(SCALAR_REFS)) checkRef(where, field, r[field], target);

      // Network-port tables (HMI / Field Device assets, PLC network cards).
      (r.networkPorts || []).forEach((p: any, i: number) => checkRef(`${where} networkPorts[${i}]`, 'networkId', p.networkId, 'networks'));
      (r.switchNetworks || []).forEach((p: any, i: number) => checkRef(`${where} switchNetworks[${i}]`, 'networkId', p.networkId, 'networks'));
      (r.switchPorts || []).forEach((p: any, i: number) => {
        const w = `${where} switchPorts[${i}]`;
        checkRef(w, 'networkId', p.networkId, 'networks');
        checkRef(w, 'assetId', p.assetId, 'assets');
        // A port wired to a PLC card addresses it by slotNumber, which shifts on reorder/delete.
        if (p.assetId && p.slotNumber != null) {
          const rack = assetsById.get(p.assetId);
          if (rack && !rack.slots?.[p.slotNumber]) errors.push(`${w}: slot ${p.slotNumber} no longer exists on ${rack.name ?? rack.id}`);
        }
      });

      // PLC rack slots.
      (r.slots || []).forEach((s: any, i: number) => {
        const w = `${where} slots[${i}]`;
        if (s.slotNumber !== i) errors.push(`${w}: slotNumber ${s.slotNumber} ≠ array index ${i}`);
        checkRef(w, 'networkId', s.networkId, 'networks'); // pre-networkPorts card shape
        (s.networkPorts || []).forEach((p: any, j: number) => checkRef(`${w} networkPorts[${j}]`, 'networkId', p.networkId, 'networks'));
        (s.powerBus || []).forEach((e: any, j: number) => {
          if (e.refId && !ids.power.has(e.refId) && !ids.safety.has(e.refId)) errors.push(`${w} powerBus[${j}]: refId → missing power/safety "${e.refId}"`);
        });
      });
    }
  }

  // An asset in a panel must share that panel's area (the cascade in saveEntityForm).
  const panelsById = new Map((db.panels || []).map(p => [p.id, p]));
  for (const a of db.assets || []) {
    const panel = a.panelId ? panelsById.get(a.panelId) : undefined;
    if (panel?.areaId && a.areaId !== panel.areaId) {
      errors.push(`assets/${a.name ?? a.id}: areaId "${a.areaId}" ≠ its panel's areaId "${panel.areaId}"`);
    }
  }

  // Names are unique per entity type (validateUniqueName).
  for (const store of ENTITY_STORES) {
    const seen = new Map<string, number>();
    for (const r of db[store] || []) if (r.name) seen.set(r.name, (seen.get(r.name) || 0) + 1);
    for (const [name, n] of seen) if (n > 1) errors.push(`${store}: duplicate name "${name}" ×${n}`);
  }

  // Network rules the UI enforces (js/renderers/tables.ts, js/operations.ts):
  //  - an IP is used once per network, across assets, switch VLANs and PLC cards
  //  - switch VLANs are Ethernet networks; Unmanaged has at most 1, Router at most 2
  //  - a switch port's network is one of that switch's VLANs
  const netsById = new Map((db.networks || []).map(n => [n.id, n]));
  const ipOwners = new Map<string, string[]>();
  const addIps = (owner: string, rows: any[] | undefined) => {
    for (const p of rows || []) {
      if (!p?.ipAddress || !p.networkId || !netsById.has(p.networkId)) continue;
      const key = `${p.networkId} ${String(p.ipAddress).trim()}`;
      ipOwners.set(key, [...(ipOwners.get(key) || []), owner]);
    }
  };
  for (const a of db.assets || []) {
    const where = label('assets', a);
    if (a.ipAddress && a.networkId) addIps(where, [a]);
    addIps(where, a.switchNetworks);
    addIps(where, a.networkPorts);
    (a.slots || []).forEach((s: any, i: number) => addIps(`${where} slots[${i}]`, s.networkPorts));

    if (a.assetClass !== 'Network Switch') continue;
    const vlans: any[] = a.switchNetworks || [];
    vlans.forEach((v, i) => {
      const net = netsById.get(v.networkId);
      if (net && net.networkType !== 'Ethernet') errors.push(`${where} switchNetworks[${i}]: VLAN on non-Ethernet network "${net.name}"`);
    });
    const max = a.assetSubclass === 'Unmanaged' ? 1 : a.assetSubclass === 'Router' ? 2 : Infinity;
    if (vlans.length > max) errors.push(`${where}: ${vlans.length} VLANs, ${a.assetSubclass} allows ${max}`);
    const vlanIds = new Set(vlans.map(v => v.networkId));
    (a.switchPorts || []).forEach((p: any, i: number) => {
      if (p.networkId && !vlanIds.has(p.networkId)) errors.push(`${where} switchPorts[${i}]: network "${p.networkId}" is not one of this switch's VLANs`);
    });
  }
  for (const [key, owners] of ipOwners) {
    if (owners.length > 1) errors.push(`IP ${key.split(' ')[1]} on network ${key.split(' ')[0]} used ${owners.length} times: ${owners.join('; ')}`);
  }

  // Undo history must only point at records that still exist.
  const history = (db.settings || []).find(s => s.id === 'editHistory')?.value || [];
  history.forEach((h: any, i: number) => {
    // FORM_TYPE.PLC_SLOT entries store the parent rack asset's id (js/entity-config.ts).
    const store = (h.type === '__plc_slot__' ? 'assets' : h.type) as StoreName;
    if (ids[store] && !ids[store].has(h.id)) errors.push(`editHistory[${i}] (${h.label}): record "${h.id}" no longer exists`);
  });

  // Photo pointers (MediaRef, js/media.ts) must resolve to a row in the media
  // store, unless already flagged damaged. Rows nothing points at are fine:
  // collectOrphanMedia() reclaims them later by design.
  const mediaIds = new Set((db.media || []).map(r => r.id));
  const checkMedia = (where: string, v: unknown): void => {
    if (Array.isArray(v)) { v.forEach((x, i) => checkMedia(`${where}[${i}]`, x)); return; }
    if (!v || typeof v !== 'object') return;
    const o = v as Record<string, unknown>;
    if (typeof o.mediaId === 'string' && !o.damaged && !mediaIds.has(o.mediaId)) errors.push(`${where}: photo → missing media "${o.mediaId}"`);
    for (const [k, x] of Object.entries(o)) checkMedia(`${where}.${k}`, x);
  };
  for (const store of ENTITY_STORES) for (const r of db[store] || []) checkMedia(label(store, r), r);
  checkMedia('settings/checklistItems', (db.settings || []).find(s => s.id === 'checklistItems')?.value);

  return errors;
}
