import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { EChart } from '@/design/charts';
import { GadgetCard, GadgetGrid } from '@/design/gadget';
import { startsProductionDay } from '@qtech-ems/contracts';
import { CoverageNote } from '@/shared/ui';
import { HeldEnergyNote } from '@/shared/energyReview';
import { api } from '@/shared/api/client';
import {
  usePeriodCut,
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
  withTodayText,
  type TrendPeriodId,
} from './model';
import { csvNum, Legend, saveCsv, Toolbar, withNote, type CsvData } from './parts';
import { useHierarchy } from '@/shared/hierarchy/useHierarchy';
import { feederNotesOf } from '@/shared/hierarchy/resolveSources';
import { builderMeters, deviceCoverage, energyGrid, stackSources, subtreeMeters } from './stack';
import { trendStackedOption } from './trendOption';

type Grain = 'hour' | 'day';

/** Energy by Meter: stacked kWh per meter, per hour or per site day. Retired meters are not in the hierarchy, so never counted. */
export function EnergyByMeter({
  period: controlled,
  onPeriod,
  window: controlledWindow,
}: {
  /** The period from the explorer's URL; absent = the view keeps its own (an old link, or no explorer around it). */
  period?: TrendPeriodId;
  onPeriod?: (p: TrendPeriodId) => void;
  window?: { from: number; to: number } | null;
} = {}) {
  const h = useHierarchy();
  // An old /trends/energy link (meters, metric, preset, from, to) opens the same view; read once per mount.
  const [params] = useSearchParams();
  const cut = usePeriodCut();
  const legacy = useMemo(() => parseLegacyQuery('energy', params, Date.now(), cut), [params, cut]);
  const allSources = useMemo(() => stackSources(h.data), [h.data]);
  // `meters` narrows the bars to the bar holding each linked meter (an area's own Total meter counts for the
  // meters below it). Meters that no longer exist or are retired are dropped; the user can undo the narrowing.
  const [showAll, setShowAll] = useState(false);
  const { sources, notes, narrowed } = useMemo(() => {
    const all = { sources: allSources, notes: [] as string[], narrowed: false };
    if (!legacy.meters.length || !h.data || showAll) return all;
    const known = new Map(builderMeters(h.data).map((m) => [m.deviceId, m.name]));
    const bars = allSources.map((s) => ({ s, devs: subtreeMeters(h.data!, s.selectionId) }));
    const kept = new Set<string>();
    const notes: string[] = [];
    const gone = legacy.meters.filter((d) => !known.has(d)).length;
    if (gone > 0)
      notes.push(
        `${gone} meter${gone === 1 ? '' : 's'} from the link ${gone === 1 ? 'is' : 'are'} no longer available and ${gone === 1 ? 'was' : 'were'} left out.`,
      );
    for (const d of legacy.meters) {
      if (!known.has(d)) continue;
      const bar = bars.find((x) => x.devs.has(d));
      if (!bar) {
        notes.push(`${known.get(d)} is not shown as a bar here.`);
        continue;
      }
      kept.add(bar.s.selectionId);
      if (!bar.s.deviceIds.includes(d))
        notes.push(`${known.get(d)} is shown inside ${bar.s.label}.`);
    }
    if (kept.size === 0) {
      notes.push('None of the linked meters are shown here; showing all meters.');
      return { sources: allSources, notes, narrowed: false };
    }
    return { sources: allSources.filter((s) => kept.has(s.selectionId)), notes, narrowed: true };
  }, [allSources, legacy, h.data, showAll]);
  const [ownPeriod, setOwnPeriod] = useState<TrendPeriodId>(legacy.period ?? 'last_7d');
  const period = controlled ?? ownPeriod;
  const setPeriod = (p: TrendPeriodId) => (onPeriod ? onPeriod(p) : setOwnPeriod(p));
  const customWindow = controlledWindow ?? legacy.window;
  const [grain, setGrain] = useState<Grain>(() =>
    legacy.period === 'today' || legacy.period === 'yesterday' ? 'hour' : 'day',
  );
  const now = useNow(period === 'today' || period === 'last_24h' ? 60_000 : null);
  const todayText = useTodayLabel();
  const range = useMemo(
    () => trendRange(period, now, customWindow, cut),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [period, customWindow?.from, customWindow?.to, Math.floor(now / 3_600_000), cut],
  );
  // a window that starts on a production day start reads its days as production days (F-1b)
  const prodDays =
    grain === 'day' &&
    startsProductionDay(cut, range.from) &&
    readsProductionDays({
      grain,
      from: new Date(range.from).toISOString(),
      to: new Date(range.to).toISOString(),
      cut,
    });
  const ids = useMemo(() => [...new Set(sources.flatMap((x) => x.deviceIds))], [sources]);
  const q = useQuery({
    queryKey: ['trends-v2-energy', ids.join(','), range.from, range.to, grain, prodDays] as const,
    enabled: ids.length > 0 && !productionRangeBlocked(cut, range.from, range.to),
    refetchInterval: orRetry(
      range.live
        ? openRefetchMs(range.id === 'this_month' || isLongRange(range.from, range.to))
        : false,
    ),
    queryFn: ({ signal }) =>
      api.nodeEnergy(
        {
          deviceId: ids,
          tagKey: 'e_act_del',
          from: new Date(range.from).toISOString(),
          to: new Date(range.to).toISOString(),
          grain,
          ...productionDayParam(prodDays),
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

  const coverage = useMemo(
    () => deviceCoverage(q.data?.devices ?? [], sources, h.data),
    [q.data, sources, h.data],
  );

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
  const [heldText, setHeldText] = useState<string | null>(null);
  // a bar of an area that lost its incomer is its feeders' sum (F-11)
  const feeders = h.index ? feederNotesOf(sources, h.index) : [];
  const csv = (): CsvData =>
    withNote(table(), [heldText, ...feeders].filter(Boolean).join(' ') || null);
  const table = (): CsvData => ({
    filename: `energy-by-meter-${range.id}-${grain}`,
    headers: ['Time', ...view.rows.map((r) => `${r.name} (kWh)`)],
    rows: view.times.map((t, k) => [fmtDateTime(t), ...view.rows.map((r) => csvNum(r.data[k]))]),
  });

  const body = () => (
    <div className="trends-wrap">
      <Toolbar
        period={period}
        onPeriod={(id) => setPeriod(id as TrendPeriodId)}
        options={[
          ...(customWindow ? ([['window', 'Custom window']] as const) : []),
          ...(legacy.period === 'this_month' || period === 'this_month'
            ? ([['this_month', 'This month']] as const)
            : []),
          ...withTodayText(TREND_PERIODS, todayText),
        ]}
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
      {feeders.length > 0 && (
        <p className="trends-warn" role="note" data-testid="incomer-note">
          {feeders.join(' ')}
        </p>
      )}
      {(notes.length > 0 || legacy.notes.length > 0 || narrowed) && (
        <div className="trends-warn" role="status">
          {[...notes, ...legacy.notes].map((n) => (
            <p key={n}>{n}</p>
          ))}
          {narrowed && (
            <button type="button" className="trends-btn" onClick={() => setShowAll(true)}>
              Show all meters
            </button>
          )}
        </div>
      )}
      {ids.length > 0 && (
        <HeldEnergyNote
          from={range.from}
          to={range.to}
          deviceIds={ids}
          counters={['e_act_del']}
          onText={setHeldText}
        />
      )}
      {q.isError && !q.data ? (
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
          <CoverageNote coverage={coverage} className="trends-warn" />
          <Legend
            items={view.rows.map((r) => ({
              name: r.name,
              color: r.color,
              // a meter with no reading at all has no total: a dash, never 0 kWh
              val: r.data.every((v) => v === null)
                ? null
                : r.data.reduce<number>((a, v) => a + (v ?? 0), 0),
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
