import type { KpiDenominatorsPut, KpiDenominatorsResponse } from '@qtech-ems/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { request } from '@/shared/api/client';

export const kpiKey = ['kpi', 'denominators'] as const;

/** GET /kpi-denominators: every entry of the site. With more than one site the API needs `siteId`. */
export function useKpiInputs(siteId: string | undefined) {
  return useQuery({
    queryKey: [...kpiKey, siteId],
    queryFn: ({ signal }) =>
      request<KpiDenominatorsResponse>('/kpi-denominators', { siteId }, { signal }),
    enabled: !!siteId,
  });
}

/** PUT /kpi-denominators; the answer holds every entry after the save. */
export function useSaveKpiInputs(siteId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: Omit<KpiDenominatorsPut, 'entries'> & Partial<KpiDenominatorsPut>) =>
      request<KpiDenominatorsResponse>(
        '/kpi-denominators',
        { siteId },
        {
          method: 'PUT',
          body: JSON.stringify(body),
          headers: { 'Content-Type': 'application/json' },
        },
      ),
    onSuccess: (res) => qc.setQueryData([...kpiKey, siteId], res),
    // the table behind the window shows what is stored now
    onError: () => void qc.invalidateQueries({ queryKey: kpiKey }),
  });
}
