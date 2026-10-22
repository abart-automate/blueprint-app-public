import { describe, it, expect } from 'vitest';

import { mapRefsDeep, refStoreFor } from './entity-refs.js';

/**
 * The single definition of "this field is a reference" (refStoreFor) and the
 * one traversal over those fields (mapRefsDeep). Both the merge importer
 * (remapRefsDeep) and the scoped exporter (collectExportScope) are built on
 * them, so these cases double as regression tests for both.
 */

describe('refStoreFor', () => {
  it('maps fixed-store keys, including assetId for asset-to-asset links', () => {
    expect(refStoreFor('areaId', {})).toBe('areas');
    expect(refStoreFor('panelId', {})).toBe('panels');
    expect(refStoreFor('powerId', {})).toBe('power');
    expect(refStoreFor('safetyId', {})).toBe('safety');
    expect(refStoreFor('networkId', {})).toBe('networks');
    expect(refStoreFor('assetId', {})).toBe('assets');
  });

  it('resolves assignedToId through its sibling assignedToType ("Plant" is not a reference)', () => {
    expect(refStoreFor('assignedToId', { assignedToType: 'Area' })).toBe('areas');
    expect(refStoreFor('assignedToId', { assignedToType: 'Panel' })).toBe('panels');
    expect(refStoreFor('assignedToId', { assignedToType: 'Plant' })).toBeNull();
    expect(refStoreFor('assignedToId', {})).toBeNull();
  });

  it('resolves PLC power-bus refId through its sibling type (the previously missed case)', () => {
    expect(refStoreFor('refId', { type: 'Power' })).toBe('power');
    expect(refStoreFor('refId', { type: 'Safety Circuit' })).toBe('safety');
    expect(refStoreFor('refId', { type: 'Something else' })).toBeNull();
    expect(refStoreFor('refId', {})).toBeNull();
  });

  it('never treats ordinary or Object.prototype-named keys as references', () => {
    expect(refStoreFor('name', {})).toBeNull();
    expect(refStoreFor('mediaId', {})).toBeNull();
    expect(refStoreFor('constructor', {})).toBeNull();
    expect(refStoreFor('refId', { type: 'constructor' })).toBeNull();
  });
});

describe('mapRefsDeep', () => {
  const remap = (tables: Record<string, Record<string, string>>) =>
    (store: string, id: string) => tables[store]?.[id] ?? id;

  it('rewrites references at every depth, including powerBus refId, and leaves other fields alone', () => {
    const plc = {
      id: 'plc', name: 'PLC-1', panelId: 'p-old',
      slots: [{
        name: 'Card 1',
        networkPorts: [{ portNumber: 1, networkId: 'n-old', ipAddress: '10.0.0.1' }],
        powerBus: [
          { type: 'Power', refId: 'pw-old', wiring: [{ terminal: '1', label: 'L+' }] },
          { type: 'Safety Circuit', refId: 's-old', wiring: [] },
        ],
      }],
      switchPorts: [{ portName: 'Gi1', assetId: 'a-old', networkId: 'n-old' }],
      images: [{ mediaId: 'm1', mimeType: 'image/jpeg' }],
    };
    const out = mapRefsDeep(plc, remap({
      panels: { 'p-old': 'p-new' }, networks: { 'n-old': 'n-new' }, power: { 'pw-old': 'pw-new' },
      safety: { 's-old': 's-new' }, assets: { 'a-old': 'a-new' },
    }));

    expect(out.panelId).toBe('p-new');
    expect(out.slots[0].networkPorts[0].networkId).toBe('n-new');
    expect(out.slots[0].powerBus[0].refId).toBe('pw-new');
    expect(out.slots[0].powerBus[1].refId).toBe('s-new');
    expect(out.switchPorts[0]).toEqual({ portName: 'Gi1', assetId: 'a-new', networkId: 'n-new' });
    // Non-reference data is copied unchanged (media ids are not entity ids).
    expect(out.slots[0].powerBus[0].wiring).toEqual([{ terminal: '1', label: 'L+' }]);
    expect(out.images).toEqual([{ mediaId: 'm1', mimeType: 'image/jpeg' }]);
    expect(out.slots[0].networkPorts[0].ipAddress).toBe('10.0.0.1');
  });

  it('keeps ids with no remap entry, empty refs, and Plant-wide assignments as they are', () => {
    const net = { id: 'n', assignedToType: 'Plant', assignedToId: 'x', powerId: '', areaId: 'unmapped' };
    expect(mapRefsDeep(net, remap({ areas: {} }))).toEqual(net);
  });

  it('remaps assignedToId using the store its assignedToType names', () => {
    const net = { assignedToType: 'Panel', assignedToId: 'p-old' };
    expect(mapRefsDeep(net, remap({ panels: { 'p-old': 'p-new' }, areas: { 'p-old': 'wrong' } })).assignedToId).toBe('p-new');
  });

  it('never mutates its input and passes Blobs through by identity', () => {
    const blob = new Blob(['x']);
    const input = { panelId: 'a', nested: { blob } };
    const out = mapRefsDeep(input, () => 'b');
    expect(input.panelId).toBe('a');
    expect(out.panelId).toBe('b');
    expect(out.nested.blob).toBe(blob);
  });

  it('reports each reference to fn exactly once with its store (the visit-only use)', () => {
    const seen: string[] = [];
    mapRefsDeep({ panelId: 'p', slots: [{ powerBus: [{ type: 'Power', refId: 'pw' }] }] }, (store, id) => {
      seen.push(`${store}:${id}`);
      return id;
    });
    expect(seen.sort()).toEqual(['panels:p', 'power:pw']);
  });
});
