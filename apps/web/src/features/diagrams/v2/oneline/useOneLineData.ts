import { useEffect, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { WeatherDto } from '@qtech-ems/contracts';
import { request } from '@/shared/api/client';
import { useActiveAlarms, useAlarmHistory, useOverview } from '@/shared/api/queries';
import { indexHierarchy, useHierarchy } from '@/shared/hierarchy';
import { mergeLiveOverview } from '@/shared/live/meterRows';
import { useLiveStore } from '@/shared/live/store';
import { useOverviewRefetchMs } from '@/shared/live/useLive';
import { useActiveSite } from '@/shared/site';
import { layoutOneLine } from './layout';
import { liveMapOf, meterBadgesAd3, sortVoltageAlarms, withoutRetired } from './model';

const WEATHER_STALE_MS = 5 * 60_000;
/** Pages of 50 read per alarm list (300 alarms); beyond that the oldest are left out. */
export const MAX_ALARM_PAGES = 6;

/** GET /weather; the temperature beside the utility shows only when a location is set and the feed is online (DEV-011). */
export function useWeatherTemp(): number | null {
  const q = useQuery({
    queryKey: ['weather'] as const,
    queryFn: ({ signal }) => request<WeatherDto>('/weather', undefined, { signal }),
    staleTime: WEATHER_STALE_MS,
    refetchInterval: WEATHER_STALE_MS,
    retry: false,
  });
  const w = q.data;
  return w && w.configured && w.online && w.tempC !== null ? w.tempC : null;
}

export function usePagesUpTo(
  q: {
    hasNextPage: boolean;
    isFetchingNextPage: boolean;
    fetchNextPage: () => unknown;
    data?: { pages: unknown[] };
  },
  cap: number,
): void {
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = q;
  const pages = q.data?.pages.length ?? 0;
  useEffect(() => {
    if (import.meta.env.DEV && hasNextPage && pages >= cap)
      console.warn(
        `one-line diagram: alarm list capped at ${cap} pages; older alarms are not read`,
      );
  }, [hasNextPage, pages, cap]);
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && pages < cap) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage, pages, cap]);
}

/** Everything the one-line diagram reads: layout, live values, alarm badges (AD-B3), voltage alarms, temperature. */
export function useOneLineData() {
  const hierarchy = useHierarchy();
  const { siteId } = useActiveSite();
  const overview = useOverview({ refetchMs: useOverviewRefetchMs() });
  const liveDevices = useLiveStore((s) => s.devices);
  const active = useActiveAlarms(siteId);
  const unacked = useAlarmHistory(
    { siteId, state: 'cleared', acknowledged: false },
    { refetchMs: 15_000 },
  );
  const voltage = useAlarmHistory({ siteId, kind: 'voltage_ln' }, { refetchMs: 30_000 });
  const tempC = useWeatherTemp();

  // read the remaining pages of both lists (bounded): the navigator counts every voltage alarm and the badges
  // must see every unacknowledged one
  usePagesUpTo(voltage, MAX_ALARM_PAGES);
  usePagesUpTo(unacked, MAX_ALARM_PAGES);

  const model = useMemo(
    () => (hierarchy.data ? layoutOneLine(hierarchy.data) : null),
    [hierarchy.data],
  );
  const live = useMemo(
    () => liveMapOf(overview.data ? mergeLiveOverview(overview.data, liveDevices) : undefined),
    [overview.data, liveDevices],
  );
  const badges = useMemo(
    () =>
      meterBadgesAd3([
        ...(active.data?.items ?? []),
        ...(unacked.data?.pages.flatMap((p) => p.items) ?? []),
      ]),
    [active.data, unacked.data],
  );
  const voltageAlarms = useMemo(
    () =>
      sortVoltageAlarms(
        withoutRetired(
          voltage.data?.pages.flatMap((p) => p.items) ?? [],
          hierarchy.data ? indexHierarchy(hierarchy.data).retiredDeviceIds : new Set(),
        ),
      ),
    [voltage.data, hierarchy.data],
  );
  const names = useMemo(() => {
    const m = new Map<string, string>();
    for (const n of hierarchy.data?.nodes ?? []) if (n.deviceId) m.set(n.deviceId, n.name);
    return m;
  }, [hierarchy.data]);

  return {
    model,
    live,
    badges,
    voltageAlarms,
    names,
    tempC,
    loading: hierarchy.isLoading,
    error: hierarchy.isError,
    refetch: hierarchy.refetch,
  };
}
