import type { MediaFields, MediaItem } from './media.js';

import { ENTITY_STORES } from './db.js';
import { encodeBase64Parts, mapEntityMediaAsync, readMediaForExport } from './media.js';
/* ============================================================
   JSON EXPORT FORMAT
   Owns the Blueprint JSON export file (format v1):

     { "appName": "blueprint", "version": 1, "exportedAt": "<ISO>",
       "scope"?: { "roots": [{ store, id, name }] },   ← "Selected items" exports only
       "data": { "<store>": [ record, … ], …, "settings"?: [ { id, value }, … ] } }

   Every media entry (images[] and namedPhotos{slot: []}, on entity
   records and on each item of the `checklistItems` setting) is written as a
   `data:<mime>;base64,…` string of the original bytes. This is the format
   used before the media store existed, so files import into older and newer
   builds alike. Formatting (whitespace) has never mattered, since the
   importer uses JSON.parse.

   This module holds the rules every reader and writer of the format shares
   (envelope constants, validation, where media-bearing records live) and the
   low-memory streaming writer. Used by operations.ts (export + import),
   json-merge.ts and media-restore.ts. The matching low-memory reader is
   json-export-reader.ts.

   Only imports db.ts (constants) and media.ts, so it can be unit-tested
   without the DOM/app module graph.
   ============================================================ */

/** `appName` every Blueprint JSON export carries; files without it are rejected. */
export const JSON_EXPORT_APP = 'blueprint';

/** Format version written by this build. Importers accept any number (there has only ever been v1). */
export const JSON_EXPORT_VERSION = 1;

/** Id of the settings row whose `value` is the list of custom checklist items (which carry media). */
export const CHECKLIST_SETTING_ID = 'checklistItems';

/**
 * How many pending parts the writer collects before folding them into its
 * running Blob. Folding keeps the parts array, and the small JSON strings in
 * it, from growing with the export. The browser composes Blobs by reference,
 * so a fold doesn't copy earlier data.
 */
const FOLD_EVERY_PARTS = 256;

/** Data-URL MIME type when a stored Blob has none (what FileReader itself would write). */
const FALLBACK_MIME = 'application/octet-stream';

/** The `data` section: store name → that store's rows. */
export type JsonExportData = Record<string, any[]>;

/** One selected root of a "Selected items" export (informational; importers only test for presence). */
export interface JsonExportRoot { store: string, id: string, name: string }

/** A parsed JSON export file. */
export interface JsonExportPayload {
  appName: string,
  version: number,
  exportedAt?: string,
  /** Present only on "Selected items" exports, which hold part of a plant (see operations.ts import guard). */
  scope?: { roots: JsonExportRoot[] },
  data: JsonExportData,
}

/**
 * True when a parsed value is a Blueprint JSON export. This is the one
 * validity check shared by "Import" and "Restore Photos from Backup", which
 * previously each had their own version of it.
 */
export function isJsonExportPayload(value: unknown): value is JsonExportPayload {
  const p = value as Partial<JsonExportPayload> | null;
  return typeof p === 'object' && p !== null
    && p.appName === JSON_EXPORT_APP
    && typeof p.version === 'number'
    && typeof p.data === 'object' && p.data !== null;
}

/** True for the `settings` row that holds the custom checklist items. */
export function isChecklistSetting(store: string, row: unknown): boolean {
  return store === 'settings' && (row as { id?: unknown } | null)?.id === CHECKLIST_SETTING_ID;
}

/** Whether `store` is one of the entity stores (whose rows are themselves media-bearing records). */
function isEntityStore(store: string): boolean {
  return (ENTITY_STORES as readonly string[]).includes(store);
}

/**
 * The media-bearing records inside one row of the `data` section:
 *   - an entity row is itself such a record;
 *   - the checklist settings row holds them in its `value` array;
 *   - any other settings row holds none.
 * This is the one place that knows checklist items live inside a setting.
 * Before, that special case was repeated in export, import and backup restore.
 */
export function mediaRecordsOf(store: string, row: any): MediaFields[] {
  if (isEntityStore(store)) return [row];
  if (isChecklistSetting(store, row)) return Array.isArray(row.value) ? row.value : [];
  return [];
}

/**
 * Calls `fn` for every media-bearing record in a `data` section (see mediaRecordsOf).
 * Read-only. Used for photo counts and size estimates before an export or import starts.
 */
export function forEachMediaRecord(data: JsonExportData, fn: (record: MediaFields, store: string) => void): void {
  for (const [store, rows] of Object.entries(data)) {
    if (!Array.isArray(rows)) continue;
    for (const row of rows) for (const record of mediaRecordsOf(store, row)) fn(record, store);
  }
}

