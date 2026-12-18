import { useCallback, useMemo } from 'react';
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import {
  DEFAULT_CALENDAR_RULE,
  NODE_ENERGY_COUNTER_UNITS,
  SITE_TIMEZONE,
  needsSubHourData,
  periodNeedsSubHourData,
  productionDayAt,
  rebucketToProductionDays,
  todayLabel,
  type CalendarRule,
  type PeriodCut,
} from '@qtech-ems/contracts';
import { ALARM_POLL_FALLBACK_MS, refreshQueries, useAlarmStore } from '@/shared/alarms';
import { useActiveSite } from '@/shared/site';
import { api } from './client';
import type { Energy, EnergyGrain, NodeEnergy } from './types';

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

/** Energy that includes "now" is still accumulating: every page re-reads it each minute. */
export const OPEN_ENERGY_REFETCH_MS = 60_000;

/**
 * Refetch interval for an energy window. A window that ends in the future keeps growing, so it is
 * re-read every minute; a closed window never changes. An explicit `refetchMs` always wins.
 */
export function energyRefetchMs(
  to: string,
  explicit?: number | false,
  now: number = Date.now(),
): number | false {
  if (explicit !== undefined) return explicit;
  const end = Date.parse(to);
  return Number.isFinite(end) && end > now ? OPEN_ENERGY_REFETCH_MS : false;
}

export interface EnergyParams {
  deviceIds: string[];
  tagKey: string;
  from: string;
  to: string;
  grain: EnergyGrain;
  /**
   * Set on a period cut on the production day (F-1b). A "day" bucket is then a production day: the hours are read and
   * added up per production day. Ignored for other grains. A day that does not start on a whole hour has no
   * figure (nothing is requested).
   */
  cut?: PeriodCut | null;
}

/** The longest span read as hours (the API refuses more: 62 days). */
const MAX_HOUR_READ_MS = 62 * 86_400_000;

/** True when a day-grain request is read as hours and added up per production day. */
export function readsProductionDays(p: {
  grain: EnergyGrain;
  from: string;
  to: string;
  cut?: PeriodCut | null;
}) {
  const span = Date.parse(p.to) - Date.parse(p.from);
  return !!p.cut && p.grain === 'day' && span > 0 && span <= MAX_HOUR_READ_MS;
}

/** A day-grain request on the production day cannot be built when a day starts on a half hour. */
function productionDaysBlocked(p: { from: string; to: string; cut?: PeriodCut | null }) {
  return !!p.cut && periodNeedsSubHourData(p.cut, Date.parse(p.from), Date.parse(p.to));
}

export function withProductionDays(d: NodeEnergy, cut: PeriodCut): NodeEnergy {
  return {
    ...d,
    grain: 'day',
    devices: d.devices.map((x) => ({ ...x, series: rebucketToProductionDays(x.series, cut) })),
  };
}

/** The node-energy response as the bucket-series shape the energy models read. */
export function toEnergy(d: NodeEnergy): Energy {
  return {
    grain: d.grain,
    from: d.from,
    to: d.to,
    tags: d.devices.map((x) => ({
      deviceId: x.deviceId,
      tagKey: x.tagKey,
      unit: x.unit,
      series: x.series,
      // kWh only: an unallocated amount of a kvarh or kVAh counter is not a kWh figure
      ...((x.unallocated ?? 0) > 0 &&
      x.unit !== null &&
      NODE_ENERGY_COUNTER_UNITS[x.unit]?.[1] === 'kWh'
        ? { unallocatedKwh: x.unallocated }
        : {}),
    })),
  };
}

export interface NodeEnergyParams {
  siteId?: string;
  tagKey: string;
  from: string;
  to: string;
  grain: EnergyGrain;
  /** See `EnergyParams.cut`. */
  cut?: PeriodCut | null;
}

/**
 * Energy per hierarchy node AND per device over a range: the one source every page reads (the
 * Energy page for nodes; everything else through useEnergy / useTodayEnergy). The Total meter is a
 * reference there, never added to its own children.
 */
export function useNodeEnergy(
  p: NodeEnergyParams | null,
  opts: { refetchMs?: number | false } = {},
) {
  const days = p !== null && readsProductionDays(p);
  const blocked = p !== null && productionDaysBlocked(p);
  const cut = p?.cut ?? null;
  const select = useCallback(
    (d: NodeEnergy) => (days && cut ? withProductionDays(d, cut) : d),
    [days, cut],
  );
  return useQuery({
    queryKey: [
      'node-energy',
      'all',
      p === null ? null : { ...p, cut: undefined, grain: days ? 'hour' : p.grain },
    ] as const,
    queryFn: ({ signal }) => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { cut: _cut, ...rest } = p as NodeEnergyParams;
      return api.nodeEnergy(days ? { ...rest, grain: 'hour' } : rest, signal);
    },
    select,
    enabled: p !== null && !blocked,
    placeholderData: keepPreviousData,
    refetchInterval: p === null ? false : energyRefetchMs(p.to, opts.refetchMs),
  });
}

