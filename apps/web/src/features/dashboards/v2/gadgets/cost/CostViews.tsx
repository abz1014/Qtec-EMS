import { useMemo } from 'react';
import {
  bucketStarts,
  coverageNote,
  type CostBucket,
  type CostComponents,
  type CostResponse,
  type GadgetDoc,
  type PeriodPreset,
} from '@qtech-ems/contracts';
import { PresetChart, axisTooltip, readPresetColors } from '@/design/charts/presets';
import type { ResolvedGadgetSources } from '@/features/dashboards/gadgets/registry';
import {
  EnState,
  axisLabel,
  csvLabel,
  roundOrNull,
  usePublishCsv,
  useResolvedPeriod,
} from '../energy/shared';
import { TariffNotSet } from './TariffNotSet';
import {
  COMPONENTS,
  SAMPLE_AREA_SHARES,
  areaNodes,
  areaRows,
  energyCost,
  sampleBuckets,
  sumComponents,
} from './model';
import { useAreaCosts, useCost, useCostTarget } from './useCost';

interface ViewProps {
  doc: GadgetDoc;
  preset: PeriodPreset | null;
  sources: ResolvedGadgetSources;
  fallback: PeriodPreset;
}

const NO_AMOUNT = 'No cost could be computed for this period.';
const NO_SOURCE = 'The selected sources have no meters in the hierarchy to price.';
const PREVIEW_CSV = 'Preview — sample values';
/** Shown in the tooltip and the table when a bucket has energy for only some of its hours. */
export const PARTIAL_NOTE = 'partial: some hours have no data, so the cost is under-counted';

/** Header and file name of an exported cost table: sample values say so in both. */
const csvMeta = (configured: boolean, header: string[], filename: string) => ({
  headers: configured ? header : [`${header[0]} (${PREVIEW_CSV})`, ...header.slice(1)],
  filename: configured ? filename : `${filename}-preview-sample`,
});

/** Notes over the plot: the tariff state, then the K1 warnings of a configured answer, then `extra`. */
function CostNotes({ cost, extra }: { cost: CostResponse; extra?: string }) {
  if (!cost.configured) return <TariffNotSet />;
  const text = [...cost.warnings, ...(extra ? [extra] : [])].join(' ');
  if (!text) return null;
  return (
    <p className="en-note en-warn" data-testid="cost-warnings">
      {text}
    </p>
  );
}

/** Height of the note strip over the plot (one 11.5 px line plus a gap): the axes start below it (B-5, G24). */
export const NOTE_CLEARANCE = 34;

/**
 * Chart option that moves the plot below the note, so the tariff link never covers the top axis label. The note is
 * an overlay (the chart keeps the mockup's box); only the plot's own top margin grows, and only while a note shows.
 */
export function noteClearance(
  cost: CostResponse,
  extra?: string,
): Record<string, unknown> | undefined {
  const shown = !cost.configured || cost.warnings.length > 0 || Boolean(extra);
  return shown ? { grid: { top: NOTE_CLEARANCE } } : undefined;
}

type Q = { isPending: boolean; isError: boolean; error: unknown; refetch: () => unknown };
function costState(queries: Q[]) {
  const failed = queries.find((q) => q.isError);
  if (failed)
    return {
      kind: 'error' as const,
      message: failed.error instanceof Error ? failed.error.message : 'Request failed',
      retry: () => queries.forEach((q) => void q.refetch()),
    };
  if (queries.some((q) => q.isPending)) return { kind: 'loading' as const };
  return null;
}

/** The note is absolutely placed over the strip above the plot, so the chart stays the direct child of the card body. */
function Wrapped({
  cost,
  extra,
  children,
}: {
  cost: CostResponse;
  extra?: string;
  children: React.ReactNode;
}) {
  return (
    <>
      <CostNotes cost={cost} {...(extra ? { extra } : {})} />
      {children}
    </>
  );
}

const sampleTotals = (period: { current: { from: number; to: number }; now: number }) =>
  sumComponents(
    sampleBuckets(bucketStarts(period.current.from, period.current.to, 'day'), 'day', period.now),
  );

