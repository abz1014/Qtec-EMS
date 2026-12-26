import { useQuery } from '@tanstack/react-query';
import type { TariffDoc, WeatherLocation } from '@qtech-ems/contracts';
import { api, request } from '@/shared/api/client';

/** GET /cost/tariff (the stored tariff, or the empty one). Same key the tariff page uses to refresh it. */
export function useTariffDoc() {
  return useQuery({
    queryKey: ['cost', 'tariff'] as const,
    queryFn: ({ signal }) => request<TariffDoc>('/cost/tariff', undefined, { signal }),
    staleTime: 60_000,
  });
}

/** GET /weather/location; `location` is null until one is set. */
export function useWeatherLocation() {
  return useQuery({
    queryKey: ['weather', 'location'] as const,
    queryFn: ({ signal }) =>
      request<{ location: WeatherLocation | null }>('/weather/location', undefined, { signal }),
    staleTime: 60_000,
  });
}

/** GET /kpi-denominators, for the KPI inputs tile (the count of entries). */
export function useKpiEntryCount(siteId: string | undefined) {
  return useQuery({
    queryKey: ['kpi', 'denominators', siteId] as const,
    queryFn: ({ signal }) =>
      request<{ entries: unknown[] }>('/kpi-denominators', { siteId }, { signal }),
    enabled: !!siteId,
    staleTime: 60_000,
    select: (r) => r.entries.length,
  });
}

/** GET /users for the Users card; only enabled for administrators. */
export function useUserList(enabled: boolean) {
  return useQuery({
    queryKey: ['auth', 'users'] as const,
    queryFn: () => api.users(),
    enabled,
  });
}
