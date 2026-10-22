import type { InlineMediaItem } from './media.js';
import type { JsonExportPayload } from './json-format.js';

import { base64DecodedSize, base64Padding, mapEntityMedia } from './media.js';
import {
  InvalidExportFileError, NOT_BLUEPRINT_MESSAGE, NOT_JSON_MESSAGE,
  createMediaTokens, isJsonExportPayload, mapRowMediaRecords,
} from './json-format.js';
/* ============================================================
   JSON EXPORT READER
   Opens a Blueprint JSON export (format: see json-format.ts) without
   ever holding its photos in the JS heap. Used by "Import" (Replace
   All and Merge, operations.ts) and "Restore Photos from Backup"
   (media-restore.ts).

   Why: `JSON.parse(await file.text())` needs the whole file as one
   string plus a parsed copy full of base64 photo strings, roughly
   2 × the file size. A 300 MB+ export crashes a phone, the same way
   the old exporter did.

   How: the file is scanned as raw BYTES, in chunks. Every byte is kept
   except the contents of strings that start with a
   `data:<mime>;base64,` header (the photos). Each of those is
   replaced by a placeholder token and remembered by its position in
   the file. The kept bytes, which are all of the plant's text data
   and usually a few MB, are then parsed normally. Each photo becomes
   a *lazy* InlineMediaItem whose blob is `file.slice(start, end)`.
   That slice is disk-backed and zero-copy; its base64 is decoded
   (media.ts inlineEntryToBlob) only when that one photo is stored.

   Byte-level scanning is safe for UTF-8: every byte that matters to
   JSON structure (`"`, `\`) is ASCII (< 0x80), and every byte of a
   multi-byte UTF-8 character is ≥ 0x80, so they can never be confused.

   The result has exactly the shape JSON.parse would give, except that
   photos are lazy entries instead of base64 strings, so callers change
   very little.
   ============================================================ */

/** Bytes read per step. Bounds the scanner's own memory; each chunk is released once scanned. */
export const READ_CHUNK_BYTES = 4 * 1024 * 1024;

/**
 * Longest string start the scanner buffers while deciding whether it's a photo.
 * Covers `"data:` + any realistic MIME type + `;base64,`. A string that hasn't
 * matched by then is ordinary text.
 */
const HEADER_PEEK_BYTES = 128;

const QUOTE = 0x22;      // "
const BACKSLASH = 0x5c;  // \
const COMMA = 0x2c;      // ,
/** The opening quote plus `data:`. Every photo string starts with these bytes. */
const DATA_PREFIX = Array.from('"data:', c => c.charCodeAt(0));
/** A complete photo header, from the opening quote to the comma. Captures the MIME type. */
const HEADER_RE = /^"data:([^";,]*);base64,$/;

/** Fallback MIME type when a header names none (matches base64ToBlob()). */
const DEFAULT_MIME = 'image/jpeg';

/** One photo string found by the scanner, by absolute byte offsets in the file. */
interface Capture {
  /** `data:<mime>;base64,` (no quote): the start of the original string. */
  header: string,
  mimeType: string,
  /** Offset of the opening quote. */
  stringStart: number,
  /** Offset of the first base64 character. */
  payloadStart: number,
  /** Offset of the closing quote. */
  end: number,
  /** The string contained a backslash escape. The exporter never writes one; such strings are restored verbatim. */
  hasEscape: boolean,
}

/** Options for readJsonExportFile(). */
export interface ReadJsonExportOptions {
  /** Called after each chunk with bytes read so far and the file size. */
  onProgress?: (bytesRead: number, totalBytes: number) => void,
  /** Override READ_CHUNK_BYTES (tests use tiny chunks to exercise every boundary case). */
  chunkBytes?: number,
}

/**
 * Where the next string-relevant byte is in `chunk`, starting at `from`: the
 * closing quote, a backslash escape, or neither in this chunk. Uses native
 * indexOf (fast on multi-MB base64), and only searches for the quote up to the
 * first backslash, so each byte is scanned at most twice.
 */
function nextStringEvent(chunk: Uint8Array, from: number): { kind: 'quote' | 'escape' | 'none', at: number } {
  const bs = chunk.indexOf(BACKSLASH, from);
  const searchEnd = bs < 0 ? chunk.length : bs;
  const q = chunk.subarray(from, searchEnd).indexOf(QUOTE);
  if (q >= 0) return { kind: 'quote', at: from + q };
  if (bs >= 0) return { kind: 'escape', at: bs };
  return { kind: 'none', at: chunk.length };
}

