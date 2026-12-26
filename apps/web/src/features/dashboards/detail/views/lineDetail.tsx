import { useState } from 'react';
import { useChartPalette, useReducedMotion, type Point } from '@/design/charts';
import { useSiteSettings } from '@/shared/api/queries';
import type { Trend } from '@/shared/api/types';
import { NO_SOURCES, lifecycle, sourceUnits, useSourceDevices } from '../../gadgets/data';
import {
  demandPoints,
  maxDemandScope,
  refinePeakAt,
  useRefinedPeak,
} from '../../gadgets/DemandMdi';
import { todayExtremes } from '../../gadgets/Kpi';
import { trendToPoints } from '../../gadgets/LineProfile';
import { buildDetailLine, type DetailLineSeries } from '../charts';
import { RESOLUTION_WORD, useTrendSets } from '../hooks';
import {
  combinePoints,
  fmtDigits,
  fmtSiteDateTime,
  powerFactorOf,
  seriesStats,
  statSummary,
  type CombineMode,
} from '../model';
import type { DetailCtx, DetailResult, SummaryItem } from '../types';
import { DetailChart } from '../ui';

type Kind = 'kpi' | 'line_profile' | 'demand_mdi';

interface LineOptions {
  aggregate?: 'sum' | 'avg' | 'max';
  limit?: { value: number; label: string } | null;
  maxSeries?: number;
  contractMdiKw?: number | null;
}

const distinct = (ids: string[]) => [...new Set(ids)];

/** One trend as plotted points, in kW when it is a power tag (W and MW are converted). */
function scaledPoints(t: Trend): Point[] {
  const f = powerFactorOf(t.unit);
  const pts = trendToPoints(t);
  return f && f.factor !== 1
    ? pts.map(([ts, v]): Point => [ts, v === null ? null : v * f.factor])
    : pts;
}

/** Pure: the drawn series for a set of units, each a combination of its devices' trends. */
export function lineSeriesFor(
  kind: Kind,
  units: Array<{ name: string; deviceIds: string[] }>,
  byDevice: Map<string, Trend>,
  aggregate: CombineMode,
  each: boolean,
): { name: string; points: Point[] }[] {
  const of = (ids: string[], mode: CombineMode) =>
    combinePoints(
      ids.flatMap((id) => (byDevice.has(id) ? [scaledPoints(byDevice.get(id)!)] : [])),
      mode,
    );
  const allIds = distinct(units.flatMap((u) => u.deviceIds));
  if (kind === 'demand_mdi') {
    const trends = allIds.flatMap((id) => (byDevice.has(id) ? [byDevice.get(id)!] : []));
    return [
      { name: 'Demand', points: trends.length === allIds.length ? demandPoints(trends) : [] },
    ];
  }
  if (kind === 'line_profile')
    return units.map((u) => ({ name: u.name, points: of(u.deviceIds, 'sum') }));
  const total = { name: 'Total', points: of(allIds, aggregate) };
  return each && units.length > 1
    ? [total, ...units.map((u) => ({ name: u.name, points: of(u.deviceIds, 'sum') }))]
    : [total];
}

