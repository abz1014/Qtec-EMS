import type { KpiDenominatorsPut, KpiDenominatorsResponse } from '@qtech-ems/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { request } from '@/shared/api/client';

export const kpiKey = ['kpi', 'denominators'] as const;

/** GET /kpi-denominators: every entry of the site. */
export function useKpiInputs() {
  return useQuery({
    queryKey: kpiKey,
    queryFn: ({ signal }) =>
      request<KpiDenominatorsResponse>('/kpi-denominators', undefined, { signal }),
  });
}

/** PUT /kpi-denominators; the answer holds every entry after the save. */
export function useSaveKpiInputs() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: Omit<KpiDenominatorsPut, 'entries'> & Partial<KpiDenominatorsPut>) =>
      request<KpiDenominatorsResponse>('/kpi-denominators', undefined, {
        method: 'PUT',
        body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json' },
      }),
    onSuccess: (res) => qc.setQueryData(kpiKey, res),
    // the table behind the window shows what is stored now
    onError: () => void qc.invalidateQueries({ queryKey: kpiKey }),
  });
}
