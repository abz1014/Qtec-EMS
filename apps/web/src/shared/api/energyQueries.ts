import { useCallback } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  periodNeedsSubHourData,
  productionMonthAt,
  productionMonthsBetween,
  rebucketManyToProductionPeriods,
  siteParts,
  sumToBucket,
  windowOnProductionDay,
  type EnergyBucket,
  type PeriodCut,
} from '@qtech-ems/contracts';
import { api } from './client';
import { energyRefetchMs, hourReadFrom, isLongRange, toEnergy } from './queries';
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
   * Set on a period cut on the production day (F-1b). A "day" bucket is then a production day, summed from its hours
   * by the server. Ignored for other grains. A day that does not start on a whole hour has no figure (nothing is
   * requested).
   */
  cut?: PeriodCut | null;
}

/** The longest span summed per production day (the API refuses more: 92 days). */
const MAX_PRODUCTION_DAY_MS = 92 * 86_400_000;

/** The longest span read as hours, for production months (the API refuses more: 62 days). */
const MAX_HOUR_READ_MS = 62 * 86_400_000;

/** True when a day-grain request asks the server for production days. */
export function readsProductionDays(p: {
  grain: EnergyGrain;
  from: string;
  to: string;
  cut?: PeriodCut | null;
}) {
  const span = Date.parse(p.to) - Date.parse(p.from);
  return !!p.cut && p.grain === 'day' && span > 0 && span <= MAX_PRODUCTION_DAY_MS;
}

/** The query parameter that asks for production days. */
export const productionDayParam = (days: boolean): { dayCut?: 'production' } =>
  days ? { dayCut: 'production' } : {};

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
  return (
    !!cut && windowOnProductionDay(cut, fromMs, toMs) && periodNeedsSubHourData(cut, fromMs, toMs)
  );
}

/** True when a month-grain request is read as hours and added up per production month (reports). */
function readsProductionMonths(p: NodeEnergyParams) {
  const span = Date.parse(p.to) - Date.parse(p.from);
  return (
    !!p.cut && !!p.productionMonths && p.grain === 'month' && span > 0 && span <= MAX_HOUR_READ_MS
  );
}

function productionDaysBlocked(p: { from: string; to: string; cut?: PeriodCut | null }) {
  return productionRangeBlocked(p.cut, Date.parse(p.from), Date.parse(p.to));
}

/**
 * True when a month-grain request over production months is longer than hours can be read for ("This year", "Last
 * 12 months"): the window starts where a production month starts. The service cuts months at midnight, so each
 * production month is asked for on its own.
 */
