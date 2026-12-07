import { isNonMeteredKind, type GadgetType, type HierarchyResponse } from '@qtech-ems/contracts';

/** Gadget types that compare a node's total meter with what is metered below it. */
export const BALANCE_TYPES: readonly GadgetType[] = ['energy_balance', 'balance_by_area'];

export const isBalanceType = (type: GadgetType): boolean => BALANCE_TYPES.includes(type);

/**
 * Node can be the subject of a balance: it needs children to compare with, so supply and transformer nodes
 * (no meter) and meter nodes (the API answers 400) are out.
 * TODO: use `isBalanceable` if #140 adds it.
 */
export const isBalanceableKind = (kind: HierarchyResponse['nodes'][number]['kind']): boolean =>
  !isNonMeteredKind(kind) && kind !== 'meter';

/**
 * The hierarchy as a balance picker should show it: supply, transformer and meter nodes are hidden and their
 * children move up to the nearest remaining ancestor, so the tree below them stays reachable.
 */
export function balanceablePickerTree(h: HierarchyResponse): HierarchyResponse {
  const byId = new Map(h.nodes.map((n) => [n.id, n]));
  const hidden = new Set(h.nodes.filter((n) => !isBalanceableKind(n.kind)).map((n) => n.id));
  if (hidden.size === 0) return h;
  const keptParent = (parentId: string | null): string | null => {
    let p = parentId;
    while (p !== null && hidden.has(p)) p = byId.get(p)?.parentId ?? null;
    return p;
  };
  return {
    ...h,
    nodes: h.nodes
      .filter((n) => !hidden.has(n.id))
      .map((n) => (hidden.has(n.parentId ?? '') ? { ...n, parentId: keptParent(n.parentId) } : n)),
  };
}
