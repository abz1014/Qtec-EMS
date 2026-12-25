import { z } from 'zod';
import { resolvePeriod, startOfSiteDay } from '@qtech-ems/contracts';
import { useMemo } from 'react';
import { QualityValue } from '@/design';
import { useSiteSettings } from '@/shared/api/queries';
import { fmtNumber } from '@/shared/lib/format';
import { useActiveSite } from '@/shared/site';
import { lifecycle } from './data';
import { usePeriodCompare } from './PeriodCompare';
import { defineGadget, type EmptyAction, type GadgetContext, type GadgetResult } from './types';

const optionsSchema = z.object({});
type Options = z.infer<typeof optionsSchema>;

export const CARBON_UNIT = 'kgCO₂e';
/** Carbon always reads active energy delivered. */
export const CARBON_TAG = 'e_act_del';

export const FACTOR_EMPTY = {
  title: 'Emission factor not set',
  reason: 'Set emission factor in Limits and targets',
  action: { label: 'Open Limits and targets', to: '/setup/settings' } satisfies EmptyAction,
} as const;

/** kgCO₂e = kWh × factor. The kWh always come from the shared energy service (GET /energy/nodes). */
export const toCarbon = (kwh: number | null, factor: number): number | null =>
  kwh === null ? null : kwh * factor;

/** Whole numbers from 100 up, one decimal below: 1 234 kgCO₂e, 56.3 kgCO₂e. */
export const fmtCarbon = (v: number | null | undefined) =>
  fmtNumber(v, v !== null && v !== undefined && Math.abs(v) >= 100 ? 0 : 1);

export interface CarbonData {
  factor: number;
  todayKwh: number | null;
  monthKwh: number | null;
  todayKg: number | null;
  monthKg: number | null;
  /** Closed days of the month without a reading. */
  missing: number;
  /** Month-to-date daily values (kgCO₂e) for CSV. */
  days: Array<{ label: string; kwh: number | null; kg: number | null }>;
}

/** The emission factor of the active site: undefined while loading, null when not set. */
export function useEmissionFactor(siteId: string | null) {
  const active = useActiveSite();
  const q = useSiteSettings(siteId ?? active.siteId);
  return {
    query: q,
    factor: q.data ? q.data.emissionFactorKgPerKwh : undefined,
  };
}

export function useCarbon(ctx: GadgetContext<Options>): GadgetResult<CarbonData> {
  const { query: settings, factor } = useEmissionFactor(ctx.siteId);
  const month = useMemo(() => resolvePeriod('this_month', ctx.period.now), [ctx.period.now]);
  // The energy comes from the one shared source; carbon is only a multiplication of it.
  const energy = usePeriodCompare({
    ...ctx,
    period: month,
    measurement: CARBON_TAG,
  } as Parameters<typeof usePeriodCompare>[0]);
  const factorState = lifecycle([settings]);
  if (factorState) return factorState;
  if (factor === null || factor === undefined) return { state: 'empty', ...FACTOR_EMPTY };
  if (energy.state !== 'ready') return energy;
  const d = energy.data;
  const todayIdx = month.buckets.indexOf(startOfSiteDay(month.now));
  const todayKwh = todayIdx >= 0 ? (d.current[todayIdx] ?? null) : null;
  return {
    state: 'ready',
    updatedAt: energy.updatedAt,
    data: {
      factor,
      todayKwh,
      monthKwh: d.currentTotal,
      todayKg: toCarbon(todayKwh, factor),
      monthKg: toCarbon(d.currentTotal, factor),
      missing: d.missing,
      days: d.csvLabels.map((label, i) => ({
        label,
        kwh: d.current[i] ?? null,
        kg: toCarbon(d.current[i] ?? null, factor),
      })),
    },
  };
}

function View({ data, ctx }: { data: CarbonData; ctx: GadgetContext<Options> }) {
  return (
    <div className="gx-kpi" data-size={ctx.size}>
      <div className="gx-kpi-v">
        <QualityValue
          value={data.todayKg}
          quality={data.todayKg === null ? 2 : 0}
          format={fmtCarbon}
          unit={CARBON_UNIT}
        />
      </div>
      <p className="gx-note">Today</p>
      <dl className="gx-sum">
        <div>
          <dt>This month</dt>
          <dd>
            <QualityValue
              value={data.monthKg}
              quality={data.monthKg === null ? 2 : 0}
              format={fmtCarbon}
              unit={CARBON_UNIT}
            />
          </dd>
        </div>
        <div>
          <dt>Energy this month</dt>
          <dd>{`${fmtNumber(data.monthKwh, 0)} kWh`}</dd>
        </div>
        <div>
          <dt>Emission factor</dt>
          <dd>{`${data.factor} kgCO₂e/kWh`}</dd>
        </div>
      </dl>
      {data.missing > 0 && (
        <p className="gx-note">
          {data.missing} {data.missing === 1 ? 'day has' : 'days have'} no reading
        </p>
      )}
    </div>
  );
}

export const carbonGadget = defineGadget<CarbonData, Options>({
  type: 'carbon',
  label: 'Carbon',
  description: 'Carbon emissions today and this month: energy times the site emission factor.',
  defaultSpan: 3,
  defaultPeriod: 'this_month',
  fixedPeriod: 'this_month',
  fixedPeriodLabel: 'Today / this month',
  defaultMeasurement: CARBON_TAG,
  defaultOptions: {},
  optionsSchema,
  editFields: [],
  useData: useCarbon,
  View,
  unit: () => CARBON_UNIT,
  toCsv: (d) => ({
    header: ['Day', 'Energy (kWh)', `Carbon (${CARBON_UNIT})`],
    rows: [...d.days.map((x) => [x.label, x.kwh, x.kg]), ['Month to date', d.monthKwh, d.monthKg]],
  }),
});
