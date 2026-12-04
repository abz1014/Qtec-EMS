import {
  siteMidnight,
  siteParts,
  toSiteIso,
  type CostResponse,
  type TariffDoc,
} from '@qtech-ems/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import { request } from '@/shared/api/client';

export const tariffKey = ['cost', 'tariff'] as const;

/** Calendar last month in site time (PKT), `[from, to)`. */
export function lastMonthRange(now: number = Date.now()) {
  const p = siteParts(now);
  const from = siteMidnight(p.y, p.m - 1, 1);
  const to = siteMidnight(p.y, p.m, 1);
  return { from, to, fromIso: toSiteIso(from), toIso: toSiteIso(to) };
}

export function useTariff() {
  return useQuery({ queryKey: tariffKey, queryFn: () => request<TariffDoc>('/cost/tariff') });
}

export function useSaveTariff() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (doc: TariffDoc) =>
      request<TariffDoc>('/cost/tariff', undefined, {
        method: 'PUT',
        body: JSON.stringify(doc),
        headers: { 'Content-Type': 'application/json' },
      }),
    onSuccess: (doc) => {
      qc.setQueryData(tariffKey, doc);
      // Cost gadgets and the preview line recompute with the new rates.
      void qc.invalidateQueries({ queryKey: ['cost'] });
      // D4's cost gadgets key their queries 'v2-cost' (drop this line if D4 renames it).
      void qc.invalidateQueries({ queryKey: ['v2-cost'] });
    },
  });
}

/** Cost of last month with the stored tariff (`GET /cost`, site total meter). */
export function useLastMonthCost(enabled: boolean) {
  const r = useMemo(() => lastMonthRange(), []);
  const q = useQuery({
    queryKey: ['cost', 'last-month', r.fromIso, r.toIso],
    queryFn: () => request<CostResponse>('/cost', { from: r.fromIso, to: r.toIso, grain: 'total' }),
    enabled,
  });
  return { ...q, range: r };
}