/**
 * Returns `row` with each media-bearing record in it replaced by `await fn(record)`.
 * Entity rows map to fn(row); the checklist row maps each `value` item; other
 * settings rows are returned unchanged. Records are processed one at a time,
 * in order, because `fn` typically encodes or decodes full-resolution photos and
 * running those concurrently could exhaust a phone's memory.
 */
export async function mapRowMediaRecords<T extends Record<string, any>>(
  store: string,
  row: T,
  fn: (record: Record<string, any>) => Promise<Record<string, any>>,
): Promise<T> {
  if (isEntityStore(store)) return await fn(row) as T;
  if (!isChecklistSetting(store, row)) return row;
  const value: Record<string, any>[] = [];
  for (const item of Array.isArray(row.value) ? row.value : []) value.push(await fn(item));
  return { ...row, value };
}

/* ---- MEDIA PLACEHOLDER TOKENS ---- */

/**
 * Stand-in strings for media entries while a record passes through JSON text.
 * The writer swaps each photo for a token, runs JSON.stringify on the now-small
 * record, then splits the text on the tokens and streams the photo's base64 in
 * at each one. The reader (json-export-reader.ts) does the reverse: it writes a
 * token in place of each photo string it skips, then recognises it with parse().
 * Each token is a plain JSON string, so it survives JSON.stringify unescaped.
 */
export interface MediaTokens {
  /** The placeholder string for media #n. */
  token(n: number): string,
  /**
   * Matches one *quoted* token inside JSON text, capturing n. Meant for
   * String.split(), which puts the captured n strings at the odd indexes.
   */
  pattern: RegExp,
  /** The n of a value that is exactly one of these tokens, else null (the reader's reverse of token()). */
  parse(value: unknown): number | null,
}

/**
 * Creates the token set for one export/import run. A random nonce is built
 * into every token, so text a user typed can never be mistaken for one (a
 * notes field containing "@@bp-media-0@@" stays text). The token alphabet
 * ([@a-z0-9-]) needs no JSON escaping, which is what lets `pattern` match the
 * stringified form directly.
 */
export function createMediaTokens(): MediaTokens {
  const prefix = `@@bp-media-${crypto.randomUUID().replace(/-/g, '')}-`;
  const exact = new RegExp(`^${prefix}(\\d+)@@$`);
  return {
    token: n => `${prefix}${n}@@`,
    pattern: new RegExp(`"${prefix}(\\d+)@@"`),
    parse: value => {
      const match = typeof value === 'string' ? exact.exec(value) : null;
      return match ? Number(match[1]) : null;
    },
  };
}

/* ---- ERRORS ---- */

/** Toast text for a file that isn't JSON at all (or was cut off). */
export const NOT_JSON_MESSAGE = 'Invalid file: not valid JSON';
/** Toast text for JSON that isn't a Blueprint export. */
export const NOT_BLUEPRINT_MESSAGE = 'Invalid file: not a Blueprint JSON export';

/**
 * Thrown by readJsonExportFile() when the chosen file can't be used as an
 * import. Its message is user-facing, so callers show it as-is. Any other error
 * (e.g. the file can't be read) is a genuine failure and is reported as one.
 */
export class InvalidExportFileError extends Error {
  constructor(message: typeof NOT_JSON_MESSAGE | typeof NOT_BLUEPRINT_MESSAGE) {
    super(message);
    this.name = 'InvalidExportFileError';
  }
}

/* ---- STREAMING WRITER ---- */

/**
 * Builds one large Blob from many small parts without holding them all as JS
 * strings: parts are folded into a running Blob every FOLD_EVERY_PARTS pushes.
 */
class BlobAssembler {
  private folded: Blob = new Blob([]);
  private pending: BlobPart[] = [];

  /** Appends parts in order. */
  push(...parts: BlobPart[]): void {
    this.pending.push(...parts);
    if (this.pending.length >= FOLD_EVERY_PARTS) {
      this.folded = new Blob([this.folded, ...this.pending]);
      this.pending = [];
    }
  }

  /** The finished Blob, with the given MIME type. */
  finish(type: string): Blob {
    return new Blob([this.folded, ...this.pending], { type });
  }
}

/**
 * Turns records into JSON Blob parts with each photo streamed in as chunked
 * base64. Works in two steps per row, so a whole row's photos are never held
 * as strings:
 *   tokenize(): swap each media entry for a token, remembering its loaded MediaItem;
 *   emit():     JSON.stringify the row, then splice each photo's base64 parts in at its token.
 */
