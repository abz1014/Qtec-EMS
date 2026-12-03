import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { api } from './client';
import type { EnergyGrain } from './types';

export const queryKeys = {
  overview: ['overview'] as const,
  devices: ['devices'] as const,
  device: (id: string) => ['device', id] as const,
  deviceLatest: (id: string) => ['device', id, 'latest'] as const,
  deviceTags: (id: string) => ['device', id, 'tags'] as const,
  trend: (id: string, key: string, range: string) => ['device', id, 'trend', key, range] as const,
};

/** Polled /overview. `enabled` lets the live layer switch polling on only while SSE is down. */
export function useOverview(opts: { refetchMs?: number | false } = {}) {
  return useQuery({
    queryKey: queryKeys.overview,
    queryFn: ({ signal }) => api.overview(signal),
    refetchInterval: opts.refetchMs ?? false,
  });
}

export function useDevices() {
  return useQuery({ queryKey: queryKeys.devices, queryFn: ({ signal }) => api.devices(signal) });
}

export function useDeviceLatest(id: string) {
  return useQuery({
    queryKey: queryKeys.deviceLatest(id),
    queryFn: ({ signal }) => api.deviceLatest(id, signal),
  });
}

export function useDevice(id: string) {
  return useQuery({
    queryKey: queryKeys.device(id),
    queryFn: ({ signal }) => api.device(id, signal),
  });
}

export function useDeviceTags(id: string) {
  return useQuery({
    queryKey: queryKeys.deviceTags(id),
    queryFn: ({ signal }) => api.deviceTags(id, signal),
    staleTime: 5 * 60_000,
  });
}

/** Trend for one tag. `window` is evaluated at fetch time so refetches slide the range forward. */
export function useTrend(
  id: string,
  key: string,
  range: string,
  window: () => { from: string; to: string },
  opts: { maxPoints?: number; refetchMs?: number | false } = {},
) {
  return useQuery({
    queryKey: queryKeys.trend(id, key, range),
    queryFn: ({ signal }) =>
      api.trend(id, key, { ...window(), maxPoints: opts.maxPoints ?? 600 }, signal),
    refetchInterval: opts.refetchMs ?? false,
  });
}

export interface EnergyParams {
  deviceIds: string[];
  tagKey: string;
  from: string;
  to: string;
  grain: EnergyGrain;
}

/** Interval energy for the selected meters. Keeps the previous chart on screen while a new range loads. */
export function useEnergy(p: EnergyParams, opts: { refetchMs?: number | false } = {}) {
  const ids = [...p.deviceIds].sort();
  return useQuery({
    queryKey: ['energy', ids, p.tagKey, p.from, p.to, p.grain] as const,
    queryFn: ({ signal }) =>
      api.energy(
        { deviceId: ids, tagKey: [p.tagKey], from: p.from, to: p.to, grain: p.grain },
        signal,
      ),
    enabled: ids.length > 0,
    placeholderData: keepPreviousData,
    refetchInterval: opts.refetchMs ?? false,
  });
}

export interface EventFilters {
  deviceId?: string;
  kind?: string;
}

/** Cursor-paged events, newest first. Pages are appended with fetchNextPage(). */
export function useEvents(
  f: EventFilters,
  opts: { pageSize?: number; refetchMs?: number | false } = {},
) {
  const limit = opts.pageSize ?? 50;
  return useInfiniteQuery({
    queryKey: ['events', f.deviceId ?? null, f.kind ?? null, limit] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) =>
      api.events({ deviceId: f.deviceId, kind: f.kind, limit, cursor: pageParam }, signal),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: opts.refetchMs ?? false,
  });
}

const DAY_MS = 86_400_000;

/** Data health over the last 24 h, refreshed every 60 s (the API caches for 60 s too). */
export function useDataHealth() {
  return useQuery({
    queryKey: ['data-health', '24h'] as const,
    queryFn: ({ signal }) => {
      const to = new Date();
      return api.dataHealth(
        { from: new Date(to.getTime() - DAY_MS).toISOString(), to: to.toISOString() },
        signal,
      );
    },
    refetchInterval: 60_000,
    staleTime: 30_000,
  });
}

/** Site settings (contract MDI). Disabled until the site id is known (from the hierarchy). */
export function useSiteSettings(siteId: string | undefined) {
  return useQuery({
    queryKey: ['site-settings', siteId ?? null] as const,
    queryFn: ({ signal }) => api.siteSettings(siteId as string, signal),
    enabled: !!siteId,
    staleTime: 60_000,
  });
}

export interface BalanceParams {
  nodeId: string;
  siteId?: string;
  tagKey: string;
  from: string;
  to: string;
  grain: EnergyGrain;
}

/** GET /nodes/:id/energy-balance. */
export function useEnergyBalance(p: BalanceParams | null) {
  return useQuery({
    queryKey: ['energy-balance', p] as const,
    queryFn: ({ signal }) => {
      const { nodeId, ...q } = p as BalanceParams;
      return api.energyBalance(nodeId, q, signal);
    },
    enabled: p !== null,
    refetchInterval: 60_000,
  });
}

/** Alarm polling period. The API evaluates every 2 s; 5 s keeps the header counters well inside 15 s. */
export const ALARM_REFETCH_MS = 5_000;

/** Active alarms and the High/Medium/Low counts of the site. */
export function useActiveAlarms(siteId: string | undefined) {
  return useQuery({
    queryKey: ['alarms', 'active', siteId ?? null] as const,
    queryFn: ({ signal }) => api.alarmsActive(siteId, signal),
    refetchInterval: ALARM_REFETCH_MS,
    enabled: siteId !== undefined,
  });
}

export interface AlarmHistoryFilters {
  siteId?: string;
  state?: string;
  priority?: string;
  kind?: string;
  deviceId?: string;
  acknowledged?: boolean;
  from?: string;
}

/** Cursor-paged alarm history, newest first. */
export function useAlarmHistory(f: AlarmHistoryFilters, opts: { refetchMs?: number | false } = {}) {
  return useInfiniteQuery({
    queryKey: ['alarms', 'history', f] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) =>
      api.alarmHistory({ ...f, limit: 50, cursor: pageParam }, signal),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: opts.refetchMs ?? false,
    enabled: f.siteId !== undefined,
  });
}

export function useAlarmRules(siteId: string | undefined) {
  return useQuery({
    queryKey: ['alarms', 'rules', siteId ?? null] as const,
    queryFn: ({ signal }) => api.alarmRules(siteId, signal),
    enabled: siteId !== undefined,
  });
}

/** Acknowledge one alarm (operator or above); refreshes every alarm list afterwards. */
export function useAckAlarm() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; note?: string }) => api.ackAlarm(v.id, v.note),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['alarms'] }),
  });
}
