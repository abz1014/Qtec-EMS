import { z } from 'zod';
import { QualityValue } from '@/design';
import { useOverview, useTodayEnergy, withTodayEnergy } from '@/shared/api/queries';
import type { OverviewDevice } from '@/shared/api/types';
import { describeSource } from '@/shared/hierarchy/resolveSources';
import { fmtNumber } from '@/shared/lib/format';
import { meterStateOf } from '@/shared/live/meterState';
import { NO_SOURCES, lifecycle } from './data';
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
  staleMinutes: number | null;
  /** Today's energy is still being completed (a source has missing minutes). */
  incomplete: boolean;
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
  if (ok.length === 0) {
    const codes = rs.map((r) => r.quality);
    const quality = REASON_PRIORITY.find((c) => codes.includes(c)) ?? 2;
    return {
      value: null,
      quality,
      unit,
      reporting: 0,
      total: rs.length,
      staleMinutes: null,
      incomplete,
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
    staleMinutes: stale.length ? Math.max(0, (now - oldest) / 60_000) : null,
    incomplete,
  };
}

function useKpi(ctx: GadgetContext<Options>): GadgetResult<KpiData> {
  const q = useOverview({ refetchMs: 30_000 });
  const today = useTodayEnergy();
  const state = lifecycle([q]);
  if (state) return state;
  const devices = withTodayEnergy(q.data?.devices ?? [], today).filter(
    (d) => ctx.deviceIds === null || ctx.deviceIds.includes(d.id),
  );
  if (devices.length === 0) return { state: 'empty', reason: NO_SOURCES };
  return { state: 'ready', data: buildKpi(devices, ctx.measurement, ctx.options, ctx.period.now) };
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
      {ctx.groups?.length === 1 && ctx.groups[0]!.mode !== 'device' && (
        <p className="gx-note">
          {ctx.groups[0]!.label} · {describeSource(ctx.groups[0]!)}
        </p>
      )}
      {data.value !== null && data.reporting < data.total && (
        <p className="gx-note">
          {data.reporting} of {data.total} sources reporting
        </p>
      )}
      {data.value !== null && data.incomplete && (
        <p className="gx-note">Some of today&rsquo;s minutes are missing</p>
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
        ctx.measurement,
        data.value,
        data.unit,
        data.quality === 0 ? 'good' : data.quality === 1 ? 'stale' : 'no value',
        data.reporting,
        data.total,
      ],
    ],
  }),
});
