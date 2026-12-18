/**
 * Demand calculated by the EMS from the kWh counters (plan item F-2, owner answers A1-A9 of 2026-12-18).
 * One figure for every screen, report and alarm. The interval demand is the energy of the interval divided by its
 * length; only complete intervals count (a minute with an estimated, reset or missing reading makes the interval
 * "not measured"); only incomers marked utility feed it.
 */
import { DEFAULT_SUPPLY_TYPE, type HierarchyNode } from "./hierarchy";
import { incomerDeviceIds } from "./nodeEnergy";

export const DEMAND_INTERVALS = [15, 30] as const;
export type DemandIntervalMin = (typeof DEMAND_INTERVALS)[number];
export const DEMAND_METHODS = ["fixed", "sliding"] as const;
export type DemandMethod = (typeof DEMAND_METHODS)[number];

/** Site setting (A1): the interval and the method. Default: 30-minute fixed blocks aligned to the clock. */
export interface DemandSetup {
  intervalMin: DemandIntervalMin;
  method: DemandMethod;
}
export const DEFAULT_DEMAND_SETUP: DemandSetup = { intervalMin: 30, method: "fixed" };

export const SETTING_DEMAND_INTERVAL_MIN = "demand_interval_min";
export const SETTING_DEMAND_METHOD = "demand_method";

/** Counter the demand is built from: active energy delivered to the site (import only, A3). */
export const DEMAND_COUNTER_KEY = "e_act_del";

/** Label of the demand period until bill dates exist (A2, plan item F-4). */
export const DEMAND_MONTH_LABEL = "calendar month (provisional, bill dates not set)";

/** "Max demand today (30-min)": built from the setting, never hard-coded (A8). A sliding method says so. */
export function demandLabel(setup: DemandSetup, base: string): string {
  return `${base} (${setup.intervalMin}-min${setup.method === "sliding" ? " sliding" : ""})`;
}

/** "Max demand 512 kW (3 intervals not measured)" (A4); the note is left out when nothing was skipped. */
export function demandText(
  label: string,
  kw: number | null,
  skipped: number,
): string {
  const v = kw === null ? "no measured interval" : `${Math.round(kw).toLocaleString("en-US")} kW`;
  if (skipped <= 0) return `${label} ${v}`;
  return `${label} ${v} (${skipped} ${skipped === 1 ? "interval" : "intervals"} not measured)`;
}

/**
 * The incomer devices that feed billing demand (A3): the incomers of the site (see `incomerDeviceIds`) without those
 * that sit under a supply marked generator or solar. A supply with no type is utility; an incomer that is not under
 * any supply (a Total meter straight under the site) counts as utility.
 */
export function utilityIncomerDeviceIds(
  nodes: readonly Pick<
    HierarchyNode,
    "id" | "parentId" | "kind" | "deviceId" | "isTotal" | "supplyType"
  >[],
  retired: ReadonlySet<string> = new Set(),
): { utility: string[]; excluded: { deviceId: string; supplyType: string }[] } {
  const root = nodes.find((n) => n.kind === "site");
  if (!root) return { utility: [], excluded: [] };
  const all = incomerDeviceIds(nodes, root.id, retired);
  const excluded = new Map<string, string>();
  for (const s of nodes) {
    if (s.kind !== "supply") continue;
    const t = s.supplyType ?? DEFAULT_SUPPLY_TYPE;
    if (t === DEFAULT_SUPPLY_TYPE) continue;
    for (const d of incomerDeviceIds(nodes, s.id, retired)) excluded.set(d, t);
  }
  return {
    utility: all.filter((d) => !excluded.has(d)),
    excluded: all.filter((d) => excluded.has(d)).map((d) => ({ deviceId: d, supplyType: excluded.get(d)! })),
  };
}

/** One minute of the summed utility incomers: the energy and how many incomers had a measured (ok) reading for it. */
export interface DemandMinute {
  /** Start of the minute, epoch ms. */
  ms: number;
  kwh: number;
  nOk: number;
}

