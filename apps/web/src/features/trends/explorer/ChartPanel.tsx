import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { startsProductionDay, tagLabel, type Wiring } from '@qtech-ems/contracts';
import { EChart, readPresetColors } from '@/design/charts';
import { GadgetCard, GadgetGrid } from '@/design/gadget';
import { api } from '@/shared/api/client';
import {
  usePeriodCut,
  useSiteSettings,
  useTodayLabel,
  isLongRange,
  openRefetchMs,
  orRetry,
} from '@/shared/api/queries';
import {
  productionRangeBlocked,
  readsProductionDays,
  productionDayParam,
} from '@/shared/api/energyQueries';
import { useHierarchy } from '@/shared/hierarchy/useHierarchy';
import { HeldEnergyNote } from '@/shared/energyReview';
import type { MeterHealth } from '@/shared/live/meterState';
import { LIVE_MS, useLiveTrendBatch, useNow } from '../v2/batch';
import {
  fmtDateTime,
  fmtNum,
  lastIdx,
  MAX_WINDOW_MS,
  PAL12,
  rangeSubtitle,
  TREND_PERIODS,
  withTodayText,
  trendRange,
  type TrendPeriodId,
} from '../v2/model';
import { csvNum, isZoomed, Legend, saveCsv, Toolbar, withNote, type CsvData } from '../v2/parts';
import { energyGrid } from '../v2/stack';
import { seriesName, systemTrend } from '../v2/systemTrends';
import { exploreOption, pointsOf, stepOf, type ExploreSeries, type XY } from './chart';
import { entitiesToDoc } from './plotted';
import {
  axisTitle,
  planAxes,
  planSeries,
  MAX_SERIES,
  PLOTTED_ENERGY_TAG,
  splitEnergy,
  type EntityIn,
  type Preset,
} from './model';
import { SaveTrend } from './SaveTrend';
import { useIncomerDemand } from '../useIncomerDemand';
import { feederNotesUnder } from '@/shared/hierarchy/resolveSources';

const HOUR = 3_600_000;

/** Decimals shown for a value: power factor and frequency need two, big units none, the rest one. */
export function dpFor(tag: string, unit: string): number {
  if (tag.startsWith('pf_') || tag === 'freq') return 2;
  return ['kW', 'kWh', 'kVA', 'kvar', 'kVAR'].includes(unit) ? 0 : 1;
}

export interface ChartPanelProps {
  entities: EntityIn[];
  /** Why a selected node is not plotted. */
  notes: string[];
  /** A link shown with the notes (a saved trend this page cannot show whole opens in the viewer). */
  viewerLink?: { to: string; text: string } | null;
  /** The hierarchy is still loading: nothing can be said about the selection yet. */
  pending: boolean;
  preset: Preset | undefined;
  /** Ticked tag keys, already limited to what the meters report. */
  tags: string[];
  tagUnits: ReadonlyMap<string, string | null>;
  wiring: ReadonlyMap<string, Wiring>;
  health: ReadonlyMap<string, MeterHealth> | null;
  range: TrendPeriodId;
  win: { from: number; to: number } | null;
  mark: number | null;
  band: { from: number; to: number } | null;
  /** Library id of the saved trend being edited (Save changes). */
  editing: { id: string; name: string; revision: number } | null;
  title: string;
  trendId: string;
  onRange: (r: TrendPeriodId) => void;
}

