import { incomerDeviceIds, type NodeLike } from "./nodeEnergy";
/**
 * A missing incomer (F-11, owner answers 20 and 133): a node whose Total meter is out of service (disabled or retired)
 * with no other Total in service, while meters below it run. Those are never added up as if they were the incomer.
 * (Kept free of zod imports, as `nodeEnergy`.)
 */
import { retiredIdsForWindow, type RetirementLike } from "./retirement";

type N = {
  id: string;
  parentId: string | null;
  kind: string;
  name: string;
  deviceId: string | null;
  isTotal: boolean;
};

/**
 * The Total meter a node lost, when something else would stand in for it: the node has a Total out of service, no
 * Total in service, and meters still running below it (feeders, or a new incomer not yet marked). With nothing running
 * below, the retired incomer is simply not waited for (owner answer 59).
 */
export function lostIncomer<T extends Pick<N, "id" | "parentId" | "kind" | "deviceId" | "isTotal">>(
  nodes: readonly T[],
  nodeId: string,
  out: ReadonlySet<string>,
): T | null {
  const kids = (id: string) => nodes.filter((n) => n.parentId === id);
  const totals = kids(nodeId).filter((k) => k.kind === "meter" && k.isTotal && k.deviceId);
  if (totals.length === 0 || totals.some((k) => !out.has(k.deviceId!))) return null;
  const running = (id: string): boolean =>
    kids(id).some(
      (k) => (k.kind === "meter" && !!k.deviceId && !out.has(k.deviceId)) || running(k.id),
    );
  return running(nodeId) ? totals[0]! : null;
}

/**
 * The incomers missing from what measures `nodeId` (null: the site), looked for down to the first Total in service on
 * each branch: what is below a live Total is part of it, so a retired meter there is not missed.
 */
export function missingIncomers<T extends N>(
  nodes: readonly T[],
  nodeId: string | null,
  out: ReadonlySet<string>,
): T[] {
  const root = nodes.find((n) => (nodeId === null ? n.kind === "site" : n.id === nodeId));
  const seen = new Set<string>();
  const found: T[] = [];
  const visit = (n: T): void => {
    if (seen.has(n.id) || n.kind === "meter") return;
    seen.add(n.id);
    const kids = nodes.filter((k) => k.parentId === n.id);
    const total = (k: T) => k.kind === "meter" && k.isTotal && !!k.deviceId;
    if (kids.some((k) => total(k) && !out.has(k.deviceId!))) return;
    const lost = lostIncomer(nodes, n.id, out);
    if (lost) found.push(lost);
    kids.forEach(visit);
  };
  if (root) visit(root);
  return found;
}

/** The first of `missingIncomers`. */
export function missingIncomer<T extends N>(
  nodes: readonly T[],
  nodeId: string | null,
  out: ReadonlySet<string>,
): T | null {
  return missingIncomers(nodes, nodeId, out)[0] ?? null;
}

/**
 * From when in [from, to) each incomer of the node (null: the site) is missing: money and maximum demand are not given
 * from the first of these on, and keep their figures before it. `retired` are the meters out of service, with their
 * dates. The earliest comes first; `node` is the lost Total meter.
 */
export function incomersLostFrom<T extends N>(
  nodes: readonly T[],
  retired: readonly (RetirementLike & { id: string })[],
  nodeId: string | null,
  from: number,
  to: number,
): { atMs: number; node: T }[] {
  const cuts = retired
    .flatMap((d) => (d.retiredAt ? [new Date(d.retiredAt).getTime()] : []))
    .filter((t) => t > from && t < to);
  const edges = [from, ...[...new Set(cuts)].sort((a, b) => a - b), to];
  const found = new Map<string, { atMs: number; node: T }>();
  for (let i = 0; i + 1 < edges.length; i++) {
    const out = retiredIdsForWindow(retired, edges[i]!, edges[i + 1]!);
    for (const node of missingIncomers(nodes, nodeId, out))
      if (!found.has(node.parentId ?? node.id))
        found.set(node.parentId ?? node.id, { atMs: edges[i]!, node });
  }
  return [...found.values()];
}

/** The first of `incomersLostFrom`. */
export function incomerLostFrom<T extends N>(
  nodes: readonly T[],
  retired: readonly (RetirementLike & { id: string })[],
  nodeId: string | null,
  from: number,
  to: number,
): { atMs: number; node: T } | null {
  return incomersLostFrom(nodes, retired, nodeId, from, to)[0] ?? null;
}

