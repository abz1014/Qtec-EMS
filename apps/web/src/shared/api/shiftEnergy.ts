import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  COVERAGE_LOSS_MIN,
  ENERGY_SETTLE_MIN,
  needsSubHourData,
  shiftAt,
} from '@qtech-ems/contracts';
import { sitesKey, useActiveSite } from '@/shared/site';
import { api } from './client';
import { productionCalendarKey } from './queries';

// Energy of the running shift per meter, for the meter faceplate. Import it only from diagram pages (bundle budget).

const HOUR_MS = 3_600_000;
const REFETCH_MS = 60_000;
/** Shift times changed in Setup on another PC reach an open page this often. */
const CALENDAR_REFETCH_MS = 5 * 60_000;
/** A read that has not answered by then is given up, so that the next one can start. */
const TIME_LIMIT_MS = 30_000;
/** An answer that arrived longer ago than this is no longer shown. */
const MAX_AGE_MS = 3 * 60_000;
const AGE_CHECK_MS = 10_000;
/** "Partial" needs more than this much time missing, besides the share (`COVERAGE_LOSS_MIN`). */
const PARTIAL_MISSING_MS = 6 * 60_000;

export interface ShiftEnergyMeter {
  kwh: number | null;
  /** Share (0..1) of the judged time of the shift with data; null while no hour of the shift can be judged yet. */
  coverage: number | null;
  /** More than 6 minutes and more than 5 % of the judged time are missing. */
  partial: boolean;
}

export interface ShiftEnergy {
  /** The running shift (instants in ms); null until the site's calendar is read. */
  shift: { name: string; start: number; end: number } | null;
  /** Empty unless `state` is "ready". A meter without an energy counter has no entry. */
  byDevice: ReadonlyMap<string, ShiftEnergyMeter>;
  /** "half_hour": the production day does not fall on whole hours, so the hourly data cannot give a figure. */
  state: 'loading' | 'ready' | 'error' | 'half_hour';
}

const NONE: ReadonlyMap<string, ShiftEnergyMeter> = new Map();

/**
 * The server judges `coverage` over the whole hours that have settled (`coverageShare`), so the missing time is
 * counted over the same span, as it stood when the answer arrived.
 */
export function isShiftPartial(coverage: number | null, start: number, readAt: number): boolean {
  if (coverage === null || coverage >= COVERAGE_LOSS_MIN) return false;
  const judged = Math.floor((readAt - ENERGY_SETTLE_MIN * 60_000) / HOUR_MS) * HOUR_MS - start;
  return Math.round((1 - coverage) * judged) > PARTIAL_MISSING_MS;
}

/** Runs a read with a time limit, also ended when the query itself is cancelled. */
async function inTime<T>(signal: AbortSignal, read: (s: AbortSignal) => Promise<T>): Promise<T> {
  const limit = new AbortController();
  const stop = () => limit.abort();
  const timer = setTimeout(stop, TIME_LIMIT_MS);
  signal.addEventListener('abort', stop);
  try {
    return await read(limit.signal);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}

/**
 * True once the answer that arrived at `arrivedAt` (this PC's clock, as is "now": the server's plays no part) is too
 * old to show. Looked at again on a timer, because without an answer nothing else draws the page.
 */
function useTooOld(arrivedAt: number): boolean {
  // a clock set back counts as too old as well: the age cannot be told
  const tooOld = () => arrivedAt > 0 && Math.abs(Date.now() - arrivedAt) > MAX_AGE_MS;
  const [, redraw] = useState(0);
  useEffect(() => {
    const t = setInterval(() => {
      if (tooOld()) redraw(arrivedAt);
    }, AGE_CHECK_MS);
    return () => clearInterval(t);
    // `tooOld` reads nothing but `arrivedAt`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [arrivedAt]);
  return tooOld();
}

/**
 * "This shift" energy of every meter of the site, read again every minute. `now` picks the shift, so the caller
 * moves it on (every 30 s is enough). A new shift is a new request and shows nothing of the old one.
 */
export function useShiftEnergy(now: number): ShiftEnergy {
  const { siteId } = useActiveSite();
  // the same list as `useActiveSite` reads; asked again from here only while it has never been read
  const sites = useQuery({
    queryKey: sitesKey,
    queryFn: ({ signal }) => api.sites(signal),
    staleTime: 5 * 60_000,
    refetchInterval: (query) => (query.state.data ? false : REFETCH_MS),
  });
  // a later read that fails leaves the list in memory, and the figures with it
  const noSites = !sites.data && sites.errorUpdateCount > 0;
  // the calendar is read here as well: the shared read never repeats, and stands in the built-in shifts on failure
  const calendar = useQuery({
    queryKey: productionCalendarKey(siteId ?? null),
    queryFn: ({ signal }) => inTime(signal, (s) => api.productionCalendar(siteId!, s)),
    enabled: !!siteId,
    staleTime: 60_000,
    retry: false,
    refetchInterval: (query) => (query.state.data ? CALENDAR_REFETCH_MS : REFETCH_MS),
    refetchOnWindowFocus: true,
  });
  // never read and failed: no shift of ours may stand in for the site's (also while it is asked again)
  const noCalendar = !calendar.data && calendar.errorUpdateCount > 0;
  const cut = calendar.data;
  const running = cut ? shiftAt(cut.rules, cut.timeZone, now) : null;
  const shift = running
    ? { name: running.shift.name, start: running.shift.start, end: running.shift.end }
    : null;
  const halfHour =
    cut && running ? needsSubHourData(cut.rules, cut.timeZone, running.day.label) : false;

  const q = useQuery({
    queryKey: ['shift-energy', siteId, shift?.start, shift?.end] as const,
    queryFn: ({ signal }) =>
      inTime(signal, (s) =>
        api.nodeEnergy(
          {
            siteId: siteId!,
            tagKey: 'e_act_del',
            from: new Date(shift!.start).toISOString(),
            to: new Date(shift!.end).toISOString(),
            grain: 'hour',
          },
          s,
        ),
      ),
    enabled: !!siteId && !!shift && !halfHour,
    refetchInterval: REFETCH_MS,
    refetchOnWindowFocus: true,
    // no placeholderData: the last shift's figures must never stand under the new shift's name
  });
  const tooOld = useTooOld(q.dataUpdatedAt);
  const start = shift?.start;
  const read = useMemo(() => {
    if (!q.data || start === undefined) return NONE;
    return new Map(
      q.data.devices.map((d) => {
        const coverage = d.coverage ?? null;
        const partial = isShiftPartial(coverage, start, q.dataUpdatedAt);
        return [d.deviceId, { kwh: d.total, coverage, partial }] as const;
      }),
    );
  }, [q.data, q.dataUpdatedAt, start]);

  if (halfHour) return { shift, byDevice: NONE, state: 'half_hour' };
  // the answer left in memory from an earlier visit of the page: not shown, and no error before the first new one
  if (tooOld && !q.isFetchedAfterMount) return { shift, byDevice: NONE, state: 'loading' };
  // a failed read again keeps the old answer in the cache: it is not shown
  if (noCalendar || noSites || q.isError || tooOld)
    return { shift, byDevice: NONE, state: 'error' };
  if (!shift || !q.data) return { shift, byDevice: NONE, state: 'loading' };
  return { shift, byDevice: read, state: 'ready' };
}
