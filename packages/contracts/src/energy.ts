import type { HierarchyKind } from "./hierarchy";
import type { MeterCoverage } from "./coverage";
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
  }[];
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
