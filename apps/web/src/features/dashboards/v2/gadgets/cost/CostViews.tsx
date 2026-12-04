import { useMemo } from 'react';
import {
  bucketStarts,
  type CostBucket,
  type CostComponents,
  type CostResponse,
  type HierarchyResponse,
} from '@qtech-ems/contracts';
import { PresetChart, readPresetColors } from '@/design/charts/presets';
import type { ResolvedGadgetSources } from '@/features/dashboards/gadgets/registry';
import { useHierarchy } from '@/shared/hierarchy/useHierarchy';
import type { GadgetDoc, PeriodPreset } from '@qtech-ems/contracts';
import {
  EnState,
  axisLabel,
  csvLabel,
  roundOrBlank,
  usePublishCsv,
  useResolvedPeriod,
} from '../energy/shared';
import { TariffNotSet } from './TariffNotSet';
import {
  COMPONENTS,
  SAMPLE_AREA_SHARES,
  areaNodes,
  areaRows,
  sampleBuckets,
  sumComponents,
} from './model';
import { costNodeIds, useAreaCosts, useCost } from './useCost';

interface ViewProps {
  doc: GadgetDoc;
  preset: PeriodPreset | null;
  sources: ResolvedGadgetSources;
  fallback: PeriodPreset;
}

const NO_AMOUNT = 'No cost could be computed for this period.';

/** Notes under a cost view: the tariff state, then the K1 warnings of a configured answer. */
function CostNotes({ cost, doc }: { cost: CostResponse; doc: GadgetDoc }) {
  if (!cost.configured) return <TariffNotSet withBadge={!doc.badge} />;
  if (cost.warnings.length === 0) return null;
  return (
    <p className="en-note en-warn" data-testid="cost-warnings">
      {cost.warnings.join(' ')}
    </p>
  );
}

function useCostState(
  queries: Array<{ isPending: boolean; isError: boolean; error: unknown; refetch: () => unknown }>,
) {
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
  doc,
  children,
}: {
  cost: CostResponse;
  doc: GadgetDoc;
  children: React.ReactNode;
}) {
  return (
    <>
      <CostNotes cost={cost} doc={doc} />
      {children}
    </>
  );
}

/** Cost per day (or month) by component: stacked or grouped bars (mockup `dayRender`). */
export function DayCostView({
  doc,
  preset,
  sources,
  fallback,
  stacked,
}: ViewProps & { stacked: boolean }) {
  const period = useResolvedPeriod(doc, preset, fallback);
  const h = useHierarchy();
  const { ids } = costNodeIds(sources, h.data);
  const grain = period.grain === 'month' ? 'month' : 'day';
  const q = useCost({ nodeIds: ids, range: period.current, grain });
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
  usePublishCsv(
    doc.id,
    preset,
    buckets
      ? {
          headers: ['Day', ...COMPONENTS.map(([, n]) => `${n} (PKR)`), 'Total (PKR)'],
          rows: buckets.map((b) => [
            csvLabel(Date.parse(b.ts), grain),
            ...COMPONENTS.map(([k]) => roundOrBlank(b[k])),
            roundOrBlank(b.total),
          ]),
          filename: 'energy-cost-by-day',
        }
      : null,
  );

  const state = useCostState([q]);
  if (state?.kind === 'loading' || (!cost && !state)) return <EnState kind="loading" />;
  if (state?.kind === 'error')
    return <EnState kind="error" message={state.message} onRetry={state.retry} />;
  if (!cost || !buckets || buckets.length === 0 || buckets.every((b) => b.total === null))
    return <EnState kind="empty" message={NO_AMOUNT} />;
  const C = readPresetColors();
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
    <Wrapped cost={cost} doc={doc}>
      <div className="chart" data-fidelity="chart">
        <PresetChart
          preset={stacked ? 'stackedBar' : 'groupedBar'}
          height="100%"
          ariaLabel={`${doc.title}: cost per ${grain} by component, PKR`}
          data={data}
        />
      </div>
    </Wrapped>
  );
}

