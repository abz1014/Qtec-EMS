import type { HierarchyNode, HierarchyResponse } from '@qtech-ems/contracts';
import { describe, expect, it } from 'vitest';
import { resolveGadgetSources } from './registry';

const n = (
  x: Partial<HierarchyNode> & Pick<HierarchyNode, 'id' | 'parentId' | 'kind' | 'name'>,
  i: number,
): HierarchyNode => ({
  deviceId: null,
  isTotal: false,
  sortOrder: i,
  path: `/${x.id}/`,
  depth: 0,
  ...x,
});

/** A site without a total meter: a transformer, a parent meter and its sub-meter. */
const h: HierarchyResponse = {
  siteId: 's',
  revision: 1,
  nodes: [
    { id: 's', parentId: null, kind: 'site', name: 'Plant' },
    { id: 'tx', parentId: 's', kind: 'transformer', name: 'TX1' },
    { id: 'p', parentId: 'tx', kind: 'meter', name: 'Parent', deviceId: 'd-parent' },
    { id: 'c', parentId: 'p', kind: 'meter', name: 'Sub', deviceId: 'd-sub' },
  ].map((x, i) => n(x as never, i)),
  unassigned: [],
  retired: [],
};

describe('resolveGadgetSources: no sources and no total meter', () => {
  it('reads the look-through of the site, never the ancestor together with its descendant', () => {
    const r = resolveGadgetSources([], h);
    expect(r.deviceIds).not.toBeNull();
    expect(r.deviceIds).toContain('d-parent');
    expect(r.deviceIds).not.toContain('d-sub');
    expect(r.groups?.[0]?.mode).toBe('sum');
  });
  it('still reads every meter without a hierarchy or for fleet gadgets', () => {
    expect(resolveGadgetSources([], null).deviceIds).toBeNull();
    expect(resolveGadgetSources([], h, { allMeters: true }).deviceIds).toBeNull();
  });
});
