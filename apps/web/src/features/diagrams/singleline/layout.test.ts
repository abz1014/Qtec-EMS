import type { HierarchyNode, HierarchyResponse } from '@qtech-ems/contracts';
import { describe, expect, it } from 'vitest';
import { testHierarchy } from '@/shared/hierarchy/fixtures';
import { layoutSingleLine, overlappingNodes, SL } from './layout';

/** Generated hierarchy: `width` children per level; the last level holds meters. */
function generate(levels: number, width: number, retiredEvery = 0): HierarchyResponse {
  const nodes: HierarchyNode[] = [];
  const retired: HierarchyResponse['retired'] = [];
  let n = 0;
  const add = (parentId: string | null, kind: HierarchyNode['kind'], depth: number): string => {
    const id = `n${n++}`;
    const isMeter = kind === 'meter';
    nodes.push({
      id,
      parentId,
      kind,
      name: `Node ${id}`,
      deviceId: isMeter ? `d${id}` : null,
      isTotal: false,
      sortOrder: n,
      path: `/${id}/`,
      depth,
    });
    if (isMeter && retiredEvery && n % retiredEvery === 0)
      retired.push({ id: `d${id}`, name: `Node ${id}`, enabled: false, nodeId: id });
    return id;
  };
  const grow = (parent: string, depth: number) => {
    for (let i = 0; i < width; i += 1) {
      if (depth >= levels) add(parent, 'meter', depth);
      else grow(add(parent, depth === 1 ? 'area' : 'feeder', depth), depth + 1);
    }
  };
  grow(add(null, 'site', 0), 1);
  return { siteId: 's', revision: 1, nodes, unassigned: [], retired };
}

describe('layoutSingleLine', () => {
  for (const [levels, width] of [
    [1, 1],
    [1, 40],
    [2, 6],
    [3, 3],
    [3, 4],
    [4, 2],
    [4, 3],
  ] as const) {
    it(`no overlap for depth ${levels}, width ${width}`, () => {
      const h = generate(levels, width);
      const l = layoutSingleLine(h);
      const meters = h.nodes.filter((x) => x.kind === 'meter').length;
      expect(l.nodes.length).toBe(h.nodes.length);
      expect(meters).toBeLessThanOrEqual(81);
      expect(overlappingNodes(l.nodes)).toEqual([]);
      for (const n of l.nodes) {
        expect(n.x).toBeGreaterThanOrEqual(0);
        expect(n.y).toBeGreaterThanOrEqual(0);
        expect(n.x + n.w).toBeLessThanOrEqual(l.width);
        expect(n.y + n.h).toBeLessThanOrEqual(l.height);
      }
    });
  }

  it('fits 1440 wide at 4 levels and gives each of 40 meters its own row', () => {
    const l = layoutSingleLine(generate(3, 3)); // 27 meters, 4 columns
    expect(l.width).toBeLessThanOrEqual(1440);
    const ms = l.nodes.filter((n) => n.kind === 'meter');
    expect(new Set(ms.map((m) => m.y)).size).toBe(ms.length);
    const l40 = layoutSingleLine(generate(1, 40));
    expect(l40.height).toBe(SL.pad * 2 + 40 * SL.slotH);
  });

  it('hides retired meters by default and shows them on request', () => {
    const h = testHierarchy();
    expect(layoutSingleLine(h).nodes.some((n) => n.id === 'm3')).toBe(false);
    expect(layoutSingleLine(h, true).nodes.some((n) => n.id === 'm3')).toBe(true);
    expect(overlappingNodes(layoutSingleLine(h, true).nodes)).toEqual([]);
    const g = generate(3, 3, 3);
    expect(overlappingNodes(layoutSingleLine(g).nodes)).toEqual([]);
  });

  it('puts the total meter first and records subtrees', () => {
    const l = layoutSingleLine(testHierarchy());
    const site = l.nodes.find((n) => n.id === 's')!;
    expect(site.subtree).toContain('m1');
    const bus = l.buses.find((b) => b.parentId === 's')!;
    expect(bus.childIds[0]).toBe('main');
  });

  it('is empty without nodes', () => {
    expect(
      layoutSingleLine({ siteId: 's', revision: 0, nodes: [], unassigned: [], retired: [] }).nodes,
    ).toEqual([]);
  });
});
