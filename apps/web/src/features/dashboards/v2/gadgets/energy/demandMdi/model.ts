import {
  periodBucketStarts,
  type PeriodCut,
  type PeriodGrain,
  type PeriodRange,
} from '@qtech-ems/contracts';
import { toKw } from '@/features/dashboards/gadgets/model';

/** The stats keys K1 reads for demand, in its order: the first with a maximum wins. */
export const DEMAND_KEYS = ['p_dmd_present', 'p_dmd_peak', 'p_total'] as const;

export interface StatEntryIn {
  key: string;
  unit: string | null;
  max: number | null;
  maxAt: string | null;
  error?: string;
}

export interface BucketPeak {
  kw: number | null;
  at: number | null;
}

/** Pure: one meter's peak of a bucket from `GET /devices/:id/stats` (same key order and kW conversion as K1). */
export function pickPeak(entries: readonly StatEntryIn[]): BucketPeak {
  for (const k of DEMAND_KEYS) {
    const e = entries.find((x) => x.key === k);
    if (!e || e.error || e.max === null) continue;
    const kw = toKw(e.max, e.unit);
    if (kw !== null) return { kw, at: e.maxAt ? Date.parse(e.maxAt) : null };
  }
  return { kw: null, at: null };
}

export interface PeakSeries {
  /** Bucket starts of the axis. */
  starts: number[];
  /** Highest kW inside each bucket; null = no reading. */
  peak: Array<number | null>;
  /** Instant of that peak (one meter only; a several-meter sum has no single instant). */
  at: Array<number | null>;
}

/**
 * Pure: combine the per-meter bucket peaks. One meter: its peak and the time of it. Several meters: the sum of
 * the meter peaks, an upper bound of the coincident peak and the same rule K1 prices MDI on; it has no single
 * time. A meter without a reading in a bucket makes that bucket null (a partial sum would read as a lower peak).
 */
export function combinePeaks(
  starts: number[],
  perMeter: ReadonlyArray<ReadonlyArray<BucketPeak | undefined>>,
): PeakSeries {
  const peak: Array<number | null> = [];
  const at: Array<number | null> = [];
  starts.forEach((_, i) => {
    if (perMeter.length === 0) {
      peak.push(null);
      at.push(null);
      return;
    }
    const cells = perMeter.map((m) => m[i]);
    if (cells.some((c) => !c || c.kw === null)) {
      peak.push(null);
      at.push(null);
      return;
    }
    peak.push(cells.reduce((s, c) => s + c!.kw!, 0));
    at.push(perMeter.length === 1 ? (cells[0]!.at ?? null) : null);
  });
  return { starts, peak, at };
}

/** Bucket starts of a range at the period grain (the previous range is cut to the current axis length). */
export const axisOf = (
  range: PeriodRange,
  grain: PeriodGrain,
  length?: number,
  cut?: PeriodCut | null,
): number[] => {
  const s = periodBucketStarts({ cut: cut ?? null, grain }, range);
  return length === undefined ? s : s.slice(0, length);
};

/** [from, to) of each bucket, the last one cut at `end` (the period end or now). */
export function bucketRanges(starts: number[], end: number, nextAfterLast: number) {
  return starts.map((s, i) => ({ from: s, to: Math.min(starts[i + 1] ?? nextAfterLast, end) }));
}

/** The highest bucket and its instant (null when there is no reading). */
export function overallPeak(s: PeakSeries): { kw: number; at: number | null } | null {
  let best: { kw: number; at: number | null } | null = null;
  s.peak.forEach((v, i) => {
    if (v !== null && (best === null || v > best.kw)) best = { kw: v, at: s.at[i] ?? null };
  });
  return best;
}
