import { useQueries } from '@tanstack/react-query';
import { z } from 'zod';
import { toSiteIso } from '@qtech-ems/contracts';
import { Pill, QualityValue } from '@/design';
import { api } from '@/shared/api/client';
import type { Trend } from '@/shared/api/types';
import { fmtNumber } from '@/shared/lib/format';
import { NO_SOURCES, lifecycle, sourceUnits, useSourceDevices } from './data';
import { dayLabel, hhmm, sumPoints, toKw } from './model';
import { defineGadget, type GadgetContext, type GadgetResult } from './types';

const optionsSchema = z.object({
  /** Contract maximum demand in kW; null = not configured (Setup › Site settings). */
  contractMdiKw: z.number().positive().nullable().default(null),
  maxPoints: z.number().int().min(50).max(5000).default(2000),
});
type Options = z.infer<typeof optionsSchema>;

export interface DemandData {
  peakKw: number | null;
  peakAt: number | null;
  mdiKw: number | null;
  /** Peak as a share of the MDI, 0..100+; null without an MDI or a peak. */
  pctOfMdi: number | null;
  exceeded: boolean;
  /** The highest sample of a single meter, or the highest sum of bucket averages of several. */
  basis: 'max' | 'sum_of_averages';
  meterCount: number;
  sourceNote: string | null;
}

/**
 * Pure: the series the peak is read from, in kW. One meter plots its highest sample per interval; several
 * meters plot the sum of their interval averages (their individual peaks need not coincide).
 */
export function demandPoints(trends: Trend[]): Array<[number, number | null]> {
  const single = trends.length === 1;
  const points: Array<[number, number | null]>[] = trends.map((t) =>
    t.points.map((p): [number, number | null] => {
      const raw = single ? p.max : p.avg;
      const kw = p.nGood > 0 && raw !== null && Number.isFinite(raw) ? toKw(raw, t.unit) : null;
      return [Date.parse(p.ts), kw];
    }),
  );
  return sumPoints(points);
}

/** Pure: the peak load over the period and how it compares with the contract MDI. */
export function buildDemand(
  trends: Trend[],
  mdiKw: number | null,
  sourceNote: string | null = null,
): DemandData {
  const single = trends.length === 1;
  let peakKw: number | null = null;
  let peakAt: number | null = null;
  for (const [ts, v] of demandPoints(trends))
    if (v !== null && (peakKw === null || v > peakKw)) {
      peakKw = v;
      peakAt = ts;
    }
  const pct = peakKw !== null && mdiKw !== null ? (peakKw / mdiKw) * 100 : null;
  return {
    peakKw,
    peakAt,
    mdiKw,
    pctOfMdi: pct,
    exceeded: pct !== null && pct > 100,
    basis: single ? 'max' : 'sum_of_averages',
    meterCount: trends.length,
    sourceNote,
  };
}

function useDemand(ctx: GadgetContext<Options>): GadgetResult<DemandData> {
  const { query, devices } = useSourceDevices(ctx);
  const units = sourceUnits(ctx, devices).filter((u) => u.deviceIds.length > 0);
  // The site peak is one number: all sources together.
  const ids = [...new Set(units.flatMap((u) => u.deviceIds))];
  const { period } = ctx;
  const from = toSiteIso(period.current.from);
  const to = toSiteIso(Math.min(period.now, period.current.to));
  const results = useQueries({
    queries: ids.map((id) => ({
      queryKey: ['gadget-trend', id, ctx.measurement, from, to, ctx.options.maxPoints] as const,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.trend(id, ctx.measurement, { from, to, maxPoints: ctx.options.maxPoints }, signal),
      refetchInterval: 60_000,
    })),
  });
  if (query.isSuccess && ids.length === 0) return { state: 'empty', reason: NO_SOURCES };
  const state = lifecycle([query, ...results]);
  if (state) return state;
  const trends = results.flatMap((r) => (r.data ? [r.data] : []));
  const note =
    ctx.groups?.length === 1 && units[0]?.note ? `${units[0].name} · ${units[0].note}` : null;
  // a missing meter would make the sum lower than the real peak: show no peak rather than a wrong one
  const data = buildDemand(
    trends.length === ids.length ? trends : [],
    ctx.options.contractMdiKw,
    note,
  );
  return { state: 'ready', data };
}

function View({ data, ctx }: { data: DemandData; ctx: GadgetContext<Options> }) {
  return (
    <div className="gx-kpi" data-size={ctx.size}>
      <div className="gx-kpi-v">
        <QualityValue
          value={data.peakKw}
          quality={data.peakKw === null ? 2 : 0}
          format={(v) => fmtNumber(v, 0)}
          unit="kW"
        />
      </div>
      {data.peakAt !== null && (
        <p className="gx-note">
          Peak at {dayLabel(data.peakAt)} {hhmm(data.peakAt)}
        </p>
      )}
      {data.mdiKw !== null ? (
        <div className="gx-mdi">
          <div
            className="gx-bar"
            role="progressbar"
            aria-label="Peak demand as a share of the contract MDI"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={
              data.pctOfMdi === null ? undefined : Math.min(100, Math.round(data.pctOfMdi))
            }
            data-over={data.exceeded ? 'true' : undefined}
          >
            <span style={{ ['--w' as string]: `${Math.min(100, data.pctOfMdi ?? 0)}%` }} />
          </div>
          <dl className="gx-sum">
            <div>
              <dt>Contract MDI</dt>
              <dd>
                <QualityValue
                  value={data.mdiKw}
                  quality={0}
                  format={(v) => fmtNumber(v, 0)}
                  unit="kW"
                />
              </dd>
            </div>
            <div>
              <dt>Peak vs MDI</dt>
              <dd>
                {data.pctOfMdi === null ? (
                  <QualityValue value={null} quality={2} />
                ) : (
                  `${fmtNumber(data.pctOfMdi, 0)}%`
                )}
              </dd>
            </div>
          </dl>
          {data.exceeded && (
            <Pill tone="bad" shape>
              Above contract MDI
            </Pill>
          )}
        </div>
      ) : (
        <div className="gx-mdi">
          <Pill tone="nd" shape>
            MDI not configured
          </Pill>
          <p className="gx-note">
            Set the contract maximum demand in Setup › Site settings to compare the peak against it.
          </p>
        </div>
      )}
      {data.sourceNote && <p className="gx-note">{data.sourceNote}</p>}
      {data.peakKw !== null && data.basis === 'sum_of_averages' && (
        <p className="gx-note">Highest sum of {data.meterCount} meters’ interval averages.</p>
      )}
    </div>
  );
}

export const demandMdiGadget = defineGadget<DemandData, Options>({
  type: 'demand_mdi',
  label: 'Peak demand vs MDI',
  description: 'Highest load in the period against the contract maximum demand.',
  defaultSpan: 3,
  defaultPeriod: 'this_month',
  defaultMeasurement: 'p_total',
  defaultOptions: { contractMdiKw: null, maxPoints: 2000 },
  optionsSchema,
  editFields: [{ key: 'contractMdiKw', label: 'Contract MDI (kW)', kind: 'number' }],
  useData: useDemand,
  View,
  unit: () => 'kW',
  toCsv: (d) => ({
    header: ['Peak (kW)', 'Peak time', 'Contract MDI (kW)', 'Peak vs MDI (%)'],
    rows: [
      [d.peakKw, d.peakAt === null ? null : new Date(d.peakAt).toISOString(), d.mdiKw, d.pctOfMdi],
    ],
  }),
});
