import { buildBarOption, useChartPalette, useReducedMotion } from '@/design/charts';
import { lifecycle } from '../../gadgets/data';
import {
  CARBON_TAG,
  CARBON_UNIT,
  FACTOR_EMPTY,
  fmtCarbon,
  toCarbon,
  useEmissionFactor,
} from '../../gadgets/Carbon';
import { usePeriodCompare } from '../../gadgets/PeriodCompare';
import { fmtDigits, seriesStats } from '../model';
import type { DetailCtx, DetailResult, SummaryItem } from '../types';
import { DetailChart } from '../ui';

/** Carbon per hour or day for the detail period: the shared energy figures times the site emission factor. */
export function useCarbonDetail(d: DetailCtx): DetailResult {
  const { ctx, period } = d;
  const palette = useChartPalette();
  const reduced = useReducedMotion();
  const { query: settings, factor } = useEmissionFactor(ctx.siteId);
  const base = usePeriodCompare({ ...ctx, measurement: CARBON_TAG } as Parameters<
    typeof usePeriodCompare
  >[0]);
  const factorState = lifecycle([settings]);
  if (factorState) return factorState;
  if (factor === null || factor === undefined) return { state: 'empty', ...FACTOR_EMPTY };
  if (base.state !== 'ready') return base;
  const data = base.data;
  const scale = (v: Array<number | null>) => v.map((x) => toCarbon(x, factor));
  const current = scale(data.current);
  const previous = data.previous ? scale(data.previous) : null;
  const hasPrev = previous !== null && data.previousLabel !== null;
  const per = period.grain === 'hour' ? 'hour' : 'day';

  const option = buildBarOption({
    categories: period.buckets.map((_, i) =>
      period.grain === 'day' ? data.categories[i]! : data.csvLabels[i]!.slice(-5),
    ),
    series: [
      ...(hasPrev ? [{ name: data.previousLabel!, values: previous!, color: palette.nd }] : []),
      { name: data.currentLabel, values: current, color: palette.series[0] },
    ],
    palette,
    reducedMotion: reduced,
    unit: CARBON_UNIT,
    inProgressIndex: data.inProgressIndex >= 0 ? data.inProgressIndex : undefined,
  });
  if (hasPrev) (option.series as Array<{ data: unknown }>)[0]!.data = previous;

  const total = toCarbon(data.currentTotal, factor);
  const closed = data.inProgressIndex >= 0 ? data.inProgressIndex : current.length;
  const stats = seriesStats(
    current.slice(0, closed).map((v, i): [number, number | null] => [period.buckets[i]!, v]),
  );
  const summary: SummaryItem[] = [
    { label: 'Total', value: fmtDigits(total, 1, CARBON_UNIT), note: data.currentLabel },
    {
      label: 'Energy',
      value: fmtDigits(data.currentTotal, 0, 'kWh'),
      note: 'From the energy service',
    },
    { label: 'Emission factor', value: `${factor} kgCO₂e/kWh`, note: 'Set in Limits and targets' },
    ...(hasPrev
      ? [
          {
            label: data.previousLabel!,
            value: fmtDigits(toCarbon(data.previousLikeForLike, factor), 1, CARBON_UNIT),
            note: `Same ${data.inProgressIndex >= 0 ? 'time' : 'span'}`,
          },
        ]
      : []),
    { label: `Average per ${per}`, value: fmtDigits(stats.avg, 1, CARBON_UNIT) },
    {
      label: `Highest ${per}`,
      value: fmtDigits(stats.max?.value, 1, CARBON_UNIT),
      note: stats.max ? data.csvLabels[period.buckets.indexOf(stats.max.ts)] : undefined,
    },
  ];
  return {
    state: 'ready',
    data: {
      unit: CARBON_UNIT,
      chartLabel: ctx.gadget.title,
      chart: (
        <DetailChart
          option={option}
          label={`${CARBON_UNIT} per ${per}, ${data.currentLabel}: total ${fmtCarbon(total)}`}
        />
      ),
      summary,
      notes: [
        `Carbon is energy (kWh) times the emission factor (${factor} kgCO₂e per kWh).`,
        'Buckets with no reading are left empty, never drawn as zero.',
        ...(data.inProgressIndex >= 0 ? ['The hatched bar is still in progress.'] : []),
      ],
      table: {
        caption: `${ctx.gadget.title}, ${data.currentLabel}`,
        columns: [
          { label: period.grain === 'hour' ? 'Hour (Asia/Karachi)' : 'Day' },
          { label: 'Energy (kWh)', numeric: true, digits: 1 },
          { label: `Carbon (${CARBON_UNIT})`, numeric: true, digits: 1 },
          ...(hasPrev
            ? [{ label: `${data.previousLabel} (${CARBON_UNIT})`, numeric: true, digits: 1 }]
            : []),
        ],
        rows: data.csvLabels.map((label, i) => [
          label,
          data.current[i] ?? null,
          current[i] ?? null,
          ...(hasPrev ? [previous![i] ?? null] : []),
        ]),
      },
    },
  };
}