/** Device-only view of the same service, as bucket series. Keeps the previous chart on screen while a new range loads. */
export function useEnergy(p: EnergyParams, opts: { refetchMs?: number | false } = {}) {
  const ids = [...p.deviceIds].sort();
  const days = readsProductionDays(p);
  const blocked = productionDaysBlocked(p);
  const cut = p.cut ?? null;
  const select = useCallback(
    (d: NodeEnergy) => toEnergy(days && cut ? withProductionDays(d, cut) : d),
    [days, cut],
  );
  return useQuery({
    queryKey: [
      'node-energy',
      'devices',
      ids,
      p.tagKey,
      p.from,
      p.to,
      days ? 'hour' : p.grain,
    ] as const,
    queryFn: ({ signal }) =>
      api.nodeEnergy(
        { deviceId: ids, tagKey: p.tagKey, from: p.from, to: p.to, grain: days ? 'hour' : p.grain },
        signal,
      ),
    select,
    enabled: ids.length > 0 && !blocked,
    placeholderData: keepPreviousData,
    refetchInterval: energyRefetchMs(p.to, opts.refetchMs),
  });
}

const SITE_OFFSET_MS = 5 * 3_600_000;
const siteIso = (ms: number) => {
  const d = new Date(ms + SITE_OFFSET_MS).toISOString();
  return `${d.slice(0, 19)}+05:00`;
};

export interface TodayEnergy {
  kwh: number | null;
  complete: boolean;
  /** kWh of gaps over 7 days that end today, kept out of the total; absent when none. */
  unallocated?: number;
}

export const productionCalendarKey = (siteId: string | null) =>
  ['production-calendar', siteId] as const;

/** The active site's production calendar (F-1): the day start and shifts, effective-dated. */
export function useProductionCalendar(enabled = true) {
  const { siteId } = useActiveSite(enabled);
  return useQuery({
    queryKey: productionCalendarKey(siteId ?? null),
    queryFn: ({ signal }) => api.productionCalendar(siteId as string, signal),
    enabled: !!siteId && enabled,
    staleTime: 60_000,
    retry: false,
  });
}

/** One array for every render, so what is built from the rules stays the same object. */
const DEFAULT_RULES: CalendarRule[] = [DEFAULT_CALENDAR_RULE];

/**
 * What the production day is cut with: the site's rules and zone once loaded, the built-in default (06:00, A/B/C,
 * Asia/Karachi) while loading or when the calendar cannot be read. `settled` is false only while it is loading.
 */
export function useCalendarCut(enabled = true): {
  rules: CalendarRule[];
  timeZone: string;
  settled: boolean;
} {
  const q = useProductionCalendar(enabled);
  const site = useActiveSite(enabled);
  return {
    rules: q.data?.rules ?? DEFAULT_RULES,
    timeZone: q.data?.timeZone ?? SITE_TIMEZONE,
    // not settled while the sites list or the calendar is still loading
    settled: !q.isLoading && !site.isLoading,
  };
}

/** The site's production calendar as the period presets cut with it (one object while the calendar is unchanged). */
export function usePeriodCut(enabled = true): PeriodCut {
  const { rules, timeZone } = useCalendarCut(enabled);
  return useMemo(() => ({ rules, timeZone }), [rules, timeZone]);
}

/** The day start ("06:00") of the running production day of the site. */
export function useTodayDayStart(): string {
  const cut = useCalendarCut();
  return productionDayAt(cut.rules, cut.timeZone, Date.now()).dayStart;
}

/** "Today (since 06:00)": the label of the running production day, with the day start of the site. */
export function useTodayLabel(): string {
  return todayLabel(useTodayDayStart());
}

/**
 * Each enabled device's active energy for the running production day (06:00 to 06:00 by default), from the same
 * service as every other energy figure. Undefined until loaded (callers fall back to /overview's own number), and
 * for a day that does not start on a whole hour (that needs 15-minute data, a later step).
 */
