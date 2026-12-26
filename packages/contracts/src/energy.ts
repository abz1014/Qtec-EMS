import type { HierarchyKind } from "./hierarchy";
import type { MeterCoverage, MissingReason } from "./coverage";
export type EnergyGrain = "hour" | "day" | "month";

export interface EnergyBucket {
  ts: string;
  energy: string | null;
  energyKwh?: number;
  nOk: number;
  nGap: number;
  nReset: number;
  minutes: number;
  expectedMinutes: number;
  complete: boolean;
}

/** GET /api/v1/energy */
export interface Energy {
  grain: EnergyGrain;
  from: string;
  to: string;
  tags: {
    deviceId: string;
    tagKey: string;
    unit: string | null;
    series: EnergyBucket[];
    /** Energy of gaps over 7 days that end in the range, in kWh (kept out of every bucket); absent when none. */
    unallocatedKwh?: number;
    /** From /energy/nodes (F-10): share of the period with data, from the meter's data-health start (0..1). */
    coverage?: number;
    /** From /energy/nodes (F-10): why the meter has no or too little data. */
    reason?: MissingReason;
    /** From /energy/nodes: see `NodeEnergyDevice.noCounter`. */
    noCounter?: NoCounterTime[];
  }[];
}

/** A time in which the meter at a place (F-11) had no counter for the tag asked for. */
export interface NoCounterTime {
  from: string;
  to: string;
  /** The meter that was there; the device asked for itself when it is the newest one of the place. */
  deviceId: string;
}

/** What the amounts of a node-energy response are in: Wh/kWh tags give kWh, VARh/kvarh tags kvarh. */
export type NodeEnergyUnit = "kWh" | "kvarh" | "kVAh";

/**
 * Every counter unit the energy service accepts -> [factor to the k-unit, k-unit]. The API and the web app both
 * convert through this one map so a bucket and a node total can never disagree.
 */
export const NODE_ENERGY_COUNTER_UNITS: Record<string, [number, NodeEnergyUnit]> = {
  Wh: [1 / 1000, "kWh"],
  kWh: [1, "kWh"],
  MWh: [1000, "kWh"],
  VARh: [1 / 1000, "kvarh"],
  kVARh: [1, "kvarh"],
  varh: [1 / 1000, "kvarh"],
  kvarh: [1, "kvarh"],
  VAh: [1 / 1000, "kVAh"],
  kVAh: [1, "kVAh"],
};

/** How a node's own amount is obtained. */
export type NodeEnergyBasis =
  /** A meter node: that device. */
  | "meter"
  /** The node has a child meter flagged Total: the Total meter is the amount (a reference, never added to its siblings). */
  | "total_meter"
  /** No Total meter: the sum of the children that are measured. */
  | "children_sum"
  /** Nothing below the node is metered. */
  | "unmeasured";

/** One device over the range: the bucket series (same buckets as GET /energy) and its total. */
export interface NodeEnergyDevice {
  deviceId: string;
  tagKey: string;
  /** Raw counter unit (Wh, kWh, VARh ...) the bucket `energy` fields are in. */
  unit: string | null;
  series: EnergyBucket[];
  /** Sum of the buckets in the response unit; null when no bucket has a value. */
  total: number | null;
  /** False when any bucket is partial, has a gap or a counter reset. */
  complete: boolean;
  /**
   * A retired meter whose retirement date cut its energy inside the window (OD-05, C-4): ISO instant. Buckets from
   * here on are out of scope for this meter, not missing.
   */
  countedUntil?: string;
  /**
   * Energy of gaps longer than 7 days whose end reading lies in the range (kWh/kvarh like `total`): in no bucket and
   * not in `total` (C-2, owner answer 172). Absent when there is none.
   */
  unallocated?: number;
  /** Share of the period with data, 0..1 (estimated gap minutes count as covered); absent when not measured (F-10). */
  coverage?: number;
  /**
   * Why the meter has no data, set only on a device-only call, and only when the meter has no data in the period or
   * is offline now (F-10). A meter with some data that is online shows its `coverage` instead.
   */
  reason?: MissingReason;
  /**
   * The times of the range in which the meter at this place had no such counter (F-11), so the series holds the other
   * meters of the place only. Absent without a change of meter.
   */
  noCounter?: NoCounterTime[];
}

