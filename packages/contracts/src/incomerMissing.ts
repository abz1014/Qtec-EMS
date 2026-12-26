/**
 * A missing incomer (F-11, owner answers 20 and 133): a node whose Total meter is out of service (disabled or retired)
 * with no other Total in service, while meters below it run. Those are never added up as if they were the incomer.
 * (Kept free of zod imports, as `nodeEnergy`.)
 */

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
 * The first incomer missing from what measures `nodeId` (null: the site), looked for down to the first Total in
 * service on each branch: what is below a live Total is part of it, so a retired meter there is not missed.
 */
export function missingIncomer<T extends N>(
  nodes: readonly T[],
  nodeId: string | null,
  out: ReadonlySet<string>,
): T | null {
  const root = nodes.find((n) => (nodeId === null ? n.kind === "site" : n.id === nodeId));
  const seen = new Set<string>();
  const visit = (n: T): T | null => {
    if (seen.has(n.id) || n.kind === "meter") return null;
    seen.add(n.id);
    const kids = nodes.filter((k) => k.parentId === n.id);
    const total = (k: T) => k.kind === "meter" && k.isTotal && !!k.deviceId;
    if (kids.some((k) => total(k) && !out.has(k.deviceId!))) return null;
    const lost = lostIncomer(nodes, n.id, out);
    if (lost) return lost;
    for (const k of kids) {
      const found = visit(k);
      if (found) return found;
    }
    return null;
  };
  return root ? visit(root) : null;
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

/**
 * The notes for totals that stop inside [from, to): an incomer retired on a date in the window, with no successor.
 * An incomer is a Total with no Total higher up the tree; a Total below one is a feeder's and gets no note. Its energy is counted up to the date and nothing takes its place. `among`: only the incomers of these devices.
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
  const out: string[] = [];
  for (const n of nodes) {
    if (n.kind !== "meter" || !n.isTotal || !n.deviceId || belowATotal(n)) continue;
    if (among && !among.has(n.deviceId)) continue;
    const d = devices.find((x) => x.id === n.deviceId);
    if (!d || d.enabled || !d.retiredAt) continue;
    const at = new Date(d.retiredAt).getTime();
    if (!(at > from && at < to)) continue;
    if (links.some((l) => !l.undoneAt && l.oldDeviceId === d.id)) continue;
    out.push(
      `${n.name} was retired on ${when(at, timeZone)}; nothing is counted for it after that.`,
    );
  }
  return out;
}
