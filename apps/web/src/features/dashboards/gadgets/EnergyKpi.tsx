import { z } from 'zod';
import { unallocatedNote } from '@qtech-ems/contracts';
import { QualityValue } from '@/design';
import { fmtNumber, fmtSignedPct } from '@/shared/lib/format';
import { energyUnit, hhmm } from './model';
import { usePeriodCompare, type PeriodCompareData } from './PeriodCompare';
import { defineGadget, type GadgetContext } from './types';

const optionsSchema = z.object({});
type Options = z.infer<typeof optionsSchema>;

/** "yesterday to 16:00" while today is running, "yesterday" once the period is closed. */
export function compareBasis(
  ctx: Pick<GadgetContext<Options>, 'period'>,
  previousLabel: string | null,
) {
  const name = (previousLabel ?? 'previous period').toLowerCase();
  const idx = ctx.period.inProgressIndex;
  if (idx < 0 || ctx.period.grain !== 'hour') return name;
  return `${name} to ${hhmm(ctx.period.buckets[idx]!)}`;
}

/** "completed hours to 10:00" while the period is running. */
function basisTo(ctx: Pick<GadgetContext<Options>, 'period'>) {
  const idx = ctx.period.inProgressIndex;
  return idx < 0 ? '' : `to ${hhmm(ctx.period.buckets[idx]!)}`;
}

function View({ data, ctx }: { data: PeriodCompareData; ctx: GadgetContext<Options> }) {
  const hasPrevious = data.previousLabel !== null;
  return (
    <div className="gx-kpi" data-size={ctx.size}>
      <div className="gx-kpi-v">
        <QualityValue
          value={data.currentTotal}
          quality={data.currentTotal === null ? 2 : 0}
          format={(v) => fmtNumber(v, 0)}
          unit={data.unit}
        />
      </div>
      <p className="gx-note">{data.currentLabel}</p>
      {hasPrevious && (
        <dl className="gx-sum">
          {data.inProgressIndex >= 0 && (
            <div>
              <dt>
                {data.currentLabel} {basisTo(ctx)}
              </dt>
              <dd>
                <QualityValue
                  value={data.currentClosedTotal}
                  quality={data.currentClosedTotal === null ? 2 : 0}
                  format={(v) => fmtNumber(v, 0)}
                  unit={data.unit}
                />
              </dd>
            </div>
          )}
          <div>
            <dt>Same time {compareBasis(ctx, data.previousLabel)}</dt>
            <dd>
              <QualityValue
                value={data.previousLikeForLike}
                quality={data.previousLikeForLike === null ? 2 : 0}
                format={(v) => fmtNumber(v, 0)}
                unit={data.unit}
              />
            </dd>
          </div>
          {data.changePct !== null && (
            <div>
              <dt>Change</dt>
              <dd>{fmtSignedPct(data.changePct)}</dd>
            </div>
          )}
        </dl>
      )}
      {data.missing > 0 && (
        <p className="gx-note">
          {data.missing} {data.missing === 1 ? 'hour has' : 'hours have'} no reading
        </p>
      )}
      {data.unallocated !== undefined && (
        <p className="gx-note">{unallocatedNote(data.unallocated, data.unit)}</p>
      )}
      {data.inProgressIndex >= 0 && (
        <p className="gx-note">
          Change compares the completed hours above; the hour in progress is left out.
        </p>
      )}
    </div>
  );
}

export const energyKpiGadget = defineGadget<PeriodCompareData, Options>({
  type: 'energy_kpi',
  label: 'Energy total',
  description: 'Energy over the period against the same time in the previous period.',
  defaultSpan: 3,
  defaultPeriod: 'today_over_yesterday',
  defaultMeasurement: 'e_act_del',
  defaultOptions: {},
  optionsSchema,
  editFields: [],
  useData: usePeriodCompare,
  View,
  unit: (ctx) => energyUnit(ctx.measurement),
  toCsv: (d) => ({
    header: ['Period', `Energy (${d.unit})`],
    rows: [
      [d.currentLabel, d.currentTotal],
      ...(d.inProgressIndex >= 0
        ? [[`${d.currentLabel} (completed hours)`, d.currentClosedTotal]]
        : []),
      ...(d.previousLabel ? [[`${d.previousLabel} (same time)`, d.previousLikeForLike]] : []),
    ],
  }),
});
