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
