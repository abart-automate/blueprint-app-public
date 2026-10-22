import type { EntityType } from './entity-config.js';

import { ASSIGN_STORE_MAP } from './entity-config.js';
/* ============================================================
   ENTITY REFERENCES
   The single definition of "this field holds the id of a record in
   store X", plus one generic deep traversal over those fields.

   Used by:
     - json-merge.ts   remapRefsDeep(): rewrites old ids to new ids on merge import
     - export-scope.ts collectExportScope(): finds every record a selection links to
     - export.ts / import.ts (REF_FIELD_MAP): Excel ref columns

   Keeping the rule in one place means the merge importer and the scoped
   exporter can never disagree about what counts as a link. (They did once:
   PLC power-bus entries were never remapped, because `refId` was missing
   from the merge importer's private key list.)

   Only imports entity-config.ts, so it stays unit-testable without the
   app's DOM/IndexedDB module graph.
   ============================================================ */

/**
 * Top-level ref fields that point at a fixed store. The Excel exporter/importer
 * gives each of these a resolved-name column plus a hidden raw-id column.
 */
export const REF_FIELD_MAP: Record<string, EntityType> = {
  areaId:    'areas',
  panelId:   'panels',
  powerId:   'power',
  safetyId:  'safety',
  networkId: 'networks',
};

/**
 * Every key whose value is an id into a fixed store, at any nesting depth:
 * REF_FIELD_MAP plus `assetId`, which is used for asset-to-asset links
 * (e.g. switchPorts[].assetId). The two keys whose store depends on a sibling
 * field (`assignedToId`, `refId`) are handled in refStoreFor().
 */
export const MERGE_REF_STORE_KEYS: Record<string, EntityType> = { ...REF_FIELD_MAP, assetId: 'assets' };

/** Own-property lookup, so a key like "constructor" never resolves to an Object.prototype member. */
function lookup<V>(map: Record<string, V>, key: unknown): V | null {
  return typeof key === 'string' && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null;
}

/**
 * The store that `parent[key]` points into, or null if that field isn't a reference.
 *
 * Three kinds of reference exist:
 *   - fixed-store keys (MERGE_REF_STORE_KEYS), e.g. `networkId` → networks;
 *   - `assignedToId`, whose store comes from its sibling `assignedToType`
 *     ('Area' | 'Panel' | …, via ASSIGN_STORE_MAP; 'Plant' maps to null);
 *   - `refId` on PLC slot power-bus entries (`{ type: 'Power' | 'Safety Circuit', refId }`),
 *     whose store comes from its sibling `type`. Those type labels are the same
 *     strings ASSIGN_STORE_MAP is keyed by, so no separate table is needed.
 *
 * @param key - Field name being inspected.
 * @param parent - The object that owns `key`, for the sibling-typed cases.
 * @returns The target store, or null when the field holds no record id.
 */
export function refStoreFor(key: string, parent: Record<string, any>): EntityType | null {
  if (key === 'assignedToId') return lookup(ASSIGN_STORE_MAP, parent.assignedToType);
  if (key === 'refId')        return lookup(ASSIGN_STORE_MAP, parent.type);
  return lookup(MERGE_REF_STORE_KEYS, key);
}

/**
 * Returns a deep copy of `value` with every reference id replaced by
 * `fn(store, id)`. A field counts as a reference when refStoreFor() names a
 * store for it and its value is a non-empty string. Every other field is copied
 * as-is, recursing into arrays and plain objects. Blobs are returned by identity
 * (they aren't JSON and may be large). Pass an `fn` that returns `id` unchanged
 * to just visit references.
 *
 * Generic over `T` because it walks arbitrary nested JSON (wiring tables,
 * slots[].networkPorts, switchPorts, …), not one record shape; the runtime
 * checks below are the real type guard. Same reasoning as the original
 * remapRefsDeep() it was extracted from.
 *
 * @param value - Any JSON-like value (typically one entity record).
 * @param fn - Maps one (store, id) reference to its replacement id.
 * @returns A new value; the input is never mutated.
 */
export function mapRefsDeep<T>(value: T, fn: (store: EntityType, id: string) => string): T {
  if (Array.isArray(value)) return value.map(v => mapRefsDeep(v, fn)) as T;
  if (value === null || typeof value !== 'object' || value instanceof Blob) return value;

  const src = value as Record<string, any>;
  const out: Record<string, any> = {};
  for (const [key, val] of Object.entries(src)) {
    const store = refStoreFor(key, src);
    // An empty or non-string value in a ref field is "no link". Copy it through
    // (recursing does nothing for scalars) instead of passing it to fn.
    out[key] = store && typeof val === 'string' && val ? fn(store, val) : mapRefsDeep(val, fn);
  }
  return out as T;
}
