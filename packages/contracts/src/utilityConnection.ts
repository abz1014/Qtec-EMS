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
import { incomerDeviceIds } from "./nodeEnergy";
import { calendarDateProblem } from "./productionCalendar";
import { MDI_MAX_KW } from "./settings";

export const CONNECTION_NAME_MAX = 80;
export const DEFAULT_CONNECTION_NAME = "Utility connection";

/**
 * How the demand of a shared bill's incomers is added (owner answer N-2): minute by minute (default), or each
 * incomer's own maximum added. `separatePeaks` is stored only: it changes no figure until the demand service can
 * calculate it.
 */
export const DEMAND_COMBINATIONS = ["coincident", "separatePeaks"] as const;
export type DemandCombination = (typeof DEMAND_COMBINATIONS)[number];

export const INCOMER_SUPPLY_TYPES = ["utility", "generator", "solar"] as const;
export type IncomerSupplyType = (typeof INCOMER_SUPPLY_TYPES)[number];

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
  /** Send it back with every change of this connection; a stale one is refused with 409. */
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
  supplyType: IncomerSupplyType;
  /** False for generator and solar incomers, and for meters that are no longer incomers. */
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

interface IncomerNode {
  id: string;
  parentId: string | null;
  kind: Parameters<typeof incomerDeviceIds>[0][number]["kind"];
  deviceId?: string | null;
  isTotal?: boolean;
}

/**
 * The utility incomers that count in one window. `gone` = the meters that count for no part of it
 * (`retiredIdsForWindow`). The same rule as F-2's `utilityIncomerDeviceIds` (#325), which replaces this.
 */
export function utilityIncomersInWindow(
  nodes: Parameters<typeof incomerDeviceIds>[0],
  supplyTypes: ReadonlyMap<string, IncomerSupplyType>,
  gone: ReadonlySet<string>,
): string[] {
  const root = (nodes as readonly IncomerNode[]).find((n) => n.kind === "site");
  if (!root) return [];
  const other = new Set(
    [...supplyTypes]
      .filter(([, type]) => type !== "utility")
      .flatMap(([nodeId]) => incomerDeviceIds(nodes, nodeId, gone)),
  );
  return incomerDeviceIds(nodes, root.id, gone).filter((d) => !other.has(d));
}

/**
 * The site's incomers with their supply type: the live ones, plus retired ones with a retirement date (they count
 * for bills before that date). A meter retired with no date is never counted, so it is not listed.
 */
export function siteIncomers(
  nodes: Parameters<typeof incomerDeviceIds>[0],
  /** Supply node id -> its type; a supply without one is utility. */
  supplyTypes: ReadonlyMap<string, IncomerSupplyType>,
  retired: readonly { deviceId: string; retiredAt: string | null }[],
): {
  deviceId: string;
  supplyType: IncomerSupplyType;
  retiredAt: string | null;
}[] {
  const root = (nodes as readonly IncomerNode[]).find((n) => n.kind === "site");
  if (!root) return [];
  // once as if every retired meter were gone, once as if the dated ones were still there
  const views = [
    new Set(retired.map((r) => r.deviceId)),
    new Set(retired.filter((r) => r.retiredAt === null).map((r) => r.deviceId)),
  ];
  // of two Totals side by side only the first counts, so a replaced main meter is also looked at without the other
  const meters = nodes as readonly IncomerNode[];
  const alone = retired
    .filter((r) => r.retiredAt !== null)
    .flatMap(({ deviceId }) => {
      const own = meters.find((n) => n.deviceId === deviceId && n.isTotal);
      if (!own) return [];
      const gone = new Set(retired.map((r) => r.deviceId));
      for (const n of meters)
        if (n.parentId === own.parentId && n.isTotal && n.deviceId)
          gone.add(n.deviceId);
      gone.delete(deviceId);
      return [{ deviceId, gone }];
    });
  const under = (nodeId: string) => [
    ...views.flatMap((gone) => incomerDeviceIds(nodes, nodeId, gone)),
    ...alone.flatMap((a) =>
      incomerDeviceIds(nodes, nodeId, a.gone).filter((d) => d === a.deviceId),
    ),
  ];
  const typeOf = new Map<string, IncomerSupplyType>();
  for (const [nodeId, type] of supplyTypes) {
    if (type !== "utility") for (const d of under(nodeId)) typeOf.set(d, type);
  }
  const dates = new Map(retired.map((r) => [r.deviceId, r.retiredAt]));
  return [...new Set(under(root.id))].sort().map((deviceId) => ({
    deviceId,
    supplyType: typeOf.get(deviceId) ?? "utility",
    retiredAt: dates.get(deviceId) ?? null,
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
 * inside the bill. More than one = the load changed mid-bill; how to split the demand charge then is not decided.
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
const name = /* @__PURE__ */ z.string().trim().min(1).max(CONNECTION_NAME_MAX);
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
  .object({ startDate: date.nullable(), kw })
  .strict();
export const SanctionedLoadUpdateSchema = /* @__PURE__ */ z
  .object({ revision, startDate: date.nullable(), kw })
  .strict();
export const BillDateSchema = /* @__PURE__ */ z.object({ date }).strict();
