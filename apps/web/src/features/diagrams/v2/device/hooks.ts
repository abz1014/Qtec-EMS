import { useEffect, useRef, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { DeviceSettings } from '@qtech-ems/contracts';
import { api, request } from '@/shared/api/client';
import { isLongRange, openRefetchMs, orRetry } from '@/shared/api/queries';
import { useHierarchy } from '@/shared/hierarchy';
import type { Trend } from '@/shared/api/types';

export interface StatEntry {
  key: string;
  unit: string | null;
  min: number | null;
  minAt: string | null;
  max: number | null;
  maxAt: string | null;
  avg: number | null;
  resolution: string;
  error?: 'not_found' | 'not_analog';
}

export interface DeviceStats {
  deviceId: string;
  from: string;
  to: string;
  resolution: string;
  stats: StatEntry[];
}

const enc = encodeURIComponent;

/** `GET /devices/:id/stats`: min, max (with time) and average of analog tags over a range (A1). */
export function useDeviceStats(
  id: string,
  keys: readonly string[],
  from: string,
  to: string,
  refetchMs: number | false = 60_000,
) {
  return useQuery({
    queryKey: ['device-stats', id, [...keys], from, to] as const,
    queryFn: ({ signal }) =>
      request<DeviceStats>(
        `/devices/${enc(id)}/stats`,
        { keys: keys.join(','), from, to },
        { signal },
      ),
    enabled: keys.length > 0,
    placeholderData: keepPreviousData,
    refetchInterval: refetchMs,
    retry: false,
  });
}

/**
 * `GET /devices/:id/settings` (B3.2). A failed read (older server, no permission, mock without the endpoint)
 * is "no settings": % load simply stays hidden, it is never an error page.
 */
export function useDeviceSettings(id: string): DeviceSettings | null {
  const q = useQuery({
    queryKey: ['device-settings', id] as const,
    queryFn: ({ signal }) =>
      request<DeviceSettings>(`/devices/${enc(id)}/settings`, undefined, { signal }),
    retry: false,
    staleTime: 60_000,
  });
  return q.data ?? null;
}

/** Interval energy of one counter tag over a range (kWh or kvarh), from the shared node-energy service. */
export function useDeviceEnergy(
  id: string,
  tagKey: string,
  from: string,
  to: string,
  enabled = true,
  /** "This month" and longer: `to` stops at today, which is short early in the month. */
  long = isLongRange(from, to),
) {
  return useQuery({
    queryKey: ['device-energy', id, tagKey, from, to] as const,
    queryFn: ({ signal }) =>
      // the total only: a day bucket holds just the part of the day inside the window, so a production-day window adds up right
      api.nodeEnergy({ deviceId: [id], tagKey, from, to, grain: 'day' }, signal),
    select: (d) => {
      const x = d.devices.find((v) => v.deviceId === id);
      return x ? { total: x.total, complete: x.complete } : { total: null, complete: false };
    },
    enabled,
    placeholderData: keepPreviousData,
    refetchInterval: orRetry(openRefetchMs(long)),
  });
}

/** Trend of one tag over a range. */
export function useRangeTrend(
  id: string,
  key: string | null,
  from: string,
  to: string,
  maxPoints: number,
  refetchMs: number | false = 60_000,
) {
  return useQuery<Trend>({
    queryKey: ['device-range-trend', id, key, from, to, maxPoints] as const,
    queryFn: ({ signal }) => api.trend(id, key as string, { from, to, maxPoints }, signal),
    enabled: key !== null,
    placeholderData: keepPreviousData,
    refetchInterval: refetchMs,
    retry: false,
  });
}

/** Site id of the loaded hierarchy (alarm history needs it). */
export function useSiteId(): string | undefined {
  return useHierarchy().data?.siteId;
}

export interface Sample {
  t: number;
  v: number;
}

/**
 * Rolling window of live samples of a value (mockup: the last 60 samples at 5 s). A sample is added when
 * the value or the tick changes; null (offline) adds nothing.
 */
export function useSampleWindow(value: number | null, tick: unknown, max = 60): Sample[] {
  const buf = useRef<Sample[]>([]);
  const [out, setOut] = useState<Sample[]>([]);
  useEffect(() => {
    if (value === null || !Number.isFinite(value)) return;
    buf.current = [...buf.current, { t: Date.now(), v: value }].slice(-max);
    setOut(buf.current);
  }, [value, tick, max]);
  return out;
}
