import { useCallback, useMemo } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { AverageBasis, AverageUnit } from '@qtech-ems/contracts';
import { toSiteIso } from '@/features/energy/model';
import { api, ApiError } from '@/shared/api/client';
import { energyRefetchMs, isLongRange } from '@/shared/api/queries';

/**
 * The server's refusal of a request that is too big for one report (more meters x days than the cap): the plain
 * words it sends, or null for any other failure. Trying again cannot help, so the screens do not offer it.
 */
export function tooBigText(e: unknown): string | null {
  if (!(e instanceof ApiError) || e.status !== 400) return null;
  const d = e.body?.details as { code?: unknown } | undefined;
  return d?.code === 'too_big' ? e.message : null;
}

/**
 * The time with data an Energy Usage average divides by (B-1), counted on the server where the hour data is (one
 * small answer, never the hour rows of a long period): the selected meters over [from, to) in hours, production days
 * or months. `now` is the time the report is made (the Energy page leaves it out: the server's clock). A period that
 * ends in the future is read again (`energyRefetchMs`); a closed one never changes.
 */
export function useEnergyAverage(p: {
  /** The site the meters belong to (the server needs it with more than one site). */
  siteId?: string | null | undefined;
  deviceIds: readonly string[];
  tagKey: string;
  from: number;
  to: number;
  unit: AverageUnit;
  now?: number;
  enabled: boolean;
  refetchMs?: number | false;
}): {
  basis: AverageBasis | undefined;
  pending: boolean;
  /** The call failed (after its retries): nothing to show but the error. */
  isError: boolean;
  /** Set when the request is too big for one report (no retry can help): the words to show. */
  tooBig: string | null;
  retry: () => void;
} {
  const ids = useMemo(() => [...new Set(p.deviceIds)].sort(), [p.deviceIds]);
  const on = p.enabled && ids.length > 0 && p.to > p.from;
  const from = toSiteIso(p.from);
  const to = toSiteIso(p.to);
  const q = useQuery({
    queryKey: [
      'energy-average',
      p.siteId ?? null,
      ids,
      p.tagKey,
      from,
      to,
      p.unit,
      p.now ?? null,
    ] as const,
    queryFn: ({ signal }) =>
      api.energyAverage(
        {
          ...(p.siteId ? { siteId: p.siteId } : {}),
          deviceId: ids,
          tagKey: p.tagKey,
          from,
          to,
          unit: p.unit,
          ...(p.now !== undefined ? { now: new Date(p.now).toISOString() } : {}),
        },
        signal,
      ),
    enabled: on,
    // a refusal for size is final: no second try
    retry: (n, e) => tooBigText(e) === null && n < 1,
    placeholderData: keepPreviousData,
    refetchInterval: energyRefetchMs(to, p.refetchMs, Date.now(), isLongRange(p.from, p.to)),
  });
  const refetch = q.refetch;
  const retry = useCallback(() => void refetch(), [refetch]);
  return {
    // the answer of the PREVIOUS request (kept on screen while the new one loads) is never a basis for the new one
    basis: on && !q.isPlaceholderData ? q.data : undefined,
    pending: on && (q.data === undefined || q.isPlaceholderData) && !q.isError,
    isError: on && q.isError && (q.data === undefined || q.isPlaceholderData),
    tooBig: on && q.data === undefined ? tooBigText(q.error) : null,
    retry,
  };
}
