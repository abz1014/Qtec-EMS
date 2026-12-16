import {
  isNonMeteredKind,
  makeNodeLayout,
  totalNodeIdsCovering,
  type HierarchyNode,
  type HierarchyRetiredDevice,
} from '@qtech-ems/contracts';

export interface CostSelection {
  /** Devices to read, de-duplicated, in tree order. A retired device only when it is the sole selection. */
  deviceIds: string[];
  /** Selected ids that are not in the hierarchy. */
  unknownIds: string[];
  /** Selected ids dropped because an ancestor, or a live Total meter that measures them, is also selected. */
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
 * - a live Total meter also wins over what it measures, even beside it in the tree (`totalNodeIdsCovering`, the
 *   rule web `pruneNested` uses): the covered picks are dropped, and a duplicate live Total counts once;
 * - a node with a total meter is that meter; otherwise the sum of its children, looking through
 *   supply/transformer/non-metered levels;
 * - a retired (disabled) device that does not count in the window is not in any sum, node total or site total (OD-05:
 *   a retired meter counts only for time before its retirement date, and never when it has none; the caller passes
 *   the retired set for the window); the one exception is a selection of exactly one such meter, which shows that
 *   meter's own cost with a warning (owner decision 2026-12-08; gadgets show a sole retired meter's own energy the
 *   same way).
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
  // A live Total measures the whole node it sits under, so it covers its siblings and everything below them
  // (a retired Total covers nothing; the first of two live Totals under one parent covers the later one).
  const coveredByTotal = (id: string): boolean =>
    totalNodeIdsCovering(nodes, id, retiredIds).some((t) => chosen.has(t));
  const droppedIds = known.filter((id) => covered(id) || coveredByTotal(id));
  const dropped = new Set(droppedIds);
  const roots = known.filter((id) => !dropped.has(id));

  // Same layout as the energy and balance plans: supply/transformer levels looked through per direct child,
  // an own Total wins over transformer incomers (no double count), retired meters never used.
  const layoutOf = makeNodeLayout(nodes, retiredIds);
  const warnings: string[] = [];
  const warnedRetired = new Set<string>();
  /** Warn about each retired Total whose node really fell back to what is below it (no live Total beside it). */
  const warnRetiredTotals = (id: string, depth = 0): void => {
    const kids = children.get(id) ?? [];
    const isTot = (k: N) => k.kind === 'meter' && k.isTotal && k.deviceId;
    const live = kids.some((k) => isTot(k) && !retiredIds.has(k.deviceId as string));
    if (!live) {
      for (const k of kids) {
        if (isTot(k) && !warnedRetired.has(k.deviceId as string)) {
          warnedRetired.add(k.deviceId as string);
          warnings.push(`total meter ${k.deviceId} is retired; using sum of children`);
        }
      }
    }
    // a live Total on this node covers everything below it: no look-through, nothing to warn about
    if (live) return;
    for (const k of kids)
      if (isNonMeteredKind(k.kind) && depth < 8) warnRetiredTotals(k.id, depth + 1);
  };
  const collect = (id: string, out: string[]): void => {
    const n = byId.get(id);
    if (!n) return;
    if (n.kind === 'meter') {
      if (n.deviceId && !retiredIds.has(n.deviceId)) out.push(n.deviceId);
      return;
    }
    const layout = layoutOf(id);
    if (layout.ownTotal?.deviceId) {
      out.push(layout.ownTotal.deviceId);
      return;
    }
    warnRetiredTotals(id);
    for (const part of layout.parts) {
      if (part.inc?.deviceId) out.push(part.inc.deviceId);
      else for (const leaf of part.leaves) collect(leaf.id, out);
    }
  };

  if (nodeIds.length === 1 && roots.length === 1) {
    const only = byId.get(roots[0] as string);
    if (only?.kind === 'meter' && only.deviceId && retiredIds.has(only.deviceId)) {
      warnings.push(`meter ${only.deviceId} is retired; showing its own cost`);
      return { deviceIds: [only.deviceId], unknownIds, droppedIds, warnings };
    }
  }

  const deviceIds: string[] = [];
  for (const id of roots) {
    const node = byId.get(id);
    // A retired meter picked beside other nodes adds nothing; say so (the sole pick is handled above).
    if (node?.kind === 'meter' && node.deviceId && retiredIds.has(node.deviceId)) {
      warnings.push(`meter ${node.deviceId} is retired and was not counted`);
    }
    collect(id, deviceIds);
  }
  return { deviceIds: [...new Set(deviceIds)], unknownIds, droppedIds, warnings };
}
