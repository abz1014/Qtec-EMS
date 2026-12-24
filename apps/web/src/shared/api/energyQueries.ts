import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { periodNeedsSubHourData, startsProductionDay, type PeriodCut } from '@qtech-ems/contracts';
import { api } from './client';
import { energyRefetchMs, isLongRange, toEnergy } from './queries';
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

/** The longest span summed per production day (the API refuses more: 400 days). */
const MAX_PRODUCTION_DAY_MS = 400 * 86_400_000;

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
  return !!cut && startsProductionDay(cut, fromMs) && periodNeedsSubHourData(cut, fromMs, toMs);
}

function productionDaysBlocked(p: { from: string; to: string; cut?: PeriodCut | null }) {
  return productionRangeBlocked(p.cut, Date.parse(p.from), Date.parse(p.to));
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
  opts: { refetchMs?: number | false; long?: boolean } = {},
) {
  const days = p !== null && readsProductionDays(p);
  const blocked = p !== null && productionDaysBlocked(p);
  return useQuery({
    queryKey: [
      'node-energy',
      'all',
      p === null ? null : { ...p, cut: undefined, ...productionDayParam(days) },
    ] as const,
    queryFn: ({ signal }) => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { cut: _cut, ...rest } = p as NodeEnergyParams;
      return api.nodeEnergy({ ...rest, ...productionDayParam(days) }, signal);
    },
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
  const blocked = productionDaysBlocked(p);
  return useQuery({
    queryKey: ['node-energy', 'devices', ids, p.tagKey, p.from, p.to, p.grain, days] as const,
    queryFn: ({ signal }) =>
      api.nodeEnergy(
        {
          deviceId: ids,
          tagKey: p.tagKey,
          from: p.from,
          to: p.to,
          grain: p.grain,
          ...productionDayParam(days),
        },
        signal,
      ),
    select: toEnergy as (d: NodeEnergy) => ReturnType<typeof toEnergy>,
    enabled: ids.length > 0 && !blocked,
    placeholderData: keepPreviousData,
    refetchInterval: energyRefetchMs(p.to, opts.refetchMs, Date.now(), isLongRange(p.from, p.to)),
  });
}
