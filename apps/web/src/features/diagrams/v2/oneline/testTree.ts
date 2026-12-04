import type { HierarchyKind, HierarchyNode, HierarchyResponse } from '@qtech-ems/contracts';

type Spec = {
  id: string;
  parent: string | null;
  kind: HierarchyKind;
  name?: string;
  total?: boolean;
  retired?: boolean;
};

/** Hierarchy responses for tests. A meter node's device id is `d-<id>`; `retired` lists the device as retired. */
export function tree(specs: Spec[]): HierarchyResponse {
  const nodes: HierarchyNode[] = specs.map((s, i) => ({
    id: s.id,
    parentId: s.parent,
    kind: s.kind,
    name: s.name ?? s.id,
    deviceId: s.kind === 'meter' ? `d-${s.id}` : null,
    isTotal: !!s.total,
    sortOrder: i,
    path: `/${s.id}/`,
    depth: 0,
  }));
  return {
    siteId: 's',
    revision: 1,
    nodes,
    unassigned: [],
    retired: specs
      .filter((s) => s.retired)
      .map((s) => ({ id: `d-${s.id}`, name: s.name ?? s.id, enabled: false, nodeId: s.id })),
  };
}

/** Site -> supply -> `xfmrs` transformers, each with an incomer and `perXfmr` metered leaves. */
export function twoBranch(xfmrs = 2, perXfmr = 3): HierarchyResponse {
  const s: Spec[] = [
    { id: 'site', parent: null, kind: 'site' },
    { id: 'sup', parent: 'site', kind: 'supply', name: 'Utility 11 kV' },
  ];
  for (let t = 1; t <= xfmrs; t += 1) {
    s.push({ id: `x${t}`, parent: 'sup', kind: 'transformer', name: `Transformer ${t}` });
    s.push({ id: `inc${t}`, parent: `x${t}`, kind: 'meter', total: true, name: `Incomer ${t}` });
    s.push({ id: `a${t}`, parent: `x${t}`, kind: 'area', name: `Area ${t}` });
    for (let m = 1; m <= perXfmr; m += 1)
      s.push({ id: `m${t}-${m}`, parent: `a${t}`, kind: 'meter', name: `Load ${t}.${m}` });
  }
  return tree(s);
}

/** A flat site of `n` meters (no supply, no incomer). */
export function flat(n: number): HierarchyResponse {
  const s: Spec[] = [{ id: 'site', parent: null, kind: 'site' }];
  for (let i = 0; i < n; i += 1)
    s.push({ id: `m${i}`, parent: 'site', kind: 'meter', name: `Meter ${i}` });
  return tree(s);
}
