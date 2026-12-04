import type { WeatherDto, WeatherLocation } from '@qtech-ems/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { request } from '@/shared/api/client';

export const locationKey = ['weather', 'location'] as const;

export function useWeatherLocation() {
  return useQuery({
    queryKey: locationKey,
    queryFn: () => request<{ location: WeatherLocation | null }>('/weather/location'),
  });
}

export function useSaveWeatherLocation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (location: WeatherLocation | null) =>
      request<{ location: WeatherLocation | null }>('/weather/location', undefined, {
        method: 'PUT',
        body: JSON.stringify(location),
        headers: { 'Content-Type': 'application/json' },
      }),
    onSuccess: (res) => {
      qc.setQueryData(locationKey, res);
      void qc.invalidateQueries({ queryKey: ['weather'] });
    },
  });
}

/** Current conditions for the stored location; `refetch()` is the "Test fetch" button. */
export function useWeatherNow(enabled: boolean) {
  return useQuery({
    queryKey: ['weather', 'now'],
    queryFn: () => request<WeatherDto>('/weather'),
    enabled,
    staleTime: 0,
  });
}
