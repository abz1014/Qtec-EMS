import { LIMIT_DEFAULTS, periodBucketStarts, toSiteIso } from '@qtech-ems/contracts';
import { useSiteSettings } from '@/shared/api/queries';
import { useHierarchy } from '@/shared/hierarchy';
import { useChartPalette, useReducedMotion, type Point } from '@/design/charts';
import { NO_SOURCES, lifecycle, useGadgetEnergy, useSourceDevices } from '../../gadgets/data';
import { alignEnergy, sumBuckets } from '../../gadgets/model';
import { buildPowerFactor } from '../../gadgets/PowerFactor';
import { fullKvarh, leftOutNotes, pfSums } from '../../gadgets/pfPlaces';
import { buildDetailLine } from '../charts';
import { fmtDigits, fmtQuality, fmtSiteDateTime, seriesStats } from '../model';
import type { DetailCtx, DetailResult } from '../types';
import { DetailChart } from '../ui';

/** The power factor an interval's active and reactive energy give; null when either is missing. */
export function pfOf(kwh: number | null, kvarh: number | null): number | null {
  if (kwh === null || kvarh === null) return null;
  const d = Math.sqrt(kwh * kwh + kvarh * kvarh);
  return d === 0 ? null : kwh / d;
}

export const PF_TARGET = LIMIT_DEFAULTS.pfAlarmMin;

