import type { Trend } from '@/shared/api/types';
import type { Point } from '@/design/charts';
import {
  buildDemand,
  demandPoints,
  type DemandData,
} from '@/features/dashboards/gadgets/DemandMdi';

export const DEMAND_INTERVAL_MS = 15 * 60_000;

export interface DeviceDemand extends DemandData {
  /** Highest load in each 15-minute interval, kW; null where the meter had no good reading. */
  profile: Point[];
  /** Start of the interval that holds the peak. */
  peakBucketAt: number | null;
}

/**
 * Highest value in each interval of `stepMs` (aligned to the epoch; the site is UTC+5, so 15-minute
 * boundaries fall on the clock). A bucket with no good value stays null so the chart shows a gap.
 */
export function bucketMax(points: Array<[number, number | null]>, stepMs: number): Point[] {
  const out = new Map<number, number | null>();
  for (const [ts, v] of points) {
    const b = Math.floor(ts / stepMs) * stepMs;
    const cur = out.get(b);
    out.set(
      b,
      v === null ? (cur ?? null) : cur === null || cur === undefined ? v : Math.max(cur, v),
    );
  }
  return [...out.entries()].sort((a, b) => a[0] - b[0]);
}

/**
 * The demand view of one meter's kW trend. The peak and its basis come from the same function the Plant
 * Summary "Peak demand vs MDI" gadget uses, so both pages show the same number for the same range.
 */
export function deviceDemand(
  trend: Trend,
  mdiKw: number | null,
  live: { kw: number | null; at: number } | null = null,
): DeviceDemand {
  const data = buildDemand([trend], mdiKw, null, live);
  const peakBucketAt =
    data.peakAt === null ? null : Math.floor(data.peakAt / DEMAND_INTERVAL_MS) * DEMAND_INTERVAL_MS;
  const raw = demandPoints([trend]);
  // the live reading belongs to the open interval, so the marker always sits on the drawn line
  if (data.peakIsLive && data.peakKw !== null && data.peakAt !== null)
    raw.push([data.peakAt, data.peakKw]);
  const profile = bucketMax(raw, DEMAND_INTERVAL_MS);
  return { ...data, profile, peakBucketAt };
}
