/**
 * Shared derived metrics (B1.0 / M3). One formula for the device page, the alarm engine and the virtual
 * trend series `~v_unbalance` / `~i_unbalance`.
 */

/**
 * Phase unbalance in percent: the largest deviation of a phase from the phase mean, as a share of the mean
 * (the same rule the Power Quality tab uses). Needs at least two finite values; returns null when a value is
 * missing or the mean is zero (never 0 for "unknown").
 */
export function phaseUnbalancePct(
  values: readonly (number | null | undefined)[],
): number | null {
  if (values.length < 2) return null;
  const v: number[] = [];
  for (const x of values) {
    if (typeof x !== "number" || !Number.isFinite(x)) return null;
    v.push(x);
  }
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  if (mean === 0) return null;
  return (Math.max(...v.map((x) => Math.abs(x - mean))) / Math.abs(mean)) * 100;
}

/** Load as a percentage of rated current; null unless both values are usable and the rating is positive. */
export function loadPct(
  currentA: number | null | undefined,
  ratedCurrentA: number | null | undefined,
): number | null {
  if (
    typeof currentA !== "number" ||
    typeof ratedCurrentA !== "number" ||
    !Number.isFinite(currentA) ||
    !Number.isFinite(ratedCurrentA) ||
    ratedCurrentA <= 0
  )
    return null;
  return (currentA / ratedCurrentA) * 100;
}

/** Virtual series keys served by `GET /trends` (computed from per-phase 1-minute averages). */
export const VIRTUAL_TAG_KEYS = ["~v_unbalance", "~i_unbalance"] as const;
export type VirtualTagKey = (typeof VIRTUAL_TAG_KEYS)[number];

/** Generic labels for template tag keys; the key itself is the fallback. */
export const TAG_LABELS: Record<string, string> = {
  p_total: "Active power total",
  p_a: "Active power L1",
  p_b: "Active power L2",
  p_c: "Active power L3",
  q_total: "Reactive power total",
  s_total: "Apparent power total",
  pf_total: "Power factor total",
  pf_total_lead: "Power factor lead flag",
  p_dmd_present: "Demand present",
  p_dmd_peak: "Peak demand (meter register)",
  v_an: "Voltage L1-N",
  v_bn: "Voltage L2-N",
  v_cn: "Voltage L3-N",
  v_ln_avg: "Voltage L-N average",
  v_ab: "Voltage L1-L2",
  v_bc: "Voltage L2-L3",
  v_ca: "Voltage L3-L1",
  v_ll_avg: "Voltage L-L average",
  i_a: "Current L1",
  i_b: "Current L2",
  i_c: "Current L3",
  i_n: "Current neutral",
  i_avg: "Current average",
  freq: "Frequency",
  e_act_del: "Active energy delivered",
  e_act_rec: "Active energy received",
  e_react_del: "Reactive energy delivered",
  e_react_rec: "Reactive energy received",
  e_app_del: "Apparent energy delivered",
  thd_i_a: "Current THD L1",
  thd_i_b: "Current THD L2",
  thd_i_c: "Current THD L3",
  thd_v_an: "Voltage THD L1-N",
  thd_v_bn: "Voltage THD L2-N",
  thd_v_cn: "Voltage THD L3-N",
  "~v_unbalance": "Voltage unbalance",
  "~i_unbalance": "Current unbalance",
};

export const tagLabel = (key: string): string => TAG_LABELS[key] ?? key;
