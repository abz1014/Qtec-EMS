import { useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import type { NodeEnergy } from '@qtech-ems/contracts';
import { toSiteIso } from '@/features/energy/model';
import { api } from '@/shared/api/client';

const HOUR = 3_600_000;
/** The energy service allows 62 days at hour grain; longer periods are read in windows of 60 days. */
const WINDOW_MS = 60 * 86_400_000;

/** The hour-grain windows (at most 60 days each) that cover [from, to). */
export function hourlyWindows(from: number, to: number): { from: string; to: string }[] {
  const out: { from: string; to: string }[] = [];
  for (let a = from; a < to; a += WINDOW_MS)
    out.push({ from: toSiteIso(a), to: toSiteIso(Math.min(to, a + WINDOW_MS)) });
  return out;
}

/**
 * The selected meters' hour-grain energy over a period: the data hours of "average per day" are counted from it
 * (`energyAverage.ts`), for the Energy Usage report and the Energy page card alike. The period is read up to the
 * end of the current hour, never into the future. `undefined` until every window has arrived.
 */
export function useHourlyEnergy(p: {
  deviceIds: readonly string[];
  tagKey: string;
  from: number;
  to: number;
  now: number;
  enabled: boolean;
  refetchMs?: number | false;
}): { devices: NodeEnergy['devices'] | undefined; pending: boolean } {
  const ids = useMemo(() => [...new Set(p.deviceIds)].sort(), [p.deviceIds]);
  const through = Math.min(p.to, Math.ceil(p.now / HOUR) * HOUR);
  const on = p.enabled && ids.length > 0 && through > p.from;
  const results = useQueries({
    queries: (on ? hourlyWindows(p.from, through) : []).map((w) => ({
      queryKey: ['node-energy', 'hourly', ids, p.tagKey, w.from, w.to] as const,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.nodeEnergy(
          { deviceId: ids, tagKey: p.tagKey, from: w.from, to: w.to, grain: 'hour' },
          signal,
        ),
      refetchInterval: p.refetchMs ?? false,
    })),
  });
  const pending = results.some((r) => r.isPending);
  // one value per arrival of data, so the dependency list keeps its size when the number of windows changes
  const arrived = results.map((r) => r.dataUpdatedAt).join(',');
  const devices = useMemo(() => {
    if (!on || results.length === 0 || results.some((r) => !r.data)) return undefined;
    const merged = new Map<string, NodeEnergy['devices'][number]>();
    for (const r of results)
      for (const d of r.data!.devices) {
        const m = merged.get(d.deviceId);
        merged.set(d.deviceId, m ? { ...m, series: [...m.series, ...d.series] } : d);
      }
    return [...merged.values()];
    // `results` is a new array on every render; `arrived` says when its data changed
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, arrived]);
  return { devices, pending: on && pending };
}
