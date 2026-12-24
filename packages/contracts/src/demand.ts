/**
 * Demand calculated by the EMS from the kWh counters (plan item F-2, owner answers A1-A9 of 2026-12-18).
 * One figure for every screen, report and alarm. The interval demand is the energy of the interval divided by its
 * length; only complete intervals count (a minute with an estimated, reset or missing reading makes the interval
 * "not measured"); only incomers marked utility feed it.
 */
import { DEFAULT_SUPPLY_TYPE, type HierarchyNode } from "./hierarchy";
import { incomerDeviceIds } from "./nodeEnergy";
import { retiredIdsForWindow, type RetirementLike } from "./retirement";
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
export const DEFAULT_DEMAND_SETUP: DemandSetup = {
  intervalMin: 30,
  method: "fixed",
};

export const SETTING_DEMAND_INTERVAL_MIN = "demand_interval_min";
export const SETTING_DEMAND_METHOD = "demand_method";

/** Counter the demand is built from: active energy delivered to the site (import only, A3). */
export const DEMAND_COUNTER_KEY = "e_act_del";

/** Label of the demand period until bill dates exist (A2, plan item F-4). */
export const DEMAND_MONTH_LABEL =
  "calendar month (provisional, bill dates not set)";

/** "Max demand today (30-min)": built from the setting, never hard-coded (A8). A sliding method says so. */
export function demandLabel(setup: DemandSetup, base: string): string {
  return `${base} (${setup.intervalMin}-min${setup.method === "sliding" ? " sliding" : ""})`;
}

/** Demand is shown with 1 decimal (owner answer 12 of 2026-12-17). */
export const DEMAND_DECIMALS = 1;

/** "Max demand 512.0 kW (3 intervals not measured)" (A4); the note is left out when nothing was skipped. */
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
    excluded: all
      .filter((d) => excluded.has(d))
      .map((d) => ({ deviceId: d, supplyType: excluded.get(d)! })),
  };
}

/** One minute of the summed incomers: the energy and how many of them had a measured (ok) reading for it. */
export interface DemandMinute {
  /** Start of the minute, epoch ms. */
  ms: number;
  kwh: number;
  nOk: number;
}

/**
 * How long after an interval ends an interval without a figure is "pending", not "not measured": the minute energies are
 * written by the energy job every 5 minutes, so two runs are allowed. Same value and reason as `ENERGY_SETTLE_MIN` of
 * the coverage rules (F-10, owner answer D2); use that one here once it is on main.
 */
export const DEMAND_SETTLE_MIN = 10;

export interface DemandInterval {
  startMs: number;
  endMs: number;
  /** null = no figure: not measured (an estimated, reset or missing minute inside it) or still pending. */
  kw: number | null;
  /** The interval has ended but its minute energies may not be computed yet; never counted as skipped. */
  pending: boolean;
}

/** Highest interval of a window. The times are null when the figure is a sum of peaks taken at different times. */
export interface DemandPeak {
  kw: number;
  startMs: number | null;
  endMs: number | null;
}

export interface DemandCalc {
  /** total = measured + skipped + pending. */
  total: number;
  skipped: number;
  pending: number;
  peak: DemandPeak | null;
  /** The last finished interval that is not pending; null for a sum of peaks. */
  lastFinished: DemandInterval | null;
}

const MIN = 60_000;

/**
 * The finished intervals of [fromMs, toMs) from the minute energies of `nSources` incomers, oldest first. A minute is
 * measured only when every incomer has an ok reading (no partial sum).
 * fixed: blocks aligned to the clock (epoch aligned: the same as the site clock for whole 15 or 30 minute offsets);
 * sliding: the window of the last N minutes, evaluated at the end of every minute.
 * `settleMin` 0 means nothing can still arrive (e.g. an incomer without a counter): no interval is pending.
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
  const kwh = new Map<number, number>();
  if (nSources > 0)
    for (const m of minutes) if (m.nOk === nSources) kwh.set(m.ms, m.kwh);
  const step = setup.method === "fixed" ? len : MIN;
  const out: DemandInterval[] = [];
  for (let s = Math.ceil(fromMs / step) * step; s + len <= end; s += step) {
    let sum = 0;
    let i = 0;
    for (; i < n; i++) {
      const v = kwh.get(s + i * MIN);
      if (v === undefined) break;
      sum += v;
    }
    const kw = i === n ? (sum * 60) / n : null;
    out.push({
      startMs: s,
      endMs: s + len,
      kw,
      pending: kw === null && s + len + settleMin * MIN > nowMs,
    });
  }
  return out;
}

/**
 * Which intervals belong to a window: those that lie wholly inside it. With the sliding method a window that crosses
 * the boundary between two days therefore belongs to neither (OPEN owner question; this function is the one place to
 * change). `intervals` are sorted and of equal length.
 */
export function intervalsInWindow(
  intervals: readonly DemandInterval[],
  fromMs: number,
  toMs: number,
): DemandInterval[] {
  const first = (test: (i: DemandInterval) => boolean): number => {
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
    first((i) => i.startMs >= fromMs),
    first((i) => i.endMs > toMs),
  );
}

/** How the figure of several meters is made: one summed load, or each meter's own peak added up. */
export type DemandCombine = "coincident" | "sum_of_meter_peaks";

/** The site figure: the minute-by-minute sum of the utility incomers (owner answer A7). */
export const SITE_DEMAND_COMBINE: DemandCombine = "coincident";
/**
 * One area or feeder with several meters: OPEN owner question. Kept as the gadgets and the MDI report do it today (the
 * sum of each meter's own peak, an upper bound); "coincident" is the other answer. This constant is the one place.
 */
