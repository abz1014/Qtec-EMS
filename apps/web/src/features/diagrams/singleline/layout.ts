import type { HierarchyResponse } from '@qtech-ems/contracts';
import { indexHierarchy } from '@/shared/hierarchy';

/** Geometry shared by the layout and the renderer (SVG user units). */
export const SL = {
  nodeW: 216,
  meterH: 52,
  groupH: 40,
  slotH: 68,
  gap: 64,
  pad: 16,
} as const;

export type SlKind = 'site' | 'area' | 'feeder' | 'meter';

export interface SlNode {
  id: string;
  parentId: string | null;
  kind: SlKind;
  name: string;
  deviceId: string | null;
  isTotal: boolean;
  retired: boolean;
  depth: number;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Ids of this node and everything below it (used to highlight a subtree). */
  subtree: string[];
  /** Live meters at or below this node: a retired meter is drawn when asked for but never counted. */
  liveMeters: number;
}

export interface SlBus {
  /** x of the vertical busbar, and the y range it spans. */
  x: number;
  y1: number;
  y2: number;
  /** y of the parent's centre line the bar is fed from. */
  fromY: number;
  fromX: number;
  parentId: string;
  childIds: string[];
}

export interface SlLayout {
  nodes: SlNode[];
  buses: SlBus[];
  width: number;
  height: number;
}

/**
 * Auto-drawn single-line layout, left to right: the site bus, then one column per hierarchy level. Every
 * leaf takes one fixed slot and a parent is centred on its children, so two nodes of a column never
 * overlap whatever the shape. Retired meters are left out unless `showRetired`. Meter-agnostic: it only
 * reads the hierarchy.
 */
export function layoutSingleLine(h: HierarchyResponse, showRetired = false): SlLayout {
  const idx = indexHierarchy(h);
  if (!idx.root) return { nodes: [], buses: [], width: 0, height: 0 };
  const { nodeW, meterH, groupH, slotH, gap, pad } = SL;
  const nodes: SlNode[] = [];
  const buses: SlBus[] = [];
  let nextSlot = 0;

  const visible = (id: string): boolean => {
    const n = idx.byId.get(id)!;
    if (n.kind === 'meter')
      return showRetired || !(n.deviceId && idx.retiredDeviceIds.has(n.deviceId));
    return true;
  };
  const kids = (id: string) => (idx.children.get(id) ?? []).filter((c) => visible(c.id));
  const bySort = (a: { isTotal: boolean }, b: { isTotal: boolean }) =>
    Number(b.isTotal) - Number(a.isTotal); // the incomer first (stable sort keeps the saved order)

  /** Returns [node, centre y]. */
  const place = (id: string, depth: number): SlNode => {
    const n = idx.byId.get(id)!;
    const children = [...kids(id)].sort(bySort);
    const placed = children.map((c) => place(c.id, depth + 1));
    let cy: number;
    if (placed.length === 0) {
      cy = pad + nextSlot * slotH + slotH / 2;
      nextSlot += 1;
    } else {
      const first = placed[0]!;
      const last = placed[placed.length - 1]!;
      cy = (first.y + first.h / 2 + last.y + last.h / 2) / 2;
    }
    const isMeter = n.kind === 'meter';
    const h2 = isMeter ? meterH : groupH;
    const x = pad + depth * (nodeW + gap);
    const node: SlNode = {
      id: n.id,
      parentId: n.parentId,
      kind: n.kind,
      name: n.name,
      deviceId: n.deviceId,
      isTotal: n.isTotal,
      retired: !!(n.deviceId && idx.retiredDeviceIds.has(n.deviceId)),
      depth,
      x,
      y: cy - h2 / 2,
      w: nodeW,
      h: h2,
      subtree: [n.id, ...placed.flatMap((p) => p.subtree)],
      liveMeters:
        (isMeter && !(n.deviceId && idx.retiredDeviceIds.has(n.deviceId)) ? 1 : 0) +
        placed.reduce((a, p) => a + p.liveMeters, 0),
    };
    nodes.push(node);
    if (placed.length > 0) {
      buses.push({
        x: x + nodeW + gap / 2,
        y1: placed[0]!.y + placed[0]!.h / 2,
        y2: placed[placed.length - 1]!.y + placed[placed.length - 1]!.h / 2,
        fromY: cy,
        fromX: x + nodeW,
        parentId: n.id,
        childIds: placed.map((p) => p.id),
      });
    }
    return node;
  };
  place(idx.root.id, 0);
  const maxDepth = nodes.reduce((m, n) => Math.max(m, n.depth), 0);
  return {
    nodes,
    buses,
    width: pad * 2 + (maxDepth + 1) * nodeW + maxDepth * gap,
    height: pad * 2 + Math.max(1, nextSlot) * slotH,
  };
}

/** Pairs of node ids whose boxes intersect (used by the layout test). */
export function overlappingNodes(nodes: readonly SlNode[]): [string, string][] {
  const out: [string, string][] = [];
  for (let i = 0; i < nodes.length; i += 1)
    for (let j = i + 1; j < nodes.length; j += 1) {
      const a = nodes[i]!;
      const b = nodes[j]!;
      if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h)
        out.push([a.id, b.id]);
    }
  return out;
}
