import { useQueries } from '@tanstack/react-query';
import { z } from 'zod';
import { toSiteIso } from '@qtech-ems/contracts';
import { Pill, QualityValue } from '@/design';
import { useSingleConnection } from '@/features/setup/v2/bill/useBilling';
import { api } from '@/shared/api/client';
import { useLiveOverview } from '@/shared/live/useMeterState';
import type { Trend } from '@/shared/api/types';
import { fmtNumber } from '@/shared/lib/format';
import { NO_SOURCES, lifecycle, liveOptional, sourceUnits, useSourceDevices, readAt } from './data';
import { dayLabel, hhmm, liveTotal, peakBasisLabel, sumPoints, toKw } from './model';
import { defineGadget, type GadgetContext, type GadgetResult } from './types';

/** The span re-read around an hourly or daily peak bucket to find its minute. */
const REFINE_SPAN_MS = { '1m': 60_000, '1h': 3_600_000, '1d': 86_400_000 } as const;

const optionsSchema = z.object({
  /** Contract maximum demand in kW; null = not configured (Setup › Limits and targets). */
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
  /** "Peak 1-min kW", "Peak hourly average kW (sum of meters)": the basis of the number. */
  basisLabel: string;
  /** The peak is the current live reading (it is above every stored bucket). */
  peakIsLive: boolean;
}

/**
 * Pure: the series the peak is read from, in kW. One meter plots its highest sample per interval; several
 * meters plot the sum of their interval averages (their individual peaks need not coincide).
 */
export function demandPoints(trends: Trend[]): Array<[number, number | null]> {
  const single = trends.length === 1;
  return sumPoints(
    trends.map((t) =>
      t.points.map((p): [number, number | null] => {
        const raw = single ? p.max : p.avg;
        const kw = p.nGood > 0 && raw !== null && Number.isFinite(raw) ? toKw(raw, t.unit) : null;
        return [Date.parse(p.ts), kw];
      }),
    ),
  );
}

/**
 * Pure: the exact minute of a peak. `refined` is one meter's peak hour read at 1-minute resolution; its highest
 * reading is the hourly maximum, so when it equals `peakKw` its minute is the peak's minute. null otherwise
 * (the data moved between the two reads): the hourly bucket is kept rather than a minute invented.
 */
export function refinePeakAt(peakKw: number | null, refined: Trend | null): number | null {
  if (peakKw === null || !refined || refined.resolution !== '1m') return null;
  let best: { kw: number; ts: number } | null = null;
  for (const [ts, v] of demandPoints([refined]))
    if (v !== null && (best === null || v > best.kw)) best = { kw: v, ts };
  return best && Math.abs(best.kw - peakKw) < 1e-6 ? best.ts : null;
}

/** Pure: the hour (or day) bucket holding one meter's peak, when the series is coarser than a minute. */
export function coarsePeakBucket(trends: Trend[]): { at: number; span: number } | null {
  const t = trends[0];
  if (trends.length !== 1 || !t || t.resolution === '1m') return null;
  let at: number | null = null;
  let kw: number | null = null;
  for (const [ts, v] of demandPoints(trends))
    if (v !== null && (kw === null || v > kw)) {
      kw = v;
      at = ts;
    }
  return at === null ? null : { at, span: REFINE_SPAN_MS[t.resolution] };
}

/**
 * One meter's peak is read from hourly buckets over a long period; this reads the peak bucket again at
 * 1-minute resolution so the gadget and its Maximize view name the same minute as the device page.
 */
export function useRefinedPeak(ids: string[], measurement: string, trends: Trend[]): Trend | null {
  const bucket = ids.length === 1 ? coarsePeakBucket(trends) : null;
  const from = bucket ? toSiteIso(bucket.at) : null;
  const to = bucket ? toSiteIso(bucket.at + bucket.span) : null;
  const refine = useQueries({
    queries: ids.map((id) => ({
      queryKey: ['gadget-peak-refine', id, measurement, from, to] as const,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.trend(id, measurement, { from: from!, to: to!, maxPoints: 1500 }, signal),
      enabled: from !== null,
      retry: false,
      refetchInterval: 60_000,
    })),
  });
  const data = refine[0]?.data;
  return ids.length === 1 && data && data.resolution === '1m' ? data : null;
}

/**
 * Pure: what a maximum demand is read from. It is never the feeders' sum: while a source's incomer is missing no
 * maximum demand is given (owner decision 2026-12-26), and the time before the retirement date keeps its figures.
 */
export function maxDemandScope(
  groups: GadgetContext['groups'],
  unitIds: string[],
  from: number,
  to: number,
): { ids: string[]; to: number; note: string | null; none: boolean } {
  const missing = (groups ?? []).flatMap((g) => g.incomerMissing ?? []);
  if (missing.length === 0) return { ids: unitIds, to, note: null, none: false };
  const since = Math.min(...missing.map((m) => m.since));
  if (since <= from)
    return {
      ids: [],
      to,
      note: 'Incomer missing, so no maximum demand is given.',
      none: true,
    };
  const ids = [
    ...new Set((groups ?? []).flatMap((g) => g.incomerMissing?.beforeIds ?? g.deviceIds)),
  ];
  return since >= to
    ? { ids, to, note: null, none: false }
    : {
        ids,
        to: since,
        note: `Up to ${dayLabel(since)} ${hhmm(since)}. Incomer missing after that, so no maximum demand is given.`,
        none: false,
      };
}

/** Pure: the peak load over the period and how it compares with the contract MDI. */
export function buildDemand(
  trends: Trend[],
  mdiKw: number | null,
  sourceNote: string | null = null,
  /** Live total kW now; merged so the live load is never above a peak that covers now. */
  live: { kw: number | null; at: number } | null = null,
  /** One meter only: the same peak hour read at 1-minute resolution; it gives the peak its exact minute. */
  refined: Trend | null = null,
): DemandData {
  const single = trends.length === 1;
  let peakKw: number | null = null;
  let peakAt: number | null = null;
  for (const [ts, v] of demandPoints(trends))
    if (v !== null && (peakKw === null || v > peakKw)) {
      peakKw = v;
      peakAt = ts;
    }
  // the hour's highest 1-minute reading is the hourly maximum: same value, exact minute
  const exact = single ? refinePeakAt(peakKw, refined) : null;
  if (exact !== null) peakAt = exact;
  let peakIsLive = false;
  if (live && live.kw !== null && trends.length > 0 && (peakKw === null || live.kw > peakKw)) {
    peakKw = live.kw;
    peakAt = live.at;
    peakIsLive = true;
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
    basisLabel: peakBasisLabel(
      exact !== null ? '1m' : (trends[0]?.resolution ?? '1m'),
      single ? 'max' : 'sum_of_averages',
      'kW',
    ),
    peakIsLive,
  };
}

/** Live total in kW over the ids (null unless every meter has a good reading). */
function liveKw(
  devices: Parameters<typeof liveTotal>[0],
  ids: string[],
  key: string,
): number | null {
  const unit = devices.find((d) => d.values[key]?.unit)?.values[key]?.unit ?? null;
  const total = liveTotal(devices, ids, key, unit);
  return total === null ? null : toKw(total, unit);
}

function useDemand(ctx: GadgetContext<Options>): GadgetResult<DemandData> {
  const { query, devices } = useSourceDevices(ctx);
  const units = sourceUnits(ctx, devices).filter((u) => u.deviceIds.length > 0);
  // The site peak is one number: all sources together.
  const { period } = ctx;
  const end = Math.min(period.now, period.current.to);
  const scope = maxDemandScope(
    ctx.groups,
    [...new Set(units.flatMap((u) => u.deviceIds))],
    period.current.from,
    end,
  );
  const ids = scope.ids;
  const from = toSiteIso(period.current.from);
  const to = toSiteIso(scope.to);
  const overview = useLiveOverview(30_000);
  const results = useQueries({
    queries: ids.map((id) => ({
      queryKey: ['gadget-trend', id, ctx.measurement, from, to, ctx.options.maxPoints] as const,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.trend(id, ctx.measurement, { from, to, maxPoints: ctx.options.maxPoints }, signal),
      refetchInterval: 60_000,
    })),
  });
  const refined = useRefinedPeak(
    ids,
    ctx.measurement,
    results.flatMap((r) => (r.data ? [r.data] : [])),
  );
  if (query.isSuccess && scope.none)
    return {
      state: 'ready',
      data: buildDemand([], ctx.options.contractMdiKw, scope.note),
      updatedAt: null,
    };
  if (query.isSuccess && ids.length === 0) return { state: 'empty', reason: NO_SOURCES };
  const state = lifecycle([query, ...results, liveOptional(overview)]);
  if (state) return state;
  const trends = results.flatMap((r) => (r.data ? [r.data] : []));
  const note =
    scope.note ??
    (ctx.groups?.length === 1 && units[0]?.note ? `${units[0].name} · ${units[0].note}` : null);
  // a missing meter would make the sum lower than the real peak: show no peak rather than a wrong one
  const data = buildDemand(
    trends.length === ids.length ? trends : [],
    ctx.options.contractMdiKw,
    note,
    period.current.to >= period.now && scope.to === end
      ? {
          kw: liveKw(overview.data?.devices ?? [], ids, ctx.measurement),
          at: period.now,
        }
      : null,
    refined,
  );
  return { state: 'ready', data, updatedAt: readAt(...(results.length ? results : [overview])) };
}

/** With one utility connection the figure is typed on the bill page; the Limits field is then locked. */
function NoContractHint() {
  const single = useSingleConnection();
  return (
    <p className="gx-note">
      {single
        ? 'Set the sanctioned load in Setup › Utility connection (bill) to compare the peak against it.'
        : 'Set the contract maximum demand in Setup › Limits and targets to compare the peak against it.'}
    </p>
  );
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
          {data.basisLabel} · {data.peakIsLive ? 'now, ' : ''}
          {dayLabel(data.peakAt)} {hhmm(data.peakAt)}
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
          <NoContractHint />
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
