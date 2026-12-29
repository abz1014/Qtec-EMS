import { useEffect, useMemo, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { TrendBatchResponse } from '@qtech-ems/contracts';
import { request } from '@/shared/api/client';
import { maxPointsFor } from './model';

const HOUR = 3_600_000;
/** Live mode appends new ticks (instead of re-reading the window) for ranges up to this long. */
export const LIVE_APPEND_MAX_MS = 6 * HOUR;
/** Whether a live range of this length gets ticks appended (6 h or less); longer ones re-read the window. */
export const appendsTicks = (from: number, to: number): boolean => to - from <= LIVE_APPEND_MAX_MS;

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

/**
 * Adds the points of `tail` (a short read that starts at or before the last point of `base`) to `base`, per series
 * and in series order. A tail point replaces a base point with the same timestamp (the live reading moves), a new
 * one is appended; the base is never cut. A series the tail does not answer, or answers with an error, keeps its points.
 */
export function mergeTicks(
  base: TrendBatchResponse,
  tail: TrendBatchResponse | undefined,
): TrendBatchResponse {
  if (!tail) return base;
  return {
    ...base,
    to: tail.to > base.to ? tail.to : base.to,
    series: base.series.map((s, k) => {
      const t = tail.series[k];
      if (!t || t.error || t.points.length === 0) return s;
      const at = new Map(t.points.map((p) => [Date.parse(p.ts), p]));
      const seen = new Set<number>();
      const own = s.points.map((p) => {
        const ms = Date.parse(p.ts);
        seen.add(ms);
        return at.get(ms) ?? p;
      });
      const added = t.points.filter((p) => !seen.has(Date.parse(p.ts)));
      return {
        ...s,
        points: [...own, ...added].sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts)),
      };
    }),
  };
}

/**
 * Trend batch with live mode (T4). Live and `paused` false: a range of 6 h or less reads the window once and then
 * appends the new ticks every LIVE_MS from a short read that starts at the last point; a longer range re-reads the
 * window every LIVE_MS. `paused` (the user zoomed the chart) stops both, so the view stays where the user put it.
 * Not live: one read.
 */
export function useLiveTrendBatch(
  series: string,
  from: number,
  to: number,
  opts: { live: boolean; paused?: boolean; enabled?: boolean; maxPoints?: number },
) {
  const append = opts.live && appendsTicks(from, to);
  const running = opts.live && !opts.paused;
  const base = useTrendBatch(series, from, to, {
    live: running && !append,
    ...(opts.enabled === undefined ? {} : { enabled: opts.enabled }),
    ...(opts.maxPoints === undefined ? {} : { maxPoints: opts.maxPoints }),
  });
  // The tail starts at the oldest "last point" of the series, so a series that lags behind is back-filled; a series
  // with no point yet (or no window read yet) makes it start at the window start.
  const tailFrom = useMemo(() => {
    const list = base.data?.series ?? [];
    if (list.length === 0) return from;
    let min = Infinity;
    for (const s of list) {
      let last = 0;
      for (const p of s.points) last = Math.max(last, Date.parse(p.ts));
      if (last === 0) return from;
      min = Math.min(min, last);
    }
    return Math.max(from, min);
  }, [base.data, from]);
  const tail = useTrendBatch(series, tailFrom, to, {
    live: running,
    enabled: append && base.data !== undefined && (opts.enabled ?? true),
    maxPoints: 600,
  });
  const data = useMemo(
    () => (append && base.data ? mergeTicks(base.data, tail.data) : base.data),
    [append, base.data, tail.data],
  );
  return { ...base, data };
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
  /** Error code per series (`no_total_meter`, `several_main_meters`, `no_single_main_meter`, `main_meter_off`, `not_found`), null when it answered. */
  errors: Array<
    | 'not_found'
    | 'no_total_meter'
    | 'several_main_meters'
    | 'no_single_main_meter'
    | 'main_meter_off'
    | null
  >;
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

const WAY = 'open + New trend and choose';

/** Why a node has no single line although a meter is configured for it. By `/trends` error code. */
export const NO_SINGLE_LINE: Partial<Record<string, string>> = {
  several_main_meters: `several main meters, so there is no single line. To see one of them, ${WAY} the meter.`,
  no_single_main_meter: `no one meter measures all of it, so there is no single line. To see one meter, ${WAY} it.`,
  main_meter_off: 'a main meter is switched off or retired, so there is no single line.',
};

/** Text for a trend with nothing to draw: why it has no single line, no total meter, or just no data in the period. */
export function emptyMessage(a: Pick<Aligned, 'errors'>): string {
  const some = a.errors.length > 0;
  // beside a main meter that is off, a sum with nothing left to add says "no total meter": the reason is the meter
  const off =
    a.errors.includes('main_meter_off') &&
    a.errors.every((e) => e === 'main_meter_off' || e === 'no_total_meter');
  const first = off ? 'main_meter_off' : a.errors[0];
  const why = first ? NO_SINGLE_LINE[first] : undefined;
  if (why && (off || a.errors.every((e) => e === first)))
    return why.charAt(0).toUpperCase() + why.slice(1);
  return some && a.errors.every((e) => e === 'no_total_meter')
    ? 'No site total meter configured'
    : 'No data in this period.';
}
