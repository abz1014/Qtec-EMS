import { SUB_HOUR_DAY_START_MESSAGE, combineCoverage } from '@qtech-ems/contracts';
import { useMemo } from 'react';
import { CoverageNote } from '@/shared/ui';
import { useGadgetCsv } from '@/design/gadget';
import { PresetChart, readPresetColors } from '@/design/charts/presets';
import type { V2GadgetProps } from '../registry';
import { byDayCharts } from './charts';
import { buildByDay, coverageOfNode, indexNodes, leafMeters, type DayUnit } from './model';
import { PlantState, csvNum, num, useResolvedPeriod } from './shared';
import { useHierarchy } from '@/shared/hierarchy/useHierarchy';
import { usePicks } from './usePicks';
import { usePlantEnergy } from './usePlantEnergy';
import './plant.css';

/** The mockup's per-view tweaks of the stacked bars (grid leaves room for the legend) and of the donut. */
const BARS_OPTION = {
  grid: { left: 8, right: 22, top: 8, bottom: 62 },
  legend: { bottom: 2, left: 'center', itemGap: 14 },
  series: [{ barMaxWidth: 26 }],
};
const DONUT_OPTION = {
  series: [
    {
      radius: ['38%', '58%'],
      label: {
        formatter: (q: { name: string; percent: number }) =>
          `${q.name.split(' ')[0]}  ${q.percent.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`,
      },
    },
  ],
};

/** Meter Energy Ranking by Day: stacked horizontal bars (a series per meter) and a donut of the day totals. */
export function RankingByDayBody(props: V2GadgetProps) {
  const { doc, sources, period: preset } = props;
  const period = useResolvedPeriod(doc, preset, 'last_7d');
  const { picks, waiting } = usePicks(props);
  const { query, node, energy, blocked } = usePlantEnergy(period, 'day');
  const h = useHierarchy();
  const retired = h.index?.retiredDeviceIds;

  const model = useMemo(() => {
    if (!node) return null;
    const ix = indexNodes(node.nodes);
    // Explicit sources: one series per selected source; otherwise every placed, non-total meter.
    const units: DayUnit[] = picks
      ? picks.map((p) => {
          const g = sources.groups?.find((x) => x.selectionId === p.id);
          return {
            id: p.id,
            name: ix.byId.get(p.id)?.name ?? p.label,
            deviceIds: g?.deviceIds ?? [],
          };
        })
      : leafMeters(ix, retired);
    return buildByDay(energy, period.buckets, units, period.now);
  }, [node, energy, picks, sources.groups, retired, period.buckets, period.now]);

  const charts = useMemo(() => (model ? byDayCharts(model, readPresetColors()) : null), [model]);

  const csv = useMemo(
    () =>
      model
        ? {
            headers: ['Day', ...model.units.map((u) => u.name), 'Day total kWh'],
            rows: model.days.map((d, di) => [
              d.label,
              ...model.per.map((s) => csvNum(s[di] ?? null)),
              csvNum(d.total),
            ]),
            filename: 'meter-energy-ranking-by-day',
          }
        : null,
    [model],
  );
  useGadgetCsv(csv);
  // the totals add up several meters: say which have no data (OD-11)
  const coverage = useMemo(() => {
    if (!node || !model) return null;
    const ix = indexNodes(node.nodes);
    return combineCoverage(
      model.units.map((u) => {
        const n = ix.byId.get(u.id);
        return n ? coverageOfNode(n) : null;
      }),
    );
  }, [node, model]);

  if (blocked) return <PlantState kind="empty" message={SUB_HOUR_DAY_START_MESSAGE} />;
  if (waiting || query.isPending) return <PlantState kind="loading" />;
  if (query.isError)
    return (
      <PlantState
        kind="error"
        message={query.error instanceof Error ? query.error.message : 'Request failed'}
        onRetry={() => void query.refetch()}
      />
    );
  if (!model || !charts || model.total === null)
    return <PlantState kind="empty" message="No energy readings in this period." />;
  return (
    <div className="pl-rank">
      <div className="pl-total">
        Total: {num(model.total)} kWh{' '}
        <small>
          {model.units.length} {model.units.length === 1 ? 'meter' : 'meters'}, {model.days.length}{' '}
          days
        </small>
        <CoverageNote coverage={coverage} className="pl-cov" />
      </div>
      <div className="pl-rank-row">
        <div className="pl-cell">
          <div className="pl-fill" data-fidelity="chart">
            <PresetChart
              preset="stackedBar"
              height="100%"
              data={charts.bars}
              option={BARS_OPTION}
              ariaLabel={`${doc.title}: energy per meter and day`}
            />
          </div>
        </div>
        <div className="pl-cell">
          <div className="pl-fill" data-fidelity="chart">
            <PresetChart
              preset="donut"
              height="100%"
              data={charts.donut}
              option={DONUT_OPTION}
              ariaLabel={`${doc.title}: share of each day`}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
