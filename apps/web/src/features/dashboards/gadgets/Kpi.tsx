import { measurementLabel } from '../edit/measurements';
import { useQueries } from '@tanstack/react-query';
import { z } from 'zod';
import {
  buildCoverage,
  startOfSiteDay,
  toSiteIso,
  unallocatedNote,
  type MeterCoverage,
} from '@qtech-ems/contracts';
import { QualityValue } from '@/design';
import type { Point } from '@/design/charts';
import { api } from '@/shared/api/client';
import { useTodayDayStart, useTodayEnergyQuery, withTodayEnergy } from '@/shared/api/queries';
import { useLiveOverview } from '@/shared/live/useMeterState';
import type { OverviewDevice, Trend } from '@/shared/api/types';
import { describeSource } from '@/shared/hierarchy/resolveSources';
import { fmtNumber } from '@/shared/lib/format';
import { CoverageNote } from '@/shared/ui';
import { meterStateOf } from '@/shared/live/meterState';
import { combinePoints, type CombineMode } from '../detail/model';
import { NO_SOURCES, lifecycle, readAt } from './data';
import { MiniSpark } from './MiniSpark';
import { hhmm } from './model';
import { defineGadget, type GadgetContext, type GadgetResult } from './types';

const optionsSchema = z.object({
  aggregate: z.enum(['sum', 'avg', 'max']).default('sum'),
  digits: z.number().int().min(0).max(4).default(1),
});
type Options = z.infer<typeof optionsSchema>;

export interface KpiData {
  value: number | null;
  /** 0 good, 1 stale; otherwise the reason there is no number. */
  quality: number;
  unit: string | null;
  /** Sources with a displayable value / sources asked. */
  reporting: number;
  total: number;
  /** Which of those sources have no value, with the reason (B-2); null when none is missing. */
  coverage: MeterCoverage | null;
  staleMinutes: number | null;
  /** Today's energy is still being completed (a source has missing minutes). */
  incomplete: boolean;
  /** Day start of the site ("06:00"): the energy today figure runs from it. */
  dayStart?: string;
  /** The last 60 minutes of the measurement, combined over the sources; null when there is no trend. */
  spark: { points: Point[]; from: number; to: number } | null;
  /** Lowest and highest value so far today (the live value included); null when unknown. */
  min: { value: number; ts: number } | null;
  max: { value: number; ts: number } | null;
  /** kWh of gaps over 7 days that end today, kept out of the total (today's energy only); absent when none. */
  unallocated?: number;
}

interface Reading {
  value: number | null;
  quality: number;
  time: string | null;
  unit: string | null;
  complete: boolean;
}

/** One device's reading of a measurement. `today_kwh` is the overview's per-device daily energy. */
function readingOf(d: OverviewDevice, key: string): Reading {
  if (key === 'today_kwh') {
    // a meter that never reported measures nothing: not measured, not zero
    const never = meterStateOf(d.online, d.last_seen).kind === 'never';
    if (never) return { value: null, quality: 4, time: null, unit: 'kWh', complete: true };
    return {
      value: d.today_kwh,
      quality: d.today_kwh === null ? 2 : 0,
      time: null,
      unit: 'kWh',
      complete: d.today_complete,
    };
  }
  const v = d.values[key];
  if (!v) return { value: null, quality: 4, time: null, unit: null, complete: true };
  return { value: v.value, quality: v.quality, time: v.time, unit: v.unit, complete: true };
}

/** Up to this many meters get the whole day at 1-minute resolution; more fall back to a coarser series. */
const DAY_FINE_MAX_DEVICES = 8;

const REASON_PRIORITY = [2, 3, 4];

