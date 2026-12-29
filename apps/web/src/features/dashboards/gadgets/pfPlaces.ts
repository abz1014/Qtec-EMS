/**
 * The kWh and kvarh a power factor is worked out from, where a meter was changed (F-11). The same rule as the report:
 * a place whose meter had no kvarh counter in an interval is left out of that interval, both energies, so the kWh of
 * one meter is never set against the kvarh of another. Without such a time these are the plain sums.
 */
import type { Energy } from '@/shared/api/types';
import { alignEnergy, sumBuckets } from './model';

/** A place that is not in the power factor of some of the intervals shown. */
export interface LeftOut {
  deviceId: string;
  intervals: number;
  /** Which meter had no kvarh counter: an earlier one of the place, the one that is there now, or both. */
  old: boolean;
  new: boolean;
}

export interface PfSums {
  kwh: Array<number | null>;
  kvarh: Array<number | null>;
  leftOut: LeftOut[];
}

type NoCounter = NonNullable<Energy['tags'][number]['noCounter']>;

/** The marked times of one place that touch the bucket `i`; the last bucket needs no end. */
const touching = (gaps: NoCounter, buckets: number[], i: number): NoCounter =>
  gaps.filter(
    (g) => Date.parse(g.from) < (buckets[i + 1] ?? Infinity) && Date.parse(g.to) > buckets[i]!,
  );

const noCounterOf = (reactive: Energy | undefined, id: string): NoCounter =>
  reactive?.tags.find((t) => t.deviceId === id)?.noCounter ?? [];

/**
 * The reactive energy of all the places, for the columns that show what there is: a place that is marked as having no
 * counter in an interval adds what it did measure there, and nothing otherwise. A value missing for any other reason
 * leaves the interval empty, as `sumBuckets` does.
 */
export function fullKvarh(
  ids: string[],
  reactive: Energy | undefined,
  buckets: number[],
  upTo = buckets.length,
): Array<number | null> {
  const shown = buckets.slice(0, upTo);
  const places = ids.map((id) => ({
    of: alignEnergy(reactive, id, shown),
    gaps: noCounterOf(reactive, id),
  }));
  return shown.map((_, i) => {
    let sum: number | null = null;
    for (const p of places) {
      if (!p.of.measured) continue;
      const v = p.of.values[i] ?? null;
      if (v !== null) sum = (sum ?? 0) + v;
      else if (touching(p.gaps, buckets, i).length === 0) return null;
    }
    return sum;
  });
}

/**
 * `buckets` are all the bucket starts of the period, in order; the first `upTo` are shown. A bucket ends where the next
 * one starts, and the API clips its times to the range, so the last one needs no end.
 */
export function pfSums(
  ids: string[],
  active: Energy | undefined,
  reactive: Energy | undefined,
  buckets: number[],
  upTo = buckets.length,
): PfSums {
  const shown = buckets.slice(0, upTo);
  const a = ids.map((id) => alignEnergy(active, id, shown));
  const r = ids.map((id) => alignEnergy(reactive, id, shown));
  const gaps = ids.map((id) => noCounterOf(reactive, id));
  if (gaps.every((g) => g.length === 0))
    return {
      kwh: sumBuckets(a, shown.length),
      kvarh: sumBuckets(r, shown.length),
      leftOut: [],
    };

  const out = new Map<string, LeftOut>();
  const sums = shown.map((_, i) => {
    const kept = ids.flatMap((id, k) => {
      const hit = touching(gaps[k]!, buckets, i);
      if (hit.length === 0) return [k];
      const place = out.get(id) ?? { deviceId: id, intervals: 0, old: false, new: false };
      place.intervals += 1;
      for (const g of hit) place[g.deviceId === id ? 'new' : 'old'] = true;
      out.set(id, place);
      return [];
    });
    const sum = (rows: typeof a) =>
      sumBuckets(
        kept.map((k) => rows[k]!),
        shown.length,
      )[i]!;
    return [sum(a), sum(r)] as const;
  });
  return { kwh: sums.map((s) => s[0]), kvarh: sums.map((s) => s[1]), leftOut: [...out.values()] };
}

/** What several places need to be told: the figures beside the note are not those of all of them. */
export const USED_PART = 'The figures here cover only the used part.';

/**
 * One line per place left out: "Incomer left out in 4 of 10 intervals: the new meter does not measure reactive
 * energy." `tail` is added to the last line when there are several places.
 */
export function leftOutNotes(
  leftOut: LeftOut[],
  total: number,
  name: (id: string) => string,
  several: boolean,
  { unit = 'intervals', tail = USED_PART }: { unit?: string; tail?: string } = {},
): string[] {
  return leftOut.map((p, i) => {
    const why = [p.new ? 'new' : null, p.old ? 'old' : null]
      .flatMap((m) => (m ? [`the ${m} meter does not measure reactive energy`] : []))
      .join('; ');
    const line = `${name(p.deviceId)} left out in ${p.intervals} of ${total} ${unit}: ${why}.`;
    return several && i === leftOut.length - 1 ? `${line} ${tail}` : line;
  });
}
