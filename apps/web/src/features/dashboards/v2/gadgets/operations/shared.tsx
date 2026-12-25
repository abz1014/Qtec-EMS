import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { usePeriodCut } from '@/shared/api/queries';
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import {
  resolvePeriod,
  toSiteIso,
  type GadgetDoc,
  type PeriodPreset,
  type TrendBatchResponse,
} from '@qtech-ems/contracts';
import { useGadgetCsv, type GadgetCsv } from '@/design/gadget';
import { request } from '@/shared/api/client';
import { useDevices } from '@/shared/api/queries';
import { useHierarchy } from '@/shared/hierarchy/useHierarchy';

/** Epoch ms that moves once a minute: period boundaries follow the clock without churn. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

/** The period a body shows: the card's choice, else the document's default, else the type's own. */
export function useResolvedPeriod(
  doc: GadgetDoc,
  period: PeriodPreset | null,
  fallback: PeriodPreset,
  /** false keeps midnight cuts. */
  productionDay = true,
) {
  const now = useNow();
  const preset = period ?? doc.period ?? fallback;
  const cut = usePeriodCut();
  return useMemo(
    () => resolvePeriod(preset, now, 'none', productionDay ? cut : undefined),
    [preset, now, cut, productionDay],
  );
}

/** Reports the body's table to the card (`useGadgetCsv`); the value is kept stable while its content is equal. */
export function useBodyCsv(csv: GadgetCsv | null): void {
  const key = csv ? JSON.stringify(csv) : '';
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` is the content of `csv`
  const stable = useMemo(() => csv, [key]);
  useGadgetCsv(stable);
}

/** Loading, error and empty states of the operations bodies. */
export function OpsState({
  kind,
  message,
  onRetry,
  children,
}: {
  kind: 'loading' | 'error' | 'empty';
  message?: string;
  onRetry?: () => void;
  children?: ReactNode;
}) {
  if (kind === 'loading')
    return (
      <div className="op-state" role="status" aria-busy="true">
        Loading…
      </div>
    );
  return (
    <div className="op-state" role={kind === 'error' ? 'alert' : undefined}>
      <p>{message}</p>
      {kind === 'error' && onRetry && (
        <button type="button" className="op-retry" onClick={onRetry}>
          Retry
        </button>
      )}
      {children}
    </div>
  );
}

/** Folds query states into one lifecycle: the first error, else loading while any is pending. */
export function foldState(
  queries: ReadonlyArray<{
    isPending: boolean;
    isError: boolean;
    error: unknown;
    refetch: () => unknown;
    fetchStatus?: string;
  }>,
): { kind: 'loading' } | { kind: 'error'; message: string; retry: () => void } | null {
  const failed = queries.find((q) => q.isError);
  if (failed)
    return {
      kind: 'error',
      message: failed.error instanceof Error ? failed.error.message : 'Request failed',
      retry: () => queries.forEach((q) => void q.refetch()),
    };
  // a disabled query (nothing to ask) is pending forever; it must not hold the card in "Loading"
  if (queries.some((q) => q.isPending && q.fetchStatus !== 'idle')) return { kind: 'loading' };
  return null;
}

/** The site hierarchy: bodies wait for it, because an empty selection resolves to the site total through it. */
export function useSiteHierarchy() {
  const h = useHierarchy();
  return {
    query: h,
    root: h.index?.root ?? null,
  };
}

/** Enabled (not retired) devices by id. */
export function useDeviceNames() {
  const q = useDevices();
  const names = useMemo(
    () => new Map((q.data ?? []).filter((d) => d.enabled).map((d) => [d.id, d.name])),
    [q.data],
  );
  return { query: q, names };
}

export interface TrendRequest {
  deviceId: string;
  tagKey: string;
}

/** `GET /trends` (A1) for device series; one request for all of them. `null` range = nothing to ask. */
export function useTrendBatch(
  series: readonly TrendRequest[],
  range: { from: number; to: number } | null,
  opts: { maxPoints?: number; refetchMs?: number | false } = {},
) {
  const param = series.map((s) => `dev:${s.deviceId}:${s.tagKey}`).join(',');
  const maxPoints = opts.maxPoints ?? 400;
  return useQuery({
    queryKey: ['d3-trends', param, range?.from ?? null, range?.to ?? null, maxPoints] as const,
    queryFn: ({ signal }) =>
      request<TrendBatchResponse>(
        '/trends',
        {
          series: param,
          from: toSiteIso(range!.from),
          to: toSiteIso(range!.to),
          maxPoints,
        },
        { signal },
      ),
    enabled: range !== null && series.length > 0,
    placeholderData: keepPreviousData,
    refetchInterval: opts.refetchMs ?? false,
  });
}