function useLineCore(d: DetailCtx, kind: Kind): DetailResult {
  const { ctx, period } = d;
  const o = ctx.options as LineOptions;
  const palette = useChartPalette();
  const reduced = useReducedMotion();
  const [each, setEach] = useState(false);
  const { query, devices } = useSourceDevices(ctx);
  const allUnits = sourceUnits(ctx, devices).filter((u) => u.deviceIds.length > 0);
  const units = kind === 'line_profile' ? allUnits.slice(0, o.maxSeries ?? 4) : allUnits;
  const end = Math.min(period.now, period.current.to);
  const unitIds = distinct(units.flatMap((u) => u.deviceIds));
  const max = maxDemandScope(
    kind === 'demand_mdi' ? ctx.groups : null,
    unitIds,
    period.current.from,
    end,
  );
  const ids = max.ids;
  const settings = useSiteSettings(kind === 'line_profile' ? undefined : (ctx.siteId ?? undefined));

  const to = max.to;
  const cur = useTrendSets(ids, ctx.measurement, period.current.from, to);
  const prevRange = period.previous
    ? { from: period.previous.from, to: period.previous.from + (to - period.current.from) }
    : null;
  const prev = useTrendSets(
    prevRange ? ids : [],
    ctx.measurement,
    prevRange?.from ?? 0,
    prevRange?.to ?? 0,
  );

  // a single meter's peak over a long period is an hourly bucket: its minute is read like the gadget does
  const refined = useRefinedPeak(
    kind === 'demand_mdi' ? ids : [],
    ctx.measurement,
    cur.flatMap((q) => (q.data ? [q.data] : [])),
  );

  if (query.isSuccess && max.none) return { state: 'empty', reason: max.note! };
  if (query.isSuccess && ids.length === 0) return { state: 'empty', reason: NO_SOURCES };
  const state = lifecycle([query, ...cur, ...prev]);
  if (state) return state;

  const aggregate: CombineMode = o.aggregate ?? 'sum';
  const curMap = new Map(ids.map((id, i) => [id, cur[i]!.data!]));
  const series = lineSeriesFor(
    kind,
    kind === 'demand_mdi' ? [{ name: 'Demand', deviceIds: ids }] : units,
    curMap,
    aggregate,
    each,
  );
  const primary = series[0]!;
  const first = cur[0]!.data!;
  const pf = powerFactorOf(first.unit);
  let stats = seriesStats(primary.points);
  if (stats.present === 0)
    return { state: 'empty', reason: 'No good readings for this measurement in this period.' };
  if (kind === 'demand_mdi' && ids.length === 1 && stats.max) {
    const exact = refinePeakAt(stats.max.value, refined);
    if (exact !== null) stats = { ...stats, max: { value: stats.max.value, ts: exact } };
  }
  // One meter: the card's minimum and maximum are the lowest and highest readings (the buckets' own
  // min and max), not of the averages, so the detail view states the same numbers and minutes.
  if (kind === 'kpi' && ids.length === 1) {
    const f = pf?.factor ?? 1;
    const ex = todayExtremes([first], aggregate, null, period.now);
    stats = {
      ...stats,
      min: ex.min ? { value: ex.min.value * f, ts: ex.min.ts } : stats.min,
      max: ex.max ? { value: ex.max.value * f, ts: ex.max.ts } : stats.max,
    };
  }
  const unit = pf?.unit ?? first.unit ?? '';
  const digits = unit === 'kW' ? 1 : 2;

  // the comparison follows the primary series; several drawn lines would need one comparison each
  let compare: DetailLineSeries | null = null;
  if (prevRange && period.previous && (kind !== 'line_profile' || units.length === 1)) {
    const pm = new Map(ids.map((id, i) => [id, prev[i]!.data!]));
    const p0 = lineSeriesFor(kind, units, pm, aggregate, false)[0]!;
    compare = {
      name: period.previous.label,
      points: p0.points.map(([ts, v]): Point => [ts + period.shiftMs, v]),
      color: palette.nd,
      compare: true,
    };
  }

  const limitValue =
    kind === 'line_profile'
      ? (o.limit?.value ?? null)
      : (o.contractMdiKw ?? settings.data?.contractMdiKw ?? null);
  const limitLabel = kind === 'line_profile' ? (o.limit?.label ?? 'Limit') : 'Contract MDI';
  const limit =
    limitValue !== null && unit === 'kW' ? { value: limitValue, label: limitLabel } : null;

  const drawn: DetailLineSeries[] = [
    ...series.map((s, i) => ({
      name: s.name,
      points: s.points,
      area: i === 0 && series.length === 1,
    })),
    ...(compare ? [compare] : []),
  ];
  const option = buildDetailLine({
    series: drawn,
    palette,
    reducedMotion: reduced,
    unit,
    digits,
    limit,
    peak: stats.max,
  });

  const summary: SummaryItem[] = statSummary(stats, digits, unit, {
    latest: kind !== 'demand_mdi',
  });
  if (kind === 'demand_mdi')
    summary[2] = {
      label: 'Peak demand',
      value: fmtDigits(stats.max?.value, digits, unit),
      note: summary[2]?.note,
    };
  if (limit && stats.max) {
    const pct = (stats.max.value / limit.value) * 100;
    summary.splice(
      kind === 'demand_mdi' ? 3 : 4,
      0,
      { label: limit.label, value: fmtDigits(limit.value, 0, unit) },
      {
        label: `Peak vs ${limit.label}`,
        value: `${fmtDigits(pct, 0)}%`,
        note: pct > 100 ? 'Above the limit' : undefined,
      },
    );
  }

  const times = [...new Set(series.flatMap((s) => s.points.map((p) => p[0])))].sort(
    (a, b) => a - b,
  );
  const maps = [...series, ...(compare ? [compare] : [])].map((s) => new Map(s.points));
  const names = [...series.map((s) => s.name), ...(compare ? [compare.name] : [])];
  const notes: string[] = [
    `Interval averages at ${RESOLUTION_WORD[first.resolution] ?? first.resolution} resolution; gaps are left empty, never drawn as zero.`,
  ];
  if (kind === 'demand_mdi')
    notes.push(
      units.length > 1 || ids.length > 1
        ? 'Several meters: the sum of their interval averages.'
        : 'One meter: the highest sample in each interval.',
    );
  if (kind === 'line_profile' && allUnits.length > units.length)
    notes.push(`${allUnits.length - units.length} more sources are not drawn.`);
  if (period.previous && !compare) notes.push('The comparison is drawn when one series is shown.');

  const chart = (
    <>
      {kind === 'kpi' && units.length > 1 && (
        <label className="gd-check">
          <input type="checkbox" checked={each} onChange={(e) => setEach(e.target.checked)} />
          Show each source
        </label>
      )}
      <DetailChart
        option={option}
        label={`${primary.name} over ${period.current.label}: minimum ${fmtDigits(stats.min?.value, digits, unit)}, maximum ${fmtDigits(stats.max?.value, digits, unit)}, average ${fmtDigits(stats.avg, digits, unit)}`}
      />
    </>
  );
  return {
    state: 'ready',
    data: {
      unit: unit || null,
      chartLabel: primary.name,
      chart,
      summary,
      notes,
      table: {
        caption: `${ctx.gadget.title}, ${period.current.label}`,
        columns: [
          { label: 'Time (Asia/Karachi)' },
          ...names.map((n) => ({ label: unit ? `${n} (${unit})` : n, numeric: true, digits })),
        ],
        rows: times.map((t) => [fmtSiteDateTime(t), ...maps.map((m) => m.get(t) ?? null)]),
      },
    },
  };
}

export const useKpiDetail = (d: DetailCtx) => useLineCore(d, 'kpi');
export const useLineProfileDetail = (d: DetailCtx) => useLineCore(d, 'line_profile');
export const useDemandDetail = (d: DetailCtx) => useLineCore(d, 'demand_mdi');
