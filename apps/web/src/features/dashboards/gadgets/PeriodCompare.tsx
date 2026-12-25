import { z } from 'zod';
import {
  periodBucketStarts,
  toSiteIso,
  unallocatedNote,
  unallocatedOfEnergy,
} from '@qtech-ems/contracts';
import { QualityValue } from '@/design';
import { EChart, buildBarOption, useChartPalette, useReducedMotion } from '@/design/charts';
import { fmtNumber, fmtSignedPct } from '@/shared/lib/format';
import { NO_SOURCES, lifecycle, useGadgetEnergy, useSourceDevices, readAt } from './data';
import {
  alignEnergy,
  bucketAxisLabel,
  dayLabel,
  energyUnit,
  hhmm,
  pctChange,
  sumBuckets,
  totalOf,
} from './model';
import { defineGadget, type GadgetContext, type GadgetResult } from './types';

const optionsSchema = z.object({});
type Options = z.infer<typeof optionsSchema>;

export interface PeriodCompareData {
  categories: string[];
  /** Unambiguous bucket labels for CSV, parallel to categories. */
  csvLabels: string[];
  currentLabel: string;
  previousLabel: string | null;
  current: Array<number | null>;
  previous: Array<number | null> | null;
  /** Bucket still accumulating (drawn hatched), -1 when none. */
  inProgressIndex: number;
  unit: string;
  currentTotal: number | null;
  /** Current total over the closed buckets only: the figure the change is computed from. */
  currentClosedTotal: number | null;
  /** Previous total over the same closed buckets as the current one, for a like-for-like change. */
  previousLikeForLike: number | null;
  changePct: number | null;
  /** Closed buckets without a reading. */
  missing: number;
  /** kWh of gaps over 7 days that end in the period, kept out of every bucket; absent when none. */
  unallocated?: number;
}

/** Pure: align the two energy responses onto the period axes. */
export function buildPeriodCompare(
  ctx: Pick<GadgetContext<Options>, 'period' | 'measurement'>,
  ids: string[],
  currentEnergy: Parameters<typeof alignEnergy>[0],
  previousEnergy: Parameters<typeof alignEnergy>[0],
): PeriodCompareData {
  const { period } = ctx;
  const n = period.buckets.length;
  const weekly = period.preset === 'week_over_week';
  const current = sumBuckets(
    ids.map((id) => alignEnergy(currentEnergy, id, period.buckets)),
    n,
  );
  let previous: Array<number | null> | null = null;
  if (period.previous) {
    const pb = periodBucketStarts(period, period.previous).slice(0, n);
    previous = sumBuckets(
      ids.map((id) => alignEnergy(previousEnergy, id, pb)),
      pb.length,
    );
    while (previous.length < n) previous.push(null);
  }
  const closed = period.inProgressIndex >= 0 ? period.inProgressIndex : n;
  const closedCurrent = current.slice(0, closed);
  const currentTotal = totalOf(current);
  const likeForLike = previous ? totalOf(previous.slice(0, closed)) : null;
  const closedTotal = totalOf(closedCurrent);
  return {
    categories: period.buckets.map((t) => bucketAxisLabel(t, period.grain, weekly)),
    csvLabels: period.buckets.map((t) =>
      period.grain === 'hour' ? `${dayLabel(t)} ${hhmm(t).slice(0, 2)}:00` : dayLabel(t),
    ),
    currentLabel: period.current.label,
    previousLabel: period.previous?.label ?? null,
    current,
    previous,
    inProgressIndex: period.inProgressIndex,
    unit: energyUnit(ctx.measurement),
    currentTotal,
    currentClosedTotal: closedTotal,
    previousLikeForLike: likeForLike,
    changePct: pctChange(closedTotal, likeForLike),
    missing: closedCurrent.filter((v) => v === null).length,
    ...(unallocatedOfEnergy(currentEnergy, ids) > 0
      ? { unallocated: unallocatedOfEnergy(currentEnergy, ids) }
      : {}),
  };
}

