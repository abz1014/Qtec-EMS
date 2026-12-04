import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { TrendBatchResponse } from '@qtech-ems/contracts';
import { request } from '@/shared/api/client';
import { maxPointsFor } from './model';

/** Live trends re-read the window this often (not every 5 s: a 24 h window is a heavy read). */
export const LIVE_MS = 30_000;

/** Current time, re-read every `everyMs` while `everyMs` is set (null keeps the first reading). */
export function useNow(everyMs: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!everyMs) return;
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}

/** GET /trends for a comma list of series (see contracts `parseTrendSeriesParam`). Live ranges re-read every 5 s. */
export function useTrendBatch(
  series: string,
  from: number,
  to: number,
  opts: { live: boolean; enabled?: boolean; maxPoints?: number },
) {
  return useQuery({
    queryKey: ['trends-v2', series, from, to, opts.maxPoints ?? null] as const,
    queryFn: ({ signal }) =>
      request<TrendBatchResponse>(
        '/trends',
        {
          series,
          from: new Date(from).toISOString(),
          to: new Date(to).toISOString(),
          maxPoints: opts.maxPoints ?? maxPointsFor(from, to),
        },
        { signal },
      ),
    enabled: series.length > 0 && (opts.enabled ?? true),
    refetchInterval: opts.live ? LIVE_MS : false,
    placeholderData: keepPreviousData,
  });
}

export interface Aligned {
  /** Epoch ms, ascending, the union of every series' timestamps. */
  times: number[];
  /** One array per requested series, aligned to `times`; a missing reading is null, never 0. */
  values: Array<Array<number | null>>;
  /** Unit reported per series (null for none). */
  units: Array<string | null>;
  /** True per series that came back with an error (unknown tag, no total meter). */
  failed: boolean[];
  /** Error code per series (`no_total_meter`, `not_found`), null when it answered. */
  errors: Array<'not_found' | 'no_total_meter' | null>;
}

/** Aligns the series of a batch response on one time axis. `field` picks avg (default) or max per series. */
export function alignBatch(
  res: TrendBatchResponse | undefined,
  fields: ReadonlyArray<'avg' | 'max' | undefined> = [],
): Aligned {
  const list = res?.series ?? [];
  const set = new Set<number>();
  const parsed = list.map((s) =>
    s.points.map((p) => {
      const t = Date.parse(p.ts);
      set.add(t);
      return { t, p };
    }),
  );
  const times = [...set].sort((a, b) => a - b);
  const at = new Map(times.map((t, i) => [t, i]));
  const values = parsed.map((pts, k) => {
    const out: Array<number | null> = times.map(() => null);
    const f = fields[k] ?? 'avg';
    for (const { t, p } of pts) {
      const v = f === 'max' ? (p.max ?? p.avg) : p.avg;
      out[at.get(t)!] = typeof v === 'number' && Number.isFinite(v) ? v : null;
    }
    return out;
  });
  return {
    times,
    values,
    units: list.map((s) => s.unit ?? null),
    failed: list.map((s) => s.error !== undefined),
    errors: list.map((s) => s.error ?? null),
  };
}

/** Text for a trend with nothing to draw: the site has no total meter, or just no data in the period. */
export function emptyMessage(a: Pick<Aligned, 'errors'>): string {
  const some = a.errors.length > 0;
  return some && a.errors.every((e) => e === 'no_total_meter')
    ? 'No site total meter configured'
    : 'No data in this period.';
}
