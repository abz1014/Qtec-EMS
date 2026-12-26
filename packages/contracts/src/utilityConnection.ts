/**
 * The utility connection (the bill) of a site (plan item F-4; owner answers Q2, N-2, N-3, N-4, N-5, 168): which
 * incomers feed it, its sanctioned load from a start date and its bill dates. Only dates are stored; the bills
 * themselves come from `billingPeriods.ts`. Nothing here calculates money or demand.
 *
 * Owner answers of 2026-12-24 (provisional), and where each one lives:
 * - 4 and 5, the reading day starts the new bill and day 29-31 is the last day of a shorter month:
 *   `billingPeriods.ts`;
 * - 15, both connections of a site share the same prices: a connection has no tariff field, only its own bill
 *   dates, billing day and sanctioned load;
 * - 8, a sanctioned load that changes inside a bill splits the demand charge by days: `sanctionedLoadsInPeriod`
 *   returns the dated values; the split itself belongs to the cost calculation (B5).
 */
import { z } from "zod";
import type { BillingPeriod, BillingSettings } from "./billingPeriods";
import { utilityIncomerDeviceIds } from "./demand";
import type { HierarchyNode, SupplyType } from "./hierarchy";
import {
  metersBefore,
  nodesAt,
  placeCuts,
  type PlaceLink,
} from "./placeSegments";
import { calendarDateProblem } from "./productionCalendar";
import { retiredIdsForWindow } from "./retirement";
import { MDI_MAX_KW } from "./settings";

export const CONNECTION_NAME_MAX = 80;
export const DEFAULT_CONNECTION_NAME = "Utility connection";

/**
 * How the demand of a shared bill's incomers is to be added (owner answer N-2): minute by minute (default), or
 * each incomer's own maximum added. The choice is saved; it changes no figure yet.
 */
export const DEMAND_COMBINATIONS = ["coincident", "separatePeaks"] as const;
export type DemandCombination = (typeof DEMAND_COMBINATIONS)[number];

/** Owner answer 6 (provisional): warn when a bill is longer than about this many days. */
export const LONG_BILL_DAYS = 40;
/** Owner answer of 2026-12-25 (provisional): warn when a bill is shorter than this many days. */
export const SHORT_BILL_DAYS = 20;

/** One sanctioned load value. `startDate` null = from the beginning. It holds until the next one starts. */
export interface SanctionedLoad {
  id: string;
  startDate: string | null;
  kw: number;
}

export interface UtilityConnection {
  id: string;
  name: string;
  /** Day of the month the bill is expected to be read (1-31), or null if not set. */
  billingDay: number | null;
  demandCombination: DemandCombination;
  /**
   * Raised by every change of the connection, its incomers, sanctioned loads and bill dates. Send it back with a
   * change or delete of the connection, its incomers and its loads (adding one too): a stale one is refused with 409.
   * Bill dates are entered, moved and deleted without it.
   */
  revision: number;
  /** The incomers an admin assigned (stored). */
  assignedDeviceIds: string[];
  /** The incomers that feed the running bill (`currentBill`); a meter retired before it is not one. */
  incomerDeviceIds: string[];
  /** Entered bill (meter-reading) dates, `YYYY-MM-DD`, exactly as typed, oldest first. */
  billDates: string[];
  /** Oldest first; "from the beginning" first. */
  sanctionedLoads: SanctionedLoad[];
  /** The value in force today (site time), or null if none. */
  sanctionedLoadKw: number | null;
  /** The bill running now. */
  currentBill: BillingPeriod;
}

/**
 * A meter that may be assigned to a bill, or still is. This list covers all of history (a retired meter and the
 * meters that took over are both in it): never add their readings up.
 */
