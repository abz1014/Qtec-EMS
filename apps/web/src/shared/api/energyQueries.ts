import { useCallback } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  periodNeedsSubHourData,
  productionBucketStarts,
  productionMonthAt,
  rebucketManyToProductionDays,
  siteParts,
  startsProductionDay,
  sumToBucket,
  type EnergyBucket,
  type PeriodCut,
} from '@qtech-ems/contracts';
import { api } from './client';
import { energyRefetchMs, hourReadFrom, toEnergy } from './queries';
import type { EnergyGrain, NodeEnergy } from './types';

// Energy reads on the production day (F-1b). In a module of its own so the entry chunk, which loads
// `queries.ts` for the shell, does not carry the production-day period code (build budget).

export interface EnergyParams {
  deviceIds: string[];
  tagKey: string;
  from: string;
  to: string;
  grain: EnergyGrain;
  /**
   * Set on a period cut on the production day (F-1b). A "day" bucket is then a production day: the hours are read and
   * added up per production day. Ignored for other grains. A day that does not start on a whole hour has no
   * figure (nothing is requested).
   */
  cut?: PeriodCut | null;
}

/** The longest span read as hours (the API refuses more: 62 days). */
const MAX_HOUR_READ_MS = 62 * 86_400_000;

/** True when a day-grain request is read as hours and added up per production day. */
export function readsProductionDays(p: {
  grain: EnergyGrain;
  from: string;
  to: string;
  cut?: PeriodCut | null;
}) {
  const span = Date.parse(p.to) - Date.parse(p.from);
  return !!p.cut && p.grain === 'day' && span > 0 && span <= MAX_HOUR_READ_MS;
}

/**
 * A window cut on the production day (it starts on a production day start) cannot be built when a day starts on a
 * half hour: the hourly roll-ups cannot split it. Such a window shows no figure rather than an approximation
 * (the F-1a rule), at every grain.
 */
export function productionRangeBlocked(
  cut: PeriodCut | null | undefined,
  fromMs: number,
  toMs: number,
): boolean {
  return !!cut && startsProductionDay(cut, fromMs) && periodNeedsSubHourData(cut, fromMs, toMs);
}

function productionDaysBlocked(p: { from: string; to: string; cut?: PeriodCut | null }) {
  return productionRangeBlocked(p.cut, Date.parse(p.from), Date.parse(p.to));
}

/**
 * True when a month-grain request is for production months ("This year", "Last 12 months"): the window starts
 * where a production month starts. The service cuts months at midnight, so each month is asked for on its own.
 */
export function readsProductionMonths(p: {
  grain: EnergyGrain;
  from: string;
  cut?: PeriodCut | null;
}): boolean {
  if (!p.cut || p.grain !== 'month') return false;
  const t = Date.parse(p.from);
  return (
    startsProductionDay(p.cut, t) && productionMonthAt(p.cut.rules, p.cut.timeZone, t).start === t
  );
}

/** How many calendar months [from, to) touches, in site time. */
function calendarMonths(from: number, to: number): number {
  const a = siteParts(from);
  const b = siteParts(to - 1);
  return (b.y - a.y) * 12 + b.m - a.m + 1;
}

/**
 * The whole window as asked (totals, nodes and coverage are exact there: the database clips to the window), with
 * each device's series replaced by one bucket per production month, read month by month.
 */
async function fetchProductionMonths(
  read: (from: string, to: string) => Promise<NodeEnergy>,
  from: string,
  to: string,
  cut: PeriodCut,
): Promise<NodeEnergy> {
  const end = Date.parse(to);
  const now = Date.now();
  const starts = productionBucketStarts(Date.parse(from), end, 'month', cut).filter((s) => s <= now);
  const [whole, ...months] = await Promise.all([
    read(from, to),
    ...starts.map((s) => {
      const next = productionMonthAt(cut.rules, cut.timeZone, s).end;
      return read(new Date(s).toISOString(), new Date(Math.min(next, end)).toISOString());
    }),
  ]);
  return {
    ...whole,
    devices: whole.devices.map((d) => ({
      ...d,
      series: starts.flatMap((s, i): EnergyBucket[] => {
        const next = productionMonthAt(cut.rules, cut.timeZone, s).end;
        const rows = months[i]!.devices.find((x) => x.deviceId === d.deviceId)?.series ?? [];
        const bucket = sumToBucket(rows, s, calendarMonths(s, Math.min(next, end, now)));
        return bucket ? [bucket] : [];
      }),
    })),
  };
}

