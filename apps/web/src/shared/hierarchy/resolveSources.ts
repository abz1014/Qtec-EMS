import { isNonMeteredKind, type HierarchyNode, type HierarchyResponse } from '@qtech-ems/contracts';
import { indexHierarchy, RETIRED_PREFIX, UNASSIGNED_PREFIX, type HierarchyIndex } from './model';

/**
 * How a selection resolved:
 * - `device`: a meter node (or an unassigned device) is read directly.
 * - `total`: the node has an is_total meter, which measures the node as a whole.
 * - `sum`: no total meter, so the node is the sum of its children (recursively, a child with a
 *   total meter contributes that meter). Gadgets show "sum of N meters".
 * - `empty`: a node with nothing measurable below it.
 * - `unknown`: the selection id is not in the hierarchy (deleted node).
 */
export type ResolvedMode = 'device' | 'total' | 'sum' | 'empty' | 'unknown';

export interface ResolvedSource {
  /** The selected node id (or `unassigned:<deviceId>`). */
  selectionId: string;
  label: string;
  mode: ResolvedMode;
  /** Device ids to read, de-duplicated, in tree order. */
  deviceIds: string[];
  /** Number of meters behind the value (`deviceIds.length`). */
  meterCount: number;
  /**
   * Retired meters among `deviceIds`. Only a selection that is exactly one retired meter reads it (its own
   * history); in any other selection or total retired meters are never counted, so this is empty.
   */
  retiredDeviceIds: string[];
  /** A retired meter was picked but not read: it never counts inside a multi-source selection or a total. */
  retiredExcluded?: boolean;
}

/** "sum of 3 meters", "total meter", "meter", "no meters". */
export const RETIRED_NOT_COUNTED = 'Retired meter: not counted in totals';

export function describeSource(
  s: Pick<ResolvedSource, 'mode' | 'meterCount'> & { retiredExcluded?: boolean },
): string {
  if (s.retiredExcluded) return RETIRED_NOT_COUNTED;
  switch (s.mode) {
    case 'device':
      return 'meter';
    case 'total':
      return 'total meter';
    case 'sum':
      return `sum of ${s.meterCount} ${s.meterCount === 1 ? 'meter' : 'meters'}`;
    default:
      return 'no meters';
  }
}

/**
 * Retired meters are never counted (owner decision 2026-12-04): not in a node's total or sum, and not when
 * selected directly (a `retired:` id or the meter node itself resolves to nothing). Same rule as the API
 * energy, balance and cost services.
 *
 * Supply and transformer nodes measure nothing themselves and are looked through **per direct child**:
 * each child contributes its own measure (a meter itself, an area's total meter or sum, a transformer's
 * incomer or sum) and the measures are added. So a supply with two transformers is the sum of both
 * incomers; flattening the children and taking the first total would drop the second transformer.
 * A node's own total meter is only ever a direct child (ancestor wins). Mirrors the API energy plan
 * (`makeNodeLayout` in contracts); `/energy-balance` refuses supply/transformer nodes (400), so balance
 * pickers must not offer them (see `isBalanceable`).
 */
function collect(
  idx: HierarchyIndex,
  nodeId: string,
  out: string[],
  depth = 0,
): 'total' | 'sum' | 'device' {
  const node = idx.byId.get(nodeId);
  if (!node) return 'sum';
  if (node.kind === 'meter') {
    if (node.deviceId && !idx.retiredDeviceIds.has(node.deviceId)) out.push(node.deviceId);
    return 'device';
  }
  const kids = idx.children.get(node.id) ?? [];
  const total = kids.find(
    (k) => k.kind === 'meter' && k.isTotal && k.deviceId && !idx.retiredDeviceIds.has(k.deviceId),
  );
  if (total) {
    out.push(total.deviceId as string);
    return 'total';
  }
  if (depth > 8) return 'sum';
  // site -> supply -> transformer -> incomer reads as "total meter", like site -> incomer.
  if (kids.length === 1 && isNonMeteredKind(kids[0]!.kind))
    return collect(idx, kids[0]!.id, out, depth + 1);
  for (const k of kids) collect(idx, k.id, out, depth + 1);
  return 'sum';
}

/** Whether `GET /nodes/:id/energy-balance` accepts the node: not a meter and not a supply/transformer. */
export function isBalanceable(kind: HierarchyNode['kind']): boolean {
  return kind !== 'meter' && !isNonMeteredKind(kind);
}

/**
 * Turn node selections into the devices a gadget must read. Selection ids are hierarchy node ids,
 * `unassigned:<deviceId>` or `retired:<nodeId>`. Order of `selection` is preserved.
 */