/** The four components of the period total as a pie (mockup `pie`). Also the Plant Summary breakdown. */
export function ComponentCostView({ doc, preset, sources, fallback }: ViewProps) {
  const period = useResolvedPeriod(doc, preset, fallback);
  const h = useHierarchy();
  const { ids } = costNodeIds(sources, h.data);
  const q = useCost({ nodeIds: ids, range: period.current, grain: 'total' });
  const cost = q.data;
  const totals: CostComponents | null = useMemo(() => {
    if (!cost) return null;
    if (cost.configured) return cost.totals;
    return sumComponents(
      sampleBuckets(bucketStarts(period.current.from, period.current.to, 'day'), 'day', period.now),
    );
  }, [cost, period]);

  usePublishCsv(
    doc.id,
    preset,
    totals
      ? {
          headers: ['Component', 'PKR'],
          rows: [
            ...COMPONENTS.map(([k, n]) => [n, roundOrBlank(totals[k])]),
            ['Total', roundOrBlank(totals.total)],
          ],
          filename: 'energy-cost-breakdown',
        }
      : null,
  );

  const state = useCostState([q]);
  if (state?.kind === 'loading' || (!cost && !state)) return <EnState kind="loading" />;
  if (state?.kind === 'error')
    return <EnState kind="error" message={state.message} onRetry={state.retry} />;
  if (!cost || !totals || totals.total === null)
    return <EnState kind="empty" message={NO_AMOUNT} />;
  const C = readPresetColors();
  return (
    <Wrapped cost={cost} doc={doc}>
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

/** Cost per area: horizontal bars, one `GET /cost` per area plus the unmetered remainder (mockup `areaCosts`). */
export function AreaCostView({ doc, preset, sources, fallback }: ViewProps) {
  const period = useResolvedPeriod(doc, preset, fallback);
  const h = useHierarchy();
  const { ids } = costNodeIds(sources, h.data);
  const areas = useMemo(
    () => (h.data ? areaNodes(h.data as HierarchyResponse, ids) : []),
    [h.data, ids],
  );
  const total = useCost({ nodeIds: ids, range: period.current, grain: 'total' });
  const parts = useAreaCosts(
    areas.map((a) => a.id),
    total.data?.configured ? period.current : null,
  );

  const rows = useMemo(() => {
    const t = total.data;
    if (!t) return null;
    if (!t.configured) {
      const sample = sumComponents(
        sampleBuckets(
          bucketStarts(period.current.from, period.current.to, 'day'),
          'day',
          period.now,
        ),
      ).total;
      if (sample === null) return [];
      const named = areas.length ? areas.map((a) => a.name) : ['Area 1', 'Area 2', 'Area 3'];
      const base = named.slice(0, SAMPLE_AREA_SHARES.length).map((name, i) => ({
        name,
        total: sample * SAMPLE_AREA_SHARES[i]!,
      }));
      return areaRows(base, sample);
    }
    return areaRows(
      areas.map((a, i) => ({ name: a.name, total: parts[i]?.data?.totals.total ?? null })),
      t.totals.total,
    );
  }, [total.data, areas, parts, period]);

  usePublishCsv(
    doc.id,
    preset,
    rows
      ? {
          headers: ['Area', 'PKR'],
          rows: rows.map((r) => [r.name, Math.round(r.value)]),
          filename: 'energy-cost-by-area',
        }
      : null,
  );

  const state = useCostState([total, ...(total.data?.configured ? parts : [])]);
  if (state?.kind === 'loading' || (!total.data && !state)) return <EnState kind="loading" />;
  if (state?.kind === 'error')
    return <EnState kind="error" message={state.message} onRetry={state.retry} />;
  if (!total.data || !rows || rows.length === 0)
    return <EnState kind="empty" message={NO_AMOUNT} />;
  const C = readPresetColors();
  return (
    <Wrapped cost={total.data} doc={doc}>
      <div className="chart" data-fidelity="chart">
        <PresetChart
          preset="hbar"
          height="100%"
          ariaLabel={`${doc.title}: cost by area, PKR`}
          data={{
            categories: rows.map((r) => r.name),
            values: rows.map((r) => Math.round(r.value)),
            unit: 'PKR',
            colors: rows.map((_, i) => C.series[i % C.series.length]!),
          }}
        />
      </div>
    </Wrapped>
  );
}