export interface DemandInterval {
  startMs: number;
  endMs: number;
  /** null = not measured (an estimated, reset or missing minute inside it). */
  kw: number | null;
}

export interface DemandCalc {
  total: number;
  skipped: number;
  peak: DemandInterval | null;
  lastFinished: DemandInterval | null;
}

const MIN = 60_000;

/**
 * Interval demand of [fromMs, toMs) from the minute energies of `nSources` incomers. Only intervals that lie inside the
 * range and have finished by `nowMs` are looked at. A minute is measured only when every incomer has an ok reading.
 * fixed: blocks aligned to the clock (epoch aligned: the same as the site clock for whole 15 or 30 minute offsets);
 * sliding: the window of the last N minutes, evaluated at the end of every minute.
 */
export function calcDemand(
  minutes: readonly DemandMinute[],
  nSources: number,
  setup: DemandSetup,
  fromMs: number,
  toMs: number,
  nowMs: number,
): DemandCalc {
  const n = setup.intervalMin;
  const len = n * MIN;
  const end = Math.min(toMs, Math.floor(nowMs / MIN) * MIN);
  const kwh = new Map<number, number>();
  if (nSources > 0)
    for (const m of minutes) if (m.nOk === nSources) kwh.set(m.ms, m.kwh);
  const intervals: DemandInterval[] = [];
  const kwOf = (startMs: number): number | null => {
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const v = kwh.get(startMs + i * MIN);
      if (v === undefined) return null;
      sum += v;
    }
    return (sum * 60) / n;
  };
  if (setup.method === "fixed") {
    for (let s = Math.ceil(fromMs / len) * len; s + len <= end; s += len)
      intervals.push({ startMs: s, endMs: s + len, kw: kwOf(s) });
  } else {
    for (let s = Math.ceil(fromMs / MIN) * MIN; s + len <= end; s += MIN)
      intervals.push({ startMs: s, endMs: s + len, kw: kwOf(s) });
  }
  let peak: DemandInterval | null = null;
  let skipped = 0;
  for (const i of intervals) {
    if (i.kw === null) skipped++;
    else if (peak === null || i.kw > peak.kw!) peak = i;
  }
  return {
    total: intervals.length,
    skipped,
    peak,
    lastFinished: intervals.length ? intervals[intervals.length - 1]! : null,
  };
}

/** Meter demand check (A5): the meter's own demand reading versus the EMS figure, within 2 %. */
export const DEMAND_CHECK_TOLERANCE_PCT = 2;
/** The meter clock must be within this many minutes of the EMS clock for the check to mean anything (A5). */
export const DEMAND_CHECK_CLOCK_MIN = 1;

export type DemandMeterCheck =
  | { status: "not_comparable"; reason: string }
  | { status: "ok" | "differs"; emsKw: number; meterKw: number; diffPct: number };

/** Why today's templates cannot be compared: they carry no register for the meter's demand interval, method or clock. */
export const DEMAND_CHECK_UNREADABLE_REASON =
  "Not comparable: the meter's demand interval, method and clock cannot be read with the current meter templates";

/** The owner-visible result of GET /demand. */
export interface DemandResult {
  siteId: string;
  from: string;
  to: string;
  setup: DemandSetup;
  /** "Max demand (30-min)" built from the setup. */
  label: string;
  /** Only the utility incomers feed the figure; the others are listed so the screen can say what was left out. */
  sources: {
    deviceIds: string[];
    excluded: { deviceId: string; supplyType: string }[];
    /** Utility incomers without a usable kWh counter (left out of the sum would understate it, so the figure is withheld). */
    noCounter: string[];
  };
  intervals: { total: number; measured: number; skipped: number };
  /** Highest measured interval of the range; null when none was measured. */
  peak: { kw: number; start: string; end: string } | null;
  /** The last finished interval (the demand alarm reads it, A6); kw null = not measured. */
  lastFinished: { kw: number | null; start: string; end: string } | null;
  /** "Max demand 512 kW (3 intervals not measured)". */
  text: string;
  meterCheck: DemandMeterCheck;
  warnings: string[];
}