export function resolveSources(
  selection: readonly string[],
  hierarchy: HierarchyResponse | HierarchyIndex,
  extra?: { unassigned?: HierarchyResponse['unassigned']; aloneRetired?: boolean },
): ResolvedSource[] {
  const idx = 'byId' in hierarchy ? hierarchy : indexHierarchy(hierarchy);
  const unassigned = 'byId' in hierarchy ? extra?.unassigned : hierarchy.unassigned;
  const names = new Map((unassigned ?? []).map((d) => [d.id, d.name]));
  // a selection that is exactly one retired meter reads that meter's own history; anywhere else it is excluded
  const alone = extra?.aloneRetired ?? selection.length === 1;
  return selection.map((raw): ResolvedSource => {
    const make = (id: string, label: string, mode: ResolvedMode, ids: string[]): ResolvedSource => {
      const deviceIds = [...new Set(ids)];
      return {
        selectionId: id,
        label,
        mode: deviceIds.length === 0 && mode !== 'unknown' ? 'empty' : mode,
        deviceIds,
        meterCount: deviceIds.length,
        retiredDeviceIds: deviceIds.filter((d) => idx.retiredDeviceIds.has(d)),
      };
    };
    if (raw.startsWith(UNASSIGNED_PREFIX)) {
      const dev = raw.slice(UNASSIGNED_PREFIX.length);
      return make(raw, names.get(dev) ?? dev, 'device', [dev]);
    }
    const id = raw.startsWith(RETIRED_PREFIX) ? raw.slice(RETIRED_PREFIX.length) : raw;
    const node = idx.byId.get(id);
    if (!node) return make(raw, raw, 'unknown', []);
    if (node.kind === 'meter' && node.deviceId && idx.retiredDeviceIds.has(node.deviceId)) {
      if (alone) return make(raw, node.name, 'device', [node.deviceId]);
      return { ...make(raw, node.name, 'empty', []), retiredExcluded: true };
    }
    const ids: string[] = [];
    const mode = collect(idx, id, ids);
    return make(raw, node.name, mode, ids);
  });
}

/** All distinct device ids across resolved sources. */
export function resolvedDeviceIds(sources: readonly ResolvedSource[]): string[] {
  return [...new Set(sources.flatMap((s) => s.deviceIds))];
}

/**
 * The total meters that already measure `nodeId` without being its ancestor. A total meter under node N
 * measures N only, so it covers N's other direct children and everything below them; ticking it together
 * with one of those would count that energy twice. Every ancestor of `nodeId` is checked (not just the
 * nearest) and a retired total covers nothing. A later total under the same parent is a duplicate of the first live one (the one `collect` reads) and is
 * covered by it; otherwise a total does not cover a sibling total, but does cover
 * totals nested deeper below N (f1's own total under the incomer's transformer). Uses only direct
 * children and parent links (no look-through), so it holds however supply/transformer nodes are resolved.
 */
export function coveringTotalIds(idx: HierarchyIndex, nodeId: string): string[] {
  const node = idx.byId.get(nodeId);
  if (!node) return [];
  const isTotal = node.kind === 'meter' && node.isTotal;
  const out: string[] = [];
  const live = (k: HierarchyNode) =>
    k.kind === 'meter' && k.isTotal && !!k.deviceId && !idx.retiredDeviceIds.has(k.deviceId);
  if (isTotal) {
    // Two live totals under one parent are duplicate meters of that node: resolveSources reads the first
    // one, so a later sibling total is covered by an earlier one (parallel feeds are separate nodes).
    for (const k of idx.children.get(node.parentId ?? '') ?? []) {
      if (k.id === nodeId) break;
      if (live(k)) out.push(k.id);
    }
  }
  let p = node.parentId;
  while (p !== null) {
    for (const k of idx.children.get(p) ?? []) {
      if (
        k.kind === 'meter' &&
        k.isTotal &&
        k.id !== nodeId &&
        // a total never covers a sibling total (two incomers of one transformer, say)
        !(isTotal && k.parentId === node.parentId) &&
        k.deviceId &&
        !idx.retiredDeviceIds.has(k.deviceId)
      )
        out.push(k.id);
    }
    p = idx.byId.get(p)?.parentId ?? null;
  }
  return out;
}

/** True when two selected sources measure the same thing (nested, or a total meter plus what it covers). */
export function selectionOverlaps(
  selection: readonly string[],
  hierarchy: HierarchyResponse | HierarchyIndex,
): boolean {
  return pruneNested(selection, hierarchy).length < new Set(selection).size;
}

/**
 * Selection ids with nesting removed: a selected node whose ancestor is also selected is dropped, so a meter
 * is never added together with its own ancestors or descendants (the ancestor wins). A total meter is a
 * child of the node it measures, so it is dropped when that node is selected too. Order is preserved;
 * ids outside the hierarchy (unassigned, unknown) are kept.
 */
export function pruneNested(
  selection: readonly string[],
  hierarchy: HierarchyResponse | HierarchyIndex,
): string[] {
  const idx = 'byId' in hierarchy ? hierarchy : indexHierarchy(hierarchy);
  const nodeOf = (raw: string) =>
    raw.startsWith(RETIRED_PREFIX) ? raw.slice(RETIRED_PREFIX.length) : raw;
  const chosen = new Set(selection.map(nodeOf));
  const covered = (raw: string): boolean => {
    const id = nodeOf(raw);
    let p = idx.byId.get(id)?.parentId ?? null;
    while (p !== null) {
      if (chosen.has(p)) return true;
      p = idx.byId.get(p)?.parentId ?? null;
    }
    return coveringTotalIds(idx, id).some((t) => chosen.has(t));
  };
  return [...new Set(selection)].filter(
    (raw) => raw.startsWith(UNASSIGNED_PREFIX) || !covered(raw),
  );
}
