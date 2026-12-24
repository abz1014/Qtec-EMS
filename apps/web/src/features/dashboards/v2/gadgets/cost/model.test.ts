import { describe, expect, it } from 'vitest';
import {
  bucketStarts,
  resolvePeriod,
  siteMidnight,
  type CostComponents,
} from '@qtech-ems/contracts';
import { testHierarchy } from '@/shared/hierarchy/fixtures';
import { resolveGadgetSources } from '@/features/dashboards/gadgets/registry';
import { areaNodes, areaRows, sampleBuckets, sumComponents, sumParts } from './model';
import { costTarget } from './useCost';

const NOW = siteMidnight(2026, 11, 3) + 21 * 3_600_000;

describe('cost model', () => {
  it('parts sum to the total; a null part counts as 0, all null is null', () => {
    const c = { offpeak: 100, peak: 50, mdi: null, fixed: 5 } as CostComponents;
    expect(sumParts(c)).toBe(155);
    expect(
      sumParts({ offpeak: null, peak: null, mdi: null, fixed: null } as CostComponents),
    ).toBeNull();
  });

  it('sample buckets are deterministic, skip the future and sum like the parts', () => {
    const p = resolvePeriod('last_7d', NOW);
    const starts = bucketStarts(p.current.from, p.current.to, 'day');
    const a = sampleBuckets(starts, 'day', NOW);
    expect(a).toEqual(sampleBuckets(starts, 'day', NOW));
    expect(a.every((b) => Date.parse(b.ts) < NOW)).toBe(true);
    for (const b of a) expect(b.total).toBe(b.offpeak! + b.peak! + b.mdi! + b.fixed!);
    const t = sumComponents(a);
    expect(t.total).toBe(a.reduce((s, b) => s + b.total!, 0));
    expect(t.offpeak! + t.peak! + t.mdi! + t.fixed!).toBe(t.total);
  });

  it('cost by area: areas count energy only, MDI and fixed are one Site charges row, remainder is energy', () => {
    const site = { offpeak: 600, peak: 400, mdi: 300, fixed: 50 };
    const r = areaRows(
      [
        { name: 'A', energy: 500 },
        { name: 'B', energy: 300 },
      ],
      site,
    );
    expect(r.coverage).toBeNull();
    expect(r.rows).toEqual([
      { name: 'A', value: 500 },
      { name: 'B', value: 300 },
      { name: 'Site charges', value: 350 },
      { name: 'Unmetered / losses', value: 200 },
    ]);
    // every row adds up to the site total cost: no MDI or fixed charge is counted per area
    expect(r.rows.reduce((s, x) => s + x.value, 0)).toBe(sumParts({ ...site } as CostComponents));
    expect(r.overBy).toBeNull();
  });

  it('B-2: an area without a cost gives no "Unmetered / losses" row (it would be inflated) and a coverage note', () => {
    const site = { offpeak: 600, peak: 400, mdi: 300, fixed: 50 };
    const r = areaRows(
      [
        { name: 'A', energy: 500 },
        { name: 'B', energy: 300 },
        { name: 'C', energy: null },
      ],
      site,
    );
    expect(r.rows.map((x) => x.name)).toEqual(['A', 'B', 'Site charges']);
    expect(r.coverage).toEqual({
      expected: 3,
      withData: 2,
      missing: [{ name: 'C', reason: null }],
    });
  });

  it('B-2: an area with no live meter below it is not a missing meter and keeps the remainder', () => {
    const site = { offpeak: 600, peak: 400, mdi: null, fixed: null };
    const r = areaRows(
      [
        { name: 'A', energy: 500 },
        { name: 'Empty', energy: null, metered: false },
      ],
      site,
    );
    expect(r.coverage).toBeNull();
    expect(r.rows).toEqual([
      { name: 'A', value: 500 },
      { name: 'Unmetered / losses', value: 500 },
    ]);
  });

  it('cost by area: areas above the site energy give a note value instead of a dropped row', () => {
    const r = areaRows([{ name: 'A', energy: 1200 }], {
      offpeak: 600,
      peak: 400,
      mdi: null,
      fixed: null,
    });
    expect(r.rows).toEqual([{ name: 'A', value: 1200 }]);
    expect(r.overBy).toBe(200);
    expect(
      areaRows([{ name: 'A', energy: 1000 }], { offpeak: 600, peak: 400, mdi: 0, fixed: 0 }).rows,
    ).toEqual([{ name: 'A', value: 1000 }]);
  });

  it('B-2: a selected feeder whose only meter is retired has no live meter, so it is not a missing one', () => {
    const h = testHierarchy();
    h.nodes.push({
      id: 'fo',
      parentId: 'a',
      kind: 'feeder',
      name: 'Old feeder 5',
      deviceId: null,
      isTotal: false,
      sortOrder: 90,
      path: '/fo/',
      depth: 2,
    } as (typeof h.nodes)[number]);
    h.nodes.push({
      id: 'fo-m',
      parentId: 'fo',
      kind: 'meter',
      name: 'Old meter',
      deviceId: 'd3',
      isTotal: false,
      sortOrder: 91,
      path: '/fo/fo-m/',
      depth: 3,
    } as (typeof h.nodes)[number]);
    const areas = areaNodes(h, ['b', 'fo']);
    expect(areas.map((a) => [a.id, a.metered])).toEqual([
      ['b', true],
      ['fo', false],
    ]);
    const r = areaRows(
      areas.map((a) => ({ name: a.name, energy: a.id === 'b' ? 100 : null, metered: a.metered })),
      { offpeak: 300, peak: 0, mdi: null, fixed: null },
    );
    expect(r.coverage).toBeNull();
    expect(r.rows.map((x) => x.name)).toEqual(['Beta', 'Unmetered / losses']);
  });

  describe('B-2: layout 1, every feeder measured by its own Total meter', () => {
    type N = ReturnType<typeof testHierarchy>['nodes'][number];
    const n = (id: string, parentId: string | null, kind: string, name: string, extra = {}) =>
      ({
        id,
        parentId,
        kind,
        name,
        deviceId: null,
        isTotal: false,
        sortOrder: 0,
        path: `/${id}/`,
        depth: 1,
        ...extra,
      }) as unknown as N;
    const h = () => {
      const base = testHierarchy();
      base.nodes = [
        n('s', null, 'site', 'Plant'),
        n('f1', 's', 'feeder', 'Feeder 1'),
        n('f1t', 'f1', 'meter', 'Feeder 1 Total', { deviceId: 'd1', isTotal: true }),
        n('f2', 's', 'feeder', 'Feeder 2'),
        n('f2t', 'f2', 'meter', 'Feeder 2 Total', { deviceId: 'd2', isTotal: true }),
        n('f5', 's', 'feeder', 'Old feeder 5'),
        n('f5m', 'f5', 'meter', 'Old meter 5', { deviceId: 'd3' }),
      ];
      base.retired = [{ id: 'd3', name: 'Old meter 5', enabled: false, nodeId: 'f5m' }];
      return base;
    };
    const site = { offpeak: 700, peak: 300, mdi: null, fixed: null };
    const rowsFor = (e1: number | null, e2: number | null) => {
      const areas = areaNodes(h(), ['f1', 'f2', 'f5']);
      const energy: Record<string, number | null> = { f1: e1, f2: e2, f5: null };
      return {
        areas,
        r: areaRows(
          areas.map((a) => ({ name: a.name, energy: energy[a.id] ?? null, metered: a.metered })),
          site,
        ),
      };
    };

    it('a Total meter makes its feeder a metered area; a retired-only feeder is not', () => {
      expect(areaNodes(h(), ['f1', 'f2', 'f5']).map((a) => [a.id, a.metered])).toEqual([
        ['f1', true],
        ['f2', true],
        ['f5', false],
      ]);
    });

    it('all meters report: no note, the remainder is the same as without this change', () => {
      const { r } = rowsFor(400, 350);
      expect(r.coverage).toBeNull();
      expect(r.rows).toEqual([
        { name: 'Feeder 1', value: 400 },
        { name: 'Feeder 2', value: 350 },
        { name: 'Unmetered / losses', value: 250 },
      ]);
    });

    it('one feeder Total meter silent: no remainder, and the note names it', () => {
      const { r } = rowsFor(400, null);
      expect(r.rows.map((x) => x.name)).toEqual(['Feeder 1']);
      expect(r.coverage?.missing.map((m) => m.name)).toEqual(['Feeder 2']);
      expect(r.coverage).toMatchObject({ expected: 2, withData: 1 });
    });
  });

  it('areas are the children of the node, without the total meter and retired meters', () => {
    const h = testHierarchy();
    expect(areaNodes(h, []).map((a) => a.name)).toEqual(['Alpha', 'Beta']);
    expect(areaNodes(h, ['a']).map((a) => a.name)).toEqual(['Feeder One', 'Meter Two']);
    // several selected nodes are the areas themselves
    expect(areaNodes(h, ['a', 'b']).map((a) => a.id)).toEqual(['a', 'b']);
  });

  it('GET /cost target: empty selection = site total only when nothing was selected', () => {
    const h = testHierarchy();
    const t = (sel: Parameters<typeof resolveGadgetSources>[0], hier = h, pending = false) =>
      costTarget(sel.length > 0, resolveGadgetSources(sel, hier), hier, pending);
    expect(t([])).toEqual({ state: 'ready', ids: ['s'] });
    expect(costTarget(false, resolveGadgetSources([]), undefined, true)).toEqual({
      state: 'ready',
      ids: [],
    });
    // ancestor wins
    expect(
      t([
        { kind: 'node', id: 'a' },
        { kind: 'node', id: 'm1' },
      ]),
    ).toEqual({ state: 'ready', ids: ['a'] });
    expect(t([{ kind: 'device', id: 'd5' }])).toEqual({ state: 'ready', ids: ['b1'] });
  });

  it('GET /cost target: a selection waits for the hierarchy and never falls back to the site total', () => {
    const h = testHierarchy();
    const sel = [{ kind: 'device' as const, id: 'd5' }];
    expect(costTarget(true, resolveGadgetSources(sel), undefined, true)).toEqual({
      state: 'loading',
    });
    expect(costTarget(true, resolveGadgetSources(sel), undefined, false)).toEqual({
      state: 'empty',
    });
    // a device that is not in the tree, an unknown node and an empty node are all skipped
    expect(t2(h, [{ kind: 'device', id: 'nope' }])).toEqual({ state: 'empty' });
    expect(t2(h, [{ kind: 'node', id: 'gone' }])).toEqual({ state: 'empty' });
    expect(
      t2(h, [
        { kind: 'device', id: 'nope' },
        { kind: 'node', id: 'b' },
      ]),
    ).toEqual({ state: 'ready', ids: ['b'] });
  });
});

const t2 = (h: ReturnType<typeof testHierarchy>, sel: Parameters<typeof resolveGadgetSources>[0]) =>
  costTarget(true, resolveGadgetSources(sel, h), h, false);

describe('cost by area: F-10 cases', () => {
  const site = { offpeak: 600, peak: 400, mdi: 0, fixed: 0 } as CostComponents;

  it('a low area without a live meter is not named and keeps the loss', () => {
    const r = areaRows(
      [
        { name: 'A', energy: 500 },
        { name: 'Gone', energy: 100, metered: false, incomplete: true },
      ],
      site,
    );
    expect(r.coverage).toBeNull();
    expect(r.lossHidden).toBe(false);
  });

  it('the site flag alone hides the loss', () => {
    const r = areaRows([{ name: 'A', energy: 500 }], site, true);
    expect(r.lossHidden).toBe(true);
    expect(r.rows.map((x) => x.name)).not.toContain('Unmetered / losses');
  });

  it('a site without any cost (incomer without data) says the loss is not available', () => {
    const none = { offpeak: null, peak: null, mdi: null, fixed: null } as CostComponents;
    expect(areaRows([{ name: 'A', energy: 500 }], none).lossHidden).toBe(true);
  });
});
