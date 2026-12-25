import { measurementLabel } from '../edit/measurements';
import { useQueries } from '@tanstack/react-query';
import { z } from 'zod';
import { toSiteIso } from '@qtech-ems/contracts';
import { QualityValue } from '@/design';
import {
  EChart,
  buildLineOption,
  useChartPalette,
  useReducedMotion,
  type Point,
} from '@/design/charts';
import { api } from '@/shared/api/client';
import { useLiveOverview } from '@/shared/live/useMeterState';
import type { Trend } from '@/shared/api/types';
import { fmtNumber } from '@/shared/lib/format';
import { NO_SOURCES, lifecycle, liveOptional, sourceUnits, useSourceDevices, readAt } from './data';
import { dayLabel, hhmm, liveTotal, peakBasisLabel, sumPoints } from './model';
import { defineGadget, type GadgetContext, type GadgetResult } from './types';

const optionsSchema = z.object({
  /** Optional limit line, e.g. a contracted maximum demand. */
  limit: z
    .object({ value: z.number().positive(), label: z.string().min(1).max(40).default('Limit') })
    .nullable()
    .default(null),
  maxSeries: z.number().int().min(1).max(8).default(4),
  maxPoints: z.number().int().min(50).max(2000).default(1500),
});
type Options = z.infer<typeof optionsSchema>;

export interface LineSeries {
  id: string;
  name: string;
  points: Point[];
}

export interface LineProfileData {
  series: LineSeries[];
  unit: string;
  limit: { value: number; label: string } | null;
  /** Highest average point across all series. */
  peak: { value: number; ts: number; name: string; live: boolean } | null;
  /** What the peak is: "Peak 1-min kW", "Peak hourly average kW (sum of meters)", ... */
  peakLabel: string;
  /** Visible window; ends at now when the period covers it. */
  xRange: { from: number; to: number } | null;
  /** Series left out because of maxSeries. */
  hiddenSeries: number;
}

/** Pure: a trend point with no good samples is a gap (null), not a zero. */
export function trendToPoints(t: Trend): Point[] {
  return t.points.map((p) => [
    Date.parse(p.ts),
    p.nGood > 0 && p.avg !== null && Number.isFinite(p.avg) ? p.avg : null,
  ]);
}

/**
 * One drawn line: a source, with the trend of every device behind it (summed when there are several).
 * `live` is the current total per source id; when given, it is appended as the last point and merged into the
 * peak, so a live value is never above a "peak" that covers now.
 */
export function buildLineProfile(
  trends: Array<{ id: string; name: string; trend: Trend; parts?: Trend[] }>,
  o: Pick<Options, 'limit'>,
  hiddenSeries = 0,
  live: { values: Record<string, number | null>; at: number; from: number } | null = null,
): LineProfileData {
  const peakCandidates: Array<{ name: string; pts: Point[] }> = [];
  const series = trends.map((t) => {
    const multi = !!t.parts && t.parts.length > 1;
    const points = multi ? sumPoints(t.parts!.map(trendToPoints)) : trendToPoints(t.trend);
    // one meter: the highest reading in each bucket; several: the sum of bucket averages
    peakCandidates.push({
      name: t.name,
      pts: multi
        ? points
        : t.trend.points.map((p): Point => [
            Date.parse(p.ts),
            p.nGood > 0 && p.max !== null && Number.isFinite(p.max) ? p.max : null,
          ]),
    });
    const lv = live?.values[t.id];
    const withLive: Point[] =
      live && lv !== null && lv !== undefined && live.at > (points[points.length - 1]?.[0] ?? 0)
        ? [...points, [live.at, lv]]
        : points;
    return { id: t.id, name: t.name, points: withLive };
  });
  let peak: LineProfileData['peak'] = null;
  for (const c of peakCandidates)
    for (const [ts, v] of c.pts)
      if (v !== null && (peak === null || v > peak.value))
        peak = { value: v, ts, name: c.name, live: false };
  if (live)
    for (const t of trends) {
      const lv = live.values[t.id];
      if (lv !== null && lv !== undefined && (peak === null || lv > peak.value))
        peak = { value: lv, ts: live.at, name: t.name, live: true };
    }
  const unit = trends.find((t) => t.trend.unit)?.trend.unit ?? '';
  const multi = trends.some((t) => t.parts && t.parts.length > 1);
  return {
    series,
    unit,
    limit: o.limit ? { value: o.limit.value, label: o.limit.label } : null,
    peak,
    peakLabel: peakBasisLabel(
      trends[0]?.trend.resolution ?? '1m',
      multi ? 'sum_of_averages' : 'max',
      unit,
    ),
    xRange: live ? { from: live.from, to: live.at } : null,
    hiddenSeries,
  };
}

