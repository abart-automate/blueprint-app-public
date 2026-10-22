import { describe, it, expect } from 'vitest';

import type { ScopeSource } from './export-scope.js';

import { collectExportScope, createExportScopeCollector } from './export-scope.js';

/**
 * "JSON — Selected items" scope rules (see the export-scope.ts header):
 * contents of the selected roots, plus every referenced record, each on its own.
 *
 * Fixture plant:
 *   Area A1 ─ Panel P1 ─ PW1 (power), SW1 (switch), PLC1
 *           ├ N1 (network assigned to Area A1)
 *           └ U1 (asset in A1, no panel)
 *   Area A2 ─ Panel P2 ─ PW2 (power), S1 (safety), X2, X3 (assets)
 *           └ N3 (network assigned to Panel P2)
 *   N2: plant-wide network.
 *   SW1 is on N2 and its port connects to X2 on Panel P2.
 *   PLC1's slot power bus is fed by PW2 and S1, both on Panel P2.
 *   C1 ↔ C2: two assets that reference each other (cycle), on no panel.
 */
const source: ScopeSource = {
  areas: [{ id: 'A1', name: 'Area 1' }, { id: 'A2', name: 'Area 2' }],
  panels: [{ id: 'P1', name: 'Panel 1', areaId: 'A1' }, { id: 'P2', name: 'Panel 2', areaId: 'A2' }],
  power: [{ id: 'PW1', panelId: 'P1' }, { id: 'PW2', panelId: 'P2' }],
  safety: [{ id: 'S1', panelId: 'P2' }],
  networks: [
    { id: 'N1', assignedToType: 'Area', assignedToId: 'A1' },
    { id: 'N2', assignedToType: 'Plant', assignedToId: '' },
    { id: 'N3', assignedToType: 'Panel', assignedToId: 'P2' },
  ],
  assets: [
    { id: 'SW1', panelId: 'P1', networkId: 'N2', switchPorts: [{ assetId: 'X2', networkId: 'N2' }] },
    { id: 'PLC1', panelId: 'P1', slots: [{ powerBus: [{ type: 'Power', refId: 'PW2' }, { type: 'Safety Circuit', refId: 'S1' }] }] },
    { id: 'X2', panelId: 'P2' },
    { id: 'X3', panelId: 'P2' },
    { id: 'U1', areaId: 'A1' },
    { id: 'C1', switchPorts: [{ assetId: 'C2' }] },
    { id: 'C2', switchPorts: [{ assetId: 'C1' }] },
  ],
};

/** The included ids per store, for compact assertions. */
const ids = (data: Record<string, { id?: string }[]>) =>
  Object.fromEntries(Object.entries(data).map(([store, rows]) => [store, rows.map(r => r.id)]));

describe('collectExportScope', () => {
  it('area root: everything inside it, plus what it links to (each linked record alone)', () => {
    const scope = collectExportScope([{ store: 'areas', id: 'A1' }], source);
    expect(ids(scope.data)).toEqual({
      areas:    ['A1', 'A2'],        // A2 only because P2 is referenced, not as a root
      panels:   ['P1', 'P2'],
      power:    ['PW1', 'PW2'],      // PW2 via PLC1's power bus
      safety:   ['S1'],              // via PLC1's power bus
      networks: ['N1', 'N2'],        // N1 assigned to A1; N2 via SW1. Not N3 (inside P2, which isn't expanded)
      assets:   ['SW1', 'PLC1', 'X2', 'U1'], // X2 via the switch port. Not X3 (P2's other contents)
    });
    expect(scope.total).toBe(13);
    expect(scope.related).toBe(6); // A2, P2, PW2, S1, N2, X2
  });

  it('panel root: its contents, plus its parent area alone (not the area\'s other contents)', () => {
    const scope = collectExportScope([{ store: 'panels', id: 'P1' }], source);
    expect(ids(scope.data)).toEqual({
      areas:    ['A1', 'A2'],
      panels:   ['P1', 'P2'],
      power:    ['PW1', 'PW2'],
      safety:   ['S1'],
      networks: ['N2'],              // not N1 or U1: they're inside A1, which is only referenced
      assets:   ['SW1', 'PLC1', 'X2'],
    });
  });

  it('a non-container root brings only itself and what it references', () => {
    const scope = collectExportScope([{ store: 'power', id: 'PW1' }], source);
    expect(ids(scope.data)).toMatchObject({ areas: ['A1'], panels: ['P1'], power: ['PW1'], assets: [] });
    expect(scope.total).toBe(3);
    expect(scope.related).toBe(2);
  });

  it('follows power-bus refId links to power and safety records', () => {
    const scope = collectExportScope([{ store: 'assets', id: 'PLC1' }], source);
    expect(ids(scope.data).power).toEqual(['PW2']);
    expect(ids(scope.data).safety).toEqual(['S1']);
  });

  it('terminates on reference cycles', () => {
    const scope = collectExportScope([{ store: 'assets', id: 'C1' }], source);
    expect(ids(scope.data).assets).toEqual(['C1', 'C2']);
    expect(scope.total).toBe(2);
  });

  it('ignores roots that no longer exist, and overlapping roots are counted once', () => {
    expect(collectExportScope([{ store: 'areas', id: 'gone' }], source).total).toBe(0);
    const both = collectExportScope([{ store: 'areas', id: 'A1' }, { store: 'panels', id: 'P1' }], source);
    expect(both.total).toBe(collectExportScope([{ store: 'areas', id: 'A1' }], source).total);
  });

  it('a reusable collector gives the same result as the one-shot form', () => {
    const collect = createExportScopeCollector(source);
    expect(collect([{ store: 'panels', id: 'P2' }])).toEqual(collectExportScope([{ store: 'panels', id: 'P2' }], source));
  });
});