export interface BillingIncomer {
  deviceId: string;
  /** From the supply it sits under; a meter under no supply is utility. */
  supplyType: SupplyType;
  /**
   * False: generator or solar, moved to another site, retired with no retirement date, or no longer an incomer. An
   * assigned meter that is only retired with no date may stay in the saved list.
   */
  assignable: boolean;
  /** Set for a retired meter with a retirement date (it still counts for time before it). */
  retiredAt: string | null;
  /** The connection it is assigned to (or the site's only one), or null. */
  connectionId: string | null;
}

export interface UtilityBillingResponse {
  siteId: string;
  timeZone: string;
  connections: UtilityConnection[];
  incomers: BillingIncomer[];
  /** Incomers of the running bills that are on none (only with two or more connections). Never guessed. */
  unassignedDeviceIds: string[];
  warnings: string[];
}

/** The settings `billingPeriods.ts` needs, from a connection. */
export const billingSettingsOf = (
  c: Pick<UtilityConnection, "billDates" | "billingDay">,
): BillingSettings => ({
  enteredDates: c.billDates,
  billingDay: c.billingDay,
});

/**
 * Which of the site's utility incomers feed one connection. With a single connection all of them do (nothing else
 * could); with two or more, only the assigned ones. Pass the utility incomers of the window being billed.
 */
export function connectionIncomerDeviceIds(
  utilityIncomers: readonly string[],
  connections: readonly { id: string; assignedDeviceIds: readonly string[] }[],
  connectionId: string,
): string[] {
  const c = connections.find((x) => x.id === connectionId);
  if (!c) return [];
  if (connections.length === 1) return [...utilityIncomers];
  const assigned = new Set(c.assignedDeviceIds);
  return utilityIncomers.filter((d) => assigned.has(d));
}

/** The utility incomers that feed no connection; empty with fewer than two connections. */
export function unassignedIncomerDeviceIds(
  utilityIncomers: readonly string[],
  connections: readonly { assignedDeviceIds: readonly string[] }[],
): string[] {
  if (connections.length < 2) return [];
  const assigned = new Set(connections.flatMap((c) => c.assignedDeviceIds));
  return utilityIncomers.filter((d) => !assigned.has(d));
}

/**
 * An assignment means the place (F-11, R5-3): a meter that took over, or gave way, belongs to the same bill as the
 * meter of its place that is assigned. A meter assigned in its own name keeps that; of several assigned meters of one
 * place the newest passes it on. Without links the same assignments come back.
 */
export function assignedByPlace<
  C extends { assignedDeviceIds: readonly string[] },
>(connections: readonly C[], links: readonly PlaceLink[]): C[] {
  const ended = new Set(
    links.filter((l) => !l.undoneAt).map((l) => l.oldDeviceId),
  );
  const chains = links
    .filter((l) => !l.undoneAt && !ended.has(l.newDeviceId))
    .map((l) => [l.newDeviceId, ...metersBefore(l.newDeviceId, links)]);
  const own = new Set(connections.flatMap((c) => c.assignedDeviceIds));
  return connections.map((c) => {
    const ids = [...c.assignedDeviceIds];
    for (const chain of chains) {
      const holder = chain.find((d) => own.has(d));
      if (holder && c.assignedDeviceIds.includes(holder))
        ids.push(...chain.filter((d) => !own.has(d)));
    }
    return { ...c, assignedDeviceIds: ids };
  });
}

type Nodes = Parameters<typeof utilityIncomerDeviceIds>[0];

/** What the incomer rules need of a meter. */
export interface IncomerDevice {
  id: string;
  enabled: boolean;
  retiredAt: string | null;
}

/**
 * The incomers that count in [from, to), by the demand rule of F-2 (`utilityIncomerDeviceIds`: Total meters under a
 * utility supply), cut at each retirement date inside the window as the demand figure is. A meter changed part-way
 * through is therefore listed with the one that took over: each counts for its own part only, so B5 cuts there too.
 * `unmetered` are the places with meters but no Total meter; they are in no bill.
 * With `links` (F-11) an incomer means the place: the period lists the meter that was there in each part of it.
 */
