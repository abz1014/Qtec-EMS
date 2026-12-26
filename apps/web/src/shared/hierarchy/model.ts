import type { HierarchyNode, HierarchyResponse } from '@qtech-ems/contracts';

/** Prefix of tree keys for devices that are not placed in the hierarchy (the virtual Unassigned group). */
export const UNASSIGNED_PREFIX = 'unassigned:';
/** Prefix of tree keys for the Retired group entries; the selection id is the underlying node id. */
export const RETIRED_PREFIX = 'retired:';

export const unassignedKey = (deviceId: string) => `${UNASSIGNED_PREFIX}${deviceId}`;

/** Read-only lookup tables over a GET /hierarchy response. */
export interface HierarchyIndex {
  byId: ReadonlyMap<string, HierarchyNode>;
  /** Children per parent id, in response order (depth-first, siblings by sortOrder). */
  children: ReadonlyMap<string, readonly HierarchyNode[]>;
  root: HierarchyNode | null;
  retiredDeviceIds: ReadonlySet<string>;
  /** The retired meters with their dates. */
  retired: HierarchyResponse['retired'];
  /** Live devices that are not placed in the tree. */
  unassigned: readonly { id: string; name: string }[];
  deviceNames: ReadonlyMap<string, string>;
}

export function indexHierarchy(h: HierarchyResponse): HierarchyIndex {
  const byId = new Map<string, HierarchyNode>();
  const children = new Map<string, HierarchyNode[]>();
  let root: HierarchyNode | null = null;
  for (const n of h.nodes) {
    byId.set(n.id, n);
    if (n.parentId === null) root = n;
    else {
      const list = children.get(n.parentId);
      if (list) list.push(n);
      else children.set(n.parentId, [n]);
    }
  }
  const deviceNames = new Map<string, string>();
  for (const d of [...h.unassigned, ...h.retired]) deviceNames.set(d.id, d.name);
  for (const n of h.nodes) if (n.deviceId) deviceNames.set(n.deviceId, n.name);
  return {
    byId,
    children,
    root,
    retiredDeviceIds: new Set(h.retired.map((r) => r.id)),
    retired: h.retired,
    unassigned: h.unassigned.filter((d) => !h.retired.some((r) => r.id === d.id)),
    deviceNames,
  };
}
