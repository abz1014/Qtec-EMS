import { useEffect, useMemo, useState } from 'react';
import { useOverview } from '@/shared/api/queries';
import type { Overview } from '@/shared/api/types';
import { buildRows, mergeLiveOverview, type MeterRow } from './meterRows';
import { meterHealthOf, type MeterHealth, type MeterState } from './meterState';
import { useLiveStore, type LiveDevice } from './store';

/** Rows for every meter, with the shared state. Re-evaluates on live updates and overview refetches. */
export function useMeterRows(refetchMs?: number | false): MeterRow[] | null {
  const overview = useOverview({ refetchMs });
  const live = useLiveStore((s) => s.devices);
  return useMemo(
    () => (overview.data ? buildRows(overview.data, live) : null),
    [overview.data, live],
  );
}

/** State of one meter, or null until the overview has loaded. */
export function useMeterState(id: string): MeterState | null {
  const rows = useMeterRows();
  return useMemo(() => rows?.find((r) => r.id === id)?.state ?? null, [rows, id]);
}

/**
 * The /overview query with the live stream merged in (see mergeLiveOverview). Gadgets read this so
 * "now" values agree with the cards and the diagram instead of lagging by the polling interval.
 */
export function useLiveOverview(refetchMs?: number | false) {
  const query = useOverview({ refetchMs });
  const live = useLiveStore((s) => s.devices);
  const data = useMemo<Overview | undefined>(
    () => (query.data ? mergeLiveOverview(query.data, live) : undefined),
    [query.data, live],
  );
  return { ...query, data };
}

/** Newest reading time per meter (epoch ms): the overview's last good sample or a newer live value. */
export function newestReadingMs(
  lastSeen: string | null | undefined,
  live: LiveDevice | undefined,
): number | null {
  let best = lastSeen ? Date.parse(lastSeen) : NaN;
  if (!Number.isFinite(best)) best = -Infinity;
  if (live?.online) {
    for (const v of Object.values(live.values)) {
      const t = Date.parse(v.t);
      if (Number.isFinite(t) && t > best) best = t;
    }
  }
  return Number.isFinite(best) ? best : null;
}

/**
 * Health (online / stale / offline) of every meter by device id, `null` until the overview has loaded.
 * Re-evaluated every 15 s so a meter that goes quiet turns stale without a reload.
 */
export function useMeterHealth(): Map<string, MeterHealth> | null {
  const overview = useOverview();
  const live = useLiveStore((s) => s.devices);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);
  return useMemo(() => {
    if (!overview.data) return null;
    return new Map(
      overview.data.devices.map((d) => [
        d.id,
        meterHealthOf(newestReadingMs(d.last_seen, live[d.id]), now),
      ]),
    );
  }, [overview.data, live, now]);
}
