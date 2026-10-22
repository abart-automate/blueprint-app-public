import type { DbRecord } from './db.js';
import type { EntityType } from './entity-config.js';

import { ASSIGN_STORE_MAP } from './entity-config.js';
import { mapRefsDeep } from './entity-refs.js';
/* ============================================================
   EXPORT SCOPE
   Decides which records a "JSON — Selected items" export contains, so the
   file can be merge-imported into a different install with no broken
   links. Two rules, applied in order:

   1. DOWN (containment), from the selected roots only.
      Everything that lives inside a selected Area or Panel: its panels,
      power, safety circuits, assets, and the networks assigned to it,
      recursively. Power, safety, network and asset roots contain nothing.

   2. OUT (references), transitively, each record on its own.
      Every record that anything included so far points at (networks,
      power supplies, safety circuits, connected assets, the parent panel
      and area, …) is added, and its own references are followed in turn.
      A referenced record is NOT expanded downward: exporting Panel A, whose
      switch connects to an asset on Panel B, brings Panel B's record (so
      the asset keeps its parent) but not Panel B's other contents.
      Without this limit one shared network would pull in the whole plant.

   What counts as a reference is defined once, in entity-refs.ts, and the
   merge importer remaps exactly the same fields.

   Pure (no DOM, no IndexedDB): the caller passes every record in.
   ============================================================ */

/** One selected record: what the user ticked in the picker. */
export interface ExportRoot { store: EntityType, id: string }

/** Every entity record, by store, as passed in by the caller. */
export type ScopeSource = Record<EntityType, DbRecord[]>;

/** The outcome of a scope computation. */
export interface ExportScope {
  /** Included records per store, in the source's order. */
  data: Record<EntityType, DbRecord[]>,
  /** Total records included. */
  total: number,
  /** How many of `total` came in only through rule 2 (references), shown as "M related" in the picker. */
  related: number,
}

/**
 * Stores whose records contain other records (rule 1). Other stores can be
 * referenced but never contain anything. For example, a network's assets are
 * linked to it, not inside it.
 */
const CONTAINER_STORES: ReadonlySet<EntityType> = new Set<EntityType>(['areas', 'panels']);

/** Map key for a record across all stores (ids are UUIDs, but they're only unique within a store). */
const keyOf = (store: EntityType, id: string) => `${store}:${id}`;

/**
 * The containers a record directly lives in: its `areaId`, its `panelId`, and
 * its `assignedToId` (resolved through `assignedToType`, which is how networks
 * are assigned to an Area or Panel). Only CONTAINER_STORES targets count.
 */
function containersOf(record: DbRecord): Array<[EntityType, string]> {
  const out: Array<[EntityType, string]> = [];
  if (record.areaId)  out.push(['areas', record.areaId]);
  if (record.panelId) out.push(['panels', record.panelId]);
  const assignStore = ASSIGN_STORE_MAP[record.assignedToType ?? ''];
  if (assignStore && CONTAINER_STORES.has(assignStore) && record.assignedToId) out.push([assignStore, record.assignedToId]);
  return out;
}

/**
 * Builds the lookup indexes once, and returns a function that computes the scope
 * for any set of roots. The picker calls it on every checkbox change, so the
 * O(records) indexing isn't repeated per call.
 * @param source - Every entity record, by store.
 * @returns `(roots) => ExportScope`.
 */
export function createExportScopeCollector(source: ScopeSource): (roots: ExportRoot[]) => ExportScope {
  const stores = Object.keys(source) as EntityType[];

  // id → record, per store, for resolving references.
  const byKey = new Map<string, { store: EntityType, record: DbRecord }>();
  // container key → the records directly inside it (rule 1's edges).
  const contents = new Map<string, Array<{ store: EntityType, record: DbRecord }>>();
  for (const store of stores) {
    for (const record of source[store]) {
      if (!record.id) continue;
      byKey.set(keyOf(store, record.id), { store, record });
      for (const [cStore, cId] of containersOf(record)) {
        const k = keyOf(cStore, cId);
        if (!contents.has(k)) contents.set(k, []);
        contents.get(k)!.push({ store, record });
      }
    }
  }

  return (roots: ExportRoot[]): ExportScope => {
    const included = new Set<string>();

    // Rule 1, DOWN: breadth-first from the roots through containment only.
    const down: string[] = [];
    for (const { store, id } of roots) {
      const k = keyOf(store, id);
      if (byKey.has(k) && !included.has(k)) { included.add(k); down.push(k); }
    }
    while (down.length) {
      for (const child of contents.get(down.shift()!) ?? []) {
        const k = keyOf(child.store, child.record.id as string);
        if (included.has(k)) continue;
        included.add(k);
        // Only containers have contents, so only they need to be expanded further.
        if (CONTAINER_STORES.has(child.store)) down.push(k);
      }
    }
    const containedCount = included.size;

    // Rule 2, OUT: worklist over everything included so far. Each newly found
    // reference is added and queued so *its* references are followed too,
    // but it is never expanded downward (no `contents` lookup here). The
    // `included` set doubles as the visited set, so reference cycles end.
    const out = [...included];
    while (out.length) {
      const { record } = byKey.get(out.pop()!)!;
      mapRefsDeep(record, (store, id) => {
        const k = keyOf(store, id);
        if (byKey.has(k) && !included.has(k)) { included.add(k); out.push(k); }
        return id; // visiting only; the returned copy is discarded
      });
    }

    const data = Object.fromEntries(stores.map(store => [
      store,
      source[store].filter(r => r.id && included.has(keyOf(store, r.id))),
    ])) as Record<EntityType, DbRecord[]>;
    return { data, total: included.size, related: included.size - containedCount };
  };
}

/**
 * One-shot form of createExportScopeCollector(): the records to export for
 * `roots` under the two rules in the module header. Roots that no longer
 * exist are ignored.
 */
export function collectExportScope(roots: ExportRoot[], source: ScopeSource): ExportScope {
  return createExportScopeCollector(source)(roots);
}
