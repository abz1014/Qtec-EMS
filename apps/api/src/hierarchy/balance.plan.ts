import { isNonMeteredKind, type BalanceSource, type HierarchyNode } from '@qtech-ems/contracts';

export interface BalancePlan {
  incomer: BalanceSource | null;
  children: BalanceSource[];
}

/**
 * Decides which meters stand for the node's total and for each of its children. Pure: works on the
 * stored tree only. A child area/feeder is measured by its own total meter when it has one, else by
 * the sum of what is metered below it (never both, so nothing is double counted).
 */
export function planBalance(nodes: readonly HierarchyNode[], nodeId: string): BalancePlan | null {
  const byParent = new Map<string, HierarchyNode[]>();
  for (const n of nodes) {
    if (n.parentId === null) continue;
    // Supply and transformer nodes are diagram-only: never a child, never "unmeasured".
    if (isNonMeteredKind(n.kind)) continue;
    const list = byParent.get(n.parentId) ?? [];
    list.push(n);
    byParent.set(n.parentId, list);
  }
  const node = nodes.find((n) => n.id === nodeId);
  if (!node) return null;

  const kids = (id: string) => byParent.get(id) ?? [];
  const totalOf = (id: string) => kids(id).find((k) => k.kind === 'meter' && k.isTotal);

  /** Devices that measure `n`, and how. */
  const measure = (n: HierarchyNode): Pick<BalanceSource, 'kind' | 'deviceIds'> => {
    if (n.kind === 'meter') return { kind: 'meter', deviceIds: n.deviceId ? [n.deviceId] : [] };
    const total = totalOf(n.id);
    if (total?.deviceId) return { kind: 'total_meter', deviceIds: [total.deviceId] };
    const deviceIds = kids(n.id).flatMap((k) => measure(k).deviceIds);
    return deviceIds.length > 0
      ? { kind: 'children_sum', deviceIds }
      : { kind: 'unmeasured', deviceIds: [] };
  };

  const incomerNode = totalOf(node.id);
  const incomer: BalanceSource | null =
    incomerNode && incomerNode.deviceId
      ? {
          nodeId: incomerNode.id,
          name: incomerNode.name,
          kind: 'meter',
          deviceIds: [incomerNode.deviceId],
        }
      : null;
  const children = kids(node.id)
    .filter((k) => k !== incomerNode)
    .map((k): BalanceSource => ({ nodeId: k.id, name: k.name, ...measure(k) }));
  return { incomer, children };
}
