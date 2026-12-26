/**
 * The kWh and kvarh a power factor is worked out from, where a meter was changed (F-11). The same rule as the report:
 * a place whose meter had no kvarh counter in an interval is left out of that interval, both energies, so the kWh of
 * one meter is never set against the kvarh of another. Without such a time these are the plain sums.
 */
import type { Energy } from '@/shared/api/types';
import { alignEnergy, sumBuckets } from './model';

export const NEW_HAS_NONE = 'The new meter does not measure reactive energy';
export const OLD_HAS_NONE = 'The old meter does not measure reactive energy';

export interface PfSums {
  kwh: Array<number | null>;
  kvarh: Array<number | null>;
  /** Why an interval leaves a place out; null when none does. */
  why: string | null;
}

/** `buckets` are bucket starts in order; the API clips its times to the range, so the last one needs no end. */
export function pfSums(
  ids: string[],
  active: Energy | undefined,
  reactive: Energy | undefined,
  buckets: number[],
): PfSums {
  const a = ids.map((id) => alignEnergy(active, id, buckets));
  const r = ids.map((id) => alignEnergy(reactive, id, buckets));
  const gaps = ids.map((id) => reactive?.tags.find((t) => t.deviceId === id)?.noCounter ?? []);
  if (gaps.every((g) => g.length === 0))
    return { kwh: sumBuckets(a, buckets.length), kvarh: sumBuckets(r, buckets.length), why: null };

  const reasons = new Set<string>();
  const sums = buckets.map((start, i) => {
    const end = buckets[i + 1] ?? Infinity;
    const kept = ids.flatMap((id, k) => {
      const hit = gaps[k]!.filter((g) => Date.parse(g.from) < end && Date.parse(g.to) > start);
      for (const g of hit) reasons.add(g.deviceId === id ? NEW_HAS_NONE : OLD_HAS_NONE);
      return hit.length > 0 ? [] : [k];
    });
    const sum = (rows: typeof a) =>
      sumBuckets(
        kept.map((k) => rows[k]!),
        buckets.length,
      )[i]!;
    return [sum(a), sum(r)] as const;
  });
  return {
    kwh: sums.map((s) => s[0]),
    kvarh: sums.map((s) => s[1]),
    why: reasons.size === 0 ? null : [...reasons].sort().join('. '),
  };
}