export interface NodeEnergyNode {
  nodeId: string;
  parentId: string | null;
  kind: HierarchyKind;
  name: string;
  deviceId: string | null;
  isTotal: boolean;
  basis: NodeEnergyBasis;
  /** The node's energy over the range (see `basis`); null when unmeasured or without data. */
  total: number | null;
  complete: boolean;
  /** Sum of the node's children without its Total meter; null when there are no children with data. */
  childrenTotal: number | null;
  /**
   * total - childrenTotal when the node has a Total meter (unmetered consumption or loss); else null.
   * Also null when the Total meter or any child meter has no data: a missing child counts as nothing, so the
   * remainder would be inflated (B-2). `unmeteredCoverage` then says what is missing.
   */
  unmeteredTotal: number | null;
  unmeteredPct: number | null;
  /** Which meters `total` adds up and which have no data; null when no meter is behind the node (B-2). */
  coverage?: MeterCoverage | null;
  /** The meters behind `unmeteredTotal` (the Total meter and every child); null without a Total meter. */
  unmeteredCoverage?: MeterCoverage | null;
  /** Unallocated energy behind the node (same selection as `total`); absent when none. */
  unallocated?: number;
}

/**
 * GET /api/v1/energy/nodes: the single source of energy over a range, per hierarchy node and per
 * device. Counter resets and gaps are handled exactly as in GET /energy. With `deviceId` the call is
 * device-only and `nodes` is empty.
 */
export interface NodeEnergy {
  siteId: string | null;
  tagKey: string;
  grain: EnergyGrain;
  from: string;
  to: string;
  unit: NodeEnergyUnit;
  nodes: NodeEnergyNode[];
  devices: NodeEnergyDevice[];
  /** Enabled devices that are not placed in the hierarchy. */
  unassigned: string[];
  warnings: string[];
}

/**
 * Factor that turns a counter's native unit into kWh (Wh 1/1000, kWh 1, MWh 1000). null for any other unit,
 * including the reactive and apparent ones: those are not kWh and are never guessed. This and
 * NODE_ENERGY_COUNTER_UNITS are the only place the API and the web app read a counter's unit; the SQL twin is
 * ems_counter_to_kwh() (migration 0016).
 */
export function counterKwhFactor(unit: string | null | undefined): number | null {
  const u = unit ? NODE_ENERGY_COUNTER_UNITS[unit] : undefined;
  return u && u[1] === "kWh" ? u[0] : null;
}

/**
 * An energy amount in the counter's native unit -> the k-unit of NODE_ENERGY_COUNTER_UNITS (kWh, kvarh, kVAh);
 * null for an unknown unit. Sub-k units are divided (Wh / 1000) rather than multiplied by 0.001 so the result is
 * bit-for-bit what the code did before this helper existed.
 */
export function counterToK(unit: string | null | undefined, value: number): number | null {
  const u = unit ? NODE_ENERGY_COUNTER_UNITS[unit] : undefined;
  if (!u) return null;
  return u[0] < 1 ? value / Math.round(1 / u[0]) : value * u[0];
}

/** An energy amount in the counter's native unit -> kWh; null when the unit is not a kWh-family unit. */
export function counterToKwh(unit: string | null | undefined, value: number): number | null {
  return counterKwhFactor(unit) === null ? null : counterToK(unit, value);
}

/* ---------- estimated gap energy (C-2, OD-03, owner answer 171) ---------- */

/** Longer than this, a gap gets a visible warning next to the "estimated energy" note. */
export const GAP_WARNING_MINUTES = 24 * 60;

/** Minutes as "3 h 10 min", "10 min" or "2 h" (never days: a gap of 26 hours reads "26 h"). */
export function formatGapDuration(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h === 0) return `${r} min`;
  return r === 0 ? `${h} h` : `${h} h ${r} min`;
}

/** The note that replaces "energy during the gap is not estimated". */
export function estimatedEnergyNote(minutes: number): string {
  return `Includes ${formatGapDuration(minutes)} of estimated energy (from meter counter)`;
}

/** The extra sentence next to the note when a gap is longer than 24 hours. */
export const GAP_OVER_24H_WARNING =
  "Warning: a gap lasted longer than 24 hours, so this estimate can be far from the real use";

