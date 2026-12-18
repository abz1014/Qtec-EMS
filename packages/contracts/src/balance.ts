/**
 * Energy balance of a hierarchy node (AD-A1): the node's total (incomer) meter versus the sum of its
 * children. Meter-agnostic: which meters feed which node is whatever the user configured.
 */
import type { MeterCoverage } from "./coverage";
import type { EnergyGrain } from "./energy";

/** Default counter for the energy balance: active energy delivered (never `e_import`, which no template has). */
export const DEFAULT_BALANCE_TAG = "e_act_del";

/** good: every contributor present and complete; partial: something missing or incomplete; missing: no residual can be computed. */
export type BalanceQuality = "good" | "partial" | "missing";

/** How a child's energy is obtained. */
export type BalanceSourceKind =
  /** The child is itself a (non-total) meter. */
  | "meter"
  /** The child area/feeder has a total meter; that meter is used. */
  | "total_meter"
  /** No total meter: the sum of the child's own children. */
  | "children_sum"
  /** Nothing below the child is metered. */
  | "unmeasured";

export interface BalanceSource {
  nodeId: string;
  name: string;
  kind: BalanceSourceKind;
  deviceIds: string[];
}

export interface BalanceBucket {
  /** Bucket start (ISO UTC); same buckets as GET /energy for the grain. */
  ts: string;
  incomerKwh: number | null;
  /** Sum of the children that have data in this bucket; null when none has. */
  childrenKwh: number | null;
  /** incomerKwh - childrenKwh; null unless both exist. Positive = unmetered consumption or loss. */
  residualKwh: number | null;
  /** residualKwh / incomerKwh * 100; null when the incomer is missing or not positive. */
  residualPct: number | null;
  /** Per child, aligned with `EnergyBalance.children`; null when that child has no data. */
  byChild: (number | null)[];
  quality: BalanceQuality;
}

export interface BalanceSummary {
  /** Totals over the buckets where a residual could be computed. */
  incomerKwh: number | null;
  childrenKwh: number | null;
  residualKwh: number | null;
  residualPct: number | null;
  /** Buckets with a residual / all buckets. */
  coveredBuckets: number;
  totalBuckets: number;
  quality: BalanceQuality;
}

/** GET /api/v1/nodes/:id/energy-balance */
export interface EnergyBalance {
  siteId: string;
  nodeId: string;
  /** The counter tag the balance is computed on; the default is `DEFAULT_BALANCE_TAG` (e_act_del). */
  tagKey: string;
  grain: EnergyGrain;
  from: string;
  to: string;
  /** The node's total meter; null when none is marked. */
  incomer: BalanceSource | null;
  children: BalanceSource[];
  series: BalanceBucket[];
  summary: BalanceSummary;
  /**
   * The meters behind the balance (incomer and every measured child) and which have no data in the period;
   * null when none is measured (B-2). When any is missing the residual is not computed (a dash), because a
   * missing child counts as 0 and would inflate it.
   */
  coverage?: MeterCoverage | null;
  /** Human readable data problems (missing tag, unsupported unit, no incomer). */
  warnings: string[];
}