export function incomersInWindow(
  nodes: Nodes,
  devices: readonly IncomerDevice[],
  from: number,
  to: number,
  links: readonly PlaceLink[] = [],
): { utility: string[]; unmetered: string[] } {
  const meters = new Map(devices.map((d) => [d.id, d]));
  const retiring = new Set(
    devices.filter((d) => !d.enabled && d.retiredAt).map((d) => d.id),
  );
  const cuts = [
    ...devices
      .filter((d) => retiring.has(d.id))
      .map((d) => Date.parse(d.retiredAt!)),
    ...placeCuts(links),
  ].filter((t) => t > from && t < to);
  const edges = [from, ...[...new Set(cuts)].sort((a, b) => a - b), to];
  const utility = new Set<string>();
  const unmetered = new Set<string>();
  for (let i = 0; i + 1 < edges.length; i++) {
    const gone = retiredIdsForWindow(devices, edges[i]!, edges[i + 1]!);
    const at = nodesAt(nodes, links, meters, edges[i]!, edges[i + 1]!);
    for (const d of [...at.standing, ...at.gaps]) gone.delete(d);
    // as in the demand figure: a standing meter takes no turn from a total retired beside the place
    const leaving = new Set(
      [...retiring].filter((d) => !at.standing.includes(d)),
    );
    const src = utilityIncomerDeviceIds(at.nodes, gone, leaving);
    // a place between two meters has no meter to list
    for (const d of src.utility) if (!at.gaps.includes(d)) utility.add(d);
    for (const u of src.unmetered) unmetered.add(u.name);
  }
  return { utility: [...utility].sort(), unmetered: [...unmetered].sort() };
}

/**
 * Every meter that may be assigned to a bill, over all of history: the incomers of every time between retirement
 * dates, and each retired Total meter with a date (of two Totals side by side the demand rule reads only one). A meter
 * retired with no date is never counted, so it is not listed. Never add these up.
 */
export function siteIncomers(
  nodes: Nodes,
  devices: readonly IncomerDevice[],
  links: readonly PlaceLink[] = [],
): {
  deviceId: string;
  supplyType: SupplyType;
  retiredAt: string | null;
}[] {
  const retiring = new Set(
    devices.filter((d) => !d.enabled && d.retiredAt).map((d) => d.id),
  );
  const dates = devices
    .filter((d) => retiring.has(d.id))
    .map((d) => Date.parse(d.retiredAt!));
  const edges = [
    0,
    ...[...new Set([...dates, ...placeCuts(links)])].sort((a, b) => a - b),
    Number.MAX_SAFE_INTEGER,
  ];
  const meters = new Map(devices.map((d) => [d.id, d]));
  /** An old meter of a place ends where its link says, whatever its own record says. */
  const ends = new Map(
    links
      .filter((l) => !l.undoneAt)
      .map((l) => [l.oldDeviceId, new Date(l.oldEndAt).toISOString()]),
  );
  const found = new Map<string, SupplyType>();
  const take = (gone: ReadonlySet<string>, only?: string, tree = nodes) => {
    const src = utilityIncomerDeviceIds(tree, gone, retiring);
    for (const e of src.excluded)
      if (!only || e.deviceId === only)
        found.set(e.deviceId, e.supplyType as SupplyType);
    for (const d of src.utility)
      if ((!only || d === only) && !found.has(d)) found.set(d, "utility");
  };
  for (let i = 0; i + 1 < edges.length; i++) {
    const gone = retiredIdsForWindow(devices, edges[i]!, edges[i + 1]!);
    const at = nodesAt(nodes, links, meters, edges[i]!, edges[i + 1]!);
    for (const d of [...at.standing, ...at.gaps]) gone.delete(d);
    take(gone, undefined, at.nodes);
  }

  const undated = devices
    .filter((d) => !d.enabled && !d.retiredAt)
    .map((d) => d.id);
  const list = nodes as readonly Pick<
    HierarchyNode,
    "parentId" | "deviceId" | "isTotal"
  >[];
  for (const id of retiring) {
    const own = list.find((n) => n.deviceId === id && n.isTotal);
    if (!own) continue;
    const gone = new Set(undated);
    for (const n of list)
      if (n.parentId === own.parentId && n.isTotal && n.deviceId)
        gone.add(n.deviceId);
    gone.delete(id);
    take(gone, id);
  }

  const retiredAt = new Map(devices.map((d) => [d.id, d.retiredAt]));
  return [...found.keys()].sort().map((deviceId) => ({
    deviceId,
    supplyType: found.get(deviceId)!,
    retiredAt:
      ends.get(deviceId) ??
      (retiring.has(deviceId) ? retiredAt.get(deviceId)! : null),
  }));
}