/**
 * `incomersLostFrom` over several selected nodes, one entry per area, the earliest first, with the area's name: what
 * cost and maximum demand are dashed for.
 */
export function incomersLostByArea<T extends N>(
  nodes: readonly T[],
  retired: readonly (RetirementLike & { id: string })[],
  nodeIds: readonly string[],
  from: number,
  to: number,
): { atMs: number; name: string }[] {
  const found = new Map<string, { atMs: number; name: string }>();
  for (const id of nodeIds)
    for (const { atMs, node } of incomersLostFrom(nodes, retired, id, from, to)) {
      const area = node.parentId ?? node.id;
      const had = found.get(area);
      if (!had || atMs < had.atMs)
        found.set(area, {
          atMs,
          name: nodes.find((n) => n.id === area)?.name ?? node.name,
        });
    }
  return [...found.values()].sort((a, b) => a.atMs - b.atMs);
}

/** The nodes under `nodeId` (null: the site), itself included, whose incomer is missing. */
export function lostIncomers<T extends N>(
  nodes: readonly T[],
  nodeId: string | null,
  out: ReadonlySet<string>,
): T[] {
  return nodes.filter((n) => {
    if (!lostIncomer(nodes, n.id, out)) return false;
    let at: string | null = n.id;
    for (
      let hops = 0;
      nodeId !== null && at !== null && at !== nodeId && hops <= nodes.length;
      hops++
    )
      at = nodes.find((p) => p.id === at)?.parentId ?? null;
    return nodeId === null || at === nodeId;
  });
}

/**
 * A saved change of meter whose tree was not updated: the old meter, out of service, still has the Total node, and
 * its successor stands beside it. The successor holds the Total then (answer 82: the linked successor takes over),
 * so the incomer is not missing and its place, with the old meter's history, is counted once. `off`: the meters that
 * are not enabled. Without such a case the same nodes come back.
 */
export function successorsAsTotals<T extends N>(
  nodes: readonly T[],
  links: readonly {
    oldDeviceId: string;
    newDeviceId: string;
    undoneAt?: unknown;
  }[],
  off: ReadonlySet<string>,
): T[] {
  const next = new Map(links.filter((l) => !l.undoneAt).map((l) => [l.oldDeviceId, l.newDeviceId]));
  const given = new Set<string>();
  const taken = new Set<string>();
  for (const n of nodes) {
    if (n.kind !== "meter" || !n.isTotal || !n.deviceId) continue;
    if (!off.has(n.deviceId) || !next.has(n.deviceId)) continue;
    let current = n.deviceId;
    for (let hops = 0; next.has(current) && hops < next.size; hops++) current = next.get(current)!;
    const successor = nodes.find(
      (k) => k.kind === "meter" && k.deviceId === current && k.parentId === n.parentId,
    );
    if (!successor) continue;
    given.add(n.id);
    taken.add(successor.id);
  }
  return nodes.map((n) =>
    given.has(n.id) ? { ...n, isTotal: false } : taken.has(n.id) ? { ...n, isTotal: true } : n,
  );
}

/** What clears a "missing incomer" note. */
export const INCOMER_MISSING_FIX = "Mark the new meter as Total, or save the change of meter.";

/** The note on a screen or kWh report that shows the feeders' sum for a node (owner decision 2026-12-26). */
export const fromFeedersNote = (name: string): string =>
  `${name}: from feeders, incomer missing. ${INCOMER_MISSING_FIX}`;

export const isFromFeedersNote = (note: string): boolean =>
  note.endsWith(`: from feeders, incomer missing. ${INCOMER_MISSING_FIX}`);

/** A note made by `noMoneyNote`. */
export const isNoMoneyNote = (note: string): boolean =>
  /: incomer missing.*, so no .*maximum demand is given/.test(note);

/** The note next to a cost or maximum demand that is not given. `from`: null when nothing of the period is given. */
export function noMoneyNote(
  name: string,
  from: number | null,
  timeZone: string,
  what = "cost or maximum demand",
): string {
  return from === null
    ? `${name}: incomer missing, so no ${what} is given. ${INCOMER_MISSING_FIX}`
    : `${name}: incomer missing from ${when(from, timeZone)}, so no ${what} is given from then on. ${INCOMER_MISSING_FIX}`;
}

/** `10 Nov 02:00` on the site clock. */
function when(atMs: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(atMs);
  const of = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value;
  return `${of("day")} ${of("month")} ${of("hour")}:${of("minute")}`;
}

