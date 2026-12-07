import { useMemo } from 'react';
import { useGadgetCsv } from '@/design/gadget';
import { toSiteIso, type GadgetDoc, type ResolvedPeriod } from '@qtech-ems/contracts';
import { PresetChart, readPresetColors, type HeatmapOpts } from '@/design/charts/presets';
import { useTrend } from '@/shared/api/queries';
import { useHierarchy } from '@/shared/hierarchy/useHierarchy';
import { resolveSources } from '@/shared/hierarchy/resolveSources';
import type { V2GadgetProps } from '../registry';
import {
  energyHeat,
  heatCsvRows,
  heatDays,
  indexNodes,
  isIncomer,
  meteredKids,
  peakHeat,
  HOUR_LABELS,
  type HeatModel,
} from './model';
import { PlantState, mixHex, num, useResolvedPeriod } from './shared';
import { usePicks } from './usePicks';
import { usePlantEnergy } from './usePlantEnergy';
import './plant.css';

export type HeatView = 'energy' | 'peak' | 'by_area';

/**
 * Which of the three heat maps a `heatmap` gadget is. The scaffold's schema has no option for it yet, so an
 * `options.view` is honoured when present and otherwise the system dashboards are told apart by their trend
 * link (peak demand) and title (by area). Everything else is the site energy map.
 *
 * TODO(X2.0 follow-up): that PR adds `options.view` to the contracts and the system dashboards; once it is in,
 * drop the trend-link/title fallback.
 */
export function heatViewOf(doc: Pick<GadgetDoc, 'options' | 'trendId' | 'title'>): HeatView {
  const v = (doc.options as { view?: unknown } | null | undefined)?.view;
  if (v === 'energy' || v === 'peak' || v === 'by_area') return v;
  if (doc.trendId === 'demand-mdi') return 'peak';
  if (/\barea\b/i.test(doc.title)) return 'by_area';
  return 'energy';
}

/** The mockup's per-view tweaks: tight grid, 10 px day labels (the page draws its own scale strip). */
const HEAT_OPTION = {
  grid: { top: 4, bottom: 2, left: 4 },
  xAxis: { axisLabel: { fontSize: 10 } },
};

const ramp = (kind: 'energy' | 'peak') => {
  const C = readPresetColors();
  return kind === 'peak'
    ? [mixHex(C.med, 0.85), C.med, C.hi]
    : [mixHex(C.brand, 0.88), C.light, C.brand, C.dark];
};

function HeatChart({
  model,
  kind,
  unit,
  label,
}: {
  model: HeatModel;
  kind: 'energy' | 'peak';
  unit: string;
  label: string;
}) {
  const data = useMemo<HeatmapOpts>(
    () => ({
      xLabels: model.xLabels,
      yLabels: model.yLabels,
      data: model.data,
      min: model.min,
      max: model.max,
      unit,
      colors: ramp(kind),
      scale: 'hidden',
    }),
    [model, kind, unit],
  );
  return (
    <>
      <div className="pl-hm-chart">
        <div className="pl-fill" data-fidelity="chart">
          <PresetChart
            preset="heatmap"
            height="100%"
            data={data}
            option={HEAT_OPTION}
            ariaLabel={label}
          />
        </div>
      </div>
      <div className="pl-scale">
        <span>
          {num(model.min, 0)} {unit}
        </span>
        <i style={{ background: `linear-gradient(90deg,${ramp(kind).join(',')})` }} />
        <span>
          {num(model.max, 0)} {unit}
        </span>
      </div>
    </>
  );
}

const EMPTY = 'No readings in this period.';

