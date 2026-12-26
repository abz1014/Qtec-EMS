import { SUB_HOUR_DAY_START_MESSAGE } from '@qtech-ems/contracts';
import { useMemo } from 'react';
import { useGadgetCsv } from '@/design/gadget';
import { PresetChart, readPresetColors, type SankeyOpts } from '@/design/charts/presets';
import type { V2GadgetProps } from '../registry';
import { buildFlow } from './model';
import {
  PlantState,
  StoppedNotes,
  csvNum,
  mixHex,
  num,
  palette,
  useResolvedPeriod,
} from './shared';
import { useHierarchy } from '@/shared/hierarchy/useHierarchy';
import { CoverageNote, MissingDash } from '@/shared/ui';
import { usePicks } from './usePicks';
import { usePlantEnergy } from './usePlantEnergy';
import './plant.css';

/** The mockup keeps 170 px free on the right for the labels and lays the nodes out in tree order. */
const SANKEY_OPTION = { series: [{ right: 170, layoutIterations: 0 }] };

/** Plant Energy Flow: the incomer feeding the areas and their meters, with the unmetered / losses leg. */
export function SankeyBody(props: V2GadgetProps) {
  const { doc, period: preset } = props;
  const h = useHierarchy();
  const retired = h.index?.retiredDeviceIds;
  const period = useResolvedPeriod(doc, preset, 'last_30d');
  const { picks, waiting } = usePicks(props);
  const { query, node, blocked } = usePlantEnergy(period, 'day');
  const flow = useMemo(
    () => (node ? buildFlow(node, picks, retired) : null),
    [node, picks, retired],
  );

  const data = useMemo<SankeyOpts | null>(() => {
    if (!flow) return null;
    const C = readPresetColors();
    const top = flow.nodes.filter((n) => n.depth === 1 && !n.loss);
    const pal = palette(top.length + 1, C.series);
    const color = new Map<string, string>();
    for (const n of flow.nodes) {
      if (n.loss) color.set(n.name, C.hi);
      else if (n.depth === 0) color.set(n.name, C.dark);
      else if (n.depth === 1) color.set(n.name, pal[top.indexOf(n)] ?? C.brand);
      else color.set(n.name, mixHex(color.get(n.from ?? '') ?? C.brand, 0.3));
    }
    return {
      nodes: flow.nodes.map((n) => ({
        name: n.name,
        itemStyle: { color: color.get(n.name) },
        // a meter without data takes the loss leg away: the incomer still shows its own metered value (no loss drawn)
        ...(n.depth === 0 && flow.coverage && flow.inc !== null ? { value: flow.inc } : {}),
      })),
      links: flow.links.map((l) =>
        l.target === flow.nodes.find((n) => n.loss)?.name
          ? { ...l, lineStyle: { color: C.hi, opacity: 0.45 } }
          : l,
      ),
      unit: 'kWh',
      valueLabels: true,
    };
  }, [flow]);

  const csv = useMemo(
    () =>
      flow
        ? {
            headers: ['From', 'To', 'kWh'],
            rows: flow.rows.map((r) => [r[0], r[1], csvNum(r[2])]),
            filename: 'plant-energy-sankey',
          }
        : null,
    [flow],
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
  if (!flow || !data || (flow.links.length === 0 && flow.devices.length === 0))
    return (
      <PlantState
        kind="empty"
        message={
          flow?.skipped.length
            ? `No energy readings in this period for ${flow.skipped.join(', ')}.`
            : 'No energy readings in this period.'
        }
      />
    );
  return (
    <div className={flow.coverage ? 'pl-sk pl-sk-partial' : 'pl-sk'}>
      {flow.links.length > 0 && (
        <div className="pl-sk-chart">
          <div className="pl-fill" data-fidelity="chart">
            <PresetChart
              preset="sankey"
              height="100%"
              data={data}
              option={SANKEY_OPTION}
              ariaLabel={`${doc.title}: energy flow from ${flow.rootName || 'the selected nodes'} to areas and meters`}
            />
          </div>
        </div>
      )}
      <div
        className="pl-note"
        {...(flow.coverage
          ? { tabIndex: 0, role: 'region', 'aria-label': 'Energy flow notes' }
          : {})}
      >
        {flow.devices.length > 0 && (
          <div>Meters: {flow.devices.map((d) => `${d.label} ${num(d.kwh)} kWh`).join('; ')}.</div>
        )}
        {flow.skipped.length > 0 && <div>No readings: {flow.skipped.join(', ')}.</div>}
        <CoverageNote coverage={flow.coverage} className="pl-cov" />
        <StoppedNotes node={node!} picked={picks} />
        {flow.coverage && flow.inc !== null && (
          <div>
            {flow.rootName} {num(flow.inc)} kWh; unmetered / losses <MissingDash />.
          </div>
        )}
        {flow.inc !== null && flow.loss !== null ? (
          <>
            <b>
              {flow.rootName} {num(flow.inc)} kWh
            </b>{' '}
            = metered areas {num(flow.metered)} kWh + unmetered / losses {num(flow.loss)} kWh (
            {num(flow.inc > 0 ? (100 * flow.loss) / flow.inc : null, 1)} %). Values in kWh.
          </>
        ) : (
          'Values in kWh.'
        )}
      </div>
    </div>
  );
}
