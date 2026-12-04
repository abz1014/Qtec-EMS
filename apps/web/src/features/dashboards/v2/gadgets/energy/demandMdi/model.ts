import { bucketStarts, type PeriodGrain, type PeriodRange } from '@qtech-ems/contracts';
import type { Trend } from '@/shared/api/types';
import { demandPoints } from '@/features/dashboards/gadgets/DemandMdi';

export interface PeakSeries {
  /** Bucket starts of the axis. */
  starts: number[];
  /** Highest kW inside each bucket; null = no reading. */
  peak: Array<number | null>;
  /** Instant of that highest reading. */
  at: Array<number | null>;
}

/** Bucket starts of a range at the period grain (the previous range is cut to the current axis length). */
export const axisOf = (range: PeriodRange, grain: PeriodGrain, length?: number): number[] => {
  const s = bucketStarts(range.from, range.to, grain);
  return length === undefined ? s : s.slice(0, length);
};

/**
 * Pure: peak demand per bucket (mockup `D.peakDemand(.., 'day' | 'month')`). One meter plots its highest
 * sample per interval; several meters plot the sum of their interval averages (v1 `demandPoints`), so the
 * value is a sum of averages, not a coincident maximum. A missing meter makes the whole series empty
 * rather than a lower, wrong peak.
 */
export function peakPerBucket(
  starts: number[],
  grain: PeriodGrain,
  trends: Trend[],
  expected: number,
): PeakSeries {
  const peak: Array<number | null> = starts.map(() => null);
  const at: Array<number | null> = starts.map(() => null);
  if (trends.length === 0 || trends.length !== expected) return { starts, peak, at };
  const end = (i: number) =>
    starts[i + 1] ?? (grain === 'month' ? starts[i]! + 31 * 86_400_000 : starts[i]! + 86_400_000);
  let i = 0;
  for (const [ts, v] of demandPoints(trends)) {
    if (v === null) continue;
    while (i > 0 && ts < starts[i]!) i--;
    while (i < starts.length - 1 && ts >= end(i)) i++;
    if (ts < starts[i]! || ts >= end(i)) continue;
    if (peak[i] === null || v > peak[i]!) {
      peak[i] = v;
      at[i] = ts;
    }
  }
  return { starts, peak, at };
}

/** The highest bucket and its instant (null when there is no reading). */
export function overallPeak(s: PeakSeries): { kw: number; at: number } | null {
  let best: { kw: number; at: number } | null = null;
  s.peak.forEach((v, i) => {
    if (v !== null && (best === null || v > best.kw)) best = { kw: v, at: s.at[i] ?? s.starts[i]! };
  });
  return best;
}