/** Level 3, right part: toolbar, notes, legend and the chart, with loading, empty and error states. */
export function ChartPanel(p: ChartPanelProps) {
  const [zoomed, setZoomed] = useState(false);
  const [chartKey, setChartKey] = useState(0);
  const split = splitEnergy(p.tags);
  const mixed = split.energy.length > 0 && split.analog.length > 0;
  const energyMode = split.energy.length > 0 && !mixed;
  const energyTags = split.energy.filter((t) => t === PLOTTED_ENERGY_TAG);
  const notDrawn = split.energy.filter((t) => t !== PLOTTED_ENERGY_TAG);
  const plan = useMemo(
    () => planSeries(p.entities, mixed || energyMode ? [] : split.analog, p.wiring),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [p.entities, mixed, energyMode, split.analog.join(','), p.wiring],
  );

  // ---- range
  const ticking = p.range === 'last_24h' || p.range === 'today' || p.range === 'this_month';
  const now = useNow(ticking ? LIVE_MS : null);
  const win = p.win && p.win.to - p.win.from <= MAX_WINDOW_MS ? p.win : null;
  const cut = usePeriodCut();
  const todayText = useTodayLabel();
  const range = useMemo(
    () => trendRange(p.range, now, win, cut),
    // The range only moves when the hour (or the period) does; `now` still feeds the subtitle text.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [p.range, win?.from, win?.to, Math.floor(now / HOUR), cut],
  );

  // ---- demand vs MDI keeps the contract MDI line of the system trend
  const hier = useHierarchy();
  const demand = p.preset?.id === 'demand-mdi';
  const settings = useSiteSettings(demand ? hier.data?.siteId : undefined);
  const mdi = demand ? (settings.data?.contractMdiKw ?? null) : null;
  const demandDef = systemTrend('demand-mdi');
  const loadDef = systemTrend('site-load');

  // ---- data
  const online = p.entities.every((e) => p.health?.get(e.deviceId)?.kind !== 'offline');
  const live = range.live && online && !energyMode;
  const res = useLiveTrendBatch(plan.series.map((s) => s.param).join(','), range.from, range.to, {
    live,
    paused: zoomed,
    enabled: plan.series.length > 0,
  });
  // a site that lost its incomer: its maximum demand is not read from the node, which is the feeders' sum (F-11)
  const demandNode = demand ? p.entities.find((e) => e.kind === 'node')?.id : undefined;
  const lost = useIncomerDemand(hier.index, demandNode, range.from, range.to);
  const grain = range.to - range.from > 48 * HOUR ? 'day' : 'hour';
  // a window that starts on a production day start reads its days as production days (F-1b)
  const prodDays =
    startsProductionDay(cut, range.from) &&
    readsProductionDays({
      grain,
      from: new Date(range.from).toISOString(),
      to: new Date(range.to).toISOString(),
      cut,
    });
  // Energy has one line per meter; it keeps the same cap as every other chart.
  const energyEntities = energyMode ? p.entities.slice(0, MAX_SERIES) : p.entities;
  const energyCut = energyMode ? p.entities.length - energyEntities.length : 0;
  const energyIds = [...new Set(energyEntities.map((e) => e.deviceId))];
  const energy = useQuery({
    queryKey: [
      'trends-explorer-energy',
      energyIds.join(','),
      range.from,
      range.to,
      grain,
      prodDays,
    ] as const,
    enabled:
      energyMode &&
      energyTags.length > 0 &&
      energyIds.length > 0 &&
      !productionRangeBlocked(cut, range.from, range.to),
    refetchInterval: orRetry(
      range.live && !zoomed
        ? openRefetchMs(p.range === 'this_month' || isLongRange(range.from, range.to))
        : false,
    ),
    queryFn: ({ signal }) =>
      api.nodeEnergy(
        {
          deviceId: energyIds,
          tagKey: PLOTTED_ENERGY_TAG,
          from: new Date(range.from).toISOString(),
          to: new Date(range.to).toISOString(),
          grain,
          ...productionDayParam(prodDays),
        },
        signal,
      ),
  });

  // ---- series
  const C = useMemo(() => readPresetColors(), []);
  // Only these two props feed the series; the props object itself is new on every render and must not be a dependency.
  const { tagUnits, preset } = p;
  const built = useMemo(() => {
    const notes: string[] = [];
    const incomer: string[] = [];
    const rows: Array<ExploreSeries & { tag: string; entity: EntityIn }> = [];
    if (energyMode) {
      const g = energyGrid(
        energy.data,
        energyEntities.map((e) => ({ deviceIds: [e.deviceId] })),
      );
      energyEntities.forEach((e, i) => {
        rows.push({
          name: energyEntities.length > 1 ? e.name : tagLabel(PLOTTED_ENERGY_TAG),
          color: PAL12[i % PAL12.length]!,
          unit: 'kWh',
          dp: 0,
          axis: 0,
          tag: PLOTTED_ENERGY_TAG,
          entity: e,
          points: g.times.map((t, k): XY => ({ t, v: g.values[i]?.[k] ?? null })),
        });
      });
      return { rows, notes, incomer: [], step: grain === 'day' ? 24 * HOUR : HOUR };
    }
    const r = res.data;
    plan.series.forEach((s, k) => {
      const peak = demand && s.tag === 'p_total';
      const own = peak && s.entity.id === demandNode ? lost : null;
      const got = own ? own.data?.series[0] : r?.series[k];
      if (own?.note) incomer.push(`${s.name}: ${own.note}`);
      if (own?.isError) notes.push(`${s.name}: its readings could not be loaded.`);
      if (!got) return;
      if (got.error) {
        notes.push(
          got.error === 'no_total_meter'
            ? `${s.name}: no total meter, so it cannot be drawn as one line.`
            : `${s.name}: this meter does not report it.`,
        );
        return;
      }
      // a node that lost its incomer is read from the feeders (F-11): said
      const feeders =
        !own && hier.index && s.entity.kind === 'node'
          ? feederNotesUnder(hier.index, s.entity.id)
          : [];
      const line = feeders.join(' ');
      if (line && !incomer.includes(line)) incomer.push(line);
      const unit = got.unit ?? tagUnits.get(s.tag) ?? '';
      const siteLoad = s.entity.kind === 'node' && preset && s.tag === 'p_total';
      rows.push({
        name:
          peak && demandDef
            ? demandDef.series[0]!.name
            : siteLoad && preset?.id === 'site-load' && loadDef
              ? loadDef.series[0]!.name
              : s.name,
        color: PAL12[rows.length % PAL12.length]!,
        unit,
        dp: dpFor(s.tag, unit),
        axis: 0,
        tag: s.tag,
        entity: s.entity,
        points: pointsOf(got, peak ? 'max' : 'avg'),
        ...(peak ? { area: true } : {}),
      });
    });
    return { rows, notes: [...incomer, ...notes], incomer, step: stepOf(r?.resolution) };
  }, [
    energyMode,
    energy.data,
    res.data,
    plan,
    tagUnits,
    preset,
    grain,
    demand,
    demandDef,
    loadDef,
    energyEntities,
    hier.index,
    demandNode,
    lost,
  ]);

  const axes = useMemo(() => planAxes(built.rows.map((r) => r.unit)), [built.rows]);
  const rows: ExploreSeries[] = useMemo(() => {
    if (axes.kind !== 'axes') return built.rows;
    const out: ExploreSeries[] = built.rows.map((r, i) => ({ ...r, axis: axes.axisOf[i] ?? 0 }));
    const peak = built.rows.findIndex((r) => demand && r.tag === 'p_total');
    if (peak >= 0 && demandDef && mdi !== null) {
      out.push({
        name: seriesName(demandDef.series[1]!, mdi),
        color: demandDef.series[1]!.color ?? '#DA5A5A',
        unit: built.rows[peak]!.unit,
        dp: 0,
        axis: axes.axisOf[peak] ?? 0,
        dashed: true,
        reference: true,
        points: [
          { t: range.from, v: mdi },
          { t: range.to, v: mdi },
        ],
      });
    }
    return out;
  }, [axes, built.rows, demand, demandDef, mdi, range.from, range.to]);
  const axisTitles =
    axes.kind === 'axes'
      ? axes.units.map((u) =>
          axisTitle(u, tagLabel(built.rows.find((r) => r.unit === u)?.tag ?? '') || 'value'),
        )
      : [];
  const data = rows.filter((r) => !r.reference);
  const hasData = data.some((r) => lastIdx(r.points.map((x) => x.v)) >= 0);

  const option = useMemo(
    () =>
      axes.kind === 'axes'
        ? exploreOption(
            {
              series: rows,
              axisTitles,
              range: { from: range.from, to: range.to },
              step: built.step,
              mark:
                p.mark === null
                  ? null
                  : {
                      value: p.mark,
                      label: `Setpoint ${fmtNum(p.mark, 1)}${rows[0]?.unit ? ` ${rows[0].unit}` : ''}`,
                    },
              band: range.id === 'window' ? p.band : null,
            },
            C,
          )
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [axes, rows, range.from, range.to, built.step, p.mark, p.band, C],
  );

  // ---- save
  const doc = useMemo(() => {
    if (axes.kind !== 'axes' || built.rows.length === 0) return null;
    return entitiesToDoc(
      built.rows.map((r) => ({ entity: r.entity, tag: r.tag, unit: r.unit })),
      axes,
      p.range,
      win,
    );
  }, [axes, built.rows, p.range, win]);
  const saveBlock =
    axes.kind === 'many'
      ? 'A trend with three units cannot be saved yet.'
      : mixed
        ? 'Energy cannot be saved together with other parameters.'
        : null;

  const [heldText, setHeldText] = useState<string | null>(null);
  const csv = (): CsvData =>
    withNote(table(), [heldText, ...built.incomer].filter(Boolean).join(' ') || null);
  const table = (): CsvData => {
    const times = [...new Set(data.flatMap((r) => r.points.map((x) => x.t)))].sort((a, b) => a - b);
    const at = data.map((r) => new Map(r.points.map((x) => [x.t, x.v])));
    return {
      filename: `${p.trendId}-${range.id}`,
      headers: ['Time', ...data.map((r) => (r.unit ? `${r.name} (${r.unit})` : r.name))],
      rows: times.map((t) => [fmtDateTime(t), ...data.map((_, i) => csvNum(at[i]!.get(t)))]),
    };
  };

  // ---- messages
  const notes: string[] = [
    ...p.notes,
    ...built.notes,
    ...(plan.cut > 0
      ? [
          `Showing the first ${plan.series.length} of ${plan.series.length + plan.cut} series. Untick some parameters or select fewer meters to see the rest.`,
        ]
      : []),
    ...(energyCut > 0
      ? [
          `Showing the first ${energyEntities.length} of ${energyEntities.length + energyCut} meters (a chart draws at most ${MAX_SERIES} lines). Select fewer meters to see the rest.`,
        ]
      : []),
    ...(plan.skippedThreeWire > 0
      ? [
          `${plan.skippedThreeWire} series left out: three-wire meters have no line-to-neutral voltage or per-phase power.`,
        ]
      : []),
    ...(notDrawn.length > 0
      ? [`${notDrawn.map(tagLabel).join(', ')}: not drawn in Trends yet.`]
      : []),
    ...p.entities.flatMap((e) => {
      const h = p.health?.get(e.deviceId);
      return h && h.kind !== 'online'
        ? [`${e.name}: ${h.label}. Nothing is drawn after its last good reading.`]
        : [];
    }),
  ];
  const active = energyMode ? energy : res;
  const waiting =
    p.pending ||
    (energyMode
      ? energyTags.length > 0 && p.entities.length > 0 && energy.isLoading
      : plan.series.length > 0 && res.isLoading);
  const blocker = p.pending
    ? null
    : p.entities.length === 0
      ? 'Select a meter or the site in the tree.'
      : p.tags.length === 0
        ? 'Tick at least one parameter.'
        : mixed
          ? 'Energy is drawn per hour or per day, so in Trends it cannot share a chart with other parameters. Untick the energy counter or the others.'
          : axes.kind === 'many'
            ? `These parameters use ${axes.units.length} different units (${axes.units.map((u) => u || 'no unit').join(', ')}). One chart draws at most two. Stacked charts, one panel per unit, come in Part 2: untick parameters until two units are left.`
            : !energyMode && plan.series.length === 0
              ? 'None of the ticked parameters apply to the selected meters (three-wire meters have no L-N voltage or per-phase power).'
              : null;

  const legend = rows.map((r) => {
    const k = lastIdx(r.points.map((x) => x.v));
    return {
      name: r.name,
      color: r.color,
      val: k < 0 ? null : r.points[k]!.v,
      unit: r.unit,
      dp: r.dp,
    };
  });

  const options: ReadonlyArray<readonly [string, string]> = [
    ...(win
      ? ([['window', p.mark !== null || p.band ? 'Alarm window' : 'Custom window']] as const)
      : []),
    ...(p.range === 'this_month' ? ([['this_month', 'This month']] as const) : []),
    ...withTodayText(TREND_PERIODS, todayText),
  ];
  const resume = () => {
    setZoomed(false);
    setChartKey((k) => k + 1);
  };

  const body = () => (
    <div className="trends-wrap">
      <Toolbar
        period={range.id === 'window' ? 'window' : p.range}
        onPeriod={(id) => {
          resume();
          p.onRange(id as TrendPeriodId);
        }}
        options={options}
        live={live}
        paused={live && zoomed}
        onResume={resume}
        onCsv={() => saveCsv(csv())}
        csvDisabled={!hasData}
        extra={
          <SaveTrend
            doc={doc}
            disabledReason={saveBlock ?? (blocker ? 'Nothing is plotted yet.' : null)}
            editing={p.editing}
          />
        }
      />
      {(notes.length > 0 || p.viewerLink) && (
        <div className="trends-warn" role="status">
          {notes.map((n) => (
            <p key={n}>{n}</p>
          ))}
          {p.viewerLink && (
            <p>
              <Link to={p.viewerLink.to}>{p.viewerLink.text}</Link>
            </p>
          )}
        </div>
      )}
      {energyMode && energyTags.length > 0 && energyIds.length > 0 && !blocker && (
        <HeldEnergyNote
          from={range.from}
          to={range.to}
          deviceIds={energyIds}
          counters={[PLOTTED_ENERGY_TAG]}
          onText={setHeldText}
        />
      )}
      {blocker ? (
        <div className="trends-empty" role="status">
          {blocker}
        </div>
      ) : active.isError && !active.data ? (
        <div className="g-error" role="alert">
          Trend data could not be loaded.
        </div>
      ) : waiting ? (
        <div className="trends-empty" role="status">
          Loading trend...
        </div>
      ) : !hasData || !option ? (
        <div className="trends-empty" role="status">
          No data in this range
        </div>
      ) : (
        <>
          <Legend items={legend} />
          <div className="trends-chart">
            <EChart
              key={chartKey}
              option={option}
              height="100%"
              onEvents={{ dataZoom: (e) => setZoomed(isZoomed(e)) }}
            />
          </div>
        </>
      )}
    </div>
  );

  return (
    <GadgetGrid cols={1} rows={1} cells={[{}]}>
      <GadgetCard
        title={p.title}
        subtitle={rangeSubtitle({ ...range, shownTo: range.live ? now : range.shownTo })}
        subtitleTz={false}
        trendId={p.trendId}
        toCsv={() => (hasData ? csv() : null)}
      >
        {body}
      </GadgetCard>
    </GadgetGrid>
  );
}
