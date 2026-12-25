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
  /** The part of `incomerKwh` that is estimated gap energy (#304); 0 when none, absent in older answers. */
  incomerEstimatedKwh?: number;
  /** The part of `childrenKwh` that is estimated gap energy; same rules. */
  childrenEstimatedKwh?: number;
}

export interface BalanceSummary {
  /** Totals over the buckets where a residual could be computed. */
  incomerKwh: number | null;
  childrenKwh: number | null;
  residualKwh: number | null;
  residualPct: number | null;
  /** The estimated part (gap energy spread from the meter counter, #304) of `incomerKwh`; absent in older answers. */
  incomerEstimatedKwh?: number | null;
  /** The estimated part of `childrenKwh`. */
  childrenEstimatedKwh?: number | null;
  /**
   * Estimated share, in percent, of the larger of the incomer and the children energy (the energy that feeds the
   * loss): the estimated kWh of that side over its kWh. Null when there is no energy (owner answer, 2026-12-18, part 2).
   */
  estimatedPct?: number | null;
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

/** The loss % carries a note when the estimated energy is MORE than this share of the energy that feeds it (percent). */
export const BALANCE_ESTIMATED_NOTE_ABOVE_PCT = 5;

/** The "estimated" mark next to a kWh figure; empty when none of it is estimated. */
export function estimatedPart(kwh: number | null | undefined, fmt: (v: number) => string): string {
  return kwh != null && kwh > 0 ? `${fmt(kwh)} kWh estimated` : '';
}

/** The note the loss % carries when estimated energy is more than 5% of the period's energy; else null. */
export function balanceEstimatedNote(
  summary: Pick<BalanceSummary, "estimatedPct" | "residualPct">,
): string | null {
  // the note is about the loss %: no loss % (a dash), no note
  if (summary.residualPct === null || summary.residualPct === undefined) return null;
  const p = summary.estimatedPct;
  return p != null && p > BALANCE_ESTIMATED_NOTE_ABOVE_PCT
    ? `Loss % includes estimated energy (${Math.round(p)}% of the energy it is worked out from)`
    : null;
}