export function useTodayEnergy(): Map<string, TodayEnergy> | undefined {
  const devices = useDevices();
  const cut = useCalendarCut();
  const ids = (devices.data ?? []).filter((d) => d.enabled).map((d) => d.id);
  const day = productionDayAt(cut.rules, cut.timeZone, Date.now());
  const q = useEnergyDevices(
    ids,
    day.start,
    day.end,
    cut.settled && !needsSubHourData(cut.rules, cut.timeZone, day.label),
  );
  return q.data;
}

/**
 * A module-level `select`: react-query re-runs an inline one on every render, and each run returns a new Map,
 * so every consumer saw new data on every render (a memo keyed on it never held, and the Status Table's CSV
 * registration re-rendered the page in a loop that starved route changes, X3Q-P3-01).
 */
const selectTodayEnergy = (d: Awaited<ReturnType<typeof api.nodeEnergy>>) =>
  new Map<string, TodayEnergy>(
    d.devices.map((x) => [
      x.deviceId,
      {
        kwh: x.total,
        complete: x.complete,
        ...((x.unallocated ?? 0) > 0 ? { unallocated: x.unallocated } : {}),
      },
    ]),
  );

function useEnergyDevices(ids: string[], dayStart: number, dayEnd: number, ready: boolean) {
  const sorted = [...ids].sort();
  return useQuery({
    queryKey: ['node-energy', 'today', sorted, dayStart, dayEnd] as const,
    queryFn: ({ signal }) =>
      api.nodeEnergy(
        {
          deviceId: sorted,
          tagKey: 'e_act_del',
          from: siteIso(dayStart),
          to: siteIso(dayEnd),
          // hours: a day bucket is cut at midnight, a production day is not (F-1b); the total is the same sum
          grain: 'hour',
        },
        signal,
      ),
    select: selectTodayEnergy,
    enabled: sorted.length > 0 && ready,
    refetchInterval: 60_000,
  });
}

/** Overview devices with today's energy replaced by the shared energy figure when it is loaded. */
export function withTodayEnergy<
  T extends { id: string; today_kwh: number | null; today_complete: boolean },
>(devices: T[], today: Map<string, TodayEnergy> | undefined): T[] {
  if (!today) return devices;
  return devices.map((d) => {
    const t = today.get(d.id);
    return t ? { ...d, today_kwh: t.kwh, today_complete: t.complete } : d;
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

/**
 * Poll interval of alarm lists: 15 s until the live stream is up AND has delivered at least one `alarm`
 * frame on this connection (`lastAlarm` is cleared when the stream drops), then off. A stream that is up
 * but silent (an API that publishes no alarm frames yet) must not stop the lists from refreshing.
 */
export function useAlarmListPoll(): number | false {
  return useAlarmStore((s) => (s.sseUp && s.lastAlarm !== null ? false : ALARM_POLL_FALLBACK_MS));
}

/** Active alarms and the High/Medium/Low counts of the site; polling per `useAlarmListPoll`. */
export function useActiveAlarms(siteId: string | undefined) {
  const refetchInterval = useAlarmListPoll();
  return useQuery({
    queryKey: ['alarms', 'active', siteId ?? null] as const,
    queryFn: ({ signal }) => api.alarmsActive(siteId, signal),
    refetchInterval,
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
  to?: string;
}

/** Cursor-paged alarm history, newest first. */
export function useAlarmHistory(
  f: AlarmHistoryFilters,
  opts: { refetchMs?: number | false; staleTime?: number } = {},
) {
  return useInfiniteQuery({
    queryKey: ['alarms', 'history', f] as const,
    initialPageParam: undefined as string | undefined,
    // No abort signal on purpose: a card that remounts while this loads (the page opens through redirects, the
    // Maximize copy joins) drops the last observer for a moment, and an aborted request counts as a failed
    // one. The request finishes into the cache and the next observer reads it (X3Q-P3-03).
    queryFn: ({ pageParam }) => api.alarmHistory({ ...f, limit: 50, cursor: pageParam }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: opts.refetchMs ?? false,
    ...(opts.staleTime !== undefined ? { staleTime: opts.staleTime } : {}),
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

/** v2 rule list (`include=all`): rule documents with `doc` and `unresolvedReason`. */
export function useAlarmRulesAll(siteId: string | undefined) {
  return useQuery({
    queryKey: ['alarms', 'rules', 'all', siteId ?? null] as const,
    queryFn: ({ signal }) => api.alarmRulesAll(siteId, signal),
    enabled: siteId !== undefined,
  });
}

/** Acknowledge one alarm (operator or above); refreshes every alarm list afterwards. */
export function useAckAlarm() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; note?: string }) => api.ackAlarm(v.id, v.note),
    onSuccess: () => refreshQueries(qc, ['alarms']),
  });
}
