import { loadPct, phaseUnbalancePct } from '@qtech-ems/contracts';
import type { DerivedMetric, DeviceCache, DeviceInfo, TagSample } from './state';

/** Which figure of a stored minute to read. A live reading has one value only, which either name returns. */
export type Extreme = 'min' | 'max';

/**
 * The figure of a minute a limit is checked against (owner answer 30). No delay: did the value cross the limit at all
 * (high: max, low: min). With a delay: was it past the limit for the whole minute (high: min, low: max).
 */
export function extremeFor(direction: 'high' | 'low', delayed: boolean): Extreme {
  return (direction === 'high') !== delayed ? 'max' : 'min';
}

/** The sample of a tag when it is usable (quality good, finite value); null otherwise. */
export function goodSample(dev: DeviceCache | undefined, tagKey: string): TagSample | null {
  const s = dev?.values.get(tagKey);
  return s && s.q === 0 && s.v !== null && Number.isFinite(s.v) ? s : null;
}

/** The minute's min or max of a usable sample; its value where there is none (a live reading). */
export function figureOf(s: TagSample, extreme: Extreme): number {
  const e = s[extreme];
  return e !== undefined && e !== null && Number.isFinite(e) ? e : (s.v as number);
}

/** The reading of a tag when it is usable (quality good, finite); null otherwise (never 0 for unknown). */
export function goodValue(
  dev: DeviceCache | undefined,
  tagKey: string,
  extreme?: Extreme,
): number | null {
  const s = goodSample(dev, tagKey);
  if (!s) return null;
  return extreme === undefined ? s.v : figureOf(s, extreme);
}

/** Phase a tag belongs to, for `extreme_phase`. */
export function phaseOfTag(tagKey: string): string | null {
  if (/(_an|_a|_l1)$/.test(tagKey) && !/_ab$|_ca$/.test(tagKey)) return 'L1';
  if (/(_bn|_b|_l2)$/.test(tagKey)) return 'L2';
  if (/(_cn|_c|_l3)$/.test(tagKey)) return 'L3';
  if (tagKey === 'i_n') return 'N';
  if (/avg$/.test(tagKey)) return 'avg';
  return null;
}

/** Tag family for the incident signature: `v_an` -> `v_ln`, `i_b` -> `i`, `thd_v_an` -> `thd_v`. */
export function tagFamily(tagKey: string): string {
  if (/^v_(an|bn|cn|ln_avg)$/.test(tagKey)) return 'v_ln';
  if (/^v_(ab|bc|ca|ll_avg)$/.test(tagKey)) return 'v_ll';
  if (/^i_(a|b|c|n|avg)$/.test(tagKey)) return 'i';
  if (/^p_(a|b|c|total)$/.test(tagKey)) return 'p';
  if (/^thd_v_/.test(tagKey)) return 'thd_v';
  if (/^thd_i_/.test(tagKey)) return 'thd_i';
  if (/^pf_/.test(tagKey)) return 'pf';
  if (/^p_dmd_/.test(tagKey)) return 'demand';
  return tagKey;
}

export function derivedTags(metric: DerivedMetric): string[] {
  return metric === 'v_unbalance' ? ['v_an', 'v_bn', 'v_cn'] : ['i_a', 'i_b', 'i_c'];
}

export const isUnbalance = (metric: DerivedMetric): boolean =>
  metric === 'v_unbalance' || metric === 'i_unbalance';

/** Value of a derived metric, null when any input is unusable (shared formulas live in contracts metrics). */
export function derivedValue(
  metric: DerivedMetric,
  dev: DeviceCache | undefined,
  info: DeviceInfo,
  extreme?: Extreme,
): number | null {
  // unbalance is checked on the minute averages: the extremes of three phases need not be from the same instant
  const unbalance = isUnbalance(metric);
  const vals = derivedTags(metric).map((t) => goodValue(dev, t, unbalance ? undefined : extreme));
  if (unbalance) return phaseUnbalancePct(vals);
  let best: number | null = null;
  for (const a of vals) {
    const p = loadPct(a, info.ratedCurrentA);
    if (p !== null && (best === null || p > best)) best = p;
  }
  return best;
}