/** Power factor per interval from the active and reactive energy counters, with the site's target (else 0.90). */
export function usePowerFactorDetail(d: DetailCtx): DetailResult {
  const { ctx, period } = d;
  const palette = useChartPalette();
  const reduced = useReducedMotion();
  const siteId = useHierarchy().data?.siteId;
  const target = useSiteSettings(siteId).data?.pfAlarmMin ?? PF_TARGET;
  const reactiveTag = String(
    (ctx.options as { reactiveTag?: string }).reactiveTag ?? 'e_react_del',
  );
  const { query, devices } = useSourceDevices(ctx);
  const ids = devices.map((x) => x.id);
  const range = { from: toSiteIso(period.current.from), to: toSiteIso(period.current.to) };
  const prevRange = period.previous
    ? { from: toSiteIso(period.previous.from), to: toSiteIso(period.previous.to) }
    : null;
  const act = useGadgetEnergy(ids, ctx.measurement, range, period.grain);
  const rea = useGadgetEnergy(ids, reactiveTag, range, period.grain);
  const pAct = useGadgetEnergy(ids, ctx.measurement, prevRange, period.grain);
  const pRea = useGadgetEnergy(ids, reactiveTag, prevRange, period.grain);
  if (query.isSuccess && ids.length === 0) return { state: 'empty', reason: NO_SOURCES };
  const state = lifecycle([query, act, rea, ...(prevRange ? [pAct, pRea] : [])]);
  if (state) return state;

  const upTo = period.inProgressIndex >= 0 ? period.inProgressIndex + 1 : period.buckets.length;
  const buckets = period.buckets.slice(0, upTo);
  const names = new Map(devices.map((x) => [x.id, x.name]));
  // `figures`: whether there is any power factor to say "only the used part" about
  const notesOf = (sums: ReturnType<typeof pfSums>, total: number, figures: boolean) =>
    leftOutNotes(sums.leftOut, total, (id) => names.get(id) ?? id, figures && ids.length > 1);
  // the used part: what the power factor is made from
  const sums = pfSums(ids, act.data, rea.data, period.buckets, upTo);
  const head = buildPowerFactor(ids, act.data, rea.data, period.buckets, upTo);
  const notes = notesOf(sums, buckets.length, head.pf !== null);
  const leftOut = sums.leftOut.length > 0;
  if (head.pf === null)
    return {
      state: 'empty',
      reason: notes.length
        ? notes.join(' ')
        : head.quality === 4
          ? 'These meters do not measure both active and reactive energy.'
          : 'No interval has both active and reactive energy in this period.',
    };
  const points: Point[] = buckets.map((t, i) => [
    t,
    pfOf(sums.kwh[i] ?? null, sums.kvarh[i] ?? null),
  ]);
  let compare: Point[] | null = null;
  let beforeNotes: string[] = [];
  if (prevRange && period.previous) {
    const all = periodBucketStarts(period, period.previous);
    const before = pfSums(ids, pAct.data, pRea.data, all, upTo);
    compare = all
      .slice(0, upTo)
      .map((t, i): Point => [
        t + period.shiftMs,
        pfOf(before.kwh[i] ?? null, before.kvarh[i] ?? null),
      ]);
    const label = period.previous.label;
    const figures = compare.some((c) => c[1] !== null);
    beforeNotes = notesOf(before, Math.min(upTo, all.length), figures).map((n) => `${label}: ${n}`);
  }
  const stats = seriesStats(points);
  const below = points.filter((p) => p[1] !== null && (p[1] as number) < target).length;
  const option = buildDetailLine({
    series: [
      { name: 'Power factor', points, area: !compare },
      ...(compare && period.previous
        ? [{ name: period.previous.label, points: compare, color: palette.nd, compare: true }]
        : []),
    ],
    palette,
    reducedMotion: reduced,
    unit: '',
    digits: 3,
    limit: {
      value: target,
      label: 'Target',
      text: `Target ${target.toFixed(2)}`,
      color: palette.warn,
    },
    peak: null,
    yMin: (v) => Math.min(0.85, target - 0.05, Math.floor((v.min - 0.01) * 20) / 20),
    yMax: 1,
    yInterval: 0.05,
    yDigits: 2,
  });

  const lowest = stats.min;
  // all the energy there is, the places left out too
  const allKwh = sumBuckets(
    ids.map((id) => alignEnergy(act.data, id, buckets)),
    buckets.length,
  );
  const allKvarh = fullKvarh(ids, rea.data, period.buckets, upTo);
  return {
    state: 'ready',
    data: {
      unit: null,
      chartLabel: 'Power factor',
      chart: (
        <DetailChart
          option={option}
          label={`Power factor over ${period.current.label}: ${fmtDigits(head.pf, 3)} for the period, lowest ${fmtDigits(lowest?.value, 3)}`}
        />
      ),
      summary: [
        {
          label: 'Period power factor',
          value: fmtDigits(head.pf, 3),
          note:
            head.pf < target ? `Below ${target.toFixed(2)}` : `At or above ${target.toFixed(2)}`,
        },
        {
          label: 'Lowest interval',
          value: fmtDigits(lowest?.value, 3),
          note: lowest ? fmtSiteDateTime(lowest.ts) : undefined,
        },
        { label: 'Highest interval', value: fmtDigits(stats.max?.value, 3) },
        { label: 'Average interval', value: fmtDigits(stats.avg, 3) },
        {
          label: `Below ${target.toFixed(2)}`,
          value: stats.present ? `${fmtDigits((below / stats.present) * 100, 0)}%` : '—',
          note: `${below} of ${stats.present} intervals`,
        },
        {
          label: 'Active energy',
          value: fmtDigits(head.activeKwh, 0, 'kWh'),
          note: leftOut ? 'used part only' : undefined,
        },
        {
          label: 'Reactive energy',
          value: fmtDigits(head.reactiveKvarh, 0, 'kvarh'),
          note: leftOut ? 'used part only' : undefined,
        },
        {
          label: 'Data quality',
          value: fmtQuality(stats.qualityPct),
          note: `${stats.present} of ${stats.total} intervals with both energies${
            leftOut && ids.length > 1 ? ', not from every meter' : ''
          }`,
        },
      ],
      notes: [
        'Per interval: kWh ÷ √(kWh² + kvarh²). The period figure weights each interval by its energy.',
        'An interval missing either energy is left empty, never drawn as 1 or 0.',
        ...notes,
        ...beforeNotes,
      ],
      table: {
        caption: `Power factor, ${period.current.label}`,
        columns: [
          { label: period.grain === 'hour' ? 'Hour (Asia/Karachi)' : 'Day' },
          { label: 'Active (kWh)', numeric: true, digits: 1 },
          { label: 'Reactive (kvarh)', numeric: true, digits: 1 },
          ...(leftOut
            ? [
                { label: 'Active used for power factor (kWh)', numeric: true, digits: 1 },
                { label: 'Reactive used for power factor (kvarh)', numeric: true, digits: 1 },
              ]
            : []),
          { label: 'Power factor', numeric: true, digits: 3 },
          ...(compare && period.previous
            ? [{ label: `${period.previous.label} power factor`, numeric: true, digits: 3 }]
            : []),
        ],
        rows: buckets.map((t, i) => [
          period.grain === 'hour' ? fmtSiteDateTime(t) : fmtSiteDateTime(t).slice(0, 10),
          allKwh[i] ?? null,
          allKvarh[i] ?? null,
          ...(leftOut ? [sums.kwh[i] ?? null, sums.kvarh[i] ?? null] : []),
          points[i]![1],
          ...(compare ? [compare[i]?.[1] ?? null] : []),
        ]),
        ...(leftOut || beforeNotes.length ? { csvNote: [...notes, ...beforeNotes].join(' ') } : {}),
      },
    },
  };
}
