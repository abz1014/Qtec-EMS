import { toSiteIso } from '@qtech-ems/contracts';
import { buildBarOption, useChartPalette, useReducedMotion } from '@/design/charts';
import { NO_SOURCES, sourceUnits, useGadgetEnergy, useSourceDevices } from '../../gadgets/data';
import { energyUnit } from '../../gadgets/model';
import { usePeriodCompare } from '../../gadgets/PeriodCompare';
import { buildRanking } from '../../gadgets/Ranking';
import { fmtDigits, fmtQuality, seriesStats } from '../model';
import type { DetailCtx, DetailResult, SummaryItem } from '../types';
import { DetailChart } from '../ui';
import { BreakdownTable } from './BreakdownTable';

/** Energy per hour or day with the comparison period: Energy total, Period compare, today's-energy KPI. */
export function useEnergyDetail(d: DetailCtx): DetailResult {
  const { ctx, period } = d;
  const palette = useChartPalette();
  const reduced = useReducedMotion();
  const base = usePeriodCompare(ctx as Parameters<typeof usePeriodCompare>[0]);
  const { devices } = useSourceDevices(ctx);
  const units = sourceUnits(ctx, devices);
  const energy = useGadgetEnergy(
    devices.map((x) => x.id),
    ctx.measurement,
    { from: toSiteIso(period.current.from), to: toSiteIso(period.current.to) },
    period.grain,
  );
  if (base.state === 'empty' && base.reason === NO_SOURCES) return base;
  if (base.state !== 'ready') return base;
  const data = base.data;
  const unit = energyUnit(ctx.measurement);
  const hasPrev = data.previous !== null && data.previousLabel !== null;

  const option = buildBarOption({
    categories: period.buckets.map((_, i) =>
      period.grain === 'day' ? data.categories[i]! : data.csvLabels[i]!.slice(-5),
    ),
    series: [
      ...(hasPrev
        ? [{ name: data.previousLabel!, values: data.previous!, color: palette.nd }]
        : []),
      { name: data.currentLabel, values: data.current, color: palette.series[0] },
    ],
    palette,
    reducedMotion: reduced,
    unit,
    inProgressIndex: data.inProgressIndex >= 0 ? data.inProgressIndex : undefined,
  });
  if (hasPrev) (option.series as Array<{ data: unknown }>)[0]!.data = data.previous;

  // closed buckets only: the one still accumulating would read as a low value
  const closed = data.inProgressIndex >= 0 ? data.inProgressIndex : data.current.length;
  const stats = seriesStats(
    data.current.slice(0, closed).map((v, i): [number, number | null] => [period.buckets[i]!, v]),
  );
  const per = period.grain === 'hour' ? 'hour' : 'day';
  const summary: SummaryItem[] = [
    { label: 'Total', value: fmtDigits(data.currentTotal, 0, unit), note: data.currentLabel },
    ...(hasPrev
      ? [
          {
            label: data.previousLabel!,
            value: fmtDigits(data.previousLikeForLike, 0, unit),
            note: `Same ${data.inProgressIndex >= 0 ? 'time' : 'span'}`,
          },
          {
            label: 'Change',
            value:
              data.changePct === null
                ? '—'
                : `${data.changePct > 0 ? '+' : data.changePct < 0 ? '−' : ''}${fmtDigits(Math.abs(data.changePct), 1)}%`,
            note: period.compareLabel ?? undefined,
          },
        ]
      : []),
    { label: `Average per ${per}`, value: fmtDigits(stats.avg, 1, unit) },
    {
      label: `Highest ${per}`,
      value: fmtDigits(stats.max?.value, 1, unit),
      note: stats.max ? `Peak ${data.csvLabels[period.buckets.indexOf(stats.max.ts)]}` : undefined,
    },
    {
      label: `Lowest ${per}`,
      value: fmtDigits(stats.min?.value, 1, unit),
      note: stats.min ? data.csvLabels[period.buckets.indexOf(stats.min.ts)] : undefined,
    },
    {
      label: 'Data quality',
      value: fmtQuality(stats.qualityPct),
      note: `${stats.present} of ${stats.total} ${per}s with a reading`,
    },
  ];

  const ranking = buildRanking(units, energy.data, period.buckets, ctx.measurement, 200);
  const notes = [
    'Buckets with no reading are left empty, never drawn as zero.',
    ...(data.inProgressIndex >= 0
      ? [`The hatched bar is still in progress and is left out of the change and the averages.`]
      : []),
  ];
  return {
    state: 'ready',
    data: {
      unit,
      chartLabel: ctx.gadget.title,
      chart: (
        <DetailChart
          option={option}
          label={`${unit} per ${per}, ${data.currentLabel}: total ${fmtDigits(data.currentTotal, 0, unit)}`}
        />
      ),
      summary,
      notes,
      extra:
        units.length > 1 ? (
          <BreakdownTable
            caption={`${unit} by source`}
            unit={unit}
            rows={ranking.rows.map((r) => ({
              id: r.id,
              name: r.name,
              note: r.note ?? null,
              value: r.value,
              status: r.status,
            }))}
            units={units}
            total={ranking.total}
          />
        ) : null,
      table: {
        caption: `${ctx.gadget.title}, ${data.currentLabel}`,
        columns: [
          { label: period.grain === 'hour' ? 'Hour (Asia/Karachi)' : 'Day' },
          { label: `${data.currentLabel} (${unit})`, numeric: true, digits: 1 },
          ...(hasPrev
            ? [
                { label: `${data.previousLabel} (${unit})`, numeric: true, digits: 1 },
                { label: 'Change (%)', numeric: true, digits: 1 },
              ]
            : []),
        ],
        rows: data.csvLabels.map((label, i) => {
          const cur = data.current[i] ?? null;
          const prev = data.previous?.[i] ?? null;
          return [
            label,
            cur,
            ...(hasPrev
              ? [
                  prev,
                  cur !== null && prev !== null && prev !== 0 ? ((cur - prev) / prev) * 100 : null,
                ]
              : []),
          ];
        }),
      },
    },
  };
}
