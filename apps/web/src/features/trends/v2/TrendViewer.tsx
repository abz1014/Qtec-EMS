import { useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { EChart, readPresetColors } from '@/design/charts';
import { GadgetCard, GadgetGrid } from '@/design/gadget';
import { usePeriodCut, useSiteSettings, useTodayLabel } from '@/shared/api/queries';
import { useIncomerDemand } from '../useIncomerDemand';
import { useHierarchy } from '@/shared/hierarchy/useHierarchy';
import { feederNotesUnder } from '@/shared/hierarchy/resolveSources';
import {
  alignBatch,
  emptyMessage,
  LIVE_MS,
  NO_SINGLE_LINE,
  useLiveTrendBatch,
  useNow,
} from './batch';
import {
  axisLabel,
  fmtDateTime,
  fmtNum,
  lastIdx,
  parseAlarmLink,
  rangeSubtitle,
  TREND_PERIODS,
  withTodayText,
  trendRange,
  type TrendPeriodId,
} from './model';
import {
  csvNum,
  isZoomed,
  Legend,
  saveCsv,
  Toolbar,
  withNote,
  type CsvData,
  type LegendItem,
} from './parts';
import { seriesName, seriesParam, type SystemTrend } from './systemTrends';
import { trendLineOption } from './trendOption';

/** Site root node id (the batch API reads its Total meter). */
export function useSiteNodeId(): string | undefined {
  return useHierarchy().data?.nodes.find((n) => n.kind === 'site')?.id;
}

/** One system trend: period select, legend with latest values, zoomable line chart, CSV. */
export function TrendViewer({ def }: { def: SystemTrend }) {
  const { search } = useLocation();
  const link = useMemo(() => parseAlarmLink(search), [search]);
  const [picked, setPicked] = useState<TrendPeriodId | null>(null);
  // Zooming the chart pauses live updates (T4); "Resume live" resets the zoom.
  const [zoomed, setZoomed] = useState(false);
  const [chartKey, setChartKey] = useState(0);
  // A link opens its window; picking a period from the list leaves it.
  const period: TrendPeriodId = picked ?? (link.window ? 'window' : 'last_24h');
  const effective: TrendPeriodId = period === 'window' && !link.window ? 'last_24h' : period;
  const ticking = effective === 'last_24h' || effective === 'today';
  const now = useNow(ticking ? LIVE_MS : null);
  const cut = usePeriodCut();
  const todayText = useTodayLabel();
  const range = useMemo(
    () => trendRange(effective, now, link.window, cut),
    // The range only moves when the hour (or the period) does; `now` still feeds the subtitle text.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [effective, Math.floor(now / 3_600_000), link.window?.from, link.window?.to, cut],
  );
  const subtitle = rangeSubtitle({ ...range, shownTo: range.live ? now : range.shownTo });

  const siteId = useSiteNodeId();
  // Settings are keyed by the real site id (hierarchy.siteId), not by the hierarchy's site node id.
  const settings = useSiteSettings(useHierarchy().data?.siteId);
  const mdi = settings.data?.contractMdiKw ?? null;

  const defs = useMemo(
    () => def.series.filter((s) => !(s.constant === 'contractMdi' && mdi === null)),
    [def, mdi],
  );
  // a site that lost its incomer is read from the feeders: said on the load; no maximum demand from that (F-11)
  const index = useHierarchy().index;
  const feeders = useMemo(() => (index ? feederNotesUnder(index, null) : []), [index]);
  const lost = useIncomerDemand(
    def.id === 'demand-mdi' ? index : undefined,
    index?.root?.id,
    range.from,
    range.to,
  );
  const note = lost
    ? lost.note
    : def.id === 'site-load' && feeders.length > 0
      ? feeders.join(' ')
      : null;
  const tagged = defs.filter((s) => s.tag);
  const q = useLiveTrendBatch(siteId ? seriesParam(def, siteId) : '', range.from, range.to, {
    live: range.live,
    paused: zoomed,
    enabled: Boolean(siteId),
  });
  const aligned = useMemo(
    () =>
      alignBatch(
        lost ? lost.data : q.data,
        tagged.map((s) => s.field),
      ),
    [lost, q.data, tagged],
  );

  const C = useMemo(() => readPresetColors(), []);
  const rows = useMemo(() => {
    let k = 0;
    return defs.map((s, i) => {
      const read = s.tag ? aligned.values[k++] : undefined;
      const data = s.tag
        ? (read ?? aligned.times.map(() => null))
        : aligned.times.map(() => (s.constant === 'contractMdi' ? mdi : (s.constant as number)));
      return {
        def: s,
        name: seriesName(s, mdi),
        color: s.color ?? C.series[i % C.series.length]!,
        data,
      };
    });
  }, [defs, aligned, mdi, C]);

  const hasData = tagged.length > 0 && rows.some((r) => r.def.tag && lastIdx(r.data) >= 0);
  const cats = useMemo(() => aligned.times.map((t) => axisLabel(t, range)), [aligned.times, range]);

  const option = useMemo(
    () =>
      trendLineOption(
        {
          categories: cats,
          times: aligned.times,
          yName: def.yName,
          y2Name: def.y2Name,
          unit: def.unit,
          yAxis: def.yAxis,
          series: rows.map((r) => ({
            name: r.name,
            data: r.data,
            color: r.color,
            dashed: r.def.dashed,
            area: r.def.area,
            axis: r.def.axis ?? 0,
            dp: r.def.dp,
          })),
          mark:
            link.mark === null
              ? null
              : {
                  value: link.mark,
                  label: `Setpoint ${fmtNum(link.mark, 1)}${def.unit ? ` ${def.unit}` : ''}`,
                },
          band: range.id === 'window' ? link.band : null,
          zoom: range.id === 'window' ? link.window : null,
        },
        C,
      ),
    [cats, aligned.times, def, rows, link, range.id, C],
  );

  const legend: LegendItem[] = rows.map((r) => {
    const k = lastIdx(r.data);
    return {
      name: r.name,
      color: r.color,
      dashed: r.def.dashed,
      val: k < 0 ? null : r.data[k]!,
      unit: r.def.unit,
      dp: r.def.dp,
    };
  });

  const csv = (): CsvData => withNote(table(), note);
  const table = (): CsvData => ({
    filename: `${def.id}-${range.id}`,
    headers: ['Time', ...rows.map((r) => r.name + (r.def.unit ? ` (${r.def.unit})` : ''))],
    rows: aligned.times.map((t, k) => [fmtDateTime(t), ...rows.map((r) => csvNum(r.data[k]))]),
  });

  const options: ReadonlyArray<readonly [string, string]> = [
    ...(link.window ? ([['window', 'Alarm window']] as const) : []),
    ...withTodayText(TREND_PERIODS, todayText),
  ];

  const body = () => (
    <div className="trends-wrap">
      {note && (
        <p className="trends-warn" role="note" data-testid="incomer-note">
          {note}
        </p>
      )}
      <Toolbar
        period={effective}
        onPeriod={(id) => {
          setPicked(id as TrendPeriodId);
          setZoomed(false);
          setChartKey((k) => k + 1);
        }}
        options={options}
        live={range.live}
        paused={range.live && zoomed}
        onResume={() => {
          setZoomed(false);
          setChartKey((k) => k + 1);
        }}
        onCsv={() => saveCsv(csv())}
        csvDisabled={!hasData}
      />
      <Legend items={legend} />
      {hasData &&
        tagged.map((s, i) => {
          const why = NO_SINGLE_LINE[aligned.errors[i] ?? ''];
          return why ? (
            <p key={s.name} className="trends-warn">
              {s.name}: {why}
            </p>
          ) : null;
        })}
      {(lost ? lost.isError : q.isError) ? (
        <div className="g-error" role="alert">
          Trend data could not be loaded.
        </div>
      ) : (lost ? lost.isLoading : q.isLoading) || !siteId ? (
        <div className="trends-empty" role="status">
          Loading trend...
        </div>
      ) : !hasData ? (
        <div className="trends-empty" role="status">
          {emptyMessage(aligned)}
        </div>
      ) : (
        <div className="trends-chart">
          <EChart
            key={chartKey}
            option={option}
            height="100%"
            onEvents={{ dataZoom: (p) => setZoomed(isZoomed(p)) }}
          />
        </div>
      )}
    </div>
  );

  return (
    <GadgetGrid cols={1} rows={1} cells={[{}]}>
      <GadgetCard
        title={def.title}
        subtitle={subtitle}
        subtitleTz={false}
        trendId={def.id}
        toCsv={() => (hasData ? csv() : null)}
      >
        {body}
      </GadgetCard>
    </GadgetGrid>
  );
}
