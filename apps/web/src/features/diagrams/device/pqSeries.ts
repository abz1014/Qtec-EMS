import type { Trend, TrendPoint } from '@/shared/api/types';
import type { Point } from '@/design/charts';

const good = (p: TrendPoint | undefined): number | null =>
  p && p.nGood > 0 && p.avg !== null && Number.isFinite(p.avg) ? p.avg : null;

/** A trend as chart points: buckets without a good value become null (a gap, never zero). */
export function trendPoints(t: Trend | undefined): Point[] {
  return (t?.points ?? []).map((p): Point => [Date.parse(p.ts), good(p)]);
}

/**
 * Unbalance in percent per bucket from the phase trends: the largest deviation from the phase mean, as a
 * share of the mean (same rule as the live value). A bucket needs a good value on every phase.
 */
export function unbalanceSeries(phases: (Trend | undefined)[]): Point[] {
  const used = phases.filter((t): t is Trend => t !== undefined);
  if (used.length < 2 || used.length !== phases.length) return [];
  const byTs = new Map<number, (number | null)[]>();
  used.forEach((t, i) => {
    for (const p of t.points) {
      const ts = Date.parse(p.ts);
      const row = byTs.get(ts) ?? used.map(() => null);
      row[i] = good(p);
      byTs.set(ts, row);
    }
  });
  return [...byTs.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([ts, row]): Point => {
      if (row.some((v) => v === null)) return [ts, null];
      const vals = row as number[];
      const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
      if (mean === 0) return [ts, null];
      return [ts, (Math.max(...vals.map((v) => Math.abs(v - mean))) / Math.abs(mean)) * 100];
    });
}

export const hasValues = (pts: Point[]): boolean => pts.some((p) => p[1] !== null);