export const AREA_DEMAND_COMBINE: DemandCombine = "sum_of_meter_peaks";

/**
 * Which retired meters are left out of a window: those that count nothing in it; a meter retired inside the window
 * stays a source, so its later minutes are not measured. A retired incomer is an OPEN owner question; this is the one
 * place to change. Judged per window asked for (range or bucket), so a window gives the same figure however it is asked.
 */
export function demandRetiredIds(
  devices: readonly (RetirementLike & { id: string })[],
  from: Date,
  to: Date,
): Set<string> {
  return retiredIdsForWindow(devices, from, to);
}

/**
 * The figure of one window. `groups` are the interval lists of the parts that are peaked on their own: one list of the
 * summed meters ("coincident"), or one list per meter ("sum_of_meter_peaks"), all built over the same range. An
 * interval counts as measured only when every group has it; the sum of peaks is withheld when a group has none.
 */
export function summarizeDemand(
  groups: readonly (readonly DemandInterval[])[],
  fromMs: number,
  toMs: number,
): DemandCalc {
  const parts = groups.map((g) => intervalsInWindow(g, fromMs, toMs));
  const base = parts[0] ?? [];
  let skipped = 0;
  let pending = 0;
  for (let i = 0; i < base.length; i++) {
    if (parts.every((p) => p[i]!.kw !== null)) continue;
    if (parts.some((p) => p[i]!.kw === null && !p[i]!.pending)) skipped++;
    else pending++;
  }
  const peaks = parts.map((p) => {
    let best: DemandInterval | null = null;
    for (const i of p)
      if (i.kw !== null && (best === null || i.kw > best.kw!)) best = i;
    return best;
  });
  const single = parts.length === 1;
  let peak: DemandPeak | null = null;
  if (peaks.length > 0 && peaks.every((p) => p !== null)) {
    const kw = peaks.reduce((a, p) => a + p!.kw!, 0);
    peak = single
      ? { kw, startMs: peaks[0]!.startMs, endMs: peaks[0]!.endMs }
      : { kw, startMs: null, endMs: null };
  }
  let lastFinished: DemandInterval | null = null;
  if (single)
    for (let i = base.length - 1; i >= 0 && lastFinished === null; i--)
      if (!base[i]!.pending) lastFinished = base[i]!;
  return { total: base.length, skipped, pending, peak, lastFinished };
}

/** `demandIntervals` and `summarizeDemand` for one summed source. */
export function calcDemand(
  minutes: readonly DemandMinute[],
  nSources: number,
  setup: DemandSetup,
  fromMs: number,
  toMs: number,
  nowMs: number,
  settleMin: number = DEMAND_SETTLE_MIN,
): DemandCalc {
  const all = demandIntervals(
    minutes,
    nSources,
    setup,
    fromMs,
    toMs,
    nowMs,
    settleMin,
  );
  return summarizeDemand([all], fromMs, toMs);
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
  | {
      status: "ok" | "differs";
      emsKw: number;
      meterKw: number;
      diffPct: number;
    };

/** Why today's templates cannot be compared: they carry no register for the meter's demand interval, method or clock. */
export const DEMAND_CHECK_UNREADABLE_REASON =
  "Not comparable: the meter's demand interval, method and clock cannot be read with the current meter templates";

/** What the figure is of: the site (utility incomers), a hierarchy node, or one meter. */
export type DemandScope =
  | { kind: "site" }
  | { kind: "node"; nodeId: string }
  | { kind: "meter"; deviceId: string };

export interface DemandIntervalCounts {
  total: number;
  measured: number;
  /** Ended, settled and not measured (A4). */
  skipped: number;
  /** Ended less than `DEMAND_SETTLE_MIN` ago and not computed yet: not a fault, not counted as skipped. */
  pending: number;
}

/** Times are null for a sum of meter peaks (they were reached at different times). */
export interface DemandPeakDto {
  kw: number;
  start: string | null;
  end: string | null;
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
  /** How the meters of the scope were combined; "coincident" whenever there is at most one. */
  combine: DemandCombine;
  setup: DemandSetup;
  /** "Max demand (30-min)" built from the setup. */
  label: string;
  /**
   * The meters of the scope. For the site only the utility incomers feed the figure; the others are listed so the
   * screen can say what was left out.
   */
  sources: {
    deviceIds: string[];
    excluded: { deviceId: string; supplyType: string }[];
    /** Meters without a usable kWh counter (leaving one out would understate the sum, so the figure is withheld). */
    noCounter: string[];
  };
  intervals: DemandIntervalCounts;
  /** Highest measured interval of the range; null when none was measured. */
  peak: DemandPeakDto | null;
  /**
   * The last finished interval that is not pending (the demand alarm reads it, A6); kw null = not measured. Null for a
   * sum of meter peaks and when there is no such interval.
   */
  lastFinished: { kw: number | null; start: string; end: string } | null;
  /** Every finished interval, oldest first: only when asked for (`series=true`); null for a sum of meter peaks. */
  series?: DemandPointDto[] | null;
  /** Peaks of the asked-for hours, days, months or windows (`by` or `cuts`). */
  buckets?: DemandBucket[];
  /** "Max demand 512.0 kW (3 intervals not measured)". */
  text: string;
  meterCheck: DemandMeterCheck;
  warnings: string[];
}