class RecordSerializer {
  /** Media entries that had no available bytes (left out of the file, as before). */
  missing = 0;
  private next = 0;
  private readonly items = new Map<number, MediaItem>();

  constructor(private readonly tokens: MediaTokens, private readonly onPhoto?: () => void) {}

  /**
   * Returns a copy of `record` with every media entry replaced by a token.
   * Entries whose bytes are unavailable are dropped (and counted) exactly as the
   * pre-streaming exporter did. Loading a MediaItem only fetches a Blob handle
   * from IndexedDB; no bytes are read until emit().
   */
  async tokenize(record: Record<string, any>): Promise<Record<string, any>> {
    return mapEntityMediaAsync(record, async entry => {
      const [item] = await readMediaForExport(entry);
      if (!item?.blob || item.missing) {
        this.missing++;
        this.onPhoto?.(); // still "processed", so the progress bar reaches 100%
        return null;
      }
      const n = this.next++;
      this.items.set(n, item);
      return this.tokens.token(n);
    });
  }

  /**
   * Serialises a tokenized value to Blob parts. String.split() with the token
   * pattern's capture group alternates [json, n, json, n, …, json]: even indexes
   * are JSON text to keep, and odd indexes name the media to splice in as
   * `"data:<mime>;base64,<payload>"`.
   * Clears the remembered MediaItems afterwards so their Blob handles can be freed.
   */
  async emit(value: unknown): Promise<BlobPart[]> {
    const pieces = JSON.stringify(value).split(this.tokens.pattern);
    const parts: BlobPart[] = [];
    for (let i = 0; i < pieces.length; i++) {
      if (i % 2 === 0) {
        if (pieces[i]) parts.push(pieces[i]);
        continue;
      }
      const item = this.items.get(Number(pieces[i])) as MediaItem;
      const blob = item.blob as Blob;
      // Matches the header FileReader wrote in the pre-streaming exporter (the Blob's own type).
      parts.push(`"data:${blob.type || item.mimeType || FALLBACK_MIME};base64,`, ...await encodeBase64Parts(blob), '"');
      this.onPhoto?.();
    }
    this.items.clear();
    return parts;
  }
}

/**
 * Writes a JSON export file as a Blob, streaming every photo's base64 in small
 * chunks. Output is compact (no indentation) but otherwise the same v1 format
 * as before: same envelope, same keys, media as data URLs. It parses to the same
 * value the old in-memory exporter produced. The one difference: a Blob with no
 * MIME type gets the item's recorded type in its header instead of FileReader's
 * generic one.
 *
 * Memory contract: peak JS memory is about one record's non-media JSON plus one
 * ENCODE_SLICE_BYTES slice of one photo, regardless of export size. Encoded data
 * accumulates in Blobs, which the browser keeps outside the JS heap. The old
 * exporter held every photo as base64 text plus a full stringified copy (~1 GB
 * for 250 MB of photos), which is what crashed phones.
 *
 * @param data - Store name → rows, in the order they should appear. Rows are
 *   as stored (media as MediaRefs); `settings` rows are included only if present.
 * @param meta - Extra envelope fields (e.g. `scope` for a "Selected items" export).
 * @param onPhoto - Called once per media entry processed (written or skipped as unavailable).
 * @returns The file Blob and how many media entries were left out as unavailable.
 */
export async function buildJsonExportBlob(
  data: JsonExportData,
  meta: Pick<JsonExportPayload, 'scope'> = {},
  onPhoto?: () => void,
): Promise<{ blob: Blob, missing: number }> {
  const serializer = new RecordSerializer(createMediaTokens(), onPhoto);
  const out = new BlobAssembler();

  // Envelope: stringify the small header object, drop its closing brace and open "data".
  const header = JSON.stringify({ appName: JSON_EXPORT_APP, version: JSON_EXPORT_VERSION, exportedAt: new Date().toISOString(), ...meta });
  out.push(header.slice(0, -1), ',"data":{');

  let firstStore = true;
  for (const [store, rows] of Object.entries(data)) {
    out.push(`${firstStore ? '' : ','}${JSON.stringify(store)}:[`);
    firstStore = false;
    for (let i = 0; i < rows.length; i++) {
      if (i > 0) out.push(',');
      // One row at a time: tokenize its media records, then emit it.
      const tokenized = await mapRowMediaRecords(store, rows[i], record => serializer.tokenize(record));
      out.push(...await serializer.emit(tokenized));
    }
    out.push(']');
  }
  out.push('}}');

  return { blob: out.finish('application/json'), missing: serializer.missing };
}
