import { useQuery } from '@tanstack/react-query';
import { api } from './client';

export const queryKeys = {
  overview: ['overview'] as const,
  devices: ['devices'] as const,
  device: (id: string) => ['device', id] as const,
  deviceLatest: (id: string) => ['device', id, 'latest'] as const,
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