/** Site energy by hour and day, and the energy by area small multiples (hourly energy from /energy/nodes). */
function EnergyHeat({ props, view }: { props: V2GadgetProps; view: 'energy' | 'by_area' }) {
  const { doc, period: preset, sources } = props;
  const period = useResolvedPeriod(doc, preset, 'last_30d');
  const { picks, waiting } = usePicks(props);
  const h = useHierarchy();
  const { query, node, energy, to } = usePlantEnergy(period, 'hour');
  const { from: pFrom, to: pTo } = period.current;
  const now = period.now;
  const days = useMemo(() => heatDays(pFrom, pTo, now), [pFrom, pTo, now]);

  const cells = useMemo(() => {
    if (!node || !h.data) return null;
    const ix = indexNodes(node.nodes);
    // The devices behind a node come from the shared resolver (total meter, else the sum below it).
    const devicesOf = (id: string) => resolveSources([id], h.data!)[0]?.deviceIds ?? [];
    let areas: Array<{ id: string; name: string; deviceIds: string[] }>;
    if (view === 'by_area') {
      areas = picks
        ? picks.map((p) => ({
            id: p.id,
            name: ix.byId.get(p.id)?.name ?? p.label,
            deviceIds: sources.groups?.find((g) => g.selectionId === p.id)?.deviceIds ?? [],
          }))
        : ix.root
          ? meteredKids(ix, ix.root.nodeId)
              .filter((k) => !isIncomer(k))
              .map((k) => ({ id: k.nodeId, name: k.name, deviceIds: devicesOf(k.nodeId) }))
          : [];
    } else {
      // empty selection = the site total
      const ids = picks ? (sources.deviceIds ?? []) : ix.root ? devicesOf(ix.root.nodeId) : [];
      areas = [{ id: 'site', name: 'Site', deviceIds: ids }];
    }
    return areas.map((a) => ({
      ...a,
      model: energyHeat(energy, a.deviceIds, days, pFrom, to, now),
    }));
  }, [node, h.data, view, picks, sources, energy, days, pFrom, to, now]);

  const csv = useMemo(
    () =>
      cells
        ? view === 'by_area'
          ? {
              headers: ['Area', 'Date', 'Hour', 'kWh'],
              rows: cells.flatMap((c) =>
                c.model.data.map((d) => [
                  c.name,
                  c.model.xLabels[d[0]] ?? '',
                  c.model.yLabels[d[1]] ?? '',
                  Math.round(d[2] * 10) / 10,
                ]),
              ),
              filename: 'area-energy-heatmap',
            }
          : {
              headers: ['Date', ...HOUR_LABELS.map((l) => `${l} (kWh)`)],
              rows: heatCsvRows(cells[0]!.model),
              filename: 'site-energy-heatmap',
            }
        : null,
    [cells, view],
  );
  useGadgetCsv(csv);

  if (waiting || query.isPending || h.isPending) return <PlantState kind="loading" />;
  if (query.isError)
    return (
      <PlantState
        kind="error"
        message={query.error instanceof Error ? query.error.message : 'Request failed'}
        onRetry={() => void query.refetch()}
      />
    );
  if (!cells || cells.every((c) => c.model.data.length === 0))
    return <PlantState kind="empty" message={EMPTY} />;
  if (view === 'energy') {
    const m = cells[0]!.model;
    return (
      <div className="pl-hm">
        <HeatChart
          model={m}
          kind="energy"
          unit="kWh"
          label={`${doc.title}, kWh per hour and day`}
        />
      </div>
    );
  }
  return (
    <div
      className="pl-mult"
      style={{ gridTemplateColumns: `repeat(${cells.length}, minmax(0, 1fr))` }}
    >
      {cells.map((c) => (
        <div className="pl-mult-cell" key={c.id}>
          <div className="pl-mult-t">{c.name}</div>
          {c.model.data.length ? (
            <HeatChart
              model={c.model}
              kind="energy"
              unit="kWh"
              label={`${c.name}, kWh per hour and day`}
            />
          ) : (
            <PlantState kind="empty" message="No meters or readings." />
          )}
        </div>
      ))}
    </div>
  );
}

function PeakHeatInner({
  props,
  deviceId,
  period,
}: {
  props: V2GadgetProps;
  deviceId: string;
  period: ResolvedPeriod;
}) {
  const { doc } = props;
  const HOURS = 3_600_000;
  const { from, to: pTo } = period.current;
  const now = period.now;
  const to = Math.min(pTo, Math.ceil(now / HOURS) * HOURS);
  const q = useTrend(
    deviceId,
    'p_total',
    `plant-peak|${period.preset}|${from}|${to}`,
    () => ({ from: toSiteIso(from), to: toSiteIso(to) }),
    { maxPoints: 800, refetchMs: 60_000 },
  );
  const days = useMemo(() => heatDays(from, pTo, now), [from, pTo, now]);
  const model = useMemo(
    () =>
      q.data && q.data.resolution === '1h' ? peakHeat(q.data.points, q.data.unit, days) : null,
    [q.data, days],
  );
  const csv1 = useMemo(
    () =>
      model
        ? {
            headers: ['Date', ...HOUR_LABELS.map((l) => `${l} (kW)`)],
            rows: heatCsvRows(model),
            filename: 'peak-demand-heatmap',
          }
        : null,
    [model],
  );
  useGadgetCsv(csv1);
  if (q.isPending) return <PlantState kind="loading" />;
  if (q.isError)
    return (
      <PlantState
        kind="error"
        message={q.error instanceof Error ? q.error.message : 'Request failed'}
        onRetry={() => void q.refetch()}
      />
    );
  if (!model)
    return (
      <PlantState kind="empty" message="Hourly peak readings are not available for this range." />
    );
  if (model.data.length === 0) return <PlantState kind="empty" message={EMPTY} />;
  return (
    <div className="pl-hm">
      <HeatChart
        model={model}
        kind="peak"
        unit="kW"
        label={`${doc.title}, peak kW per hour and day`}
      />
    </div>
  );
}

/** Peak demand by hour and day: the highest reading of each hour of the site total meter. */
function PeakHeat({ props }: { props: V2GadgetProps }) {
  const { doc, period: preset, sources } = props;
  const period = useResolvedPeriod(doc, preset, 'last_30d');
  const { picks, waiting } = usePicks(props);
  const h = useHierarchy();
  if (waiting || h.isPending) return <PlantState kind="loading" />;
  // One meter measures a peak. The site total meter (empty selection) or the picked node's own meter.
  const groups = picks
    ? (sources.groups ?? [])
    : h.data && h.index?.root
      ? resolveSources([h.index.root.id], h.data)
      : [];
  const only = groups.length === 1 ? groups[0]! : null;
  const deviceId =
    only && (only.mode === 'total' || only.mode === 'device') && only.deviceIds.length === 1
      ? only.deviceIds[0]!
      : null;
  if (!deviceId)
    return (
      <PlantState
        kind="empty"
        message="Peak demand needs a single total meter: set one on the site in Setup, or pick one meter."
      />
    );
  return <PeakHeatInner props={props} deviceId={deviceId} period={period} />;
}

/** The three heat maps of Plant Energy (site energy, peak demand, energy by area), told apart by `heatViewOf`. */
export function HeatmapBody(props: V2GadgetProps) {
  const view = heatViewOf(props.doc);
  return view === 'peak' ? <PeakHeat props={props} /> : <EnergyHeat props={props} view={view} />;
}
