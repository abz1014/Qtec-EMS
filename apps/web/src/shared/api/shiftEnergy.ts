import { useQuery } from '@tanstack/react-query';
import {
  COVERAGE_LOSS_MIN,
  ENERGY_SETTLE_MIN,
  needsSubHourData,
  shiftAt,
} from '@qtech-ems/contracts';
import { useActiveSite, useSites } from '@/shared/site';
import { api } from './client';
import { useCalendarCut } from './queries';

// Energy of the running shift per meter, for the meter faceplate. Import it only from diagram pages (bundle budget).

const HOUR_MS = 3_600_000;
const REFETCH_MS = 60_000;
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
  return (1 - coverage) * judged > PARTIAL_MISSING_MS;
}

/**
 * "This shift" energy of every meter of the site, read again every minute. `now` picks the shift, so the caller
 * moves it on (every 30 s is enough). A new shift is a new request and shows nothing of the old one.
 */
export function useShiftEnergy(now: number): ShiftEnergy {
  const { siteId } = useActiveSite();
  const sitesFailed = useSites().isError;
  const cut = useCalendarCut();
  const running = cut.settled ? shiftAt(cut.rules, cut.timeZone, now) : null;
  const shift = running
    ? { name: running.shift.name, start: running.shift.start, end: running.shift.end }
    : null;
  const halfHour = running ? needsSubHourData(cut.rules, cut.timeZone, running.day.label) : false;

  const q = useQuery({
    queryKey: ['shift-energy', siteId, shift?.start, shift?.end] as const,
    queryFn: ({ signal }) =>
      api.nodeEnergy(
        {
          siteId: siteId!,
          tagKey: 'e_act_del',
          from: new Date(shift!.start).toISOString(),
          to: new Date(shift!.end).toISOString(),
          grain: 'hour',
        },
        signal,
      ),
    enabled: !!siteId && !!shift && !halfHour,
    refetchInterval: REFETCH_MS,
    // no placeholderData: the last shift's figures must never stand under the new shift's name
  });

  if (halfHour) return { shift, byDevice: NONE, state: 'half_hour' };
  // a failed read again keeps the old answer in the cache: it is not shown
  if (q.isError || sitesFailed) return { shift, byDevice: NONE, state: 'error' };
  if (!shift || !q.data) return { shift, byDevice: NONE, state: 'loading' };
  const byDevice = new Map(
    q.data.devices.map((d) => {
      const coverage = d.coverage ?? null;
      const partial = isShiftPartial(coverage, shift.start, q.dataUpdatedAt);
      return [d.deviceId, { kwh: d.total, coverage, partial }] as const;
    }),
  );
  return { shift, byDevice, state: 'ready' };
}