/** The sanctioned load in force on a date (site time), or null. */
export function sanctionedLoadOn(
  loads: readonly SanctionedLoad[],
  date: string,
): SanctionedLoad | null {
  let found: SanctionedLoad | null = null;
  for (const l of loads) {
    if (l.startDate !== null && l.startDate > date) continue;
    if (
      !found ||
      found.startDate === null ||
      (l.startDate !== null && l.startDate > found.startDate)
    )
      found = l;
  }
  return found;
}

/**
 * The values in force during [startDate, endDate): the one in force on `startDate`, then each one that starts later
 * inside the bill. More than one = the load changed mid-bill: the demand charge is then split by days (owner answer 8),
 * which is the bill calculation's job.
 */
export function sanctionedLoadsInPeriod(
  loads: readonly SanctionedLoad[],
  startDate: string,
  endDate: string,
): SanctionedLoad[] {
  const first = sanctionedLoadOn(loads, startDate);
  const later = loads
    .filter(
      (l) =>
        l.startDate !== null &&
        l.startDate > startDate &&
        l.startDate < endDate,
    )
    .sort((a, b) => a.startDate!.localeCompare(b.startDate!));
  return first ? [first, ...later] : later;
}

const date = /* @__PURE__ */ z
  .string()
  .refine((v) => calendarDateProblem(v) === null, {
    message: "not a real date (YYYY-MM-DD, years 2000 to 2100)",
  });
// no control characters: PostgreSQL cannot store a NUL, and a name is one line
const name = /* @__PURE__ */ z
  .string()
  .trim()
  .min(1)
  .max(CONNECTION_NAME_MAX)
  .regex(/^\P{Cc}*$/u);
const billingDay = /* @__PURE__ */ z.number().int().min(1).max(31).nullable();
const kw = /* @__PURE__ */ z.number().finite().positive().max(MDI_MAX_KW);
const revision = /* @__PURE__ */ z.number().int().positive();
const demandCombination = /* @__PURE__ */ z.enum(DEMAND_COMBINATIONS);

export const ConnectionCreateSchema = /* @__PURE__ */ z
  .object({
    name,
    billingDay: billingDay.optional(),
    demandCombination: demandCombination.optional(),
  })
  .strict();
export const ConnectionUpdateSchema = /* @__PURE__ */ z
  .object({
    revision,
    name,
    billingDay,
    /** Left out = unchanged. */
    demandCombination: demandCombination.optional(),
  })
  .strict();
export const ConnectionIncomersSchema = /* @__PURE__ */ z
  .object({
    revision,
    deviceIds: z
      .array(z.string().min(1).max(128))
      .max(1000)
      .refine((l) => new Set(l).size === l.length, {
        message: "a meter is listed twice",
      }),
  })
  .strict();
export const SanctionedLoadCreateSchema = /* @__PURE__ */ z
  .object({ revision, startDate: date.nullable(), kw })
  .strict();
export const SanctionedLoadUpdateSchema = /* @__PURE__ */ z
  .object({ revision, startDate: date.nullable(), kw })
  .strict();
export const BillDateSchema = /* @__PURE__ */ z.object({ date }).strict();
