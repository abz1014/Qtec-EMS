import { z } from 'zod';
import { toSiteIso } from '@qtech-ems/contracts';
import { QualityValue, Tooltip } from '@/design';
import { fmtNumber } from '@/shared/lib/format';
import { NO_SOURCES, lifecycle, useGadgetEnergy, useSourceDevices, readAt } from './data';
import { withCsvNote } from './csv';
import { alignEnergy, sumBuckets, totalOf } from './model';
import { fullKvarh, leftOutNotes, pfSums, type LeftOut } from './pfPlaces';
import { defineGadget, type GadgetContext, type GadgetResult } from './types';

const optionsSchema = z.object({
  /** The reactive counter paired with the gadget's active-energy measurement. */
  reactiveTag: z.string().min(1).max(64).default('e_react_del'),
});
type Options = z.infer<typeof optionsSchema>;

const FORMULA =
  'Energy-weighted: kWh ÷ √(kWh² + kvarh²), over the intervals where both energies were read.';

export interface PowerFactorData {
  /** Energy-weighted power factor 0..1; null when it cannot be computed. */
  pf: number | null;
  /** When pf is null: 2 no readings, 4 not measured. */
  quality: number;
  activeKwh: number | null;
  reactiveKvarh: number | null;
  /** Intervals where both energies were present / intervals so far. */
  usedBuckets: number;
  totalBuckets: number;
  /** Places a meter change left out of some intervals (see `pfSums`); absent otherwise. */
  leftOut?: LeftOut[];
  /** The lines that say so, with the meters' names. */
  notes?: string[];
  /** With `leftOut`: all the energy there is, the places left out too (`activeKwh` is then the used part). */
  fullKwh?: number | null;
  fullKvarh?: number | null;
}

/**
 * Pure: PF = kWh / sqrt(kWh^2 + kvarh^2) over the intervals where every measuring meter reported both
 * energies. A meter that does not measure the reactive tag makes the PF "not measured" rather than 1.
 */
export function buildPowerFactor(
  ids: string[],
  active: Parameters<typeof alignEnergy>[0],
  reactive: Parameters<typeof alignEnergy>[0],
  buckets: number[],
  upTo = buckets.length,
): PowerFactorData {
  const shown = buckets.slice(0, upTo);
  const a = ids.map((id) => alignEnergy(active, id, shown));
  const r = ids.map((id) => alignEnergy(reactive, id, shown));
  const reactiveMeasured = r.some((x) => x.measured);
  const { kwh: sumA, kvarh: sumR, leftOut } = pfSums(ids, active, reactive, buckets, upTo);
  const full = leftOut.length
    ? {
        leftOut,
        fullKwh: totalOf(sumBuckets(a, shown.length)),
        fullKvarh: totalOf(fullKvarh(ids, reactive, buckets, upTo)),
      }
    : {};
  let kwh = 0;
  let kvarh = 0;
  let used = 0;
  sumA.forEach((x, i) => {
    const y = sumR[i];
    if (x === null || y === null || y === undefined) return;
    kwh += x;
    kvarh += y;
    used += 1;
  });
  const none = {
    activeKwh: null,
    reactiveKvarh: null,
    usedBuckets: 0,
    totalBuckets: shown.length,
    ...full,
  };
  if (!a.some((x) => x.measured)) return { pf: null, quality: 4, ...none };
  if (!reactiveMeasured) return { pf: null, quality: 4, ...none };
  const denom = Math.sqrt(kwh * kwh + kvarh * kvarh);
  // a place left out can leave no interval: a meter with readings is then not "No communication"
  const read = leftOut.length > 0 && a.some((x) => x.measured && x.values.some((v) => v !== null));
  if (used === 0 || denom === 0) return { pf: null, quality: read ? 0 : 2, ...none };
  return {
    pf: kwh / denom,
    quality: 0,
    activeKwh: kwh,
    reactiveKvarh: kvarh,
    usedBuckets: used,
    totalBuckets: shown.length,
    ...full,
  };
}

