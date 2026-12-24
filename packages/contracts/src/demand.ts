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

/** "Max demand 512.0 kW (3 intervals not measured)" (A4, 1 decimal: answer 12); the note is left out when nothing was skipped. */
export function demandText(
  label: string,
  kw: number | null,
  skipped: number,
): string {
  const v = kw === null ? "no measured interval" : `${kw.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} kW`;
  if (skipped <= 0) return `${label} ${v}`;
  return `${label} ${v} (${skipped} ${skipped === 1 ? "interval" : "intervals"} not measured)`;
}

export interface DemandSources {
  /** The Total meters whose sum is the billing demand. */
  utility: string[];
  /** Total meters under a generator or solar supply: never counted (A3). */
  excluded: { deviceId: string; supplyType: string }[];
  /** Branches with meters but no Total meter of their own: feeders never equal the bill, so no figure is given. */
  unmetered: { nodeId: string; name: string }[];
  /** Counted Total meters that sit above a generator or solar supply, so they may include its energy. */
  mixed: { deviceId: string; supplyType: string }[];
}

type SourceNode = Pick<
  HierarchyNode,
  "id" | "parentId" | "kind" | "name" | "deviceId" | "isTotal" | "supplyType"
>;

/**
 * The meters that feed billing demand (A3, owner answers 20 and 133): only Total meters. From the site down, a node
 * with its own Total is that Total; otherwise each child is a branch of its own, and a branch that has live meters
 * but no Total is listed in `unmetered` instead of being made up from its feeders. A supply marked generator or solar
 * is left out; a supply with no type is utility, and so is a Total that is not under any supply.
 * `retired` are the devices out of service; `retiring` those that carry a retirement date: of two Totals in one place
 * the retiring one is the meter in service until its date.
 */
export function utilityIncomerDeviceIds(
  nodes: readonly SourceNode[],
  retired: ReadonlySet<string> = new Set(),
  retiring: ReadonlySet<string> = new Set(),
): DemandSources {
  const out: DemandSources = { utility: [], excluded: [], unmetered: [], mixed: [] };
  const root = nodes.find((n) => n.kind === "site");
  if (!root) return out;
  const children = new Map<string, SourceNode[]>();
  for (const n of nodes) {
    if (n.parentId === null) continue;
    const list = children.get(n.parentId) ?? [];
    list.push(n);
    children.set(n.parentId, list);
  }
  const notUtility = (n: SourceNode): string | null =>
    n.kind === "supply" && (n.supplyType ?? DEFAULT_SUPPLY_TYPE) !== DEFAULT_SUPPLY_TYPE
      ? (n.supplyType ?? null)
      : null;
  const otherSupplyBelow = (id: string): string | null => {
    for (const k of children.get(id) ?? []) {
      const t = notUtility(k) ?? otherSupplyBelow(k.id);
      if (t) return t;
    }
    return null;
  };
  const seen = new Set<string>();
  const walk = (node: SourceNode): void => {
    if (seen.has(node.id)) return;
    seen.add(node.id);
    const kids = children.get(node.id) ?? [];
    const live = kids.filter(
      (k) => k.kind === "meter" && k.deviceId && !retired.has(k.deviceId),
    );
    const totals = live.filter((k) => k.isTotal);
    const total = totals.find((k) => retiring.has(k.deviceId!)) ?? totals[0];
    if (total) {
      out.utility.push(total.deviceId!);
      const other = otherSupplyBelow(node.id);
      if (other) out.mixed.push({ deviceId: total.deviceId!, supplyType: other });
      return;
    }
    if (live.length > 0) out.unmetered.push({ nodeId: node.id, name: node.name });
    for (const k of kids) {
      if (k.kind === "meter") continue;
      const other = notUtility(k);
      if (other) {
        for (const d of incomerDeviceIds(nodes, k.id, retired))
          out.excluded.push({ deviceId: d, supplyType: other });
      } else walk(k);
    }
  };
  walk(root);
  out.utility = [...new Set(out.utility)].sort();
  return out;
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
    /** Branches with meters but no Total meter: the figure is withheld while there is one. */
    unmetered: { nodeId: string; name: string }[];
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