const STOPPED_END = "; nothing is counted for it after that.";

/** A note made by `stoppedIncomerNotes`. */
export const isStoppedNote = (note: string): boolean => note.endsWith(STOPPED_END);

/**
 * The notes without the "stops" lines of incomers that are not part of these nodes: an incomer of an area picked, or
 * of one below it, stays (also the picked meter itself). No ids = the whole site. A report on one area must not name
 * the lost meter above it.
 */
export function notesOfScope(
  notes: readonly string[],
  nodes: readonly N[],
  ids: readonly string[],
): string[] {
  if (ids.length === 0) return [...notes];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const picked = new Set(ids);
  const within = (n: N): boolean => {
    let at: N | undefined = n;
    for (let hops = 0; at && hops <= nodes.length; hops++) {
      if (picked.has(at.id)) return true;
      at = byId.get(at.parentId ?? "");
    }
    return false;
  };
  return notes.filter(
    (note) =>
      !isStoppedNote(note) ||
      nodes.some((n) => n.isTotal && note.startsWith(`${n.name} was retired on `) && within(n)),
  );
}

/**
 * For a report's total: the "stops" line of a meter the total of these nodes does not use is left out, as it would
 * read as if that total were short (an area's incomer below a working main meter). No ids = the site. `retired`: the
 * meters that count for no part of the report's period (not those retired inside it: they are part of its total).
 */
export function notesOfTotal(
  notes: readonly string[],
  nodes: readonly (N & NodeLike)[],
  ids: readonly string[],
  retired: ReadonlySet<string>,
): string[] {
  const roots = ids.length > 0 ? ids : nodes.filter((n) => !n.parentId).map((n) => n.id);
  const used = (deviceId: string): boolean => {
    // used while it ran (every other meter out), or with all of them running
    const others = new Set([...retired].filter((d) => d !== deviceId));
    return roots.some(
      (id) =>
        incomerDeviceIds(nodes, id, others).includes(deviceId) ||
        incomerDeviceIds(nodes, id).includes(deviceId),
    );
  };
  return notes.filter(
    (note) =>
      !isStoppedNote(note) ||
      nodes.some(
        (n) =>
          n.isTotal &&
          !!n.deviceId &&
          note.startsWith(`${n.name} was retired on `) &&
          used(n.deviceId),
      ),
  );
}

/**
 * The notes for totals that stop inside [from, to): an incomer retired on a date in the window, with no successor.
 * An incomer is a Total with no Total higher up the tree. A Total below one is an area's: it gets the note only when
 * meters below its area still run, so the area's own figure stops there. Its energy is counted up to the date and
 * nothing takes its place. `among`: only the incomers of these devices.
 */
export function stoppedIncomerNotes(
  nodes: readonly N[],
  devices: readonly {
    id: string;
    enabled: boolean;
    retiredAt: string | Date | null;
  }[],
  links: readonly { oldDeviceId: string; undoneAt?: unknown }[],
  from: number,
  to: number,
  timeZone: string,
  among?: ReadonlySet<string>,
): string[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const hasTotal = (parentId: string) =>
    nodes.some((k) => k.parentId === parentId && k.kind === "meter" && k.isTotal);
  const belowATotal = (n: N): boolean => {
    let up = byId.get(n.parentId ?? "")?.parentId ?? null;
    for (let hops = 0; up !== null && hops < nodes.length; hops++) {
      if (hasTotal(up)) return true;
      up = byId.get(up)?.parentId ?? null;
    }
    return false;
  };
  const gone = new Set(
    devices
      .filter((d) => !d.enabled && !(d.retiredAt && new Date(d.retiredAt).getTime() >= to))
      .map((d) => d.id),
  );
  const out: string[] = [];
  for (const n of nodes) {
    if (n.kind !== "meter" || !n.isTotal || !n.deviceId) continue;
    if (belowATotal(n) && !lostIncomer(nodes, n.parentId ?? "", gone)) continue;
    if (among && !among.has(n.deviceId)) continue;
    const d = devices.find((x) => x.id === n.deviceId);
    if (!d || d.enabled || !d.retiredAt) continue;
    const at = new Date(d.retiredAt).getTime();
    if (!(at > from && at < to)) continue;
    if (links.some((l) => !l.undoneAt && l.oldDeviceId === d.id)) continue;
    out.push(`${n.name} was retired on ${when(at, timeZone)}${STOPPED_END}`);
  }
  return out;
}
