import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { EChart } from '@/design/charts';
import { GadgetCard, GadgetGrid } from '@/design/gadget';
import { api } from '@/shared/api/client';
import { useNow } from './batch';
import {
  axisLabel,
  fmtDateShort,
  fmtDateTime,
  fmtTime,
  PAL12,
  parseLegacyQuery,
  rangeSubtitle,
  TREND_PERIODS,
  trendRange,
  type TrendPeriodId,
} from './model';
import { csvNum, Legend, saveCsv, Toolbar, type CsvData } from './parts';
import { useHierarchy } from '@/shared/hierarchy/useHierarchy';
import { energyGrid, stackSources } from './stack';
import { trendStackedOption } from './trendOption';

type Grain = 'hour' | 'day';

/** Energy by Meter: stacked kWh per meter, per hour or per site day. Retired meters are not in the hierarchy, so never counted. */
export function EnergyByMeter() {
  const h = useHierarchy();
  // An old /trends/energy link (meters, metric, preset, from, to) opens the same view; read once per mount.
  const [params] = useSearchParams();
  const [legacy] = useState(() => parseLegacyQuery('energy', params, Date.now()));
  const allSources = useMemo(() => stackSources(h.data), [h.data]);
  // `meters` narrows the bars to the meters (or areas holding them) of the link; ones that no longer exist are dropped.
  const { sources, droppedN } = useMemo(() => {
    if (!legacy.meters.length || !h.data) return { sources: allSources, droppedN: 0 };
    const want = new Set(legacy.meters);
    const kept = allSources.filter((s) => s.deviceIds.some((d) => want.has(d)));
    const covered = new Set(kept.flatMap((s) => s.deviceIds));
    const dropped = legacy.meters.filter((d) => !covered.has(d)).length;
    return kept.length
      ? { sources: kept, droppedN: dropped }
      : { sources: allSources, droppedN: dropped };
  }, [allSources, legacy, h.data]);
  const [period, setPeriod] = useState<TrendPeriodId>(legacy.period ?? 'last_7d');
  const [grain, setGrain] = useState<Grain>(() =>
    legacy.period === 'today' || legacy.period === 'yesterday' ? 'hour' : 'day',
  );
  const now = useNow(period === 'today' || period === 'last_24h' ? 60_000 : null);
  const range = useMemo(
    () => trendRange(period, now, legacy.window),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [period, Math.floor(now / 3_600_000)],
  );
  const ids = useMemo(() => [...new Set(sources.flatMap((x) => x.deviceIds))], [sources]);
  const q = useQuery({
    queryKey: ['trends-v2-energy', ids.join(','), range.from, range.to, grain] as const,
    enabled: ids.length > 0,
    refetchInterval: range.live ? 60_000 : false,
    queryFn: ({ signal }) =>
      api.nodeEnergy(
        {
          deviceId: ids,
          tagKey: 'e_act_del',
          from: new Date(range.from).toISOString(),
          to: new Date(range.to).toISOString(),
          grain,
        },
        signal,
      ),
  });

  const view = useMemo(() => {
    const g = energyGrid(q.data, sources);
    const rows = sources.map((src, i) => ({
      id: src.selectionId,
      name: src.label,
      color: PAL12[i % PAL12.length]!,
      data: (g.values[i] ?? []).map((v) => (v === null ? null : Math.round(v))),
    }));
    return { times: g.times, rows };
  }, [q.data, sources]);

  const cats = view.times.map((t) =>
    grain === 'hour'
      ? range.to - range.from > 48 * 3_600_000
        ? axisLabel(t, range)
        : fmtTime(t)
      : fmtDateShort(t),
  );
  const hasData = view.rows.some((r) => r.data.some((v) => v !== null));
  const option = useMemo(
    () =>
      trendStackedOption({
        categories: cats,
        yName: 'kWh',
        unit: 'kWh',
        colors: PAL12,
        series: view.rows.map((r) => ({ name: r.name, data: r.data })),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [view, grain, range],
  );
  const csv = (): CsvData => ({
    filename: `energy-by-meter-${range.id}-${grain}`,
    headers: ['Time', ...view.rows.map((r) => `${r.name} (kWh)`)],
    rows: view.times.map((t, k) => [fmtDateTime(t), ...view.rows.map((r) => csvNum(r.data[k]))]),
  });

  const body = () => (
    <div className="trends-wrap">
      <Toolbar
        period={period}
        onPeriod={(id) => setPeriod(id as TrendPeriodId)}
        options={legacy.window ? [['window', 'Custom window'], ...TREND_PERIODS] : TREND_PERIODS}
        live={range.live}
        csvDisabled={!hasData}
        onCsv={() => saveCsv(csv())}
        extra={
          <span className="trends-seg" role="group" aria-label="Grain">
            {(['hour', 'day'] as const).map((g) => (
              <button
                key={g}
                type="button"
                className={grain === g ? 'on' : ''}
                aria-pressed={grain === g}
                onClick={() => setGrain(g)}
              >
                {g === 'hour' ? 'Hour' : 'Day'}
              </button>
            ))}
          </span>
        }
      />
      {(droppedN > 0 || legacy.notes.length > 0) && (
        <div className="trends-warn" role="status">
          {droppedN > 0 &&
            `${droppedN} meter${droppedN === 1 ? '' : 's'} from the link ${droppedN === 1 ? 'is' : 'are'} not available here and ${droppedN === 1 ? 'was' : 'were'} left out. `}
          {legacy.notes.join(' ')}
        </div>
      )}
      {q.isError ? (
        <div className="g-error" role="alert">
          Energy data could not be loaded.
        </div>
      ) : q.isLoading || (ids.length === 0 && !h.data) ? (
        <div className="trends-empty" role="status">
          Loading energy...
        </div>
      ) : !hasData ? (
        <div className="trends-empty" role="status">
          No data in this period.
        </div>
      ) : (
        <>
          <Legend
            items={view.rows.map((r) => ({
              name: r.name,
              color: r.color,
              val: r.data.reduce<number>((a, v) => a + (v ?? 0), 0),
              unit: 'kWh',
              dp: 0,
            }))}
          />
          <div className="trends-chart">
            <EChart option={option} height="100%" />
          </div>
        </>
      )}
    </div>
  );

  return (
    <GadgetGrid cols={1} rows={1} cells={[{}]}>
      <GadgetCard
        title="Energy by Meter"
        subtitle={`${rangeSubtitle({ ...range, shownTo: range.live ? now : range.shownTo })} - kWh per ${grain}`}
        subtitleTz={false}
        trendId="energy-meter"
        toCsv={() => (hasData ? csv() : null)}
      >
        {body}
      </GadgetCard>
    </GadgetGrid>
  );
}
