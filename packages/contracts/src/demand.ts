/**
 * Demand calculated by the EMS from the kWh counters (plan item F-2, owner answers A1-A9 of 2026-12-18).
 * One figure for every screen, report and alarm. The interval demand is the energy of the interval divided by its
 * length; only complete intervals count (a minute with an estimated, reset or missing reading makes the interval
 * "not measured"); only incomers marked utility feed it.
 */
import { lostIncomer } from "./incomerMissing";
import { ENERGY_SETTLE_MIN } from "./coverage";
import { DEFAULT_SUPPLY_TYPE, type HierarchyNode } from "./hierarchy";
import { incomerDeviceIds } from "./nodeEnergy";
import { SITE_OFFSET_MS, siteParts } from "./siteTime";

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

/** Demand is shown with 1 decimal (owner answer 12 of 2026-12-17). */
export const DEMAND_DECIMALS = 1;

/** "Max demand 512.0 kW (3 intervals not measured)" (A4, 1 decimal: answer 12); the note is left out when nothing was skipped. */
export function demandText(
  label: string,
  kw: number | null,
  skipped: number,
): string {
  const digits = {
    minimumFractionDigits: DEMAND_DECIMALS,
    maximumFractionDigits: DEMAND_DECIMALS,
  };
  const v =
    kw === null
      ? "no measured interval"
      : `${kw.toLocaleString("en-US", digits)} kW`;
  if (skipped <= 0) return `${label} ${v}`;
  return `${label} ${v} (${skipped} ${skipped === 1 ? "interval" : "intervals"} not measured)`;
}

/**
 * The tags a meter's demand value is read from, in the order they are taken: its demand register, its peak register,
 * its instantaneous power. One list for the cost, the Demand / MDI report, the dashboard gadget and replaced meters.
 */
export const DEMAND_REGISTER_KEYS = ["p_dmd_present", "p_dmd_peak", "p_total"] as const;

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
 * but no Total is listed in `unmetered` instead of being made up from its feeders; so is a node that lost its Total
 * (`lostIncomer`), with everything below it. A supply marked generator or solar
 * is left out; a supply with no type is utility, and so is a Total that is not under any supply.
 * `retired` are the devices out of service; `retiring` those that carry a retirement date: of two Totals in one place
 * the retiring one is the meter in service until its date.
 * `startId` asks the same for one node instead of the site (answer 21: its meters are added minute by minute). An area
 * or feeder without a Total meter of its own gets no figure (answers 20 and 133), even when everything below it has one.
 */
export function utilityIncomerDeviceIds(
  nodes: readonly SourceNode[],
  retired: ReadonlySet<string> = new Set(),
  retiring: ReadonlySet<string> = new Set(),
  startId?: string,
): DemandSources {
  const out: DemandSources = { utility: [], excluded: [], unmetered: [], mixed: [] };
  const root = nodes.find((n) => (startId === undefined ? n.kind === "site" : n.id === startId));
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
    // a missing incomer: what is below is never added up in its place (answers 20 and 133)
    const lost = lostIncomer(nodes, node.id, retired) !== null;
    if (lost || live.length > 0) out.unmetered.push({ nodeId: node.id, name: node.name });
    for (const k of kids) {
      if (k.kind === "meter") continue;
      const other = notUtility(k);
      if (other) {
        for (const d of incomerDeviceIds(nodes, k.id, retired))
          out.excluded.push({ deviceId: d, supplyType: other });
      } else if (!lost) walk(k);
    }
  };
  const liveMeterBelow = (id: string): boolean =>
    (children.get(id) ?? []).some(
      (k) => (k.kind === "meter" && !!k.deviceId && !retired.has(k.deviceId)) || liveMeterBelow(k.id),
    );
  const ownTotalMissing =
    (root.kind === "area" || root.kind === "feeder") &&
    !(children.get(root.id) ?? []).some(
      (k) => k.kind === "meter" && k.isTotal && !!k.deviceId && !retired.has(k.deviceId),
    );
  if (!ownTotalMissing) walk(root);
  else if (liveMeterBelow(root.id)) out.unmetered.push({ nodeId: root.id, name: root.name });
  out.utility = [...new Set(out.utility)].sort();
  return out;
}

/** One minute of the summed meters: the energy and how many of them had a measured (ok) reading for it. */
export interface DemandMinute {
  /** Start of the minute, epoch ms. */
  ms: number;
  kwh: number;
  nOk: number;
}

/**
 * How long after an interval ends an interval without a figure is "pending", not "not measured": the minute energies are
 * written by the energy job every 5 minutes, so two runs are allowed (the coverage rules' settle time).
 */
export const DEMAND_SETTLE_MIN = ENERGY_SETTLE_MIN;

export interface DemandInterval {
  startMs: number;
  endMs: number;
  /** null = no figure: not measured (an estimated, reset or missing minute inside it) or still pending. */
  kw: number | null;
  /** The interval has ended but its minute energies may not be computed yet; never counted as skipped. */
  pending: boolean;
}

