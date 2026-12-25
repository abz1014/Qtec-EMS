import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  DEFAULT_CALENDAR_RULE,
  SITE_TIMEZONE,
  type CalendarRule,
  type PeriodCut,
} from '@qtech-ems/contracts';
import { useActiveSite } from '@/shared/site';
import { api } from './client';

export const queryKeys = {
  overview: ['overview'] as const,
  devices: ['devices'] as const,
  device: (id: string) => ['device', id] as const,
  deviceLatest: (id: string) => ['device', id, 'latest'] as const,
  deviceTags: (id: string) => ['device', id, 'tags'] as const,
  trend: (id: string, key: string, range: string) => ['device', id, 'trend', key, range] as const,
};

export const productionCalendarKey = (siteId: string | null) =>
  ['production-calendar', siteId] as const;

/** The active site's production calendar (F-1): the day start and shifts, effective-dated. */
export function useProductionCalendar(enabled = true) {
  const { siteId } = useActiveSite(enabled);
  return useQuery({
    queryKey: productionCalendarKey(siteId ?? null),
    queryFn: ({ signal }) => api.productionCalendar(siteId as string, signal),
    enabled: !!siteId && enabled,
    staleTime: 60_000,
    retry: false,
  });
}

/** One array for every render, so what is built from the rules stays the same object. */
const DEFAULT_RULES: CalendarRule[] = [DEFAULT_CALENDAR_RULE];

/**
 * What the production day is cut with: the site's rules and zone once loaded, the built-in default (06:00, A/B/C,
 * Asia/Karachi) while loading or when the calendar cannot be read. `settled` is false only while it is loading.
 */
export function useCalendarCut(enabled = true): {
  rules: CalendarRule[];
  timeZone: string;
  weekStartDay: number;
  settled: boolean;
} {
  const q = useProductionCalendar(enabled);
  const site = useActiveSite(enabled);
  return {
    rules: q.data?.rules ?? DEFAULT_RULES,
    timeZone: q.data?.timeZone ?? SITE_TIMEZONE,
    weekStartDay: q.data?.weekStartDay ?? 1,
    // not settled while the sites list or the calendar is still loading
    settled: !q.isLoading && !site.isLoading,
  };
}

/** The site's production calendar as the period presets cut with it (one object while the calendar is unchanged). */
export function usePeriodCut(enabled = true): PeriodCut {
  const { rules, timeZone, weekStartDay } = useCalendarCut(enabled);
  return useMemo(() => ({ rules, timeZone, weekStartDay }), [rules, timeZone, weekStartDay]);
}

const DAY_MS = 86_400_000;

/** Data health over the last 24 h, refreshed every 60 s (the API caches for 60 s too). */
export function useDataHealth() {
  return useQuery({
    queryKey: ['data-health', '24h'] as const,
    queryFn: ({ signal }) => {
      const to = new Date();
      return api.dataHealth(
        { from: new Date(to.getTime() - DAY_MS).toISOString(), to: to.toISOString() },
        signal,
      );
    },
    refetchInterval: 60_000,
    staleTime: 30_000,
  });
}

export * from './pageQueries';
