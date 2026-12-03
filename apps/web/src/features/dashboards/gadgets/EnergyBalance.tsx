import { z } from 'zod';
import { toSiteIso, type BalanceQuality, type EnergyBalance } from '@qtech-ems/contracts';
import { Pill, QualityValue } from '@/design';
import { useEnergyBalance } from '@/shared/api/queries';
import { fmtNumber } from '@/shared/lib/format';
import { lifecycle } from './data';
import { defineGadget, type GadgetContext, type GadgetResult } from './types';

const optionsSchema = z.object({});
type Options = z.infer<typeof optionsSchema>;

export interface BalanceData {
  /** Unmetered consumption or loss as a share of the incomer; null when it cannot be computed. */
  residualPct: number | null;
  residualKwh: number | null;
  incomerKwh: number | null;
  childrenKwh: number | null;
  quality: BalanceQuality;
  coveredBuckets: number;
  totalBuckets: number;
  nodeName: string | null;
  childCount: number;
  warnings: string[];
}

/** Pure: the headline numbers of an energy-balance response. */
export function toBalanceData(b: EnergyBalance): BalanceData {
  return {
    residualPct: b.summary.residualPct,
    residualKwh: b.summary.residualKwh,
    incomerKwh: b.summary.incomerKwh,
    childrenKwh: b.summary.childrenKwh,
    quality: b.summary.quality,
    coveredBuckets: b.summary.coveredBuckets,
    totalBuckets: b.summary.totalBuckets,
    nodeName: b.incomer?.name ?? null,
    childCount: b.children.length,
    warnings: b.warnings,
  };
}

function useBalance(ctx: GadgetContext<Options>): GadgetResult<BalanceData> {
  const node = ctx.gadget.sources.find((s) => s.kind === 'node');
  const { period } = ctx;
  const q = useEnergyBalance(
    node
      ? {
          nodeId: node.id,
          siteId: ctx.siteId ?? undefined,
          tagKey: ctx.measurement,
          from: toSiteIso(period.current.from),
          to: toSiteIso(Math.min(period.current.to, period.now + 3_600_000)),
          grain: period.grain,
        }
      : null,
  );
  if (!node) return { state: 'empty', reason: 'Choose a site or area node to balance.' };
  const state = lifecycle([q]);
  if (state) return state;
  const b = q.data!;
  if (!b.incomer)
    return {
      state: 'empty',
      reason: b.warnings[0] ?? 'This node has no total meter to balance against.',
    };
  if (b.children.length === 0)
    return { state: 'empty', reason: 'This node has nothing below it to compare with.' };
  return { state: 'ready', data: toBalanceData(b) };
}

function View({ data, ctx }: { data: BalanceData; ctx: GadgetContext<Options> }) {
  const quality = data.residualPct === null ? 2 : 0;
  return (
    <div className="gx-kpi" data-size={ctx.size}>
      <div className="gx-kpi-v">
        <QualityValue
          value={data.residualPct}
          quality={quality}
          format={(v) => fmtNumber(v, 1)}
          unit="%"
        />
      </div>
      <p className="gx-note">Unmetered consumption or loss</p>
      {data.residualPct !== null && (
        <dl className="gx-sum">
          <div>
            <dt>Incomer</dt>
            <dd>{fmtNumber(data.incomerKwh, 0)} kWh</dd>
          </div>
          <div>
            <dt>Sum of {data.childCount} below</dt>
            <dd>{fmtNumber(data.childrenKwh, 0)} kWh</dd>
          </div>
          <div>
            <dt>Difference</dt>
            <dd>{fmtNumber(data.residualKwh, 0)} kWh</dd>
          </div>
        </dl>
      )}
      {data.quality !== 'good' && (
        <div className="gx-mdi">
          <Pill tone={data.quality === 'partial' ? 'warn' : 'nd'} shape>
            {data.quality === 'partial'
              ? `Partial: ${data.coveredBuckets} of ${data.totalBuckets} intervals`
              : 'No complete interval yet'}
          </Pill>
        </div>
      )}
      {data.warnings.map((w) => (
        <p key={w} className="gx-note">
          {w}
        </p>
      ))}
    </div>
  );
}

export const energyBalanceGadget = defineGadget<BalanceData, Options>({
  type: 'energy_balance',
  label: 'Energy balance',
  description: 'A node’s total meter against the sum of what is metered below it.',
  defaultSpan: 3,
  defaultPeriod: 'today_over_yesterday',
  defaultMeasurement: 'e_act_del',
  defaultOptions: {},
  optionsSchema,
  editFields: [],
  useData: useBalance,
  View,
  unit: () => null,
  toCsv: (d) => ({
    header: ['Incomer (kWh)', 'Children (kWh)', 'Difference (kWh)', 'Difference (%)', 'Quality'],
    rows: [[d.incomerKwh, d.childrenKwh, d.residualKwh, d.residualPct, d.quality]],
  }),
});
