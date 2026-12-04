import {
  isNonMeteredKind,
  type HierarchyNode,
  type HierarchyRetiredDevice,
} from '@qtech-ems/contracts';

export interface CostSelection {
  /** Devices to read, de-duplicated, in tree order. Never contains a retired device. */
  deviceIds: string[];
  /** Selected ids that are not in the hierarchy. */
  unknownIds: string[];
  /** Selected ids dropped because an ancestor is also selected. */
  droppedIds: string[];
  /** Notes for the response, e.g. a retired total meter replaced by its children. */
  warnings: string[];
}

/** The part of a node the resolver reads. */
type N = Pick<HierarchyNode, 'id' | 'parentId' | 'kind' | 'deviceId' | 'isTotal'>;

/**
 * Meter selection for cost (the shared meter-selection rule, API side of web `resolveSources`):
 * - empty `nodeIds` = the site node, which resolves to the site total meter (or the sum of the metered
 *   children when no total meter is marked);
 * - an ancestor wins: a selected node with a selected ancestor is dropped, so nothing is counted twice;
 * - a node with a total meter is that meter; otherwise the sum of its children, looking through
 *   supply/transformer/non-metered levels;
 * - retired (disabled) devices are never counted, not even when selected directly.
 * Pure.
 */
export function resolveCostDevices(
  nodes: readonly N[],
  retired: readonly Pick<HierarchyRetiredDevice, 'id'>[],
  nodeIds: readonly string[],
): CostSelection {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const retiredIds = new Set(retired.map((r) => r.id));
  const children = new Map<string, N[]>();
  for (const n of nodes) {
    if (n.parentId === null) continue;
    const l = children.get(n.parentId) ?? [];
    l.push(n);
    children.set(n.parentId, l);
  }

  let wanted = [...new Set(nodeIds)];
  if (wanted.length === 0) {
    const site = nodes.find((n) => n.kind === 'site');
    wanted = site ? [site.id] : [];
  }
  const unknownIds = wanted.filter((id) => !byId.has(id));
  const known = wanted.filter((id) => byId.has(id));
  const chosen = new Set(known);
  const covered = (id: string): boolean => {
    let p = byId.get(id)?.parentId ?? null;
    for (let hops = 0; p !== null && hops <= nodes.length; hops++) {
      if (chosen.has(p)) return true;
      p = byId.get(p)?.parentId ?? null;
    }
    return false;
  };
  const droppedIds = known.filter(covered);
  const roots = known.filter((id) => !covered(id));

  const meteredKids = (id: string, depth = 0): N[] => {
    const out: N[] = [];
    for (const k of children.get(id) ?? []) {
      if (!isNonMeteredKind(k.kind)) out.push(k);
      else if (depth < 8) out.push(...meteredKids(k.id, depth + 1));
    }
    return out;
  };
  const warnings: string[] = [];
  const collect = (id: string, out: string[]): void => {
    const n = byId.get(id);
    if (!n) return;
    if (n.kind === 'meter') {
      if (n.deviceId && !retiredIds.has(n.deviceId)) out.push(n.deviceId);
      return;
    }
    const kids = meteredKids(id);
    const total = kids.find(
      (k) => k.kind === 'meter' && k.isTotal && k.deviceId && !retiredIds.has(k.deviceId),
    );
    if (total) {
      out.push(total.deviceId as string);
      return;
    }
    const retiredTotal = kids.find(
      (k) => k.kind === 'meter' && k.isTotal && k.deviceId && retiredIds.has(k.deviceId),
    );
    if (retiredTotal) {
      warnings.push(`total meter ${retiredTotal.deviceId} is retired; using sum of children`);
    }
    for (const k of kids) collect(k.id, out);
  };

  const deviceIds: string[] = [];
  for (const id of roots) collect(id, deviceIds);
  return { deviceIds: [...new Set(deviceIds)], unknownIds, droppedIds, warnings };
}