/** Pure: aggregate the displayable readings. When none is displayable, report why. */
export function buildKpi(
  devices: OverviewDevice[],
  key: string,
  o: Pick<Options, 'aggregate'>,
  now: number,
): KpiData {
  const rs = devices.map((d) => readingOf(d, key));
  const ok = rs.filter(
    (r) => (r.quality === 0 || r.quality === 1) && r.value !== null && Number.isFinite(r.value),
  );
  const unit = rs.find((r) => r.unit)?.unit ?? null;
  const incomplete = rs.some((r) => !r.complete);
  const isOk = (r: Reading) =>
    (r.quality === 0 || r.quality === 1) && r.value !== null && Number.isFinite(r.value);
  const cov = buildCoverage(
    devices.map((d, i) => ({
      name: d.name,
      hasData: isOk(rs[i]!),
      // a meter that has stopped answering is "communication lost"; one that answers but has no value, "no data",
      // and for live power "online, no power reading" (owner answer 45)
      reason: !d.online
        ? ('communication_lost' as const)
        : key.startsWith('p_')
          ? ('no_power_reading' as const)
          : ('no_data' as const),
    })),
  );
  const coverage = cov.missing.length > 0 ? cov : null;
  if (ok.length === 0) {
    const codes = rs.map((r) => r.quality);
    const quality = REASON_PRIORITY.find((c) => codes.includes(c)) ?? 2;
    return {
      value: null,
      quality,
      unit,
      reporting: 0,
      total: rs.length,
      coverage,
      staleMinutes: null,
      incomplete,
      spark: null,
      min: null,
      max: null,
    };
  }
  const nums = ok.map((r) => r.value as number);
  const sum = nums.reduce((a, b) => a + b, 0);
  const value =
    o.aggregate === 'avg' ? sum / nums.length : o.aggregate === 'max' ? Math.max(...nums) : sum;
  const stale = ok.filter((r) => r.quality === 1);
  const oldest = Math.min(...stale.map((r) => (r.time ? Date.parse(r.time) : now)));
  return {
    value,
    quality: stale.length ? 1 : 0,
    unit,
    reporting: ok.length,
    total: rs.length,
    coverage,
    staleMinutes: stale.length ? Math.max(0, (now - oldest) / 60_000) : null,
    incomplete,
    spark: null,
    min: null,
    max: null,
  };
}

const goodPoint = (p: Trend['points'][number], f: 'avg' | 'min' | 'max'): number | null => {
  const v = p[f];
  return p.nGood > 0 && v !== null && Number.isFinite(v) ? v : null;
};

/**
 * Pure: the lowest and highest value so far today. One meter uses its per-bucket min and max readings;
 * several can only be combined from bucket averages. The live value is merged in, so a "max today" is
 * never below what the card shows now.
 */
export function todayExtremes(
  trends: Trend[],
  mode: CombineMode,
  live: number | null,
  now: number,
): { min: KpiData['min']; max: KpiData['max'] } {
  let min: KpiData['min'] = null;
  let max: KpiData['max'] = null;
  const see = (v: number | null, ts: number, lo = v, hi = v) => {
    if (lo !== null && (min === null || lo < min.value)) min = { value: lo, ts };
    if (hi !== null && (max === null || hi > max.value)) max = { value: hi, ts };
  };
  if (trends.length === 1)
    for (const p of trends[0]!.points)
      see(null, Date.parse(p.ts), goodPoint(p, 'min'), goodPoint(p, 'max'));
  else if (trends.length > 1)
    for (const [ts, v] of combinePoints(
      trends.map((t) => t.points.map((p): Point => [Date.parse(p.ts), goodPoint(p, 'avg')])),
      mode,
    ))
      see(v, ts);
  if (trends.length > 0) see(live, now);
  return { min, max };
}

/** Pure: the combined last-hour line. */
export function lastHour(trends: Trend[], mode: CombineMode, from: number, to: number) {
  if (trends.length === 0) return null;
  const pts = combinePoints(
    trends.map((t) => t.points.map((p): Point => [Date.parse(p.ts), goodPoint(p, 'avg')])),
    mode,
  ).filter(([t]) => t >= from && t <= to);
  return pts.filter((p) => p[1] !== null).length >= 2 ? { points: pts, from, to } : null;
}

function useKpi(ctx: GadgetContext<Options>): GadgetResult<KpiData> {
  const q = useLiveOverview(30_000);
  const todayQ = useTodayEnergyQuery();
  const today = todayQ.data;
  const dayStart = useTodayDayStart();
  const devices = withTodayEnergy(q.data?.devices ?? [], today).filter(
    (d) => ctx.deviceIds === null || ctx.deviceIds.includes(d.id),
  );
  // the trend is an addition: it never fails the card, and it only exists for real tags (not today_kwh)
  const wantTrend = ctx.measurement !== 'today_kwh' && devices.length > 0 && devices.length <= 60;
  const nowMin = Math.floor(ctx.period.now / 60_000) * 60_000;
  // a few meters are read at 1-minute resolution (a whole day fits), so the extremes carry their exact minute
  const dayPoints = devices.length <= DAY_FINE_MAX_DEVICES ? 1500 : 300;
  const dayFrom = toSiteIso(startOfSiteDay(ctx.period.now));
  const hourFrom = nowMin - 3_600_000;
  const toIso = toSiteIso(nowMin + 60_000);
  const dayQ = useQueries({
    queries: devices.map((d) => ({
      queryKey: ['kpi-today', d.id, ctx.measurement, dayFrom, toIso, dayPoints] as const,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.trend(
          d.id,
          ctx.measurement,
          { from: dayFrom, to: toIso, maxPoints: dayPoints },
          signal,
        ),
      enabled: wantTrend,
      retry: false,
      refetchInterval: 60_000,
    })),
  });
  const hour = useQueries({
    queries: devices.map((d) => ({
      queryKey: ['kpi-hour', d.id, ctx.measurement, hourFrom, toIso] as const,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.trend(
          d.id,
          ctx.measurement,
          { from: toSiteIso(hourFrom), to: toIso, maxPoints: 120 },
          signal,
        ),
      enabled: wantTrend,
      retry: false,
      refetchInterval: 60_000,
    })),
  });
  const unalloc =
    ctx.measurement === 'today_kwh'
      ? devices.reduce((a, d) => a + (today?.get(d.id)?.unallocated ?? 0), 0)
      : 0;
  const state = lifecycle([q]);
  if (state) return state;
  if (devices.length === 0) return { state: 'empty', reason: NO_SOURCES };
  const data = { ...buildKpi(devices, ctx.measurement, ctx.options, ctx.period.now), dayStart };
  const all = (rs: typeof dayQ) =>
    rs.length > 0 && rs.every((r) => r.data) ? rs.map((r) => r.data!) : [];
  const mode = ctx.options.aggregate;
  const dayTrends = all(dayQ);
  const ex = todayExtremes(dayTrends, mode, data.value, ctx.period.now);
  return {
    state: 'ready',
    // today's kWh comes from the energy read, every other measurement from the live overview
    updatedAt: ctx.measurement === 'today_kwh' && today ? readAt(todayQ) : readAt(q),
    data: {
      ...data,
      spark: lastHour(all(hour), mode, hourFrom, ctx.period.now),
      min: ex.min,
      max: ex.max,
      ...(unalloc > 0 ? { unallocated: unalloc } : {}),
    },
  };
}

