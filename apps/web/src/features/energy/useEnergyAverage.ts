import { useMemo } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { AverageBasis, AverageUnit } from '@qtech-ems/contracts';
import { toSiteIso } from '@/features/energy/model';
import { api } from '@/shared/api/client';
import { energyRefetchMs } from '@/shared/api/queries';

/**
 * The time with data an Energy Usage average divides by (B-1), counted on the server where the hour data is (one
 * small answer, never the hour rows of a long period): the selected meters over [from, to) in hours, production days
 * or months. `now` is the time the report is made (the Energy page leaves it out: the server's clock). A period that
 * ends in the future is read again every minute (`energyRefetchMs`); a closed one never changes.
 */
export function useEnergyAverage(p: {
  deviceIds: readonly string[];
  tagKey: string;
  from: number;
  to: number;
  unit: AverageUnit;
  now?: number;
  enabled: boolean;
  refetchMs?: number | false;
}): { basis: AverageBasis | undefined; pending: boolean } {
  const ids = useMemo(() => [...new Set(p.deviceIds)].sort(), [p.deviceIds]);
  const on = p.enabled && ids.length > 0 && p.to > p.from;
  const from = toSiteIso(p.from);
  const to = toSiteIso(p.to);
  const q = useQuery({
    queryKey: ['energy-average', ids, p.tagKey, from, to, p.unit, p.now ?? null] as const,
    queryFn: ({ signal }) =>
      api.energyAverage(
        {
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
    placeholderData: keepPreviousData,
    refetchInterval: energyRefetchMs(to, p.refetchMs),
  });
  return { basis: on ? q.data : undefined, pending: on && q.data === undefined };
}
