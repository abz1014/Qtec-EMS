import type { HierarchyNode } from "./hierarchy";
import type { NodeEnergyBasis } from "./energy";

/** The part of a hierarchy node the plan needs. */
export type NodeLike = Pick<
  HierarchyNode,
  "id" | "parentId" | "kind" | "deviceId" | "isTotal"
>;

/** What one device contributes over the range. */
export interface DeviceAmount {
  /** Sum of the buckets in kWh-family units; null when there was no value at all. */
  total: number | null;
  complete: boolean;
}

export interface NodeAmount {
  basis: NodeEnergyBasis;
  total: number | null;
  complete: boolean;
  childrenTotal: number | null;
  unmeteredTotal: number | null;
}

/**
 * Energy of every node from the devices' amounts. Pure. Hierarchy-aware: a meter flagged Total under
 * a node IS that node's amount (a reference); it is never added to the node's other children, so
 * nothing is counted twice. Without a Total meter the node is the sum of its measured children.
 */
export function planNodeEnergy(
  nodes: readonly NodeLike[],
  amountOf: (deviceId: string) => DeviceAmount | undefined,
): Map<string, NodeAmount> {
  // Supply and transformer nodes are diagram-only: never a contributor, never "unmeasured", and
  // transparent for aggregation. A node under them belongs to the nearest metered ancestor, so the
  // site -> supply -> transformer -> incomer layout sums exactly like site -> incomer. (Kept as a literal
  // check so this module stays free of zod imports.)
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const isDiagram = (n: NodeLike) => n.kind === "supply" || n.kind === "transformer";
  const meteredParent = (n: NodeLike): string | null => {
    let p = n.parentId;
    for (let hops = 0; p !== null && hops <= nodes.length; hops++) {
      const parent = byId.get(p);
      if (!parent || !isDiagram(parent)) return p;
      p = parent.parentId;
    }
    return null;
  };
  const byParent = new Map<string, NodeLike[]>();
  for (const n of nodes) {
    if (isDiagram(n)) continue;
    const parentId = meteredParent(n);
    if (parentId === null) continue;
    const list = byParent.get(parentId) ?? [];
    list.push(n);
    byParent.set(parentId, list);
  }
  const out = new Map<string, NodeAmount>();

  const sum = (parts: { total: number | null; complete: boolean }[]) => {
    const present = parts.filter((p) => p.total !== null);
    return {
      total: present.length
        ? present.reduce((a, p) => a + (p.total as number), 0)
        : null,
      complete: parts.every((p) => p.complete),
    };
  };

  const visit = (n: NodeLike): NodeAmount => {
    const done = out.get(n.id);
    if (done) return done;
    let res: NodeAmount;
    if (n.kind === "meter") {
      const a = n.deviceId ? amountOf(n.deviceId) : undefined;
      res = {
        basis: "meter",
        total: a?.total ?? null,
        complete: a?.complete ?? false,
        childrenTotal: null,
        unmeteredTotal: null,
      };
    } else {
      const kids = byParent.get(n.id) ?? [];
      const totalKid =
        kids.find((k) => k.kind === "meter" && k.isTotal && k.deviceId) ?? null;
      const others = kids.filter((k) => k !== totalKid).map(visit);
      const measured = others.filter((o) => o.basis !== "unmeasured");
      const children = sum(measured);
      if (totalKid) {
        const t = visit(totalKid);
        res = {
          basis: "total_meter",
          total: t.total,
          complete: t.complete,
          childrenTotal: children.total,
          unmeteredTotal:
            t.total !== null && children.total !== null
              ? t.total - children.total
              : null,
        };
      } else {
        res = {
          basis: measured.length ? "children_sum" : "unmeasured",
          total: children.total,
          complete: measured.length > 0 && children.complete,
          childrenTotal: null,
          unmeteredTotal: null,
        };
      }
    }
    out.set(n.id, res);
    return res;
  };
  nodes.forEach(visit);
  return out;
}
