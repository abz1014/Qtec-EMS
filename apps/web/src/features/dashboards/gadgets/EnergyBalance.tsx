import { z } from 'zod';
import {
  balanceEstimatedNote,
  estimatedPart,
  isIncomplete,
  isNonMeteredKind,
  toSiteIso,
  type BalanceQuality,
  type EnergyBalance,
  type MeterCoverage,
} from '@qtech-ems/contracts';
import { Pill, QualityValue } from '@/design';
import { isLongRange, openPeriodEnd, useEnergyBalance } from '@/shared/api/queries';
import { useHierarchy } from '@/shared/hierarchy';
import { fmtNumber } from '@/shared/lib/format';
import { CoverageNote, MissingDash } from '@/shared/ui';
import { lifecycle, readAt } from './data';
import { defineGadget, type GadgetContext, type GadgetResult } from './types';

const optionsSchema = z.object({});
type Options = z.infer<typeof optionsSchema>;

export interface BalanceData {
  /** Unmetered consumption or loss as a share of the incomer; null when it cannot be computed. */
  residualPct: number | null;
  residualKwh: number | null;
  incomerKwh: number | null;
  childrenKwh: number | null;
  /** The estimated (gap) part of the two sums, and its share of the larger one (owner answer, 2026-12-18). */
  incomerEstimatedKwh: number | null;
  childrenEstimatedKwh: number | null;
  estimatedPct: number | null;
  quality: BalanceQuality;
  coveredBuckets: number;
  totalBuckets: number;
  nodeName: string | null;
  childCount: number;
  /** Each child's energy over the intervals the balance covers (so the bars add up to childrenKwh). */
  children: Array<{ name: string; kwh: number }>;
  warnings: string[];
  /** Meters behind the figures and which have no data (B-2). */
  coverage: MeterCoverage | null;
}

/** Pure: the headline numbers of an energy-balance response. */
export function toBalanceData(b: EnergyBalance): BalanceData {
  const used = b.series.filter((x) => x.residualKwh !== null);
  const children = b.children.flatMap((c, i) => {
    const kwh = used.reduce((a, x) => a + (x.byChild[i] ?? 0), 0);
    return kwh > 0 ? [{ name: c.name, kwh }] : [];
  });
  return {
    children,
    residualPct: b.summary.residualPct,
    residualKwh: b.summary.residualKwh,
    incomerKwh: b.summary.incomerKwh,
    childrenKwh: b.summary.childrenKwh,
    incomerEstimatedKwh: b.summary.incomerEstimatedKwh ?? null,
    childrenEstimatedKwh: b.summary.childrenEstimatedKwh ?? null,
    estimatedPct: b.summary.estimatedPct ?? null,
    quality: b.summary.quality,
    coveredBuckets: b.summary.coveredBuckets,
    totalBuckets: b.summary.totalBuckets,
    nodeName: b.incomer?.name ?? null,
    childCount: b.children.length,
    warnings: b.warnings,
    coverage: b.coverage ?? null,
  };
}

function useBalance(ctx: GadgetContext<Options>): GadgetResult<BalanceData> {
  const node = ctx.gadget.sources.find((s) => s.kind === 'node');
  const { period } = ctx;
  const { data: hierarchy, isPending: hierarchyPending } = useHierarchy(ctx.siteId ?? undefined);
  // A supply or transformer has no meter: the API refuses it, so it is an empty state, never a request.
  const kind = node ? hierarchy?.nodes.find((n) => n.id === node.id)?.kind : undefined;
  const nonMetered = kind !== undefined && isNonMeteredKind(kind);
  const q = useEnergyBalance(
    node && !nonMetered && !hierarchyPending
      ? {
          nodeId: node.id,
          siteId: ctx.siteId ?? undefined,
          tagKey: ctx.measurement,
          from: toSiteIso(period.current.from),
          to: toSiteIso(openPeriodEnd(period.current.from, period.current.to, period.now)),
          grain: period.grain,
        }
      : null,
    { long: isLongRange(period.current.from, period.current.to) },
  );
  if (!node) return { state: 'empty', reason: 'Choose a site or area node to balance.' };
  if (hierarchyPending) return { state: 'loading' };
  if (nonMetered)
    return {
      state: 'empty',
      reason: 'This node has no meter. Choose a site, area or feeder to balance.',
    };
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
  return { state: 'ready', data: toBalanceData(b), updatedAt: readAt(q) };
}

/** The incomer against what is metered below it: one full bar, one bar split per child plus the gap. */
function BalanceBars({ data }: { data: BalanceData }) {
  const incomer = data.incomerKwh as number;
  const below = data.childrenKwh ?? 0;
  const scale = Math.max(incomer, below);
  const pct = (v: number) => `${Math.max(0, (v / scale) * 100)}%`;
  const gap = incomer - below;
  return (
    <div
      className="gx-bal"
      role="img"
      aria-label={`Incomer ${fmtNumber(incomer, 0)} kWh, metered below ${fmtNumber(below, 0)} kWh`}
    >
      <div className="gx-bal-row">
        <span>Incomer</span>
        <div className="gx-stack">
          <span className="gx-bal-in" style={{ width: pct(incomer), background: 'var(--s4)' }} />
        </div>
      </div>
      <div className="gx-bal-row">
        <span>Metered below</span>
        <div className="gx-stack">
          {data.children.map((c, i) => (
            <span
              key={c.name}
              title={`${c.name}: ${fmtNumber(c.kwh, 0)} kWh`}
              style={{ width: pct(c.kwh), background: `var(--s${(i % 4) + 1})` }}
            />
          ))}
          {gap > 0 && <span className="gx-stack-r" title="Unmetered" style={{ width: pct(gap) }} />}
        </div>
      </div>
    </div>
  );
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
      <CoverageNote coverage={data.coverage} className="gx-note" />
      {balanceEstimatedNote(data) && (
        <p className="gx-note" data-testid="balance-estimated-note">
          {balanceEstimatedNote(data)}
        </p>
      )}
      {(data.residualPct !== null || isIncomplete(data.coverage)) && data.incomerKwh !== null && (
        <dl className="gx-sum">
          <div>
            <dt>Incomer</dt>
            <dd>
              {fmtNumber(data.incomerKwh, 0)} kWh
              <EstimatedMark kwh={data.incomerEstimatedKwh} />
            </dd>
          </div>
          <div>
            <dt>Sum of {data.childCount} below</dt>
            <dd>
              {fmtNumber(data.childrenKwh, 0)} kWh
              <EstimatedMark kwh={data.childrenEstimatedKwh} />
            </dd>
          </div>
          <div>
            <dt>Difference</dt>
            <dd>
              {data.residualKwh === null ? (
                <MissingDash />
              ) : (
                `${fmtNumber(data.residualKwh, 0)} kWh`
              )}
            </dd>
          </div>
        </dl>
      )}
      {data.residualPct !== null && data.incomerKwh !== null && data.incomerKwh > 0 && (
        <BalanceBars data={data} />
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
  defaultPeriod: 'today',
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

/** "(12 kWh estimated)" next to a kWh figure; nothing when none of it is estimated. */
function EstimatedMark({ kwh }: { kwh: number | null }) {
  const t = estimatedPart(kwh, (v) => fmtNumber(v, 0));
  return t ? <small className="gx-est"> ({t})</small> : null;
}
