import { useEffect, useMemo } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { WeatherDto } from '@qtech-ems/contracts';
import { request } from '@/shared/api/client';
import { useAlarmHistory, useAlarmListPoll, useOverview } from '@/shared/api/queries';
import { alarmsV2Api } from '@/features/alarms/v2/api';
import { ALARM_QUERY_PREFIX } from '@/shared/alarms/frames';
import { ALARM_POLL_FALLBACK_MS } from '@/shared/alarms/store';
import { indexHierarchy, useHierarchy } from '@/shared/hierarchy';
import { mergeLiveOverview } from '@/shared/live/meterRows';
import { useLiveStore } from '@/shared/live/store';
import { useLiveStatus, useOverviewRefetchMs } from '@/shared/live/useLive';
import { useActiveSite } from '@/shared/site';
import { layoutOneLine } from './layout';
import {
  liveMapOf,
  meterBadgesAd3,
  shelvedByMeter,
  sortVoltageAlarms,
  withoutRetired,
} from './model';

const WEATHER_STALE_MS = 5 * 60_000;
/**
 * Pages read per alarm list: 6 of 100 for each badge list (600 alarms), 6 of 50 for the voltage alarms (300);
 * beyond that the oldest are left out.
 */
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
    isFetching?: boolean;
    isError?: boolean;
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
  const { isFetching = false, isError = false } = q;
  useEffect(() => {
    // not while the list is read again: asking for the next page then would cancel that read
    if (!hasNextPage || isFetchingNextPage || isFetching || pages >= cap) return;
    // after a failure the next try waits as long as a poll does
    if (!isError) {
      void fetchNextPage();
      return;
    }
    const t = window.setTimeout(() => void fetchNextPage(), ALARM_POLL_FALLBACK_MS);
    return () => window.clearTimeout(t);
  }, [hasNextPage, isFetchingNextPage, isFetching, isError, fetchNextPage, pages, cap]);
}

/**
 * One view of `GET /alarms` for the badges. It holds every alarm kind, unlike `/alarms/active` and
 * `/alarms/history`. `info` alarms are never counted, so they are not asked for and take no room in the pages.
 * The key starts with the alarm prefix, so a live alarm message reads the list again.
 */
function useBadgeAlarms(
  view: 'active' | 'unacked',
  siteId: string | undefined,
  refetchInterval: number | false,
) {
  const q = useInfiniteQuery({
    queryKey: [...ALARM_QUERY_PREFIX, 'oneline', view, siteId ?? null] as const,
    initialPageParam: undefined as string | undefined,
    // no abort signal, as on the Alarms pages: a request left behind finishes into the cache (X3Q-P3-04)
    queryFn: ({ pageParam }) =>
      alarmsV2Api.list({
        siteId,
        view,
        priority: 'high,medium,low',
        // shelved alarms are not counted, but the hover box of a meter says that there are some
        shelved: 'include',
        limit: 100,
        cursor: pageParam,
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval,
    enabled: siteId !== undefined,
  });
  usePagesUpTo(q, MAX_ALARM_PAGES);
  return q.data;
}

/** Everything the one-line diagram reads: layout, live values, alarm badges (AD-B3), voltage alarms, temperature. */
export function useOneLineData() {
  const hierarchy = useHierarchy();
  const { siteId } = useActiveSite();
  const overview = useOverview({ refetchMs: useOverviewRefetchMs() });
  const liveDevices = useLiveStore((s) => s.devices);
  const active = useBadgeAlarms('active', siteId, useAlarmListPoll());
  const unacked = useBadgeAlarms('unacked', siteId, 15_000);
  const voltage = useAlarmHistory({ siteId, kind: 'voltage_ln' }, { refetchMs: 30_000 });
  const tempC = useWeatherTemp();

  // read the remaining pages (bounded): the navigator counts every voltage alarm
  usePagesUpTo(voltage, MAX_ALARM_PAGES);

  const model = useMemo(
    () => (hierarchy.data ? layoutOneLine(hierarchy.data) : null),
    [hierarchy.data],
  );
  const live = useMemo(
    () => liveMapOf(overview.data ? mergeLiveOverview(overview.data, liveDevices) : undefined),
    [overview.data, liveDevices],
  );
  const listed = useMemo(
    () => [
      ...(active?.pages.flatMap((p) => p.items) ?? []),
      ...(unacked?.pages.flatMap((p) => p.items) ?? []),
    ],
    [active, unacked],
  );
  const badges = useMemo(() => meterBadgesAd3(listed), [listed]);
  const shelved = useMemo(() => shelvedByMeter(listed), [listed]);
  const stream = useLiveStatus();
  // no live stream and the last poll failed too: what is on screen is not current
  const screenStale = stream === 'down' && overview.isError;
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
    shelved,
    screenStale,
    siteId,
    voltageAlarms,
    names,
    tempC,
    loading: hierarchy.isLoading,
    error: hierarchy.isError,
    refetch: hierarchy.refetch,
  };
}