/** Cost per day (or month) by component: stacked or grouped bars (mockup `dayRender`). */
export function DayCostView({
  doc,
  preset,
  sources,
  fallback,
  stacked,
}: ViewProps & { stacked: boolean }) {
  const period = useResolvedPeriod(doc, preset, fallback, 'cost');
  const { target, ids, failed } = useCostTarget(doc, sources);
  const grain = period.grain === 'month' ? 'month' : 'day';
  const q = useCost({
    nodeIds: ids,
    range: target.state === 'ready' ? period.current : null,
    grain,
  });
  const cost = q.data;
  const buckets: CostBucket[] | null = useMemo(() => {
    if (!cost) return null;
    if (cost.configured) return cost.buckets;
    return sampleBuckets(
      bucketStarts(period.current.from, period.current.to, grain),
      grain,
      period.now,
    );
  }, [cost, period, grain]);

  const span = period.current.to - period.current.from;
  const csv = useMemo(() => {
    if (!buckets || !cost) return null;
    const meta = csvMeta(
      cost.configured,
      [
        grain === 'month' ? 'Month' : 'Day',
        ...COMPONENTS.map(([, n]) => `${n} (PKR)`),
        'Total (PKR)',
      ],
      'energy-cost-by-day',
    );
    return {
      ...meta,
      rows: buckets.map((b) => [
        csvLabel(Date.parse(b.ts), grain),
        ...COMPONENTS.map(([k]) => roundOrNull(b[k])),
        roundOrNull(b.total),
      ]),
      // the on-screen table marks a partly reported bucket; the export keeps plain dates and numbers
      screenRows: buckets.map((b) => [
        csvLabel(Date.parse(b.ts), grain) + (b.partial ? ' (partial)' : ''),
        ...COMPONENTS.map(([k]) => roundOrNull(b[k])),
        roundOrNull(b.total),
      ]),
    };
  }, [buckets, cost, grain]);
  // Partly reported buckets get a note in the tooltip; the bars themselves are drawn as before.
  const tooltipOption = useMemo(() => {
    if (!buckets?.some((b) => b.partial)) return undefined;
    const base = axisTooltip('PKR').formatter as (ps: unknown) => string;
    return {
      tooltip: {
        formatter: (ps: unknown) => {
          const list = (Array.isArray(ps) ? ps : [ps]) as Array<{ dataIndex?: number }>;
          const i = list[0]?.dataIndex;
          const note = i !== undefined && buckets[i]?.partial ? `<br/><i>${PARTIAL_NOTE}</i>` : '';
          return base(ps) + note;
        },
      },
    };
  }, [buckets]);
  usePublishCsv(doc.id, preset, csv);

  if (failed) return <EnState kind="error" message={failed.message} onRetry={failed.retry} />;
  if (target.state === 'loading') return <EnState kind="loading" />;
  if (target.state === 'empty') return <EnState kind="empty" message={NO_SOURCE} />;
  const state = costState([q]);
  if (state?.kind === 'loading' || (!cost && !state)) return <EnState kind="loading" />;
  if (state?.kind === 'error')
    return <EnState kind="error" message={state.message} onRetry={state.retry} />;
  if (!cost || !buckets || buckets.length === 0 || buckets.every((b) => b.total === null))
    return <EnState kind="empty" message={NO_AMOUNT} />;
  const C = readPresetColors();
  const clearance = noteClearance(cost);
  const data = {
    categories: buckets.map((b) => axisLabel(Date.parse(b.ts), grain, span)),
    series: COMPONENTS.map(([k, name], i) => ({
      name,
      color: C.series[i]!,
      data: buckets.map((b) => (b[k] === null ? null : Math.round(b[k]))),
    })),
    yName: 'PKR',
    unit: 'PKR',
  };
  return (
    <Wrapped cost={cost}>
      <div className="chart" data-fidelity="chart">
        <PresetChart
          preset={stacked ? 'stackedBar' : 'groupedBar'}
          height="100%"
          ariaLabel={`${doc.title}: cost per ${grain} by component, PKR`}
          data={data}
          {...(tooltipOption || clearance ? { option: { ...tooltipOption, ...clearance } } : {})}
        />
      </div>
    </Wrapped>
  );
}

/** The four components of the period total as a pie (mockup `pie`). Also the Plant Summary breakdown. */
export function ComponentCostView({ doc, preset, sources, fallback }: ViewProps) {
  const period = useResolvedPeriod(doc, preset, fallback, 'cost');
  const { target, ids, failed } = useCostTarget(doc, sources);
  const q = useCost({
    nodeIds: ids,
    range: target.state === 'ready' ? period.current : null,
    grain: 'total',
  });
  const cost = q.data;
  const totals: CostComponents | null = useMemo(() => {
    if (!cost) return null;
    return cost.configured ? cost.totals : sampleTotals(period);
  }, [cost, period]);

  const csv = useMemo(() => {
    if (!totals || !cost) return null;
    return {
      ...csvMeta(cost.configured, ['Component', 'PKR'], 'energy-cost-breakdown'),
      rows: [
        ...COMPONENTS.map(([k, n]) => [n, roundOrNull(totals[k])]),
        ['Total', roundOrNull(totals.total)],
      ],
    };
  }, [totals, cost]);
  usePublishCsv(doc.id, preset, csv);

  if (failed) return <EnState kind="error" message={failed.message} onRetry={failed.retry} />;
  if (target.state === 'loading') return <EnState kind="loading" />;
  if (target.state === 'empty') return <EnState kind="empty" message={NO_SOURCE} />;
  const state = costState([q]);
  if (state?.kind === 'loading' || (!cost && !state)) return <EnState kind="loading" />;
  if (state?.kind === 'error')
    return <EnState kind="error" message={state.message} onRetry={state.retry} />;
  if (!cost || !totals || totals.total === null)
    return <EnState kind="empty" message={NO_AMOUNT} />;
  const C = readPresetColors();
  return (
    <Wrapped cost={cost}>
      <div className="chart" data-fidelity="chart">
        <PresetChart
          preset="pie"
          height="100%"
          ariaLabel={`${doc.title}: cost by component, PKR`}
          data={{
            unit: 'PKR',
            colors: C.series,
            data: COMPONENTS.flatMap(([k, name]) =>
              totals[k] === null ? [] : [{ name, value: Math.round(totals[k]!) }],
            ),
          }}
        />
      </div>
    </Wrapped>
  );
}

