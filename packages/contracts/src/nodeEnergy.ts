import type { HierarchyNode } from "./hierarchy";
import type { NodeEnergyBasis } from "./energy";
import type { BalanceSource } from "./balance";
import { COVERAGE_LOSS_MIN, COVERAGE_MISSING_BELOW } from "./coverage";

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
  /**
   * Share of the period the device has data for, 0..1 (estimated gap minutes count as covered). Absent = not measured:
   * only "has a value" counts. Under COVERAGE_MISSING_BELOW the meter is missing, under COVERAGE_LOSS_MIN it is "low".
   */
  coverage?: number | null;
}

export interface NodeAmount {
  basis: NodeEnergyBasis;
  total: number | null;
  complete: boolean;
  childrenTotal: number | null;
  /** null when the node has no Total meter, or when the Total or any child meter has no data (never inflated). */
  unmeteredTotal: number | null;
  /** The meter nodes the total is made of, and which of them have no data (retired ones are never listed). */
  coverage: NodeCoverageIds;
  /** The meter nodes behind the "unmetered" figure (Total meter and every child); null without a Total meter. */
  unmeteredCoverage: NodeCoverageIds | null;
}

/**
 * Meter NODE ids: `expected` are the live ones a total is made of, `missing` those among them without data (or under
 * 90% of the period, owner answer 19), `low` those with 90% up to 95% (they block the unmetered figure, answer 18).
 */
export interface NodeCoverageIds {
  expected: string[];
  missing: string[];
  low?: string[];
}

/**
 * One measured share of a node. `inc` is the incomer (Total meter) of a supply/transformer that is
 * measured as a whole; `leaves` are the metered-kind nodes (meter, area, feeder) that contribute, with
 * supply/transformer levels looked through. A part without `inc` is a plain contributor or a
 * supply/transformer without an incomer: its leaves are summed.
 */
export interface NodePart {
  inc: NodeLike | null;
  leaves: NodeLike[];
}

export interface NodeLayout {
  /** The node's own Total meter (a direct child, never a retired one): when present it is the whole node. */
  ownTotal: NodeLike | null;
  /**
   * Every contributing metered-kind node below the node, minus incomers: `parts.flatMap(p => p.leaves)`.
   * With an own Total these are what the Total is compared with.
   */
  flat: NodeLike[];
  /**
   * One part per direct child (the own Total skipped), so a supply with two transformers (each with its
   * own incomer) is the SUM of the two measures, never just the first incomer. Computed with an own
   * Total too: there the incomers are not added (the own Total is the whole node) and `leaves` are what
   * the own Total is compared with, incomers excluded.
   */
  parts: NodePart[];
}

const isDiagram = (n: NodeLike) => n.kind === "supply" || n.kind === "transformer";

/**
 * How a node is measured, shared by the energy plan and the balance plan. Supply and transformer nodes
 * are diagram-only: never a contributor, never "unmeasured", and looked through **per direct child**,
 * so site -> supply -> transformer -> incomer measures like site -> incomer, and a second transformer
 * adds its own measure instead of being dropped. `retired` (device ids) are never used: a retired
 * Total is ignored (the node falls back to what is below it) and a retired meter is never a leaf.
 * (Kept as a literal check so this module stays free of zod imports.)
 */