export function withProductionDays(d: NodeEnergy, cut: PeriodCut): NodeEnergy {
  const series = rebucketManyToProductionDays(
    d.devices.map((x) => x.series),
    cut,
  );
  return { ...d, grain: 'day', devices: d.devices.map((x, i) => ({ ...x, series: series[i]! })) };
}

export interface NodeEnergyParams {
  siteId?: string;
  tagKey: string;
  from: string;
  to: string;
  grain: EnergyGrain;
  /** See `EnergyParams.cut`. */
  cut?: PeriodCut | null;
}

/**
 * Energy per hierarchy node AND per device over a range: the one source every page reads (the
 * Energy page for nodes; everything else through useEnergy / useTodayEnergy). The Total meter is a
 * reference there, never added to its own children.
 */
export function useNodeEnergy(
  p: NodeEnergyParams | null,
  opts: { refetchMs?: number | false } = {},
) {
  const days = p !== null && readsProductionDays(p);
  const months = p !== null && readsProductionMonths(p);
  const blocked = p !== null && productionDaysBlocked(p);
  const cut = p?.cut ?? null;
  const select = useCallback(
    (d: NodeEnergy) => (days && cut ? withProductionDays(d, cut) : d),
    [days, cut],
  );
  return useQuery({
    queryKey: [
      'node-energy',
      'all',
      p === null ? null : { ...p, cut: undefined, grain: days ? 'hour' : p.grain },
      ...(months ? ['production-months'] : []),
    ] as const,
    queryFn: ({ signal }) => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { cut: _cut, ...rest } = p as NodeEnergyParams;
      if (months)
        return fetchProductionMonths(
          (from, to) => api.nodeEnergy({ ...rest, from, to }, signal),
          rest.from,
          rest.to,
          cut!,
        );
      return api.nodeEnergy(
        days
          ? { ...rest, grain: 'hour' }
          : { ...rest, from: hourReadFrom(rest.from, rest.grain) },
        signal,
      );
    },
    select,
    enabled: p !== null && !blocked,
    placeholderData: keepPreviousData,
    refetchInterval: p === null ? false : energyRefetchMs(p.to, opts.refetchMs),
  });
}

/** Device-only view of the same service, as bucket series. Keeps the previous chart on screen while a new range loads. */
export function useEnergy(p: EnergyParams, opts: { refetchMs?: number | false } = {}) {
  const ids = [...p.deviceIds].sort();
  const days = readsProductionDays(p);
  const months = readsProductionMonths(p);
  const blocked = productionDaysBlocked(p);
  const cut = p.cut ?? null;
  const select = useCallback(
    (d: NodeEnergy) => toEnergy(days && cut ? withProductionDays(d, cut) : d),
    [days, cut],
  );
  return useQuery({
    queryKey: [
      'node-energy',
      'devices',
      ids,
      p.tagKey,
      p.from,
      p.to,
      days ? 'hour' : p.grain,
      ...(months ? ['production-months'] : []),
    ] as const,
    queryFn: ({ signal }) => {
      const grain = days ? ('hour' as const) : p.grain;
      const read = (from: string, to: string) =>
        api.nodeEnergy({ deviceId: ids, tagKey: p.tagKey, from, to, grain }, signal);
      return months
        ? fetchProductionMonths(read, p.from, p.to, cut!)
        : read(hourReadFrom(p.from, grain), p.to);
    },
    select,
    enabled: ids.length > 0 && !blocked,
    placeholderData: keepPreviousData,
    refetchInterval: energyRefetchMs(p.to, opts.refetchMs),
  });
}