function useLineProfile(ctx: GadgetContext<Options>): GadgetResult<LineProfileData> {
  const { query, devices } = useSourceDevices(ctx);
  const units = sourceUnits(ctx, devices).filter((u) => u.deviceIds.length > 0);
  const shown = units.slice(0, ctx.options.maxSeries);
  const shownDevices = [...new Set(shown.flatMap((u) => u.deviceIds))];
  const { period } = ctx;
  const from = toSiteIso(period.current.from);
  const to = toSiteIso(Math.min(period.now, period.current.to));
  const overview = useLiveOverview(30_000);
  const results = useQueries({
    queries: shownDevices.map((id) => ({
      queryKey: ['gadget-trend', id, ctx.measurement, from, to, ctx.options.maxPoints] as const,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.trend(id, ctx.measurement, { from, to, maxPoints: ctx.options.maxPoints }, signal),
      refetchInterval: 60_000,
    })),
  });
  if (query.isSuccess && shownDevices.length === 0) return { state: 'empty', reason: NO_SOURCES };
  const state = lifecycle([query, ...results, liveOptional(overview)]);
  if (state) return state;
  // a period that includes now ends at now with the live reading; a past period is history only
  const covers = period.current.to >= period.now;
  const unitOf = results.find((r) => r.data?.unit)?.data?.unit ?? null;
  const byDevice = new Map(shownDevices.map((id, i) => [id, results[i]?.data]));
  const data = buildLineProfile(
    shown.flatMap((u) => {
      const parts = u.deviceIds.flatMap((id) => (byDevice.get(id) ? [byDevice.get(id)!] : []));
      // a source with a device that returned nothing is dropped: a partial sum would read as a real, lower load
      return parts.length === u.deviceIds.length && parts.length > 0
        ? [{ id: u.id, name: u.name, trend: parts[0]!, parts }]
        : [];
    }),
    ctx.options,
    units.length - shown.length,
    covers
      ? {
          values: Object.fromEntries(
            shown.map((u) => [
              u.id,
              liveTotal(overview.data?.devices ?? [], u.deviceIds, ctx.measurement, unitOf),
            ]),
          ),
          at: period.now,
          from: period.current.from,
        }
      : null,
  );
  if (data.peak === null)
    return { state: 'empty', reason: 'No good readings for this measurement in this period.' };
  return { state: 'ready', data, updatedAt: readAt(...(results.length ? results : [overview])) };
}

function View({ data, ctx }: { data: LineProfileData; ctx: GadgetContext<Options> }) {
  const palette = useChartPalette();
  const reduced = useReducedMotion();
  const option = buildLineOption({
    series: data.series.map((s, i) => ({
      name: s.name,
      points: s.points,
      area: i === 0 && data.series.length === 1,
    })),
    palette,
    reducedMotion: reduced,
    unit: data.unit,
    limits: data.limit ? [data.limit] : undefined,
    xRange: data.xRange ?? undefined,
  });
  return (
    <div>
      <EChart option={option} height={ctx.size === 'large' ? 460 : 220} />
      {data.peak && (
        <dl className="gx-sum">
          <div>
            <dt>{data.peakLabel}</dt>
            <dd>
              <QualityValue
                value={data.peak.value}
                quality={0}
                format={(v) => fmtNumber(v, 1)}
                unit={data.unit}
              />{' '}
              <span className="gx-note-inline">
                {data.series.length > 1 ? `${data.peak.name}, ` : ''}
                {data.peak.live ? 'now, ' : ''}
                {dayLabel(data.peak.ts)} {hhmm(data.peak.ts)}
              </span>
            </dd>
          </div>
          {data.limit && data.peak.value > data.limit.value && (
            <div>
              <dt>{data.limit.label}</dt>
              <dd>exceeded</dd>
            </div>
          )}
        </dl>
      )}
      {data.hiddenSeries > 0 && (
        <p className="gx-note">+{data.hiddenSeries} more sources not drawn</p>
      )}
    </div>
  );
}

export const lineProfileGadget = defineGadget<LineProfileData, Options>({
  type: 'line_profile',
  allMeters: true,
  label: 'Load profile',
  description: 'A measurement over time, with an optional limit line.',
  defaultSpan: 6,
  defaultPeriod: 'last_24h',
  defaultMeasurement: 'p_total',
  defaultOptions: { limit: null, maxSeries: 4, maxPoints: 1500 },
  optionsSchema,
  editFields: [
    { key: 'limit.value', label: 'Limit value', kind: 'number' },
    { key: 'limit.label', label: 'Limit label', kind: 'text' },
    { key: 'maxSeries', label: 'Sources drawn', kind: 'number' },
  ],
  useData: useLineProfile,
  View,
  unit: (_ctx, data) => data?.unit ?? null,
  toCsv: (d, ctx) => {
    const times = [...new Set(d.series.flatMap((s) => s.points.map((p) => p[0])))].sort(
      (a, b) => a - b,
    );
    const maps = d.series.map((s) => new Map(s.points));
    return {
      header: [
        'Time',
        ...d.series.map((s) => `${s.name} ${measurementLabel(ctx.measurement)} (${d.unit})`),
      ],
      rows: times.map((t) => [toSiteIso(t), ...maps.map((m) => m.get(t) ?? null)]),
    };
  },
});