export function makeNodeLayout(
  nodes: readonly NodeLike[],
  retired: ReadonlySet<string> = new Set(),
): (nodeId: string) => NodeLayout {
  const direct = new Map<string, NodeLike[]>();
  for (const n of nodes) {
    if (n.parentId === null) continue;
    const list = direct.get(n.parentId) ?? [];
    list.push(n);
    direct.set(n.parentId, list);
  }
  const kidsOf = (id: string) => direct.get(id) ?? [];
  const isRetired = (n: NodeLike) =>
    n.kind === "meter" && n.deviceId !== null && retired.has(n.deviceId);
  const totalMeter = (kids: readonly NodeLike[]) =>
    kids.find(
      (k) => k.kind === "meter" && k.isTotal && k.deviceId && !isRetired(k),
    ) ?? null;
  /**
   * A live Total that is not the chosen one: two live Totals under one parent are duplicates of that node, only the
   * first counts (it is never a contributor, so it cannot make the node's "unmetered" part negative).
   */
  const isDuplicateTotal = (k: NodeLike, skip: NodeLike | null) =>
    skip !== null &&
    k !== skip &&
    k.kind === "meter" &&
    k.isTotal &&
    !!k.deviceId &&
    !isRetired(k);
  /** Contributors below `id` for a parent that is already measured by an incomer: no nested incomers. */
  const leavesBelow = (id: string, skip: NodeLike | null, seen: Set<string>): NodeLike[] => {
    if (seen.has(id)) return [];
    seen.add(id);
    const out: NodeLike[] = [];
    for (const k of kidsOf(id)) {
      if (k === skip || isRetired(k) || isDuplicateTotal(k, skip)) continue;
      if (!isDiagram(k)) out.push(k);
      else out.push(...leavesBelow(k.id, totalMeter(kidsOf(k.id)), seen));
    }
    return out;
  };
  const partsOf = (id: string, skip: NodeLike | null, seen: Set<string>): NodePart[] => {
    if (seen.has(id)) return [];
    seen.add(id);
    const out: NodePart[] = [];
    for (const k of kidsOf(id)) {
      if (k === skip || isRetired(k) || isDuplicateTotal(k, skip)) continue;
      if (!isDiagram(k)) out.push({ inc: null, leaves: [k] });
      else {
        const inc = totalMeter(kidsOf(k.id));
        if (inc) out.push({ inc, leaves: leavesBelow(k.id, inc, new Set()) });
        else out.push(...partsOf(k.id, null, seen));
      }
    }
    return out;
  };
  return (nodeId) => {
    const ownTotal = totalMeter(kidsOf(nodeId));
    const parts = partsOf(nodeId, ownTotal, new Set());
    return { ownTotal, flat: parts.flatMap((p) => p.leaves), parts };
  };
}

/**
 * The meters that together measure a node as a whole, for demand. Same per-child rule as the energy plan and the
 * balance plan: a meter node is its own device; a node with its own Total is that Total (everything below it is
 * part of it, never added again); otherwise one share per direct child, supplies and transformers looked
 * through: the child's incomer when it has one, else what is measured below it (a metered area or feeder
 * contributes its own Total, an unmetered one the sum of its live plain meters, recursively). An ancestor and its
 * descendants never count together. Retired devices are never returned. Unique, sorted. Empty when nothing is
 * metered below the node.
 */
export function incomerDeviceIds(
  nodes: readonly NodeLike[],
  nodeId: string,
  retired: ReadonlySet<string> = new Set(),
): string[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const layoutOf = makeNodeLayout(nodes, retired);
  const out = new Set<string>();
  const visit = (id: string, seen: Set<string>): void => {
    if (seen.has(id)) return;
    seen.add(id);
    const n = byId.get(id);
    if (!n) return;
    if (n.kind === "meter") {
      if (n.deviceId && !retired.has(n.deviceId)) out.add(n.deviceId);
      return;
    }
    const layout = layoutOf(id);
    if (layout.ownTotal?.deviceId) {
      out.add(layout.ownTotal.deviceId);
      return;
    }
    for (const part of layout.parts) {
      if (part.inc?.deviceId) out.add(part.inc.deviceId);
      else for (const leaf of part.leaves) visit(leaf.id, seen);
    }
  };
  visit(nodeId, new Set());
  return [...out].sort();
}

/**
 * The Total meter NODES that already measure `nodeId` without being its ancestor (the inverse question of
 * `incomerDeviceIds`): a Total under node N measures N as a whole, so it covers every other direct child of N and
 * everything below them, deeper Totals included; selecting it together with one of those would count that energy
 * twice. Every ancestor of `nodeId` is checked, not just the nearest. Rules settled in review:
 * - a retired Total covers nothing;
 * - two live Totals under one parent are duplicates of that node: the first live one counts and covers the later
 *   one (parallel feeds are separate nodes);
 * - otherwise a Total does not cover a sibling Total, and different
 *   transformers never cover each other.
 * Uses direct children and parent links only. Children keep the order of `nodes`.
 */
