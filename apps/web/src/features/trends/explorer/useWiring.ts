import { useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import { DEFAULT_WIRING, type DeviceSettings, type Wiring } from '@qtech-ems/contracts';
import { request } from '@/shared/api/client';

/**
 * Wiring (3-wire or 4-wire) of each device, from `GET /devices/:id/settings`. A meter whose setting is not set, or
 * whose settings cannot be read, is four-wire (the default). The cache key is the device page's, so a change made in
 * Setup shows here at once.
 */
export function useWiring(deviceIds: readonly string[]): Map<string, Wiring> {
  const ids = useMemo(() => [...new Set(deviceIds)], [deviceIds]);
  const results = useQueries({
    queries: ids.map((id) => ({
      queryKey: ['device-settings', id] as const,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        request<DeviceSettings>(`/devices/${encodeURIComponent(id)}/settings`, undefined, {
          signal,
        }),
      retry: false,
      staleTime: 60_000,
    })),
  });
  const sig = results.map((r) => `${r.status}:${r.data?.wiring ?? ''}`).join('|');
  return useMemo(() => {
    const m = new Map<string, Wiring>();
    ids.forEach((id, i) => {
      const w = results[i]?.data?.wiring;
      m.set(id, w === 3 || w === 4 ? w : DEFAULT_WIRING);
    });
    return m;
    // `sig` stands for the query results: it changes exactly when one of them does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids, sig]);
}
