import { useMemo } from 'react';
import { useOverview } from '@/shared/api/queries';
import type { Overview } from '@/shared/api/types';
import { buildRows, mergeLiveOverview, type MeterRow } from './meterRows';
import type { MeterState } from './meterState';
import { useLiveStore } from './store';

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
