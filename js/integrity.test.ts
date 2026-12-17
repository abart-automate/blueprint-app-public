import { describe, it, expect } from 'vitest';
import { mergeMediaChanges, mergeTableRows, renumberDuplicatePorts, withSlotUids, remapSwitchPortSlots, stripDeletedRefs } from './integrity.js';

describe('withSlotUids', () => {
  it('keeps existing uids and mints missing ones', () => {
    const out = withSlotUids([{ uid: 'a', name: 'x' }, { name: 'y' }]);
    expect(out[0].uid).toBe('a');
    expect(out[1].uid).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('re-mints a duplicated uid, keeping the first occurrence', () => {
    const out = withSlotUids([{ uid: 'a' }, { uid: 'a' }]);
    expect(out[0].uid).toBe('a');
    expect(out[1].uid).not.toBe('a');
  });
});

describe('remapSwitchPortSlots', () => {
  const before = [{ uid: 'cpu' }, { uid: 'io' }];
  const port = (slotNumber: number | null, assetId = 'rack') => ({ portName: 'P1', assetId, slotNumber });

  it('moves a port to its card\'s new position after a reorder', () => {
    expect(remapSwitchPortSlots([port(0)], 'rack', before, [{ uid: 'io' }, { uid: 'cpu' }]))
      .toEqual([port(1)]);
  });

  it('unwires a port whose card was deleted', () => {
    expect(remapSwitchPortSlots([port(0)], 'rack', before, [{ uid: 'io' }]))
      .toEqual([{ portName: 'P1', assetId: '', slotNumber: null }]);
  });

  it('returns null when nothing moved, or the port points at another rack / no slot', () => {
    expect(remapSwitchPortSlots([port(0)], 'rack', before, before)).toBeNull();
    expect(remapSwitchPortSlots([port(0, 'other')], 'rack', before, [{ uid: 'io' }])).toBeNull();
    expect(remapSwitchPortSlots([port(null)], 'rack', before, [{ uid: 'io' }])).toBeNull();
  });
});

describe('stripDeletedRefs', () => {
  const del = new Set(['gone']);

  it('returns null for a record with no reference to a deleted id', () => {
    expect(stripDeletedRefs({ id: 'r', areaId: 'keep', networkPorts: [{ networkId: 'keep' }] }, del)).toBeNull();
  });

  it('clears scalar refs and assignment', () => {
    expect(stripDeletedRefs({ id: 'r', powerId: 'gone', assignedToType: 'Area', assignedToId: 'gone' }, del))
      .toMatchObject({ powerId: '', assignedToType: '', assignedToId: '' });
  });

  it('unlinks network ports, drops VLAN rows, unwires switch ports', () => {
    const out = stripDeletedRefs({
      id: 'sw',
      networkPorts:   [{ portNumber: 1, networkId: 'gone' }],
      switchNetworks: [{ networkId: 'gone' }, { networkId: 'keep' }],
      switchPorts:    [{ networkId: 'gone', assetId: 'gone', slotNumber: 2 }],
    }, del);
    expect(out?.networkPorts).toEqual([{ portNumber: 1, networkId: '' }]);
    expect(out?.switchNetworks).toEqual([{ networkId: 'keep' }]);
    expect(out?.switchPorts).toEqual([{ networkId: '', assetId: '', slotNumber: null }]);
  });

  it('cleans PLC slot network ports and power-bus rows', () => {
    const out = stripDeletedRefs({
      id: 'rack',
      slots: [
        { slotNumber: 0, networkPorts: [{ networkId: 'gone' }] },
        { slotNumber: 1, powerBus: [{ refId: 'gone' }, { refId: 'keep' }] },
        { slotNumber: 2, name: 'untouched' },
      ],
    }, del);
    expect(out?.slots).toEqual([
      { slotNumber: 0, networkPorts: [{ networkId: '' }] },
      { slotNumber: 1, powerBus: [{ refId: 'keep' }] },
      { slotNumber: 2, name: 'untouched' },
    ]);
  });
});

describe('mergeMediaChanges', () => {
  const r = (mediaId: string) => ({ mediaId, mimeType: 'image/png' });

  it("keeps another tab's addition when this panel adds a photo", () => {
    expect(mergeMediaChanges([r('a'), r('other')], ['a'], [r('a'), r('mine')]).map(m => m.mediaId))
      .toEqual(['a', 'other', 'mine']);
  });

  it('drops a photo removed here, and only that one', () => {
    expect(mergeMediaChanges([r('a'), r('b'), r('other')], ['a', 'b'], [r('b')]).map(m => m.mediaId))
      .toEqual(['b', 'other']);
  });

  it('does not bring back a photo another tab removed', () => {
    expect(mergeMediaChanges([r('b')], ['a', 'b'], [r('a'), r('b'), r('mine')]).map(m => m.mediaId))
      .toEqual(['b', 'mine']);
  });

  it('with nothing stored yet, writes the local additions', () => {
    expect(mergeMediaChanges(undefined, [], [r('x'), r('y')]).map(m => m.mediaId)).toEqual(['x', 'y']);
  });

  it('never duplicates a photo already stored', () => {
    expect(mergeMediaChanges([r('x')], [], [r('x')]).map(m => m.mediaId)).toEqual(['x']);
  });
});

describe('mergeTableRows', () => {
  const row = (port: string, ip = '') => ({ port, ip });
  const base = [row('P1'), row('P2')];

  it('keeps the stored table when this tab did not change it', () => {
    const stored = [row('P1'), row('P2'), row('P3')];
    expect(mergeTableRows(stored, base, base)).toEqual({ rows: stored, conflict: false });
  });

  it('writes this tab\'s table when nobody else changed it', () => {
    const local = [row('P1', '192.0.2.1')];
    expect(mergeTableRows(base, base, local)).toEqual({ rows: local, conflict: false });
  });

  it('ignores key order when deciding what changed', () => {
    const reordered = [{ ip: '', port: 'P1' }, { ip: '', port: 'P2' }];
    const stored = [row('P1'), row('P2'), row('P3')];
    expect(mergeTableRows(stored, base, reordered).rows).toEqual(stored);
  });

  it('merges edits to different rows and keeps rows both tabs added', () => {
    const stored = [row('P1', '192.0.2.10'), row('P2'), row('THEIRS')];
    const local  = [row('P1'), row('P2', '192.0.2.20'), row('MINE')];
    expect(mergeTableRows(stored, base, local)).toEqual({
      rows: [row('P1', '192.0.2.10'), row('P2', '192.0.2.20'), row('THEIRS'), row('MINE')],
      conflict: false,
    });
  });

  it('flags a conflict when both tabs changed the same row, keeping this tab\'s value', () => {
    const stored = [row('P1', '192.0.2.10'), row('P2')];
    const local  = [row('P1', '192.0.2.99'), row('P2')];
    expect(mergeTableRows(stored, base, local)).toEqual({ rows: local, conflict: true });
  });

  it('treats identical edits on both sides as no conflict', () => {
    const same = [row('P1', '192.0.2.5'), row('P2')];
    expect(mergeTableRows(same, base, same)).toEqual({ rows: same, conflict: false });
  });

  it('falls back to this tab\'s table, flagged, when a row was removed and the other tab also changed it', () => {
    const stored = [row('P1'), row('P2'), row('P3')];
    const local  = [row('P1')];
    expect(mergeTableRows(stored, base, local)).toEqual({ rows: local, conflict: true });
  });
});

describe('renumberDuplicatePorts (NET-10)', () => {
  it('renumbers the later of two ports sharing a number, past the highest', () => {
    const out = renumberDuplicatePorts([{ portNumber: 1 }, { portNumber: 2, networkId: 'a' }, { portNumber: 2, networkId: 'b' }]);
    expect(out.map(p => p.portNumber)).toEqual([1, 2, 3]);
    expect(out[2].networkId).toBe('b');
  });

  it('returns the same array when every number is unique', () => {
    const ports = [{ portNumber: 1 }, { portNumber: 3 }];
    expect(renumberDuplicatePorts(ports)).toBe(ports);
  });
});