/**
 * Estimated minutes of a series of consecutive buckets (`gapMinutes` = the `nGap` of the bucket, which counts
 * estimated minutes since migration 0021) and the longest run of consecutive buckets with estimated minutes. A run
 * goes on across a bucket only when the bucket before it is fully estimated (or is the first of the run), so two
 * separate gaps in neighbouring buckets are not joined. `inLong[i]` is true when bucket i belongs to a run over
 * GAP_WARNING_MINUTES. At coarse grains (day, month) the run length is an approximation of the gap length.
 */
export function gapStats(buckets: readonly { gapMinutes: number; expectedMinutes: number }[]): {
  total: number;
  longest: number;
  inLong: boolean[];
} {
  const inLong: boolean[] = buckets.map(() => false);
  let total = 0;
  let longest = 0;
  let run: number[] = [];
  const close = () => {
    const sum = run.reduce((a, i) => a + buckets[i]!.gapMinutes, 0);
    if (sum > longest) longest = sum;
    if (sum > GAP_WARNING_MINUTES) for (const i of run) inLong[i] = true;
    run = [];
  };
  buckets.forEach((b, i) => {
    if (b.gapMinutes <= 0) {
      close();
      return;
    }
    total += b.gapMinutes;
    if (run.length > 0) {
      const prev = buckets[run[run.length - 1]!]!;
      const prevFull = prev.gapMinutes >= prev.expectedMinutes;
      if (!prevFull && run.length > 1) close();
    }
    run.push(i);
  });
  close();
  return { total, longest, inLong };
}

/** Said next to every estimated-energy note: the demand (MDI) never uses estimated intervals (owner answer 171). */
export const GAP_MDI_NOTE = "Estimated intervals are not used for demand (MDI)";

/** "Unallocated energy: 1,234.5 kWh": gaps over 7 days, kept out of every bucket and shown beside the period total. */
export function unallocatedNote(amount: number, unit: string): string {
  return `Unallocated energy: ${amount.toLocaleString("en-US", { maximumFractionDigits: 1 })} ${unit}`;
}

/** "Unallocated energy: 1,234.5 kWh (not in CO2)": the same line where the figure is not part of a total. */
export function unallocatedExcludedNote(amount: number, unit: string, what: string): string {
  return `${unallocatedNote(amount, unit)} (not in ${what})`;
}

/** The unallocated kWh of the given devices (all when `deviceIds` is omitted) in one GET /energy answer. */
export function unallocatedOfEnergy(
  e: { tags: readonly { deviceId: string; unallocatedKwh?: number }[] } | null | undefined,
  deviceIds?: readonly string[],
): number {
  if (!e) return 0;
  let sum = 0;
  for (const t of e.tags) {
    if (deviceIds && !deviceIds.includes(t.deviceId)) continue;
    sum += t.unallocatedKwh ?? 0;
  }
  return sum;
}

/**
 * `gapStats` of a source with several meters: per bucket the most estimated minutes any of its meters has (so three
 * meters with the same outage read as one outage, not three). `rows[i]` holds the cells of bucket i.
 */
export function gapStatsOfMeters(
  rows: readonly (readonly { gapMinutes: number; expectedMinutes: number }[])[],
): ReturnType<typeof gapStats> {
  return gapStats(
    rows.map((cells) => ({
      gapMinutes: Math.max(0, ...cells.map((c) => c.gapMinutes)),
      expectedMinutes: Math.max(0, ...cells.map((c) => c.expectedMinutes)),
    })),
  );
}

/** The report lines about estimated and unallocated energy of one source, in the order they are written. */
export function estimatedEnergyLines(s: {
  gapMinutes?: number;
  longestGapMinutes?: number;
  unallocated?: number;
  unit?: string;
}): string[] {
  const out: string[] = [];
  if ((s.gapMinutes ?? 0) > 0) {
    let line = `${estimatedEnergyNote(s.gapMinutes!)}. ${GAP_MDI_NOTE}`;
    if ((s.longestGapMinutes ?? 0) > GAP_WARNING_MINUTES) line += `. ${GAP_OVER_24H_WARNING}`;
    out.push(`${line}.`);
  }
  if ((s.unallocated ?? 0) > 0) out.push(`${unallocatedNote(s.unallocated!, s.unit ?? "kWh")}.`);
  return out;
}
