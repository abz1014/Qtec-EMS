/** Data behind the Trends screen: tags and wiring of the meters in view, the plotted points and the headline numbers. */
import { useCallback, useMemo } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import {
  startsProductionDay,
  type DeviceTag,
  type NodeEnergy,
  type PeriodCut,
  type TrendBatchResponse,
} from '@qtech-ems/contracts';
import { bucketKwh } from '@/features/energy/model';
import { api, request } from '@/shared/api/client';
import { queryKeys } from '@/shared/api/queries';
import {
  productionRangeBlocked,
  readsProductionDays,
  withProductionDays,
} from '@/shared/api/energyQueries';
import { useLiveOverview } from '@/shared/live/useMeterState';
import { isDisplayable } from '@/shared/lib/quality';
import { useLiveTrendBatch, useTrendBatch } from '../v2/batch';
import { PAL12 } from '../v2/model';
import { energyGrid } from '../v2/stack';
import { pointsOf, stepOf, type ExploreSeries, type XY } from './chart';
import { ENERGY_TAG, lineName, unitGroup, type Plan, type PlotLine, type Tags } from './lines';
import type { Plant } from './plant';
import { AGO, type Ago, type Range, type View } from './view';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The tags (and units) each device reports (`GET /devices/:id/tags`). */
export function useDeviceTags(ids: readonly string[]): { tags: Tags; pending: boolean } {
  const list = useMemo(() => [...new Set(ids)].sort(), [ids]);
  const results = useQueries({
    queries: list.map((id) => ({
      queryKey: queryKeys.deviceTags(id),
      queryFn: ({ signal }: { signal: AbortSignal }) => api.deviceTags(id, signal),
      staleTime: 5 * 60_000,
    })),
  });
  const sig = results.map((r) => `${r.status}:${r.dataUpdatedAt}`).join('|');
  return useMemo(() => {
    const tags = new Map<string, Map<string, string | null>>();
    list.forEach((id, i) => {
      const data = results[i]?.data as DeviceTag[] | undefined;
      if (Array.isArray(data)) tags.set(id, new Map(data.map((t) => [t.key, t.unit])));
    });
    return { tags, pending: results.some((r) => r.isPending) };
    // `sig` stands for the query results: it changes exactly when one of them does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig, list]);
}

/** kWh of `devices` over the range, per hour, per day or per production day. */
function useEnergy(
  devices: readonly string[],
  from: number,
  to: number,
  grain: 'hour' | 'day',
  cut: PeriodCut,
  opts: { enabled: boolean; live: boolean },
) {
  const ids = [...new Set(devices)].sort();
  const iso = { from: new Date(from).toISOString(), to: new Date(to).toISOString() };
  // a window that starts on a production day start reads its days as production days (F-1b)
  const prodDays =
    grain === 'day' &&
    startsProductionDay(cut, from) &&
    readsProductionDays({ grain, ...iso, cut });
  const select = useCallback(
    (d: NodeEnergy) => (prodDays ? withProductionDays(d, cut) : d),
    [prodDays, cut],
  );
  const read = prodDays ? 'hour' : grain;
  return useQuery({
    queryKey: ['trends-energy', ids.join(','), from, to, read] as const,
    select,
    enabled: opts.enabled && ids.length > 0 && !productionRangeBlocked(cut, from, to),
    refetchInterval: opts.live ? 60_000 : false,
    queryFn: ({ signal }) =>
      api.nodeEnergy({ deviceId: ids, tagKey: ENERGY_TAG, ...iso, grain: read }, signal),
  });
}

export const grainOf = (view: View, r: Range): 'hour' | 'day' =>
  view.grain ?? (r.to - r.from > 48 * HOUR ? 'day' : 'hour');

export interface Plotted {
  series: ExploreSeries[];
  /** One entry per line of the plan, in order. */
  points: XY[][];
  step: number;
  loading: boolean;
  error: boolean;
  /** Series the server could not read. */
  notes: string[];
  /** The meter each batch line was read from; null for a sum of several. */
  deviceOf: Array<string | null>;
}

const colorOf = (i: number) => PAL12[i % PAL12.length]!;

/** The points of every planned line: `/trends` for readings, `/energy/nodes` for kWh. */
export function usePlot(
  view: View,
  plan: Plan,
  plant: Plant,
  range: Range,
  cut: PeriodCut,
  opts: { paused: boolean; enabled: boolean },
): Plotted {
  const live = range.live && view.live;
  const energy = plan.energy;
  const now = plan.lines.filter((l) => !l.ago);
  const on = opts.enabled && !energy;

  const main = useLiveTrendBatch(
    on ? now.map((l) => l.param).join(',') : '',
    range.from,
    range.to,
    { live, paused: opts.paused, enabled: on && now.length > 0 },
  );
  // one read per "earlier" offset: the same lines over the range moved back by it
  const earlier = (ago: Ago) => plan.lines.filter((l) => l.ago === ago);
  const useEarlier = (ago: Ago) =>
    useTrendBatch(
      on
        ? earlier(ago)
            .map((l) => l.param)
            .join(',')
        : '',
      range.from - AGO[ago].ms,
      range.to - AGO[ago].ms,
      { live: false, enabled: on && earlier(ago).length > 0 },
    );
  const dayBack = useEarlier('1d');
  const weekBack = useEarlier('1w');

  const grain = grainOf(view, range);
  const ids = (ago?: Ago) => plan.lines.filter((l) => l.ago === ago).flatMap((l) => l.devices);
  const eOpts = { enabled: opts.enabled && energy, live: live && !opts.paused };
  const eMain = useEnergy(ids(), range.from, range.to, grain, cut, eOpts);
  const eDay = useEnergy(
    ids('1d'),
    range.from - AGO['1d'].ms,
    range.to - AGO['1d'].ms,
    grain,
    cut,
    eOpts,
  );
  const eWeek = useEnergy(
    ids('1w'),
    range.from - AGO['1w'].ms,
    range.to - AGO['1w'].ms,
    grain,
    cut,
    eOpts,
  );

  const queries = energy
    ? [eMain, eDay, eWeek].filter((_, i) => ids([undefined, '1d', '1w'][i] as Ago).length > 0)
    : [main, dayBack, weekBack].filter(
        (_, i) => [now.length, earlier('1d').length, earlier('1w').length][i]! > 0,
      );

  const notes: string[] = [];
  const deviceOf: Array<string | null> = [];
  const seen: Record<string, number> = {};
  let resolution: TrendBatchResponse['resolution'] | undefined;
  const points: XY[][] = plan.lines.map((l: PlotLine) => {
    const shift = l.ago ? AGO[l.ago].ms : 0;
    if (energy) {
      const data = l.ago === '1d' ? eDay.data : l.ago === '1w' ? eWeek.data : eMain.data;
      const g = energyGrid(data, [{ deviceIds: l.devices }]);
      deviceOf.push(l.devices.length === 1 ? l.devices[0]! : null);
      return g.times.map((t, k) => ({ t: t + shift, v: g.values[0]![k]! }));
    }
    const res = l.ago === '1d' ? dayBack.data : l.ago === '1w' ? weekBack.data : main.data;
    const key = l.ago ?? '';
    const k = (seen[key] = (seen[key] ?? -1) + 1);
    const got = res?.series[k];
    deviceOf.push(got?.deviceId ?? null);
    if (!got) return [];
    resolution ??= res?.resolution;
    if (got.error) {
      notes.push(
        got.error === 'no_total_meter'
          ? `${l.place}: no total meter, so it cannot be drawn as one line.`
          : `${l.place}: this meter does not report ${l.what.toLowerCase()}.`,
      );
      return [];
    }
    return pointsOf(got, l.field).map((p) => ({ ...p, t: p.t + shift }));
  });

  const step = energy ? (grain === 'day' ? DAY : HOUR) : stepOf(resolution);
  const series: ExploreSeries[] = plan.lines.map((l, i) => {
    const stacked = energy && view.src === '@each';
    const got = !energy && !l.ago && i === 0 ? main.data?.series[0] : undefined;
    return {
      name: lineName(l, plan, plant),
      color: colorOf(i),
      unit: l.unit,
      dp: l.dp,
      axis: l.axis,
      points: points[i]!,
      ...(l.ago ? { dashed: true } : {}),
      ...(l.field === 'max' && !l.ago ? { area: true } : {}),
      ...(energy ? { bar: true } : {}),
      ...(stacked ? { stack: 'all' } : {}),
      ...(view.band && got
        ? {
            band: got.points.map((p) => ({
              t: Date.parse(p.ts),
              min: p.nGood === 0 ? null : p.min,
              max: p.nGood === 0 ? null : p.max,
            })),
          }
        : {}),
    };
  });

  return {
    series,
    points,
    step,
    loading: queries.some((q) => q.isLoading),
    error: queries.some((q) => q.isError),
    notes,
    deviceOf,
  };
}

/* ---------- headline numbers ---------- */

export interface Stat {
  label: string;
  value: number | null;
  dp: number;
  unit: string;
  sub: string;
}

interface DeviceStat {
  key: string;
  max: number | null;
  maxAt: string | null;
  avg: number | null;
}

/** Highest (with its time) and average of one tag of one meter, as the meter pages count them. */
export function useDeviceStat(
  deviceId: string | null,
  tag: string,
  range: Range,
  live: boolean,
  enabled: boolean,
) {
  return useQuery({
    queryKey: ['trends-stats', deviceId, tag, range.from, range.to] as const,
    enabled: enabled && !!deviceId,
    refetchInterval: live ? 30_000 : false,
    queryFn: async ({ signal }) => {
      const r = await request<{ stats: DeviceStat[] }>(
        `/devices/${encodeURIComponent(deviceId!)}/stats`,
        {
          keys: tag,
          from: new Date(range.from).toISOString(),
          to: new Date(range.to).toISOString(),
        },
        { signal },
      );
      return r.stats.find((s) => s.key === tag) ?? null;
    },
  });
}

/**
 * The reading now, from the live values: the meters' own, added up for several incomers (additive values only).
 * Null when any of them has no good reading now.
 */
export function useNowReading(line: PlotLine | undefined): { value: number; at: number } | null {
  const { data } = useLiveOverview();
  if (!line || !data) return null;
  let sum = 0;
  let at = Infinity;
  if (line.devices.length > 1 && !['kW', 'A'].includes(unitGroup(line.unit))) return null;
  for (const id of line.devices) {
    const d = data.devices.find((x) => x.id === id);
    const v = d?.values[line.tag];
    if (!d?.online || !v || !isDisplayable(v.quality, v.value)) return null;
    sum += v.value!;
    at = Math.min(at, Date.parse(v.time));
  }
  return line.devices.length ? { value: sum, at } : null;
}

export interface EnergyUsed {
  total: number | null;
  /** Some readings are missing, so the figure is lower than what was used. */
  partial: boolean;
}

/** kWh of the first line's meters over the range, from their counters (never from average kW). */
export function useEnergyUsed(
  devices: readonly string[],
  range: Range,
  cut: PeriodCut,
  enabled: boolean,
): EnergyUsed | null {
  // the counters are kept per hour: a range that does not start and end on an hour has no figure
  const whole = range.from % HOUR === 0 && range.to % HOUR === 0;
  const grain = range.to - range.from > 48 * HOUR ? 'day' : 'hour';
  const q = useEnergy(devices, range.from, range.to, grain, cut, {
    enabled: enabled && whole,
    live: range.live,
  });
  if (!q.data || !whole) return null;
  return energyUsedOf(q.data, devices, range);
}

export function energyUsedOf(
  data: NodeEnergy,
  devices: readonly string[],
  range: Pick<Range, 'live' | 'shownTo'>,
): EnergyUsed {
  let total: number | null = null;
  let partial = false;
  const bucket = data.grain === 'hour' ? HOUR : DAY;
  for (const id of new Set(devices)) {
    const d = data.devices.find((x) => x.deviceId === id);
    if (!d || d.series.length === 0) {
      partial = true;
      continue;
    }
    for (const b of d.series) {
      const v = bucketKwh(b, d.unit);
      if (v !== null) total = (total ?? 0) + v;
      // the running hour or day is always unfinished: only finished ones count against completeness
      const finished = !range.live || Date.parse(b.ts) + bucket <= range.shownTo;
      if (finished && !b.complete) partial = true;
    }
  }
  return { total, partial };
}
