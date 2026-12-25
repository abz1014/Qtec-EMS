import { useMemo } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DEFAULT_CALENDAR_RULE,
  NODE_ENERGY_COUNTER_UNITS,
  SITE_TIMEZONE,
  needsSubHourData,
  productionDayAt,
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

/** "This month" and longer are re-read every 5 minutes (owner answer C8, 2026-12-18). */
export const LONG_ENERGY_REFETCH_MS = 5 * 60_000;

/** A window of a month or more: 28 days, less a day so a February with a moved day start still counts. */
export function isLongRange(from: string | number, to: string | number): boolean {
  const ms = (v: string | number) => (typeof v === 'number' ? v : Date.parse(v));
  return ms(to) - ms(from) >= 27 * 86_400_000;
}

/**
 * The end asked for in a period that is still open: now, or for "This month" and longer the last 5-minute step, so
 * that the request (and with it the cache key) does not change every minute. Cards with the same period get the
 * same step. `from` and `to` are the whole period.
 */
export function openPeriodEnd(from: number, to: number, now: number): number {
  if (now >= to || !isLongRange(from, to)) return Math.min(to, now);
  const step = now - (now % LONG_ENERGY_REFETCH_MS);
  return step > from ? step : now;
}

/** The interval of an open window: a minute, or 5 minutes for "This month" and longer. */
export const openRefetchMs = (long: boolean) =>
  long ? LONG_ENERGY_REFETCH_MS : OPEN_ENERGY_REFETCH_MS;

/**
 * Refetch interval for an energy window. A window that ends in the future keeps growing, so it is
 * re-read (`openRefetchMs`); a closed window never changes. An explicit `refetchMs` always wins. `long` says the
 * window is "This month" or longer.
 */
export function energyRefetchMs(
  to: string,
  explicit?: number | false,
  now: number = Date.now(),
  long = false,
): number | false {
  if (explicit !== undefined) return explicit;
  const end = Date.parse(to);
  return Number.isFinite(end) && end > now ? openRefetchMs(long) : false;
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
      // the API's share of the period and reason (F-10): screens read these, they never work out their own
      ...(x.coverage !== undefined ? { coverage: x.coverage } : {}),
      ...(x.reason !== undefined ? { reason: x.reason } : {}),
      // kWh only: an unallocated amount of a kvarh or kVAh counter is not a kWh figure
      ...((x.unallocated ?? 0) > 0 &&
      x.unit !== null &&
      NODE_ENERGY_COUNTER_UNITS[x.unit]?.[1] === 'kWh'
        ? { unallocatedKwh: x.unallocated }
        : {}),
    })),
  };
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
  weekStartDay: number;
  settled: boolean;
} {
  const q = useProductionCalendar(enabled);
  const site = useActiveSite(enabled);
  return {
    rules: q.data?.rules ?? DEFAULT_RULES,
    timeZone: q.data?.timeZone ?? SITE_TIMEZONE,
    weekStartDay: q.data?.weekStartDay ?? 1,
    // not settled while the sites list or the calendar is still loading
    settled: !q.isLoading && !site.isLoading,
  };
}

/** The site's production calendar as the period presets cut with it (one object while the calendar is unchanged). */
export function usePeriodCut(enabled = true): PeriodCut {
  const { rules, timeZone, weekStartDay } = useCalendarCut(enabled);
  return useMemo(() => ({ rules, timeZone, weekStartDay }), [rules, timeZone, weekStartDay]);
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
  return useTodayEnergyQuery().data;
}

/** `useTodayEnergy` as a query, for a card that says when its figure was read. */
export function useTodayEnergyQuery() {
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
  return q;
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
          grain: 'day',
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

/** "Limits and targets" (contract MDI, emission factor, limits). Disabled until the site id is known (from the hierarchy). */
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

/**
 * An energy read starts on a whole hour. "Last 24 h" starts inside an hour (now minus 24 h), but the hourly
 * roll-ups cannot split that hour: without this the whole of it would be added, more than 24 hours.
 */
export function hourReadFrom(from: string): string {
  const t = Date.parse(from);
  if (!(t % 3_600_000)) return from;
  return new Date(Math.ceil(t / 3_600_000) * 3_600_000).toISOString();
}

/**
 * The balance's poll interval. A long open period is read again when its request reaches the next 5-minute step
 * (`openPeriodEnd`); the timer is then only the backstop for a clock that stands still, so it is a minute longer and
 * does not read each step twice.
 */
export const balanceRefetchMs = (long: boolean) =>
  long ? LONG_ENERGY_REFETCH_MS + OPEN_ENERGY_REFETCH_MS : OPEN_ENERGY_REFETCH_MS;

/**
 * `refetchInterval` of an energy read: its usual interval, but a failed read is tried again after a minute, so a
 * short network failure does not leave a long card on the error until its next 5-minute read.
 */
export const orRetry =
  (usual: number | false) =>
  (query: { state: { status: string } }): number | false =>
    query.state.status === 'error' ? OPEN_ENERGY_REFETCH_MS : usual;

/** GET /nodes/:id/energy-balance. */
export function useEnergyBalance(p: BalanceParams | null, opts: { long?: boolean } = {}) {
  return useQuery({
    queryKey: ['energy-balance', p] as const,
    queryFn: ({ signal }) => {
      const { nodeId, ...q } = p as BalanceParams;
      return api.energyBalance(nodeId, { ...q, from: hourReadFrom(q.from) }, signal);
    },
    enabled: p !== null,
    // `long` is judged on the whole period: the request stops near now, which is short early in the month
    refetchInterval: orRetry(
      balanceRefetchMs(opts.long ?? (p !== null && isLongRange(p.from, p.to))),
    ),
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
