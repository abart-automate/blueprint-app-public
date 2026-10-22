import { describe, it, expect } from 'vitest';

import { readJsonExportFile } from './json-export-reader.js';
import { InvalidExportFileError } from './json-format.js';
import { inlineEntryToBlob } from './media.js';

/**
 * The low-memory JSON export reader. Its contract: the result equals
 * JSON.parse(file text), except that each photo in a media field is a lazy
 * entry (base64 left in the file) instead of a data-URL string. Most tests
 * check that contract directly by turning lazy entries back into strings and
 * comparing with JSON.parse, at every chunk size from 1 byte up, so every
 * place a header, payload, escape, quote or UTF-8 character can be split
 * between chunks is exercised.
 */

const b64 = (bytes: number[]) => btoa(String.fromCharCode(...bytes));
const PHOTO_10 = Array.from({ length: 10 }, (_, i) => (i * 53 + 7) % 256); // 10 bytes → "==" padding
const PHOTO_9  = Array.from({ length: 9 },  (_, i) => (i * 31 + 200) % 256); // 9 bytes → no padding
const PHOTO_11 = Array.from({ length: 11 }, (_, i) => (i * 17 + 3) % 256);  // 11 bytes → "=" padding
const url = (bytes: number[], type = 'image/png') => `data:${type};base64,${b64(bytes)}`;

/** A file exercising every shape the reader must handle. */
const SAMPLE = {
  appName: 'blueprint', version: 1, exportedAt: '2026-10-22T00:00:00.000Z',
  data: {
    areas: [{ id: 'a1', name: 'Hall "Nord" \\ Ünïcode 日本 🙂', notes: url([1, 2, 3], 'text/plain'), empty: '', short: 'd', dataish: 'data:text,hello' }],
    assets: [{
      id: 'x1', name: 'Pump',
      images: [url(PHOTO_10), url(PHOTO_9, 'image/jpeg')],
      namedPhotos: { 'Name "plate"': [url(PHOTO_11, 'video/mp4')] },
      wiring: [{ terminal: '1', label: 'data:' }],
    }],
    settings: [
      { id: 'checklistItems', value: [{ id: 'c1', label: 'Walkdown', images: [url(PHOTO_9)] }] },
      { id: 'plantName', value: url([9, 9], 'image/png') }, // a data URL in a non-media field stays a string
    ],
  },
};

/** Lazy entries → their original data-URL strings, so a reader result can be compared with JSON.parse. */
async function unlazy(value: unknown): Promise<unknown> {
  if (Array.isArray(value)) return Promise.all(value.map(unlazy));
  if (value && typeof value === 'object' && !(value instanceof Blob)) {
    const item = value as { base64?: true, blob?: Blob, mimeType?: string };
    if (item.base64 && item.blob) return `data:${item.mimeType};base64,${await item.blob.text()}`;
    return Object.fromEntries(await Promise.all(Object.entries(value).map(async ([k, v]) => [k, await unlazy(v)])));
  }
  return value;
}

describe('readJsonExportFile', () => {
  const compact = JSON.stringify(SAMPLE);
  const pretty = JSON.stringify(SAMPLE, null, 2);

  it('equals JSON.parse at every chunk size (compact and pretty-printed files)', async () => {
    for (const text of [compact, pretty]) {
      const file = new Blob([text]);
      for (let chunkBytes = 1; chunkBytes <= 64; chunkBytes++) {
        const payload = await readJsonExportFile(file, { chunkBytes });
        expect(await unlazy(payload), `chunkBytes ${chunkBytes}`).toEqual(JSON.parse(text));
      }
      expect(await unlazy(await readJsonExportFile(file))).toEqual(JSON.parse(text)); // default chunk size
    }
  });

  it('turns photos in media fields (entities and checklist items) into lazy entries with exact sizes', async () => {
    const payload = await readJsonExportFile(new Blob([compact]), { chunkBytes: 5 });
    const [a, b] = payload.data.assets[0].images;
    expect(a).toMatchObject({ base64: true, mimeType: 'image/png', size: 10 });
    expect(b).toMatchObject({ base64: true, mimeType: 'image/jpeg', size: 9 });
    expect(payload.data.assets[0].namedPhotos['Name "plate"'][0]).toMatchObject({ base64: true, mimeType: 'video/mp4', size: 11 });
    expect(payload.data.settings[0].value[0].images[0]).toMatchObject({ base64: true, size: 9 });

    // Lazy entries decode to the original bytes.
    const { blob, mimeType } = await inlineEntryToBlob(a);
    expect(mimeType).toBe('image/png');
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual(PHOTO_10);
  });

  it('leaves data URLs outside media fields as the identical string', async () => {
    const payload = await readJsonExportFile(new Blob([compact]), { chunkBytes: 3 });
    expect(payload.data.areas[0].notes).toBe(SAMPLE.data.areas[0].notes);
    expect(payload.data.settings[1].value).toBe(SAMPLE.data.settings[1].value);
  });

  it('restores a data-URL object key', async () => {
    const text = JSON.stringify({ ...SAMPLE, data: { areas: [{ id: 'k', map: { [url([4, 5, 6])]: 1 } }] } });
    expect(await unlazy(await readJsonExportFile(new Blob([text]), { chunkBytes: 4 }))).toEqual(JSON.parse(text));
  });

  it('keeps a photo string containing escapes as an ordinary (still importable) string', async () => {
    // JSON allows "\/" for "/"; our exporter never writes it, but other tools could.
    // Bytes 0xFF… encode to "////", so the escapes land inside the base64 payload.
    const escaped = `data:image/png;base64,${b64([255, 255, 255, 1]).replace(/\//g, '\\/')}`;
    const text = `{"appName":"blueprint","version":1,"data":{"assets":[{"id":"x","images":["${escaped}"]}]}}`;
    for (const chunkBytes of [1, 2, 7, 1000]) {
      const payload = await readJsonExportFile(new Blob([text]), { chunkBytes });
      expect(payload.data.assets[0].images[0]).toBe(JSON.parse(text).data.assets[0].images[0]);
    }
  });

  it('rejects a cut-off file as invalid JSON wherever it is cut, including inside a photo', async () => {
    for (const cut of [1, 20, compact.indexOf('base64,') + 3, compact.length - 1]) {
      await expect(readJsonExportFile(new Blob([compact.slice(0, cut)]), { chunkBytes: 8 }))
        .rejects.toThrow(new InvalidExportFileError('Invalid file: not valid JSON'));
    }
  });

  it('rejects valid JSON that is not a Blueprint export', async () => {
    await expect(readJsonExportFile(new Blob(['{"appName":"other","version":1,"data":{}}'])))
      .rejects.toThrow(new InvalidExportFileError('Invalid file: not a Blueprint JSON export'));
    await expect(readJsonExportFile(new Blob(['[1,2,3]']))).rejects.toBeInstanceOf(InvalidExportFileError);
  });

  it('reports read progress up to the file size', async () => {
    const file = new Blob([compact]); // size is in bytes (the sample has multi-byte UTF-8)
    const seen: number[] = [];
    await readJsonExportFile(file, { chunkBytes: 100, onProgress: (done, total) => { seen.push(done); expect(total).toBe(file.size); } });
    expect(seen.at(-1)).toBe(file.size);
    expect(seen).toEqual([...seen].sort((x, y) => x - y));
  });
});
