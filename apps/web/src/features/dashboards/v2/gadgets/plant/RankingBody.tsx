import { SUB_HOUR_DAY_START_MESSAGE } from '@qtech-ems/contracts';
import { useMemo } from 'react';
import { useGadgetCsv } from '@/design/gadget';
import { PresetChart, type BarOpts, type PieOpts } from '@/design/charts/presets';
import type { V2GadgetProps } from '../registry';
import { rankAreas } from './model';
import { PlantState, StoppedNotes, csvNum, num, palette, useResolvedPeriod } from './shared';
import { useHierarchy } from '@/shared/hierarchy/useHierarchy';
import { CoverageNote, MissingDash } from '@/shared/ui';
import { usePicks } from './usePicks';
import { usePlantEnergy } from './usePlantEnergy';
import './plant.css';

/** Area Energy Ranking: bars ascending by energy and a donut of the shares, with the incomer line. */
export function RankingBody(props: V2GadgetProps) {
  const { doc, period: preset } = props;
  const period = useResolvedPeriod(doc, preset, 'last_7d');
  const { picks, waiting } = usePicks(props);
  const { query, node, blocked } = usePlantEnergy(period, period.grain);
  const h = useHierarchy();
  const retired = h.index?.retiredDeviceIds;
  const model = useMemo(
    () => (node ? rankAreas(node, picks, retired) : null),
    [node, picks, retired],
  );

  const charts = useMemo(() => {
    if (!model) return null;
    const cols = palette(model.rows.length);
    const color = (order: number) => cols[order] ?? cols[0]!;
    const bar: BarOpts = {
      categories: model.rows.map((r) => r.name),
      series: [
        {
          name: 'Energy',
          data: model.rows.map((r) => ({ value: r.value, itemStyle: { color: color(r.order) } })),
        },
      ],
      yName: 'Energy (kWh)',
      unit: 'kWh',
      legend: false,
    };
    const donut: PieOpts = {
      data: model.rows.map((r) => ({ name: r.name, value: r.value })),
      unit: 'kWh',
      colors: model.rows.map((r) => color(r.order)),
      legend: false,
    };
    return { bar, donut };
  }, [model]);

  const csv = useMemo(
    () =>
      model
        ? {
            headers: ['Rank (ascending)', 'Area', 'kWh', 'Share %'],
            rows: model.rows.map((r, i) => [
              i + 1,
              r.name,
              csvNum(r.value),
              csvNum(model.total > 0 ? (100 * r.value) / model.total : null),
            ]),
            filename: 'area-energy-ranking',
          }
        : null,
    [model],
  );
  useGadgetCsv(csv);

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
  if (!model || !charts || model.rows.length === 0)
    return <PlantState kind="empty" message="No energy readings in this period." />;
  const inc = model.incomer;
  return (
    <div className="pl-rank">
      <div className="pl-total">
        Total: {num(model.total)} kWh{' '}
        {inc && (
          <small>
            of {inc.name} {num(inc.kwh)} kWh
            {inc.lossKwh !== null ? (
              <>
                ; unmetered / losses {num(inc.lossKwh)} kWh ({num(inc.lossPct, 1)} %)
              </>
            ) : (
              model.coverage && (
                <>
                  ; unmetered / losses <MissingDash />
                </>
              )
            )}
          </small>
        )}
      </div>
      <CoverageNote coverage={model.coverage} className="pl-cov" />
      <StoppedNotes node={node!} picked={picks} />
      <div className="pl-rank-row">
        <div className="pl-cell">
          <div className="pl-fill" data-fidelity="chart">
            <PresetChart
              preset="bar"
              height="100%"
              data={charts.bar}
              option={{ series: [{ barMaxWidth: 150, barCategoryGap: '12%' }] }}
              ariaLabel={`${doc.title}: energy per area, ascending`}
            />
          </div>
        </div>
        <div className="pl-cell">
          <div className="pl-fill" data-fidelity="chart">
            <PresetChart
              preset="donut"
              height="100%"
              data={charts.donut}
              ariaLabel={`${doc.title}: share of each area`}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