export function totalNodeIdsCovering(
  nodes: readonly NodeLike[],
  nodeId: string,
  retired: ReadonlySet<string> = new Set(),
): string[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const children = new Map<string, NodeLike[]>();
  for (const n of nodes) {
    if (n.parentId === null) continue;
    const list = children.get(n.parentId) ?? [];
    list.push(n);
    children.set(n.parentId, list);
  }
  const node = byId.get(nodeId);
  if (!node) return [];
  const isTotal = node.kind === "meter" && node.isTotal;
  const live = (k: NodeLike) =>
    k.kind === "meter" && k.isTotal && !!k.deviceId && !retired.has(k.deviceId);
  const out: string[] = [];
  if (isTotal) {
    for (const k of children.get(node.parentId ?? "") ?? []) {
      if (k.id === nodeId) break;
      if (live(k)) out.push(k.id);
    }
  }
  let p = node.parentId;
  while (p !== null) {
    for (const k of children.get(p) ?? []) {
      if (
        k.id !== nodeId &&
        live(k) &&
        // a total never covers a sibling total
        !(isTotal && k.parentId === node.parentId)
      )
        out.push(k.id);
    }
    p = byId.get(p)?.parentId ?? null;
  }
  return out;
}

/**
 * Energy of every node from the devices' amounts. Pure. Hierarchy-aware: a meter flagged Total under
 * a node IS that node's amount (a reference); it is never added to the node's other children, so
 * nothing is counted twice. Without a Total meter the node is the sum of its measured children.
 * Supply and transformer nodes are transparent per direct child (see `makeNodeLayout`): a supply with
 * two transformers is measured as the sum of the two incomers.
 */
export function planNodeEnergy(
  nodes: readonly NodeLike[],
  amountOf: (deviceId: string) => DeviceAmount | undefined,
  opts: { retired?: ReadonlySet<string> } = {},
): Map<string, NodeAmount> {
  const layoutOf = makeNodeLayout(nodes, opts.retired);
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
  const measuredSum = (leaves: readonly NodeLike[]) => {
    const measured = leaves.map(visit).filter((o) => o.basis !== "unmeasured");
    return {
      ...sum(measured),
      count: measured.length,
      coverage: union(measured.map((m) => m.coverage)),
    };
  };
  const union = (list: readonly NodeCoverageIds[]): NodeCoverageIds => {
    const missing = [...new Set(list.flatMap((c) => c.missing))];
    const low = [...new Set(list.flatMap((c) => c.low ?? []))].filter((id) => !missing.includes(id));
    return {
      expected: [...new Set(list.flatMap((c) => c.expected))],
      missing,
      ...(low.length > 0 ? { low } : {}),
    };
  };
  const NONE: NodeCoverageIds = { expected: [], missing: [] };
  /** The remainder is only valid when nothing behind it is missing. */
  const remainder = (
    t: number | null,
    c: number | null,
    cov: NodeCoverageIds,
  ): number | null =>
    cov.missing.length > 0 || (cov.low?.length ?? 0) > 0 || t === null || c === null ? null : t - c;

  function visit(n: NodeLike): NodeAmount {
    const done = out.get(n.id);
    if (done) return done;
    let res: NodeAmount;
    if (n.kind === "meter") {
      const a = n.deviceId ? amountOf(n.deviceId) : undefined;
      const retiredHere = n.deviceId !== null && !!opts.retired?.has(n.deviceId);
      const has = (a?.total ?? null) !== null;
      const share = has ? (a?.coverage ?? null) : 0;
      const gone = !has || (share !== null && share < COVERAGE_MISSING_BELOW);
      const low = !gone && share !== null && share < COVERAGE_LOSS_MIN;
      res = {
        basis: "meter",
        total: a?.total ?? null,
        complete: a?.complete ?? false,
        childrenTotal: null,
        unmeteredTotal: null,
        coverage: retiredHere
          ? NONE
          : { expected: [n.id], missing: gone ? [n.id] : [], ...(low ? { low: [n.id] } : {}) },
        unmeteredCoverage: null,
      };
    } else if (isDiagram(n)) {
      res = {
        basis: "unmeasured",
        total: null,
        complete: false,
        childrenTotal: null,
        unmeteredTotal: null,
        coverage: NONE,
        unmeteredCoverage: null,
      };
    } else {
      const { ownTotal, flat, parts } = layoutOf(n.id);
      const anyInc = parts.some((p) => p.inc);
      if (ownTotal) {
        const children = measuredSum(flat);
        const t = visit(ownTotal);
        res = {
          basis: "total_meter",
          total: t.total,
          complete: t.complete,
          childrenTotal: children.total,
          unmeteredTotal: remainder(
            t.total,
            children.total,
            union([t.coverage, children.coverage]),
          ),
          coverage: t.coverage,
          unmeteredCoverage: union([t.coverage, children.coverage]),
        };
      } else if (anyInc) {
        // one measure per supply/transformer branch: its incomer, or the sum of what is metered below it
        const shares: { total: number | null; complete: boolean }[] = [];
        const shareCov: NodeCoverageIds[] = [];
        for (const p of parts) {
          if (p.inc) {
            const v = visit(p.inc);
            shares.push(v);
            shareCov.push(v.coverage);
          } else {
            const m = measuredSum(p.leaves);
            if (m.count > 0) {
              shares.push(m);
              shareCov.push(m.coverage);
            }
          }
        }
        const total = sum(shares);
        const children = measuredSum(parts.flatMap((p) => p.leaves));
        res = {
          basis: "total_meter",
          total: total.total,
          complete: total.complete,
          childrenTotal: children.total,
          unmeteredTotal: remainder(
            total.total,
            children.total,
            union([...shareCov, children.coverage]),
          ),
          coverage: union(shareCov),
          unmeteredCoverage: union([...shareCov, children.coverage]),
        };
      } else {
        const children = measuredSum(parts.flatMap((p) => p.leaves));
        res = {
          basis: children.count > 0 ? "children_sum" : "unmeasured",
          total: children.total,
          complete: children.count > 0 && children.complete,
          childrenTotal: null,
          unmeteredTotal: null,
          coverage: children.coverage,
          unmeteredCoverage: null,
        };
      }
    }
    out.set(n.id, res);
    return res;
  }
  nodes.forEach(visit);
  return out;
}