export interface DemandCalc {
  /** total = measured + skipped + pending. */
  total: number;
  skipped: number;
  pending: number;
  peak: DemandInterval | null;
  /** The last finished interval that is not pending. */
  lastFinished: DemandInterval | null;
}

const MIN = 60_000;

/** How far before a range the minutes are needed: a sliding window that ends in the range may start before it. */
export function demandLeadMs(setup: DemandSetup): number {
  return setup.method === "sliding" ? (setup.intervalMin - 1) * MIN : 0;
}

/**
 * The finished intervals of [fromMs, toMs) from the minute energies of `nSources` incomers, oldest first. A minute is
 * measured only when every incomer has an ok reading (no partial sum).
 * fixed: blocks aligned to the clock (epoch aligned: the same as the site clock for whole 15 or 30 minute offsets);
 * sliding: the window of the last N minutes, evaluated at the end of every minute. The minutes must then reach back
 * `demandLeadMs` before `fromMs`.
 */
export function demandIntervals(
  minutes: readonly DemandMinute[],
  nSources: number,
  setup: DemandSetup,
  fromMs: number,
  toMs: number,
  nowMs: number,
  settleMin: number = DEMAND_SETTLE_MIN,
): DemandInterval[] {
  const n = setup.intervalMin;
  const len = n * MIN;
  const end = Math.min(toMs, Math.floor(nowMs / MIN) * MIN);
  const step = setup.method === "fixed" ? len : MIN;
  // the first interval: the first block inside the range, or the first window that ends inside it
  const first =
    setup.method === "fixed"
      ? Math.ceil(fromMs / len) * len
      : Math.floor(fromMs / MIN) * MIN + MIN - len;
  // one slot per minute from the first interval on, NaN = not measured (a Map of a year of minutes is slow)
  const size = Math.max(0, Math.ceil((end - first) / MIN));
  const kwh = new Float64Array(size).fill(NaN);
  if (nSources > 0)
    for (const m of minutes) {
      const at = (m.ms - first) / MIN;
      if (m.nOk === nSources && Number.isInteger(at) && at >= 0 && at < size) kwh[at] = m.kwh;
    }
  const out: DemandInterval[] = [];
  for (let s = first; s + len <= end; s += step) {
    let sum = 0;
    let i = 0;
    const at = (s - first) / MIN;
    for (; i < n; i++) {
      const v = kwh[at + i]!;
      if (v !== v) break; // NaN
      sum += v;
    }
    const kw = i === n ? (sum * 60) / n : null;
    out.push({ startMs: s, endMs: s + len, kw, pending: kw === null && s + len + settleMin * MIN > nowMs });
  }
  return out;
}

/**
 * Which intervals belong to a window of time. A fixed block: one that lies wholly inside it (a part-block at the start
 * is ignored). A sliding window: the one that ENDS in it, after its start and up to its end, so a window over midnight
 * belongs to the day it ends in (owner answer 20 of 2026-12-24). `intervals` are sorted and of equal length.
 */
export function intervalsInWindow(
  intervals: readonly DemandInterval[],
  method: DemandMethod,
  fromMs: number,
  toMs: number,
): DemandInterval[] {
  const firstIndex = (test: (i: DemandInterval) => boolean): number => {
    let lo = 0;
    let hi = intervals.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (test(intervals[mid]!)) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  };
  return intervals.slice(
    firstIndex((i) => (method === "sliding" ? i.endMs > fromMs : i.startMs >= fromMs)),
    firstIndex((i) => i.endMs > toMs),
  );
}

/** Figures that agree to 6 decimals are the same figure: sums of the same energies differ in the last bits. */
const sameScale = (kw: number) => Math.round(kw * 1e6);

/**
 * How many fixed blocks belong to none of the windows because a window ends inside them (a day that starts at 06:15
 * with 30-minute blocks). Only blocks that have ended by `nowMs` and start at or after `firstMs` are counted.
 */
export function demandBlocksBetween(
  setup: DemandSetup,
  windows: readonly DemandWindow[],
  firstMs: number,
  nowMs: number,
): number {
  if (setup.method !== "fixed") return 0;
  const len = setup.intervalMin * MIN;
  const lost = new Set<number>();
  for (const w of windows) {
    const s = Math.floor(w.toMs / len) * len;
    if (s !== w.toMs && s >= Math.max(windows[0]!.fromMs, firstMs) && s + len <= nowMs)
      lost.add(s);
  }
  return lost.size;
}

export const demandBlocksBetweenText = (n: number): string =>
  `${n} interval${n === 1 ? "" : "s"} cross${n === 1 ? "es" : ""} the end of a day or period and ${n === 1 ? "is" : "are"} counted in none of them`;

