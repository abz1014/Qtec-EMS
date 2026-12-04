import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import {
  resolvePeriod,
  toSiteIso,
  type GadgetDoc,
  type PeriodPreset,
  type TrendBatchResponse,
} from '@qtech-ems/contracts';
import type { GadgetCsv } from '@/design/gadget';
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
) {
  const now = useNow();
  const preset = period ?? doc.period ?? fallback;
  return useMemo(() => resolvePeriod(preset, now), [preset, now]);
}

/**
 * CSV hand-over. The card asks for the CSV synchronously while the data lives in hooks of the body, so the
 * body publishes its table here and `lazyCsv` returns an object whose fields read the latest table when the
 * export (or the maximize table) uses them. (Replace with the shared `useGadgetCsv` once X2.0 ships it.)
 */
const published = new Map<string, GadgetCsv>();
const csvKey = (docId: string, period: PeriodPreset | null) => `${docId}|${period ?? ''}`;

export function usePublishCsv(docId: string, period: PeriodPreset | null, csv: GadgetCsv | null) {
  const key = csvKey(docId, period);
  useEffect(() => {
    if (csv) published.set(key, csv);
    else published.delete(key);
  }, [key, csv]);
}

export function lazyCsv(docId: string, period: PeriodPreset | null, filename: string): GadgetCsv {
  const key = csvKey(docId, period);
  return {
    filename,
    get headers() {
      return published.get(key)?.headers ?? [];
    },
    get rows() {
      return published.get(key)?.rows ?? [];
    },
  };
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

/** HTML-escapes user text (meter names, alarm messages) before it goes into chart or tooltip HTML. */
export const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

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
