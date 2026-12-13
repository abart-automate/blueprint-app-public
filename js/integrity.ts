import type { DbRecord } from './db.js';

/* ============================================================
   CROSS-RECORD INTEGRITY HELPERS
   Pure, DOM-free functions that keep references between records valid
   when one record changes shape (slot reorder/delete) or disappears
   (delete). Wired in by renderers/detail.ts, operations.ts and app.ts.
   ============================================================ */

/**
 * Gives every PLC slot a stable `uid` (kept if present and unique, minted
 * otherwise). A slot's slotNumber is its array position and changes on every
 * reorder/delete, so anything that must find "this card" later (undo
 * history, switch-port wiring) keys on uid instead. Duplicate uids — e.g. a
 * duplicated card that copied its source's uid — keep the first occurrence
 * and mint a new one for the rest.
 */
export function withSlotUids<T extends Record<string, any>>(slots: T[]): (T & { uid: string })[] {
  const seen = new Set<string>();
  return slots.map(s => {
    let uid: string = s.uid;
    if (!uid || seen.has(uid)) uid = crypto.randomUUID();
    seen.add(uid);
    return { ...s, uid };
  });
}

/**
 * Switch ports wired to a PLC card address it as (rack assetId, slotNumber).
 * Given a rack's slots before and after a reorder/delete (both carrying
 * uids), returns the switch-port list with those references moved to the
 * card's new position — or unwired (assetId '', slotNumber null) if the card
 * was deleted. Returns null when nothing changed.
 */
export function remapSwitchPortSlots(
  switchPorts: Array<Record<string, any>> | undefined,
  rackId: string,
  before: Array<{ uid: string }>,
  after: Array<{ uid: string }>,
): Array<Record<string, any>> | null {
  if (!switchPorts?.length) return null;
  const newIndex = new Map(after.map((s, i) => [s.uid, i]));
  let changed = false;
  const ports = switchPorts.map(p => {
    if (p.assetId !== rackId || p.slotNumber == null) return p;
    const uid = before[p.slotNumber]?.uid;
    const next = uid != null ? newIndex.get(uid) : undefined;
    if (next === p.slotNumber) return p;
    changed = true;
    return next == null ? { ...p, assetId: '', slotNumber: null } : { ...p, slotNumber: next };
  });
  return changed ? ports : null;
}

/** Scalar foreign-key fields cleared to '' when their target is deleted. */
const SCALAR_REF_FIELDS = ['areaId', 'panelId', 'powerId', 'safetyId', 'networkId'] as const;

function stripScalarRefs(obj: Record<string, any>, deleted: Set<string>): Record<string, any> | null {
  let out: Record<string, any> | null = null;
  for (const f of SCALAR_REF_FIELDS) {
    if (obj[f] && deleted.has(obj[f])) { out ??= { ...obj }; out[f] = ''; }
  }
  if (obj.assignedToId && deleted.has(obj.assignedToId)) {
    out ??= { ...obj }; out.assignedToId = ''; out.assignedToType = '';
  }
  return out;
}

function stripPorts(ports: any[] | undefined, deleted: Set<string>): any[] | null {
  if (!ports?.some(p => p.networkId && deleted.has(p.networkId))) return null;
  return ports.map(p => (p.networkId && deleted.has(p.networkId) ? { ...p, networkId: '' } : p));
}

/**
 * Returns a copy of `rec` with every reference to a deleted record removed,
 * or null if it held none. Scalar refs become ''; network ports keep the port
 * but lose the network; switch VLAN rows and slot power-bus rows that only
 * exist to point at the deleted record are dropped; switch ports wired to a
 * deleted network/asset are unwired.
 */
export function stripDeletedRefs(rec: DbRecord, deleted: Set<string>): DbRecord | null {
  let out: DbRecord | null = stripScalarRefs(rec, deleted);
  const edit = (): DbRecord => (out ??= { ...rec });

  const ports = stripPorts(rec.networkPorts, deleted);
  if (ports) edit().networkPorts = ports;

  if (rec.switchNetworks?.some((r: any) => deleted.has(r.networkId))) {
    edit().switchNetworks = rec.switchNetworks.filter((r: any) => !deleted.has(r.networkId));
  }

  if (rec.switchPorts?.some((p: any) => deleted.has(p.networkId) || deleted.has(p.assetId))) {
    edit().switchPorts = rec.switchPorts.map((p: any) => {
      let q = p;
      if (deleted.has(q.networkId)) q = { ...q, networkId: '' };
      if (deleted.has(q.assetId))   q = { ...q, assetId: '', slotNumber: null };
      return q;
    });
  }

  if (Array.isArray(rec.slots)) {
    let slotsChanged = false;
    const slots = rec.slots.map((s: any) => {
      let t: any = stripScalarRefs(s, deleted) ?? s;
      const sp = stripPorts(t.networkPorts, deleted);
      if (sp) t = { ...t, networkPorts: sp };
      if (t.powerBus?.some((e: any) => deleted.has(e.refId))) {
        t = { ...t, powerBus: t.powerBus.filter((e: any) => !deleted.has(e.refId)) };
      }
      if (t !== s) slotsChanged = true;
      return t;
    });
    if (slotsChanged) edit().slots = slots;
  }

  return out;
}

/**
 * Applies one panel's photo changes to the photo list as stored now, rather
 * than overwriting it: another tab may have added or removed photos on the
 * same record since this panel loaded it.
 *   - `stored`    the record's list as read just now (MediaRef pointers).
 *   - `baseline`  mediaIds this panel showed when it loaded / last saved.
 *   - `local`     what this panel shows now.
 * Photos removed here (in baseline, not in local) are dropped; photos added
 * here (in local, not in baseline) are appended. Everything else in `stored`
 * — including other tabs' additions — is kept in its stored order.
 */
export function mergeMediaChanges<R extends { mediaId?: string }>(
  stored: readonly R[] | undefined,
  baseline: readonly string[],
  local: readonly R[],
): R[] {
  const before = new Set(baseline);
  const now = new Set(local.map(m => m.mediaId));
  const removed = new Set(baseline.filter(id => !now.has(id)));
  const out = (stored || []).filter(r => !r.mediaId || !removed.has(r.mediaId));
  const present = new Set(out.map(r => r.mediaId));
  for (const m of local) {
    if (m.mediaId && !before.has(m.mediaId) && !present.has(m.mediaId)) { out.push(m); present.add(m.mediaId); }
  }
  return out;
}