/** The figure of one window of time. Of equal peaks (to 6 decimals) the earliest wins. */
export function summarizeDemand(
  intervals: readonly DemandInterval[],
  method: DemandMethod,
  fromMs: number,
  toMs: number,
): DemandCalc {
  const part = intervalsInWindow(intervals, method, fromMs, toMs);
  let skipped = 0;
  let pending = 0;
  let peak: DemandInterval | null = null;
  let lastFinished: DemandInterval | null = null;
  for (const i of part) {
    if (i.pending) pending++;
    else {
      lastFinished = i;
      if (i.kw === null) skipped++;
      else if (peak === null || sameScale(i.kw) > sameScale(peak.kw!)) peak = i;
    }
  }
  return { total: part.length, skipped, pending, peak, lastFinished };
}

/** `demandIntervals` and `summarizeDemand` for one range. */
export function calcDemand(
  minutes: readonly DemandMinute[],
  nSources: number,
  setup: DemandSetup,
  fromMs: number,
  toMs: number,
  nowMs: number,
  settleMin: number = DEMAND_SETTLE_MIN,
): DemandCalc {
  const all = demandIntervals(minutes, nSources, setup, fromMs, toMs, nowMs, settleMin);
  return summarizeDemand(all, setup.method, fromMs, toMs);
}

export const DEMAND_BUCKETS = ["hour", "day", "month"] as const;
export type DemandBucketBy = (typeof DEMAND_BUCKETS)[number];

export interface DemandWindow {
  fromMs: number;
  toMs: number;
}

/**
 * Calendar hours, days (from 00:00) or months (from the 1st) of the site clock, cut to [fromMs, toMs). Screens that cut
 * on the production day pass their own windows instead.
 */
export function demandBuckets(
  by: DemandBucketBy,
  fromMs: number,
  toMs: number,
): DemandWindow[] {
  const out: DemandWindow[] = [];
  const next = (ms: number): number => {
    const p = siteParts(ms);
    const wall =
      by === "hour"
        ? Date.UTC(p.y, p.m, p.d, p.h + 1)
        : by === "day"
          ? Date.UTC(p.y, p.m, p.d + 1)
          : Date.UTC(p.y, p.m + 1, 1);
    return wall - SITE_OFFSET_MS;
  };
  for (let s = fromMs; s < toMs; s = next(s))
    out.push({ fromMs: s, toMs: Math.min(next(s), toMs) });
  return out;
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

/** What the figure is of: the site (utility incomers), a hierarchy node, or one meter. */
export type DemandScope =
  | { kind: "site" }
  | { kind: "node"; nodeId: string }
  | { kind: "meter"; deviceId: string };

/** "% of contract" is shown for the whole site only (owner answer 21 of 2026-12-24); null otherwise. */
export function demandPctOfContract(
  scope: DemandScope,
  kw: number | null,
  contractKw: number | null,
): number | null {
  if (scope.kind !== "site" || kw === null || contractKw === null || contractKw <= 0) return null;
  return (100 * kw) / contractKw;
}

export interface DemandIntervalCounts {
  total: number;
  measured: number;
  /** Ended, settled and not measured (A4). */
  skipped: number;
  /** Ended less than `DEMAND_SETTLE_MIN` ago and not computed yet: not a fault, not counted as skipped. */
  pending: number;
}

export interface DemandPeakDto {
  kw: number;
  start: string;
  end: string;
}

export interface DemandPointDto {
  start: string;
  end: string;
  kw: number | null;
  pending: boolean;
}

export interface DemandBucket {
  from: string;
  to: string;
  intervals: DemandIntervalCounts;
  peak: DemandPeakDto | null;
}

/** The owner-visible result of GET /demand. */
export interface DemandResult {
  siteId: string;
  from: string;
  to: string;
  scope: DemandScope;
  setup: DemandSetup;
  /** "Max demand (30-min)" built from the setup. */
  label: string;
  /**
   * The time from which the figure counts: the minute of the first good reading of the oldest meter asked for, which
   * may be before `from`. A screen can say "measured since ..." when it is later. Null when nothing was read.
   */
  countsFrom: string | null;
  /** The Total meters that feed the figure, and what was left out or is missing. */
  sources: {
    deviceIds: string[];
    excluded: { deviceId: string; supplyType: string }[];
    /** Places with meters but no Total meter: there is no figure while there is one. */
    unmetered: { nodeId: string; name: string }[];
    /** Meters without a usable kWh counter (leaving one out would understate the sum, so the figure is withheld). */
    noCounter: string[];
  };
  intervals: DemandIntervalCounts;
  /** Highest measured interval of the range; null when none was measured (show a dash and the warnings). */
  peak: DemandPeakDto | null;
  /**
   * The last finished interval that is not pending (the demand alarm reads it, A6); kw null = not measured. Null when
   * there is no such interval.
   */
  lastFinished: { kw: number | null; start: string; end: string } | null;
  /** Every finished interval, oldest first: only when asked for (`series=true`). */
  series?: DemandPointDto[];
  /** Peaks of the asked-for hours, days, months or windows (`by` or `cuts`). */
  buckets?: DemandBucket[];
  /** "Max demand 512.0 kW (3 intervals not measured)". */
  text: string;
  meterCheck: DemandMeterCheck;
  /** Why something is missing or may be wrong. A screen must show these when no figure is possible. */
  warnings: string[];
}
