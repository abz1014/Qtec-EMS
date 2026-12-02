import { useQuery } from '@tanstack/react-query';
import { api } from './client';

export const queryKeys = {
  overview: ['overview'] as const,
  devices: ['devices'] as const,
  device: (id: string) => ['device', id] as const,
  deviceLatest: (id: string) => ['device', id, 'latest'] as const,
  deviceTags: (id: string) => ['device', id, 'tags'] as const,
  trend: (id: string, key: string, range: string) => ['device', id, 'trend', key, range] as const,
};

/** Polled /overview. `enabled` lets the live layer switch polling on only while SSE is down. */
export function useOverview(opts: { refetchMs?: number | false } = {}) {
  return useQuery({
    queryKey: queryKeys.overview,
    queryFn: ({ signal }) => api.overview(signal),
    refetchInterval: opts.refetchMs ?? false,
  });
}

export function useDevices() {
  return useQuery({ queryKey: queryKeys.devices, queryFn: ({ signal }) => api.devices(signal) });
}

export function useDeviceLatest(id: string) {
  return useQuery({
    queryKey: queryKeys.deviceLatest(id),
    queryFn: ({ signal }) => api.deviceLatest(id, signal),
  });
}

export function useDevice(id: string) {
  return useQuery({
    queryKey: queryKeys.device(id),
    queryFn: ({ signal }) => api.device(id, signal),
  });
}

export function useDeviceTags(id: string) {
  return useQuery({
    queryKey: queryKeys.deviceTags(id),
    queryFn: ({ signal }) => api.deviceTags(id, signal),
    staleTime: 5 * 60_000,
  });
}

/** Trend for one tag. `window` is evaluated at fetch time so refetches slide the range forward. */
export function useTrend(
  id: string,
  key: string,
  range: string,
  window: () => { from: string; to: string },
  opts: { maxPoints?: number; refetchMs?: number | false } = {},
) {
  return useQuery({
    queryKey: queryKeys.trend(id, key, range),
    queryFn: ({ signal }) =>
      api.trend(id, key, { ...window(), maxPoints: opts.maxPoints ?? 600 }, signal),
    refetchInterval: opts.refetchMs ?? false,
  });
}