/**
 * Cost per area: horizontal bars of each area's energy cost, one "Site charges" row for MDI and the fixed
 * charge, and the unmetered remainder (mockup `areaCosts`). One `GET /cost` per area.
 */
export function AreaCostView({ doc, preset, sources, fallback }: ViewProps) {
  const period = useResolvedPeriod(doc, preset, fallback, 'cost');
  const { h, target, ids, failed } = useCostTarget(doc, sources);
  const areas = useMemo(() => (h.data ? areaNodes(h.data, ids) : []), [h.data, ids]);
  const ready = target.state === 'ready';
  const total = useCost({ nodeIds: ids, range: ready ? period.current : null, grain: 'total' });
  const parts = useAreaCosts(
    areas.map((a) => a.id),
    ready && total.data?.configured ? period.current : null,
  );

  // useQueries returns a new array every render: key the per-area energy by value so the memos below hold.
  const energiesKey = JSON.stringify(parts.map((p) => (p.data ? energyCost(p.data.totals) : null)));
  const energies = useMemo(() => JSON.parse(energiesKey) as Array<number | null>, [energiesKey]);

  const model = useMemo(() => {
    const t = total.data;
    if (!t) return null;
    if (!t.configured) {
      const site = sampleTotals(period);
      const siteEnergy = energyCost(site);
      if (siteEnergy === null) return { rows: [], overBy: null, coverage: null };
      const names = areas.length ? areas.map((a) => a.name) : ['Area 1', 'Area 2', 'Area 3'];
      return areaRows(
        names.slice(0, SAMPLE_AREA_SHARES.length).map((name, i) => ({
          name,
          energy: siteEnergy * SAMPLE_AREA_SHARES[i]!,
        })),
        site,
      );
    }
    return areaRows(
      areas.map((a, i) => ({
        name: a.name,
        energy: energies[i] ?? null,
        metered: a.metered,
      })),
      t.totals,
    );
  }, [total.data, areas, energies, period]);

  const csv = useMemo(
    () =>
      model && total.data
        ? {
            ...csvMeta(total.data.configured, ['Area', 'PKR'], 'energy-cost-by-area'),
            rows: model.rows.map((r) => [r.name, Math.round(r.value)]),
          }
        : null,
    [model, total.data],
  );
  usePublishCsv(doc.id, preset, csv);

  if (failed) return <EnState kind="error" message={failed.message} onRetry={failed.retry} />;
  if (target.state === 'loading') return <EnState kind="loading" />;
  if (target.state === 'empty') return <EnState kind="empty" message={NO_SOURCE} />;
  const state = costState([h, total, ...(total.data?.configured ? parts : [])]);
  if (state?.kind === 'loading' || (!total.data && !state)) return <EnState kind="loading" />;
  if (state?.kind === 'error')
    return <EnState kind="error" message={state.message} onRetry={state.retry} />;
  if (!total.data || !model || model.rows.length === 0)
    return <EnState kind="empty" message={NO_AMOUNT} />;
  const C = readPresetColors();
  const overText =
    model.overBy === null
      ? undefined
      : `The areas add up to ${Math.round(model.overBy).toLocaleString('en-PK')} PKR more energy cost than the site meter.`;
  const covText = coverageNote(model.coverage);
  const over = [
    overText,
    covText ? `Unmetered / losses: not available, a meter is missing (${covText}).` : undefined,
  ]
    .filter(Boolean)
    .join(' ');
  const clearance = noteClearance(total.data, over);
  return (
    <Wrapped cost={total.data} {...(over ? { extra: over } : {})}>
      <div className="chart" data-fidelity="chart">
        <PresetChart
          preset="hbar"
          height="100%"
          ariaLabel={`${doc.title}: cost by area, PKR`}
          {...(clearance ? { option: clearance } : {})}
          data={{
            categories: model.rows.map((r) => r.name),
            values: model.rows.map((r) => Math.round(r.value)),
            unit: 'PKR',
            colors: model.rows.map((_, i) => C.series[i % C.series.length]!),
          }}
        />
      </div>
    </Wrapped>
  );
}
