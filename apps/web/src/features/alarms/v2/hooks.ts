import { useMemo } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { lostAnswerText } from '@/shared/api/lostAnswer';
import { ApiError } from '@/shared/api/client';
import { useAlarmListPoll, usePeriodCut } from '@/shared/api/queries';
import { refreshQueries, useAlarmStore } from '@/shared/alarms';
import { useActiveSite } from '@/shared/site';
import { useTopology } from '@/features/diagrams/v2/comms/api';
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
  // only the history page has calendar periods (this week, this month)
  const cut = usePeriodCut(page.id === 'history');
  const q = buildListQuery(page, toolbar, now, undefined, cut);
  // `from` moves every render; round it to the minute so the key (and the cache) is stable.
  const key = { ...q, ...(q.from ? { from: String(q.from).slice(0, 16) } : {}) };
  return useInfiniteQuery({
    queryKey: ['alarms', 'v2', 'list', page.id, key] as const,
    initialPageParam: undefined as string | undefined,
    // No abort signal on purpose: leaving the page (Save view opens the stored view on its own route) would abort
    // the request in flight and show as a failed request. It finishes into the cache instead (X3Q-P3-04).
    queryFn: ({ pageParam }) =>
      alarmsV2Api.list(buildListQuery(page, toolbar, now, pageParam, cut)),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval,
    enabled,
  });
}

/**
 * Alarms per meter under the AD-B3 rule that the Comms page and the H/M/L counters use: active, or cleared and
 * not yet acknowledged; info, suppressed and shelved ones do not count (`isCountedAd3`). Read from
 * `GET /topology` (`activeAlarms` per device), the one place the API counts them, so this table and Comms can
 * never differ. It is not built from `GET /alarms`, whose page size is capped at 100 (X3Q-P2R-01).
 */
export function useActiveAlarmsByDevice() {
  const { siteId } = useActiveSite();
  const q = useTopology(siteId);
  const data = useMemo(
    () =>
      q.data
        ? new Map(q.data.connections.flatMap((c) => c.devices).map((d) => [d.id, d.activeAlarms]))
        : undefined,
    [q.data],
  );
  return { data, isPending: q.isPending, isError: q.isError };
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

/** `lost`: the words for a write with no clear answer, so it may have been done. Absent for a refusal. */
type Failed = { kind: 'error'; message: string; lost?: string };
export type AckOutcome = { kind: 'ok' } | { kind: 'conflict' } | Failed;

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
        const message = e instanceof Error ? e.message : 'Could not acknowledge';
        const lost = lostAnswerText(e);
        return { kind: 'error', message, ...(lost ? { lost } : {}) };
      }
    },
    onSettled: () => refreshQueries(qc, ['alarms']),
  });
}

export type ShelveOutcome = { kind: 'ok' } | { kind: 'conflict' } | Failed;

/** Map a failed shelve or unshelve call: 409 (changed by someone), a lost answer, the rest. */
export function shelveFailure(
  e: unknown,
  fallback: string,
): Exclude<ShelveOutcome, { kind: 'ok' }> {
  if (e instanceof ApiError && e.status === 409) return { kind: 'conflict' };
  const lost = lostAnswerText(e);
  if (lost) return { kind: 'error', message: lost, lost };
  return { kind: 'error', message: e instanceof Error ? e.message : fallback };
}

/** Shelve one alarm with If-Match. The lists and counts are read again whatever the outcome. */
export function useShelveOne() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: {
      id: string;
      revision: number | null;
      minutes: number;
      note: string;
    }): Promise<ShelveOutcome> => {
      try {
        await alarmsV2Api.shelve(v.id, v.revision, v.minutes, v.note);
        return { kind: 'ok' };
      } catch (e) {
        return shelveFailure(e, 'Could not shelve');
      }
    },
    onSettled: () => refreshQueries(qc, ['alarms']),
  });
}

/** Unshelve one alarm early. */
export function useUnshelveOne() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { id: string }): Promise<ShelveOutcome> => {
      try {
        await alarmsV2Api.unshelve(v.id);
        return { kind: 'ok' };
      } catch (e) {
        return shelveFailure(e, 'Could not unshelve');
      }
    },
    onSettled: () => refreshQueries(qc, ['alarms']),
  });
}

/** Acknowledge many alarms in one call (`POST /alarms/ack`). */
export function useBulkAck() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { ids: string[]; note?: string }) => alarmsV2Api.bulkAck(v.ids, v.note),
    onSettled: () => refreshQueries(qc, ['alarms']),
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