export interface BalancePlan {
  incomer: BalanceSource | null;
  children: BalanceSource[];
}

/** The part of a hierarchy node the balance plan needs. */
export type BalanceNode = NodeLike & { name: string };

/**
 * Decides which meters stand for the node's total and for each of its children. Pure: works on the
 * stored tree only. A child area/feeder is measured by its own total meter when it has one, else by
 * the sum of what is metered below it (never both, so nothing is double counted).
 *
 * Supply and transformer nodes are diagram-only: never a child, never "unmeasured", and looked through
 * per direct child (shared layout with the energy plan). A node under them belongs to the nearest
 * metered ancestor, so site -> supply -> transformer -> incomer balances like site -> incomer; with two
 * transformers (each with its own incomer) the node's incomer is the SUM of both incomers and the
 * children are everything below both.
 */
export function planBalance(
  nodes: readonly BalanceNode[],
  nodeId: string,
  opts: { retired?: ReadonlySet<string> } = {},
): BalancePlan | null {
  const node = nodes.find((n) => n.id === nodeId);
  if (!node || isDiagram(node)) return null;
  const layoutOf = makeNodeLayout(nodes, opts.retired);

  /** Devices that measure `n`, and how. */
  const measure = (n: NodeLike): Pick<BalanceSource, 'kind' | 'deviceIds'> => {
    if (n.kind === 'meter') return { kind: 'meter', deviceIds: n.deviceId ? [n.deviceId] : [] };
    const l = layoutOf(n.id);
    if (l.ownTotal?.deviceId) return { kind: 'total_meter', deviceIds: [l.ownTotal.deviceId] };
    const deviceIds = [...new Set(partDevices(l))];
    return deviceIds.length > 0
      ? { kind: 'children_sum', deviceIds }
      : { kind: 'unmeasured', deviceIds: [] };
  };
  /** Devices behind each part: its incomer, or what is measured below it. */
  const partDevice = (p: NodePart): string[] =>
    p.inc?.deviceId ? [p.inc.deviceId] : p.leaves.flatMap((k) => measure(k).deviceIds);
  const partDevices = (l: NodeLayout): string[] => l.parts.flatMap(partDevice);

  const layout = layoutOf(node.id);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const nameOf = (n: NodeLike) => byId.get(n.id)?.name ?? n.id;
  const sourcesOf = (list: readonly NodeLike[]): BalanceSource[] =>
    list.map((n) => ({ nodeId: n.id, name: nameOf(n), ...measure(n) }));

  if (layout.ownTotal) {
    const inc = layout.ownTotal;
    return {
      incomer: inc.deviceId
        ? { nodeId: inc.id, name: nameOf(inc), kind: 'meter', deviceIds: [inc.deviceId] }
        : null,
      children: sourcesOf(layout.flat),
    };
  }
  const children = sourcesOf(layout.parts.flatMap((p) => p.leaves));
  const incs = layout.parts.filter((p) => p.inc);
  if (incs.length === 0) return { incomer: null, children };
  const deviceIds = [...new Set(layout.parts.flatMap(partDevice))];
  const single = layout.parts.length === 1 ? layout.parts[0]!.inc : null;
  const incomer: BalanceSource = single?.deviceId
    ? { nodeId: single.id, name: nameOf(single), kind: 'meter', deviceIds: [single.deviceId] }
    : { nodeId: node.id, name: node.name, kind: 'children_sum', deviceIds };
  return { incomer, children };
}