export function usePeriodCompare(ctx: GadgetContext<Options>): GadgetResult<PeriodCompareData> {
  const { query, devices } = useSourceDevices(ctx);
  const ids = devices.map((d) => d.id);
  const { period } = ctx;
  const cur = useGadgetEnergy(
    ids,
    ctx.measurement,
    { from: toSiteIso(period.current.from), to: toSiteIso(period.current.to) },
    period.grain,
  );
  const prev = useGadgetEnergy(
    ids,
    ctx.measurement,
    period.previous
      ? { from: toSiteIso(period.previous.from), to: toSiteIso(period.previous.to) }
      : null,
    period.grain,
  );
  if (query.isSuccess && ids.length === 0) return { state: 'empty', reason: NO_SOURCES };
  const state = lifecycle([query, cur, ...(period.previous ? [prev] : [])]);
  if (state) return state;
  const data = buildPeriodCompare(ctx, ids, cur.data, prev.data);
  if (data.current.every((v) => v === null))
    return { state: 'empty', reason: 'No energy readings in this period.' };
  return { state: 'ready', data, updatedAt: readAt(cur) };
}

function View({ data, ctx }: { data: PeriodCompareData; ctx: GadgetContext<Options> }) {
  const palette = useChartPalette();
  const reduced = useReducedMotion();
  const hasPrevious = data.previous !== null && data.previousLabel !== null;
  const option = buildBarOption({
    categories: data.categories,
    series: [
      ...(hasPrevious
        ? [{ name: data.previousLabel!, values: data.previous!, color: palette.nd }]
        : []),
      { name: data.currentLabel, values: data.current, color: palette.series[0] },
    ],
    palette,
    reducedMotion: reduced,
    unit: data.unit,
    inProgressIndex: data.inProgressIndex >= 0 ? data.inProgressIndex : undefined,
  });
  // The hatch marks the bucket still accumulating in the current period only; the previous period is closed.
  if (hasPrevious) (option.series as Array<{ data: unknown }>)[0]!.data = data.previous;
  return (
    <div>
      <EChart option={option} height={ctx.size === 'large' ? 460 : 220} />
      <dl className="gx-sum">
        <div>
          <dt>{data.currentLabel}</dt>
          <dd>
            <QualityValue
              value={data.currentTotal}
              quality={data.currentTotal === null ? 2 : 0}
              format={(v) => fmtNumber(v, 0)}
              unit={data.unit}
            />
          </dd>
        </div>
        {data.changePct !== null && (
          <div>
            <dt>vs {data.previousLabel}</dt>
            <dd>{fmtSignedPct(data.changePct)}</dd>
          </div>
        )}
      </dl>
      {data.missing > 0 && (
        <p className="gx-note">
          {data.missing} {data.missing === 1 ? 'bucket has' : 'buckets have'} no reading
        </p>
      )}
      {data.inProgressIndex >= 0 && <p className="gx-note">Hatched bar: still in progress</p>}
      {data.unallocated !== undefined && (
        <p className="gx-note">{unallocatedNote(data.unallocated, data.unit)}</p>
      )}
    </div>
  );
}

export const periodCompareGadget = defineGadget<PeriodCompareData, Options>({
  type: 'period_compare',
  label: 'Period compare',
  description: 'Energy per hour or day against the previous period.',
  defaultSpan: 6,
  defaultPeriod: 'week_over_week',
  defaultMeasurement: 'e_act_del',
  defaultOptions: {},
  optionsSchema,
  editFields: [],
  useData: usePeriodCompare,
  View,
  unit: (ctx) => energyUnit(ctx.measurement),
  toCsv: (d) => ({
    header: [
      'Bucket',
      `${d.currentLabel} (${d.unit})`,
      ...(d.previous ? [`${d.previousLabel} (${d.unit})`] : []),
    ],
    rows: d.csvLabels.map((label, i) => [
      label,
      d.current[i],
      ...(d.previous ? [d.previous[i]] : []),
    ]),
  }),
});
