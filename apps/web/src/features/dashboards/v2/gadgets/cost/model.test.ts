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
import { costNodeIds } from './useCost';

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

  it('cost by area adds an Unmetered / losses row only when the areas fall short', () => {
    const areas = [
      { name: 'A', total: 60 },
      { name: 'B', total: 30 },
      { name: 'C', total: null },
    ];
    expect(areaRows(areas, 100)).toEqual([
      { name: 'A', value: 60 },
      { name: 'B', value: 30 },
      { name: 'Unmetered / losses', value: 10 },
    ]);
    expect(areaRows(areas, 90).map((r) => r.name)).toEqual(['A', 'B']);
    expect(areaRows(areas, 80).map((r) => r.name)).toEqual(['A', 'B']);
  });

  it('areas are the children of the node, without the total meter and retired meters', () => {
    const h = testHierarchy();
    expect(areaNodes(h, []).map((a) => a.name)).toEqual(['Alpha', 'Beta']);
    expect(areaNodes(h, ['a']).map((a) => a.name)).toEqual(['Feeder One', 'Meter Two']);
    // several selected nodes are the areas themselves
    expect(areaNodes(h, ['a', 'b']).map((a) => a.id)).toEqual(['a', 'b']);
  });

  it('GET /cost node ids: empty selection = site total, ancestor wins, device maps to its node', () => {
    const h = testHierarchy();
    const ids = (sel: Parameters<typeof resolveGadgetSources>[0]) =>
      costNodeIds(resolveGadgetSources(sel, h), h).ids;
    expect(ids([])).toEqual(['s']);
    expect(costNodeIds(resolveGadgetSources([]), undefined).ids).toEqual([]);
    expect(
      ids([
        { kind: 'node', id: 'a' },
        { kind: 'node', id: 'm1' },
      ]),
    ).toEqual(['a']);
    expect(ids([{ kind: 'device', id: 'd5' }])).toEqual(['b1']);
  });
});