function View({ data, ctx }: { data: KpiData; ctx: GadgetContext<Options> }) {
  const digits = ctx.options.digits;
  return (
    <div className="gx-kpi" data-size={ctx.size}>
      <div className="gx-kpi-v">
        <QualityValue
          value={data.value}
          quality={data.quality}
          format={(v) => fmtNumber(v, digits)}
          unit={data.unit ?? undefined}
          staleMinutes={data.staleMinutes}
        />
      </div>
      {data.spark && (
        <MiniSpark
          points={data.spark.points}
          from={data.spark.from}
          to={data.spark.to}
          label="Last 60 minutes"
        />
      )}
      {data.spark && <p className="gx-note">Last 60 minutes</p>}
      {data.min && data.max && (
        <dl className="gx-sum">
          <div>
            <dt>Min today</dt>
            <dd>
              {fmtNumber(data.min.value, digits)}
              {data.unit ? ` ${data.unit}` : ''}{' '}
              <span className="gx-note-inline">{hhmm(data.min.ts)}</span>
            </dd>
          </div>
          <div>
            <dt>Max today</dt>
            <dd>
              {fmtNumber(data.max.value, digits)}
              {data.unit ? ` ${data.unit}` : ''}{' '}
              <span className="gx-note-inline">{hhmm(data.max.ts)}</span>
            </dd>
          </div>
        </dl>
      )}
      {ctx.groups?.length === 1 && ctx.groups[0]!.mode !== 'device' && (
        <p className="gx-note">
          {ctx.groups[0]!.label} · {describeSource(ctx.groups[0]!)}
        </p>
      )}
      {data.value !== null && <CoverageNote coverage={data.coverage} className="gx-note" />}
      {data.value !== null && data.incomplete && (
        <p className="gx-note">Some of today&rsquo;s minutes are missing</p>
      )}
      {data.unallocated !== undefined && (
        <p className="gx-note">{unallocatedNote(data.unallocated, 'kWh')}</p>
      )}
    </div>
  );
}

export const kpiGadget = defineGadget<KpiData, Options>({
  type: 'kpi',
  label: 'KPI tile',
  description: 'One headline number from the latest reading of the selected sources.',
  defaultSpan: 3,
  defaultPeriod: 'today_over_yesterday',
  defaultMeasurement: 'p_total',
  defaultOptions: { aggregate: 'sum', digits: 1 },
  optionsSchema,
  editFields: [
    {
      key: 'aggregate',
      label: 'Combine sources by',
      kind: 'select',
      choices: [
        { value: 'sum', label: 'Sum' },
        { value: 'avg', label: 'Average' },
        { value: 'max', label: 'Highest' },
      ],
    },
    { key: 'digits', label: 'Decimals', kind: 'number' },
  ],
  live: true,
  useData: useKpi,
  View,
  unit: (_ctx, data) => data?.unit ?? null,
  toCsv: (data, ctx) => ({
    header: ['Measurement', 'Value', 'Unit', 'Quality', 'Sources reporting', 'Sources'],
    rows: [
      [
        measurementLabel(ctx.measurement, data.dayStart),
        data.value,
        data.unit,
        data.quality === 0 ? 'good' : data.quality === 1 ? 'stale' : 'no value',
        data.reporting,
        data.total,
      ],
    ],
  }),
});
