import {
  siteMidnight,
  siteParts,
  toSiteIso,
  type CostResponse,
  type TariffDoc,
  type TariffVersion,
  type TariffVersionList,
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

export const tariffVersionsKey = ['cost', 'tariff', 'versions'] as const;

/** The JSON header only goes with a body: the server answers 400 to a Content-Type with no body (a DELETE). */
const jsonInit = (method: string, body?: unknown): RequestInit =>
  body === undefined
    ? { method }
    : { method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } };

/** Tariff versions (C-3). An error (SQL Server answers 501) leaves `data` undefined: the page then shows no history. */
export function useTariffVersions() {
  return useQuery({
    queryKey: tariffVersionsKey,
    queryFn: () => request<TariffVersionList>('/cost/tariff/versions'),
    retry: false,
  });
}

/** Add (no id) or change (id) a version, or delete one; cost and tariff queries refresh after each. */
export function useVersionMutations() {
  const qc = useQueryClient();
  const done = () => void qc.invalidateQueries({ queryKey: ['cost'] });
  const add = useMutation({
    mutationFn: (v: { effectiveFrom: string | null; tariff: TariffDoc }) =>
      request<TariffVersion>('/cost/tariff/versions', undefined, jsonInit('POST', v)),
    onSuccess: done,
  });
  const edit = useMutation({
    mutationFn: (v: { id: string; effectiveFrom: string | null; tariff: TariffDoc }) =>
      request<TariffVersion>(`/cost/tariff/versions/${v.id}`, undefined, jsonInit('PUT', v)),
    onSuccess: done,
  });
  const remove = useMutation({
    mutationFn: (id: string) =>
      request<void>(`/cost/tariff/versions/${id}`, undefined, jsonInit('DELETE')),
    onSuccess: done,
  });
  return { add, edit, remove };
}
