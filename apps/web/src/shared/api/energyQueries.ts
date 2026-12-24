import { useCallback } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  periodNeedsSubHourData,
  rebucketManyToProductionPeriods,
  startsProductionDay,
  type PeriodCut,
} from '@qtech-ems/contracts';
import { api } from './client';
import { energyRefetchMs, toEnergy } from './queries';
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
  opts: { refetchMs?: number | false } = {},
) {
  const days = p !== null && readsProductionDays(p);
  const months = p !== null && readsProductionMonths(p);
  const hours = days || months;
  const blocked = p !== null && productionDaysBlocked(p);
  const cut = p?.cut ?? null;
  const select = useCallback(
    (d: NodeEnergy) => (hours && cut ? withProductionDays(d, cut, months ? 'month' : 'day') : d),
    [hours, months, cut],
  );
  return useQuery({
    queryKey: [
      'node-energy',
      'all',
      p === null
        ? null
        : { ...p, cut: undefined, productionMonths: undefined, grain: hours ? 'hour' : p.grain },
    ] as const,
    queryFn: ({ signal }) => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { cut: _cut, productionMonths: _pm, ...rest } = p as NodeEnergyParams;
      return api.nodeEnergy(hours ? { ...rest, grain: 'hour' } : rest, signal);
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
    ] as const,
    queryFn: ({ signal }) =>
      api.nodeEnergy(
        { deviceId: ids, tagKey: p.tagKey, from: p.from, to: p.to, grain: days ? 'hour' : p.grain },
        signal,
      ),
    select,
    enabled: ids.length > 0 && !blocked,
    placeholderData: keepPreviousData,
    refetchInterval: energyRefetchMs(p.to, opts.refetchMs),
  });
}
