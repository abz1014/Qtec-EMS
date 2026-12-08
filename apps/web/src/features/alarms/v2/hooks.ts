import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '@/shared/api/client';
import { useAlarmListPoll } from '@/shared/api/queries';
import { useAlarmStore } from '@/shared/alarms';
import { isCountedAd3 } from '@/shared/alarms/counts';
import { alarmsV2Api } from './api';
import type { AlarmV2Dto } from './contract';
import {
  ALL_AVAILABLE_FROM,
  buildListQuery,
  listRefetchInterval,
  type AlarmsPageDef,
  type ToolbarState,
} from './model';

/** The list of a page, cursor-paged. Alarm frames invalidate `['alarms']`; polling is the SSE fallback only. */
export function useAlarmList(
  page: AlarmsPageDef,
  toolbar: ToolbarState,
  now: number,
  enabled = true,
) {
  const poll = useAlarmListPoll();
  const sseUp = useAlarmStore((s) => s.sseUp);
  const refetchInterval = listRefetchInterval(page.id, sseUp, poll);
  const q = buildListQuery(page, toolbar, now);
  // `from` moves every render; round it to the minute so the key (and the cache) is stable.
  const key = { ...q, ...(q.from ? { from: String(q.from).slice(0, 16) } : {}) };
  return useInfiniteQuery({
    queryKey: ['alarms', 'v2', 'list', page.id, key] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) =>
      alarmsV2Api.list(buildListQuery(page, toolbar, now, pageParam), signal),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval,
    enabled,
  });
}

/**
 * Alarms per meter under the AD-B3 rule that the Comms page and the H/M/L counters use: active, or cleared and
 * not yet acknowledged; info, suppressed and shelved ones do not count (`isCountedAd3`). Reads the `active` and
 * `unacked` lists (at most 1000 each, the API's cap), de-duplicated by id, as the topology service does
 * (X3Q-P1-18). Alarm frames invalidate `['alarms']`.
 */
export function useActiveAlarmsByDevice() {
  const refetchInterval = useAlarmListPoll();
  return useQuery({
    queryKey: ['alarms', 'v2', 'active-by-device'] as const,
    queryFn: async ({ signal }) => {
      const [active, unacked] = await Promise.all([
        alarmsV2Api.list({ view: 'active', limit: 1000 }, signal),
        alarmsV2Api.list({ view: 'unacked', limit: 1000 }, signal),
      ]);
      const now = Date.now();
      const seen = new Set<string>();
      const byDevice = new Map<string, number>();
      for (const a of [...active.items, ...unacked.items]) {
        if (seen.has(a.id)) continue;
        seen.add(a.id);
        if (!a.deviceId || !isCountedAd3(a, now)) continue;
        byDevice.set(a.deviceId, (byDevice.get(a.deviceId) ?? 0) + 1);
      }
      return byDevice;
    },
    refetchInterval,
  });
}

/** Alarms of the whole pages loaded so far. */
export function flattenAlarms(
  data: { pages: readonly { items: AlarmV2Dto[] }[] } | undefined,
): AlarmV2Dto[] {
  return data ? data.pages.flatMap((p) => p.items) : [];
}

export function useAlarmDetail(id: string | null) {
  return useQuery({
    queryKey: ['alarms', 'v2', 'detail', id] as const,
    queryFn: ({ signal }) => alarmsV2Api.detail(id!, signal),
    enabled: id !== null,
  });
}

/** `details.currentRevision` of a 409 response, when present. */
export function conflictRevision(err: unknown): number | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null;
  const d = err.body?.details as { currentRevision?: unknown } | undefined;
  return typeof d?.currentRevision === 'number' ? d.currentRevision : -1;
}

export type AckOutcome = { kind: 'ok' } | { kind: 'conflict' } | { kind: 'error'; message: string };

/** Acknowledge one alarm with If-Match. A conflict refreshes the lists and reports `conflict`. */
export function useAckOne() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: {
      id: string;
      revision: number | null;
      note?: string;
    }): Promise<AckOutcome> => {
      try {
        await alarmsV2Api.ack(v.id, v.revision, v.note);
        return { kind: 'ok' };
      } catch (e) {
        if (conflictRevision(e) !== null) return { kind: 'conflict' };
        return { kind: 'error', message: e instanceof Error ? e.message : 'Could not acknowledge' };
      }
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['alarms'] }),
  });
}

/** Acknowledge many alarms in one call (`POST /alarms/ack`). */
export function useBulkAck() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { ids: string[]; note?: string }) => alarmsV2Api.bulkAck(v.ids, v.note),
    onSettled: () => qc.invalidateQueries({ queryKey: ['alarms'] }),
  });
}

/** True while the live stream is up (alarm frames refresh the lists); false = polling every 15 s. */
export function useLiveIndicator(): boolean {
  return useAlarmListPoll() === false;
}

/** System events: device events plus the communication alarms (System Events page). */
export function useSystemEvents() {
  const refetchInterval = useAlarmListPoll();
  const events = useQuery({
    queryKey: ['alarms', 'v2', 'events'] as const,
    queryFn: ({ signal }) => alarmsV2Api.events({ limit: 200 }, signal),
    refetchInterval,
  });
  const comm = useQuery({
    queryKey: ['alarms', 'v2', 'events-comm'] as const,
    queryFn: ({ signal }) =>
      // `recent`, not `system_health`: that view keeps only active or unacknowledged alarms, so a communication
      // loss that cleared and was acknowledged would drop out. `recent` alone is the last 24 h, so the explicit
      // early `from` keeps an outage that started days ago (as the History page's "All available").
      alarmsV2Api.list(
        { view: 'recent', limit: 100, kind: 'comm_loss', from: ALL_AVAILABLE_FROM },
        signal,
      ),
    refetchInterval,
  });
  return { events, comm };
}
