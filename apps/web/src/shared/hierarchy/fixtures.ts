import type { HierarchyNode, HierarchyResponse } from '@qtech-ems/contracts';

type N = Partial<HierarchyNode> & Pick<HierarchyNode, 'id' | 'parentId' | 'kind' | 'name'>;
const node = (n: N, i: number): HierarchyNode => ({
  deviceId: null,
  isTotal: false,
  sortOrder: i,
  path: `/${n.id}/`,
  depth: 0,
  ...n,
});

/** Test fixture: site with total meter, an area summed from children, a retired and an unassigned device. */
export function testHierarchy(): HierarchyResponse {
  return {
    siteId: 's',
    revision: 3,
    nodes: [
      { id: 's', parentId: null, kind: 'site', name: 'Plant' },
      { id: 'main', parentId: 's', kind: 'meter', name: 'Main', deviceId: 'd-main', isTotal: true },
      { id: 'a', parentId: 's', kind: 'area', name: 'Alpha' },
      { id: 'f', parentId: 'a', kind: 'feeder', name: 'Feeder One' },
      { id: 'm1', parentId: 'f', kind: 'meter', name: 'Meter One', deviceId: 'd1' },
      { id: 'm2', parentId: 'a', kind: 'meter', name: 'Meter Two', deviceId: 'd2' },
      { id: 'm3', parentId: 'a', kind: 'meter', name: 'Old Meter', deviceId: 'd3' },
      { id: 'b', parentId: 's', kind: 'area', name: 'Beta' },
      { id: 'bt', parentId: 'b', kind: 'meter', name: 'Beta Total', deviceId: 'd4', isTotal: true },
      { id: 'b1', parentId: 'b', kind: 'meter', name: 'Beta One', deviceId: 'd5' },
    ].map((n, i) => node(n as N, i)),
    unassigned: [{ id: 'dx', name: 'Spare Meter', enabled: true }],
    retired: [{ id: 'd3', name: 'Old Meter', enabled: false, nodeId: 'm3' }],
  };
}