export function readsMonthByMonth(p: {
  grain: EnergyGrain;
  from: string;
  to: string;
  cut?: PeriodCut | null;
}): boolean {
  if (!p.cut || p.grain !== 'month') return false;
  const t = Date.parse(p.from);
  return (
    productionMonthAt(p.cut.rules, p.cut.timeZone, t).start === t &&
    windowOnProductionDay(p.cut, t, Date.parse(p.to))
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
  const months = productionMonthsBetween(cut, Date.parse(from), end).filter((m) => m.start <= now);
  const [whole, ...reads] = await Promise.all([
    read(from, to),
    ...months.map((m) =>
      read(new Date(m.start).toISOString(), new Date(Math.min(m.end, end)).toISOString()),
    ),
  ]);
  return {
    ...whole,
    devices: whole.devices.map((d) => ({
      ...d,
      series: months.flatMap((m, i): EnergyBucket[] => {
        const rows = reads[i]!.devices.find((x) => x.deviceId === d.deviceId)?.series ?? [];
        const calendar = calendarMonths(m.start, Math.min(m.end, end, now));
        const bucket = sumToBucket(rows, m.start, calendar);
        return bucket ? [bucket] : [];
      }),
    })),
  };
}

export function withProductionDays(
  d: NodeEnergy,
  cut: PeriodCut,
  unit: 'day' | 'month' = 'day',
): NodeEnergy {
  const series = rebucketManyToProductionPeriods(
    d.devices.map((x) => x.series),
    cut,
    unit,
  );
  return { ...d, grain: unit, devices: d.devices.map((x, i) => ({ ...x, series: series[i]! })) };
}

export interface NodeEnergyParams {
  siteId?: string;
  tagKey: string;
  from: string;
  to: string;
  grain: EnergyGrain;
  /** See `EnergyParams.cut`. */
  cut?: PeriodCut | null;
  /** With `cut` and grain "month": the months are production months, read as hours (reports, F-1c). */
  productionMonths?: boolean;
}

/**
 * Energy per hierarchy node AND per device over a range: the one source every page reads (the
 * Energy page for nodes; everything else through useEnergy / useTodayEnergy). The Total meter is a
 * reference there, never added to its own children.
 */
export function useNodeEnergy(
  p: NodeEnergyParams | null,
  opts: { refetchMs?: number | false; long?: boolean } = {},
) {
  const days = p !== null && readsProductionDays(p);
  const months = p !== null && readsProductionMonths(p);
  // over 62 days the hours cannot be read in one go (reports stay on midnight there)
  const monthly = p !== null && !months && readsMonthByMonth(p);
  const blocked = p !== null && productionDaysBlocked(p);
  const cut = p?.cut ?? null;
  const select = useCallback(
    (d: NodeEnergy) => (months && cut ? withProductionDays(d, cut, 'month') : d),
    [months, cut],
  );
  return useQuery({
    queryKey: [
      'node-energy',
      'all',
      p === null
        ? null
        : {
            ...p,
            cut: undefined,
            productionMonths: undefined,
            ...productionDayParam(days),
            ...(months ? { grain: 'hour' as const } : {}),
          },
      ...(monthly ? ['production-months'] : []),
    ] as const,
    queryFn: ({ signal }) => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { cut: _cut, productionMonths: _pm, ...rest } = p as NodeEnergyParams;
      if (monthly)
        return fetchProductionMonths(
          (from, to) => api.nodeEnergy({ ...rest, from, to }, signal),
          rest.from,
          rest.to,
          cut!,
        );
      return api.nodeEnergy(
        {
          ...rest,
          from: hourReadFrom(rest.from),
          ...productionDayParam(days),
          ...(months ? { grain: 'hour' as const } : {}),
        },
        signal,
      );
    },
    select,
    enabled: p !== null && !blocked,
    placeholderData: keepPreviousData,
    refetchInterval:
      p === null
        ? false
        : energyRefetchMs(p.to, opts.refetchMs, Date.now(), opts.long ?? isLongRange(p.from, p.to)),
  });
}

/** Device-only view of the same service, as bucket series. Keeps the previous chart on screen while a new range loads. */
export function useEnergy(p: EnergyParams, opts: { refetchMs?: number | false } = {}) {
  const ids = [...p.deviceIds].sort();
  const days = readsProductionDays(p);
  const monthly = readsMonthByMonth(p);
  const blocked = productionDaysBlocked(p);
  return useQuery({
    queryKey: [
      'node-energy',
      'devices',
      ids,
      p.tagKey,
      p.from,
      p.to,
      p.grain,
      days,
      ...(monthly ? ['production-months'] : []),
    ] as const,
    queryFn: ({ signal }) => {
      const read = (from: string, to: string) =>
        api.nodeEnergy(
          {
            deviceId: ids,
            tagKey: p.tagKey,
            from,
            to,
            grain: p.grain,
            ...productionDayParam(days),
          },
          signal,
        );
      return monthly
        ? fetchProductionMonths(read, p.from, p.to, p.cut!)
        : read(hourReadFrom(p.from), p.to);
    },
    select: toEnergy as (d: NodeEnergy) => ReturnType<typeof toEnergy>,
    enabled: ids.length > 0 && !blocked,
    placeholderData: keepPreviousData,
    refetchInterval: energyRefetchMs(p.to, opts.refetchMs, Date.now(), isLongRange(p.from, p.to)),
  });
}