/**
 * Reads a Blueprint JSON export with photos left in the file (see the module
 * header). The file must stay available until the import finishes, since lazy
 * photos are read from it when stored.
 *
 * Memory contract: about the size of the plant's non-photo JSON, plus one chunk.
 * It does not grow with the photos.
 *
 * @param file - The chosen export file (any Blob).
 * @param options - Progress callback; chunk size override for tests.
 * @returns The payload: same shape as JSON.parse would give, with each photo
 *   in a media field as a lazy InlineMediaItem (`base64: true`, exact `size`).
 * @throws InvalidExportFileError if the file isn't valid JSON (including a cut-off
 *   file) or isn't a Blueprint export. Other errors (e.g. the file can't be read)
 *   propagate unchanged.
 */
export async function readJsonExportFile(file: Blob, options: ReadJsonExportOptions = {}): Promise<JsonExportPayload> {
  const { onProgress, chunkBytes = READ_CHUNK_BYTES } = options;
  const tokens = createMediaTokens();
  const encoder = new TextEncoder();

  const kept: Uint8Array<ArrayBuffer>[] = [];   // the bytes that will be parsed: everything but photo payloads
  const captures: Capture[] = [];

  // Scanner state, carried across chunk boundaries:
  //   outside: between strings;  peek: deciding whether a new string is a photo;
  //   plain:   inside an ordinary string;  media: skipping a photo's base64.
  let mode: 'outside' | 'peek' | 'plain' | 'media' = 'outside';
  let escape = false;            // the previous byte was a backslash inside a string
  let peek: number[] = [];       // a string's first bytes (from its quote) while in 'peek'
  let stringStart = 0;
  let current: Capture | null = null;

  for (let base = 0; base < file.size; base += chunkBytes) {
    const chunk = new Uint8Array(await file.slice(base, base + chunkBytes).arrayBuffer());
    // Start of the run of this chunk's bytes still to be copied into `kept`, or
    // null while the bytes are being buffered (peek) or skipped (media).
    let keepFrom: number | null = mode === 'outside' || mode === 'plain' ? 0 : null;
    const keepUpTo = (end: number) => {
      if (keepFrom !== null && end > keepFrom) kept.push(chunk.slice(keepFrom, end)); // slice() copies, so the chunk can be freed
    };

    let i = 0;
    while (i < chunk.length) {
      if (mode === 'outside') {
        const q = chunk.indexOf(QUOTE, i);
        if (q < 0) break;
        // A string starts. Hold its bytes back until we know whether it's a photo.
        keepUpTo(q);
        keepFrom = null;
        mode = 'peek';
        peek = [QUOTE];
        stringStart = base + q;
        i = q + 1;
        continue;
      }

      if (mode === 'peek') {
        const b = chunk[i++];
        peek.push(b);
        if (b === QUOTE) {
          // The string ended while still short: it's ordinary text.
          kept.push(Uint8Array.from(peek));
          keepFrom = i;
          mode = 'outside';
        } else if (b === BACKSLASH
          || (peek.length <= DATA_PREFIX.length && b !== DATA_PREFIX[peek.length - 1])
          || peek.length > HEADER_PEEK_BYTES) {
          // Not a photo (escape, no "data:" prefix, or no header within the limit):
          // emit what was buffered and carry on as an ordinary string.
          kept.push(Uint8Array.from(peek));
          keepFrom = i;
          mode = 'plain';
          escape = b === BACKSLASH;
        } else if (b === COMMA) {
          const header = String.fromCharCode(...peek);
          const match = HEADER_RE.exec(header);
          if (match) {
            mode = 'media';
            current = {
              header: header.slice(1), mimeType: match[1] || DEFAULT_MIME,
              stringStart, payloadStart: base + i, end: 0, hasEscape: false,
            };
          } else {
            kept.push(Uint8Array.from(peek)); // e.g. "data:text,hello", not base64
            keepFrom = i;
            mode = 'plain';
          }
        }
        continue;
      }

      // 'plain' or 'media': inside a string, looking for its closing quote.
      if (escape) { escape = false; i++; continue; } // the escaped byte is part of the string
      const event = nextStringEvent(chunk, i);
      if (event.kind === 'none') { i = chunk.length; continue; }
      if (event.kind === 'escape') {
        if (current) current.hasEscape = true;
        escape = true;
        i = event.at + 1;
        continue;
      }
      // Closing quote.
      i = event.at + 1;
      if (mode === 'media' && current) {
        // Put a token where the photo string was, and remember where its base64 lives.
        current.end = base + event.at;
        captures.push(current);
        kept.push(encoder.encode(JSON.stringify(tokens.token(captures.length - 1))));
        current = null;
        keepFrom = i;
      }
      mode = 'outside';
    }

    keepUpTo(chunk.length);
    onProgress?.(Math.min(base + chunkBytes, file.size), file.size);
  }

  // Parse the photo-free text. The Blob joins the kept chunks and decodes UTF-8
  // correctly even where a multi-byte character was split between chunks.
  // A file cut off mid-string leaves unbalanced JSON, so it fails here too.
  let payload: unknown;
  try {
    payload = JSON.parse(await new Blob(kept).text());
  } catch {
    throw new InvalidExportFileError(NOT_JSON_MESSAGE);
  }
  if (!isJsonExportPayload(payload)) throw new InvalidExportFileError(NOT_BLUEPRINT_MESSAGE);

  await resolveTokens(payload, file, captures, tokens.parse);
  return payload;
}