function usePowerFactor(ctx: GadgetContext<Options>): GadgetResult<PowerFactorData> {
  const { query, devices } = useSourceDevices(ctx);
  const ids = devices.map((d) => d.id);
  const { period } = ctx;
  // buckets still to come have no energy yet and must not count as missing
  const range = { from: toSiteIso(period.current.from), to: toSiteIso(period.current.to) };
  const act = useGadgetEnergy(ids, ctx.measurement, range, period.grain);
  const rea = useGadgetEnergy(ids, ctx.options.reactiveTag, range, period.grain);
  if (query.isSuccess && ids.length === 0) return { state: 'empty', reason: NO_SOURCES };
  const state = lifecycle([query, act, rea]);
  if (state) return state;
  const upTo = period.inProgressIndex >= 0 ? period.inProgressIndex + 1 : period.buckets.length;
  // the bucket still accumulating is incomplete in both tags, so it is included only as far as it exists
  const data = buildPowerFactor(ids, act.data, rea.data, period.buckets, upTo);
  const names = new Map(devices.map((d) => [d.id, d.name]));
  const notes = leftOutNotes(
    data.leftOut ?? [],
    data.totalBuckets,
    (id) => names.get(id) ?? id,
    ids.length > 1 && data.pf !== null,
  );
  return {
    state: 'ready',
    data: notes.length ? { ...data, notes } : data,
    updatedAt: readAt(act, rea),
  };
}

function View({ data, ctx }: { data: PowerFactorData; ctx: GadgetContext<Options> }) {
  return (
    <div className="gx-kpi" data-size={ctx.size}>
      <div className="gx-kpi-v gx-kpi-vi">
        <QualityValue value={data.pf} quality={data.quality} format={(v) => fmtNumber(v, 3)} />
        <Tooltip text={FORMULA}>
          <button type="button" className="gx-info" aria-label="How power factor is calculated">
            <span aria-hidden="true">i</span>
          </button>
        </Tooltip>
      </div>
      {data.pf !== null && data.activeKwh !== null && data.reactiveKvarh !== null && (
        <dl className="gx-sum">
          <div>
            <dt>Active</dt>
            <dd>{fmtNumber(data.activeKwh, 0)} kWh</dd>
          </div>
          <div>
            <dt>Reactive</dt>
            <dd>{fmtNumber(data.reactiveKvarh, 0)} kvarh</dd>
          </div>
        </dl>
      )}
      {data.pf !== null && data.usedBuckets < data.totalBuckets && (
        <p className="gx-note">
          Based on {data.usedBuckets} of {data.totalBuckets} intervals with both energies
        </p>
      )}
      {data.notes?.map((n) => (
        <p key={n} className="gx-note">
          {n}
        </p>
      ))}
    </div>
  );
}

export const powerFactorGadget = defineGadget<PowerFactorData, Options>({
  type: 'power_factor',
  label: 'Power factor',
  description: 'Energy-weighted power factor from the active and reactive energy counters.',
  defaultSpan: 3,
  defaultPeriod: 'today_over_yesterday',
  defaultMeasurement: 'e_act_del',
  defaultOptions: { reactiveTag: 'e_react_del' },
  optionsSchema,
  editFields: [{ key: 'reactiveTag', label: 'Reactive energy tag', kind: 'text' }],
  useData: usePowerFactor,
  View,
  unit: () => null,
  toCsv: (d) => {
    const header = [
      'Power factor',
      'Active (kWh)',
      'Reactive (kvarh)',
      'Intervals used',
      'Intervals',
    ];
    if (!d.leftOut)
      return {
        header,
        rows: [[d.pf, d.activeKwh, d.reactiveKvarh, d.usedBuckets, d.totalBuckets]],
      };
    header.push('Active used for power factor (kWh)', 'Reactive used for power factor (kvarh)');
    const row = [d.pf, d.fullKwh, d.fullKvarh, d.usedBuckets, d.totalBuckets];
    return {
      header,
      rows: withCsvNote(
        [[...row, d.activeKwh, d.reactiveKvarh]],
        header.length,
        d.notes?.join(' '),
      ),
    };
  },
});
