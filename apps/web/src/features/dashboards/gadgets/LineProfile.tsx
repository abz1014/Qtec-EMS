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
import type { Trend } from '@/shared/api/types';
import { fmtNumber } from '@/shared/lib/format';
import { NO_SOURCES, lifecycle, useSourceDevices } from './data';
import { dayLabel, hhmm } from './model';
import { defineGadget, type GadgetContext, type GadgetResult } from './types';

const optionsSchema = z.object({
  /** Optional limit line, e.g. a contracted maximum demand. */
  limit: z
    .object({ value: z.number().positive(), label: z.string().min(1).max(40).default('Limit') })
    .nullable()
    .default(null),
  maxSeries: z.number().int().min(1).max(8).default(4),
  maxPoints: z.number().int().min(50).max(2000).default(600),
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
  peak: { value: number; ts: number; name: string } | null;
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

export function buildLineProfile(
  trends: Array<{ id: string; name: string; trend: Trend }>,
  o: Pick<Options, 'limit'>,
  hiddenSeries = 0,
): LineProfileData {
  const series = trends.map((t) => ({ id: t.id, name: t.name, points: trendToPoints(t.trend) }));
  let peak: LineProfileData['peak'] = null;
  for (const s of series)
    for (const [ts, v] of s.points)
      if (v !== null && (peak === null || v > peak.value)) peak = { value: v, ts, name: s.name };
  return {
    series,
    unit: trends.find((t) => t.trend.unit)?.trend.unit ?? '',
    limit: o.limit ? { value: o.limit.value, label: o.limit.label } : null,
    peak,
    hiddenSeries,
  };
}

function useLineProfile(ctx: GadgetContext<Options>): GadgetResult<LineProfileData> {
  const { query, devices } = useSourceDevices(ctx);
  const shown = devices.slice(0, ctx.options.maxSeries);
  const { period } = ctx;
  const from = toSiteIso(period.current.from);
  const to = toSiteIso(Math.min(period.now, period.current.to));
  const results = useQueries({
    queries: shown.map((d) => ({
      queryKey: ['gadget-trend', d.id, ctx.measurement, from, to, ctx.options.maxPoints] as const,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.trend(d.id, ctx.measurement, { from, to, maxPoints: ctx.options.maxPoints }, signal),
      refetchInterval: 60_000,
    })),
  });
  if (query.isSuccess && shown.length === 0) return { state: 'empty', reason: NO_SOURCES };
  const state = lifecycle([query, ...results]);
  if (state) return state;
  const data = buildLineProfile(
    shown.flatMap((d, i) =>
      results[i]?.data ? [{ id: d.id, name: d.name, trend: results[i]!.data! }] : [],
    ),
    ctx.options,
    devices.length - shown.length,
  );
  if (data.peak === null)
    return { state: 'empty', reason: 'No good readings for this measurement in this period.' };
  return { state: 'ready', data };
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
  });
  return (
    <div>
      <EChart option={option} height={ctx.size === 'large' ? 460 : 220} />
      {data.peak && (
        <dl className="gx-sum">
          <div>
            <dt>Peak</dt>
            <dd>
              <QualityValue
                value={data.peak.value}
                quality={0}
                format={(v) => fmtNumber(v, 1)}
                unit={data.unit}
              />{' '}
              <span className="gx-note-inline">
                {data.series.length > 1 ? `${data.peak.name}, ` : ''}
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
  label: 'Load profile',
  description: 'A measurement over time, with an optional limit line.',
  defaultSpan: 6,
  defaultPeriod: 'last_24h',
  defaultMeasurement: 'p_total',
  defaultOptions: { limit: null, maxSeries: 4, maxPoints: 600 },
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
      header: ['Time', ...d.series.map((s) => `${s.name} ${ctx.measurement} (${d.unit})`)],
      rows: times.map((t) => [toSiteIso(t), ...maps.map((m) => m.get(t) ?? null)]),
    };
  },
});