/**
 * Replaces every placeholder token in a parsed payload, in place:
 *   1. In media fields (entity rows, and checklist items inside the checklist
 *      setting, via mapRowMediaRecords), each token becomes a lazy photo.
 *   2. Any token left anywhere else (a data URL typed into a notes field, say)
 *      gets its exact original string back, so non-photo data is unchanged.
 * Strings that had escapes are always restored as ordinary strings. They still
 * import, through the base64-string path.
 */
async function resolveTokens(
  payload: JsonExportPayload,
  file: Blob,
  captures: Capture[],
  parseToken: (value: unknown) => number | null,
): Promise<void> {
  /** The capture's original JSON string value, read back from the file. */
  const originalString = async (c: Capture): Promise<string> =>
    c.hasEscape
      ? JSON.parse(await file.slice(c.stringStart, c.end + 1).text()) as string // the raw literal, escapes and all
      : c.header + await file.slice(c.payloadStart, c.end).text();

  // Build each photo's lazy entry. Its exact decoded size comes from the payload
  // length and the '=' padding in its last two characters (a tiny read).
  const lazy: Array<InlineMediaItem | string> = [];
  for (const c of captures) {
    if (c.hasEscape) { lazy.push(await originalString(c)); continue; }
    const length = c.end - c.payloadStart;
    const tail = await file.slice(Math.max(c.payloadStart, c.end - 2), c.end).text();
    lazy.push({
      blob: file.slice(c.payloadStart, c.end),
      mimeType: c.mimeType,
      size: base64DecodedSize(length, base64Padding(tail)),
      base64: true,
    });
  }

  // 1. Media fields.
  const used = new Set<number>();
  for (const [store, rows] of Object.entries(payload.data)) {
    if (!Array.isArray(rows)) continue;
    for (let r = 0; r < rows.length; r++) {
      rows[r] = await mapRowMediaRecords(store, rows[r], async record => mapEntityMedia(record, entry => {
        const n = parseToken(entry);
        if (n === null) return entry;
        used.add(n);
        return lazy[n];
      }));
    }
  }
  if (used.size === captures.length) return;

  // 2. Leftover tokens (not in a media field), including object keys. Rare, so only walked when needed.
  const restore = async (value: unknown): Promise<unknown> => {
    const n = parseToken(value);
    if (n !== null) return originalString(captures[n]);
    if (Array.isArray(value)) {
      for (let k = 0; k < value.length; k++) value[k] = await restore(value[k]);
      return value;
    }
    if (value === null || typeof value !== 'object' || value instanceof Blob) return value;
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      const k = parseToken(key);
      out[k === null ? key : await originalString(captures[k])] = await restore(val);
    }
    return out;
  };
  payload.data = await restore(payload.data) as JsonExportPayload['data'];
  // Envelope fields (e.g. scope root names) could in theory hold a token too.
  if (payload.scope) payload.scope = await restore(payload.scope) as JsonExportPayload['scope'];
}