/**
 * The tags a site without a Total meter reads from its one main meter (`singleMainMeter`): voltage, line to neutral
 * and line to line, and power factor. Frequency and unbalance are an open owner question.
 */
export const SINGLE_MAIN_TAG_KEYS: readonly string[] = [
  "v_an",
  "v_bn",
  "v_cn",
  "v_ln_avg",
  "v_ab",
  "v_bc",
  "v_ca",
  "v_ll_avg",
  "pf_total",
];

/**
 * The one main (`isTotal`) meter of a site without a Total meter of its own, for figures that cannot be added up
 * (the tags of `SINGLE_MAIN_TAG_KEYS`). Every other kind of node: null. A main meter stands directly below the site, or below
 * supplies and transformers only: the Total of an area or feeder further down is that area's, never the whole's.
 * `'several'`: two or more main meters, none is picked. `'part'`: one main meter, and other meters measure a part of
 * the site beside it. `'off'`: a main meter is retired or switched off (`retired`) and no one other main meter
 * stands for the site: a feeder or a sub-meter never stands in for it. null: no main meter.
 */
export function singleMainMeter(
  nodes: readonly NodeLike[],
  nodeId: string,
  retired: ReadonlySet<string> = new Set(),
): { deviceId: string } | "several" | "part" | "off" | null {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  // the site only: supplies and transformers are an open owner question
  if (byId.get(nodeId)?.kind !== "site") return null;
  const totals = nodes.filter((n) => n.kind === "meter" && n.isTotal && n.deviceId);
  /** The nodes from `id` upwards, `id` first. */
  const upwards = (id: string | null): NodeLike[] => {
    const out: NodeLike[] = [];
    for (let n = id ? byId.get(id) : undefined; n && out.length < nodes.length; ) {
      out.push(n);
      n = n.parentId ? byId.get(n.parentId) : undefined;
    }
    return out;
  };
  const isUnder = (id: string | null, top: string | null) => upwards(id).some((n) => n.id === top);
  const standsForNode = (t: NodeLike) => {
    const chain = upwards(t.parentId);
    const top = chain.findIndex((n) => n.id === nodeId);
    return top >= 0 && chain.slice(0, top).every(isDiagram);
  };
  const ids = incomerDeviceIds(nodes, nodeId, retired);
  const mains = ids
    .flatMap((id) => totals.find((t) => t.deviceId === id) ?? [])
    .filter(standsForNode);
  if (mains.length > 1) return "several";
  const main = mains[0];
  const off = totals.filter((t) => retired.has(t.deviceId!) && standsForNode(t));
  if (!main) return off.length > 0 ? "off" : null;
  if (ids.length !== 1) return "part";
  // one that was replaced by the found meter stands below the same parent
  const missing = off.some((t) => !isUnder(t.parentId, main.parentId));
  return missing ? "off" : { deviceId: main.deviceId! };
}
