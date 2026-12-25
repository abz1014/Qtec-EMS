import { useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  PERIOD_LABELS,
  startsProductionDay,
  TrendDocSchema,
  type TrendDoc,
} from '@qtech-ems/contracts';
import { EChart, readPresetColors } from '@/design/charts';
import { GadgetCard, GadgetGrid } from '@/design/gadget';
import { parseV2Route } from '@/app/shell/librarySpec';
import { api, ApiError } from '@/shared/api/client';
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
import { useHierarchy } from '@/shared/hierarchy/useHierarchy';
import { HeldEnergyNote } from '@/shared/energyReview';
import { useLibraryItem } from '@/shared/library/useLibrary';
import { alignBatch, LIVE_MS, useLiveTrendBatch, useNow } from '../batch';
import {
  axisLabel,
  fmtDateShort,
  fmtDateTime,
  lastIdx,
  PAL12,
  QTY,
  qtyOfTag,
  rangeSubtitle,
  TREND_PERIODS,
  withTodayText,
} from '../model';
import { csvNum, isZoomed, Legend, saveCsv, Toolbar, withNote, type CsvData } from '../parts';
import { energyGrid } from '../stack';
import { trendLineOption } from '../trendOption';
import { batchNotes, docToBuilder, mixesKwh, planBatch, resolveDoc, savedRange } from './api';

const NOTE_BOX = 'trends-warn';
/** Periods that end in the past: the range never moves, so the clock need not tick. */
const CLOSED: ReadonlyArray<TrendDoc['period']> = ['yesterday', 'last_month', 'window'];
const COMPARISONS: ReadonlyArray<TrendDoc['period']> = [
  'today_over_yesterday',
  'week_over_week',
  'this_week_over_last',
  'last_12m_over_prev',
];

/** `/trends/my/:id`: a stored trend (library kind `trend`) in the viewer. */
export function SavedTrendEntry() {
  const { pathname } = useLocation();
  const id = parseV2Route(pathname)?.item ?? null;
  const item = useLibraryItem(id);
  const h1 = <h1 className="sr-only">{item.data?.name ?? 'Saved trend'}</h1>;
  const msg = (text: string, alert = false) => (
    <>
      {h1}
      <div className={alert ? 'g-error' : 'trends-empty'} role={alert ? 'alert' : 'status'}>
        {text}
      </div>
    </>
  );
  if (item.isLoading) return msg('Loading trend...');
  if (item.error instanceof ApiError && item.error.status === 404)
    return msg('This saved trend no longer exists. It may have been deleted.');
  if (item.isError || !item.data) return msg('This saved trend could not be loaded.', true);
  const parsed = item.data.kind === 'trend' ? TrendDocSchema.safeParse(item.data.doc) : null;
  if (!parsed?.success) return msg('This item is not a valid saved trend.', true);
  return (
    <>
      {h1}
      <SavedTrendView id={item.data.id} name={item.data.name} doc={parsed.data} />
    </>
  );
}

const periodOptions = (
  doc: TrendDoc,
  todayText: string,
): ReadonlyArray<readonly [string, string]> => {
  const base: ReadonlyArray<readonly [string, string]> = withTodayText(TREND_PERIODS, todayText);
  if (base.some(([k]) => k === doc.period)) return base;
  return [
    [doc.period, doc.period === 'window' ? 'Custom window' : PERIOD_LABELS[doc.period]],
    ...base,
  ];
};

function SavedTrendView({ id, name, doc }: { id: string; name: string; doc: TrendDoc }) {
  const hier = useHierarchy();
  const [picked, setPicked] = useState<string | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const [chartKey, setChartKey] = useState(0);
  const period = (picked ?? doc.period) as TrendDoc['period'];
  const win = useMemo(
    () =>
      doc.window ? { from: Date.parse(doc.window.from), to: Date.parse(doc.window.to) } : null,
    [doc.window],
  );
  // A running period (today, this month, last 24 h ...) moves with the clock even when the doc is not live.
  const now = useNow(CLOSED.includes(period) ? null : doc.live ? LIVE_MS : 60_000);
  const cut = usePeriodCut();
  const todayText = useTodayLabel();
  const range = useMemo(
    () => savedRange(period, now, win, cut),
    // The range only moves when the hour (or the period) does; `now` still feeds the subtitle text.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [period, win, Math.floor(now / 3_600_000), cut],
  );
  const live = doc.live && range.live;
  const tags = [...new Set(doc.series.map((s) => s.tagKey))];
  const isKwh = tags.length === 1 && tags[0] === 'e_act_del';
  const mixed = mixesKwh(doc);
  const resolved = useMemo(
    () =>
      !hier.data || mixed
        ? { series: [], dropped: [] }
        : isKwh
          ? resolveDoc(doc, hier.data)
          : planBatch(doc, hier.data),
    [doc, hier.data, isKwh, mixed],
  );
  const qtyKey = tags.length === 1 ? qtyOfTag(tags[0]!) : null;
  const q = qtyKey ? QTY[qtyKey]! : null;
  const ids = resolved.series.map((s) => s.deviceId ?? '');

  const res = useLiveTrendBatch(
    resolved.series.map((s) => s.param).join(','),
    range.from,
    range.to,
    { live: live && !isKwh, paused: zoomed, enabled: resolved.series.length > 0 && !isKwh },
  );
  const grain = range.to - range.from > 48 * 3_600_000 ? 'day' : 'hour';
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
  const energy = useQuery({
    queryKey: [
      'trends-v2-saved-energy',
      ids.join(','),
      range.from,
      range.to,
      grain,
      prodDays,
    ] as const,
    enabled: ids.length > 0 && isKwh && !productionRangeBlocked(cut, range.from, range.to),
    refetchInterval: orRetry(
      live && !zoomed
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
  const aligned = useMemo(() => {
    if (!isKwh) return alignBatch(res.data);
    const g = energyGrid(
      energy.data,
      ids.map((d) => ({ deviceIds: [d] })),
    );
    return { times: g.times, values: g.values, units: [], failed: [], errors: [] };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isKwh, res.data, energy.data, ids.join(',')]);
  const active = isKwh ? energy : res;

  const C = useMemo(() => readPresetColors(), []);
  // A series the server could not read (no total meter, not found) is left out and noted.
  const failed = (i: number) => !isKwh && aligned.failed[i] === true;
  const rows = resolved.series.flatMap((s, i) => {
    if (failed(i)) return [];
    const sq = QTY[qtyOfTag(s.tagKey) ?? ''];
    return [
      {
        key: `${s.index}`,
        name: q ? s.name : `${s.name} - ${sq?.label ?? s.tagKey}`,
        color: PAL12[i % PAL12.length]!,
        axis: s.axis === 'right' ? (1 as const) : (0 as const),
        dp: sq?.dp ?? 1,
        unit: sq ? sq.unit : (aligned.units[i] ?? ''),
        data: aligned.values[i] ?? aligned.times.map(() => null),
      },
    ];
  });
  const left = rows.filter((r) => r.axis === 0);
  const right = rows.filter((r) => r.axis === 1);
  const unitOf = (list: typeof rows) => {
    const u = [...new Set(list.map((r) => r.unit))];
    return u.length === 1 ? u[0] : undefined;
  };
  const cats = useMemo(
    () =>
      aligned.times.map((t) => (isKwh && grain === 'day' ? fmtDateShort(t) : axisLabel(t, range))),
    [aligned.times, range, isKwh, grain],
  );
  const hasData = rows.some((r) => lastIdx(r.data) >= 0);
  const option = useMemo(
    () =>
      trendLineOption(
        {
          categories: cats,
          times: aligned.times,
          yName: doc.yAxes.left ?? unitOf(left),
          ...(right.length > 0 ? { y2Name: doc.yAxes.right ?? unitOf(right) ?? ' ' } : {}),
          unit: unitOf(rows),
          series: rows.map((r) => ({
            name: r.name,
            data: r.data,
            color: r.color,
            axis: r.axis,
            dp: r.dp,
          })),
        },
        C,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cats, aligned, doc.yAxes, C, rows.map((r) => r.name).join('|')],
  );

  const [heldText, setHeldText] = useState<string | null>(null);
  const csv = (): CsvData => withNote(table(), heldText);
  const table = (): CsvData => ({
    filename: name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'saved-trend',
    headers: ['Time', ...rows.map((r) => (r.unit ? `${r.name} (${r.unit})` : r.name))],
    rows: aligned.times.map((t, k) => [fmtDateTime(t), ...rows.map((r) => csvNum(r.data[k]))]),
  });
  const editable = docToBuilder(doc) !== null;
  const styles = [...new Set(doc.series.map((s) => s.style).filter((x) => x !== 'line'))];
  const notes = [
    ...(mixed
      ? [
          'This trend mixes kWh with other quantities, which cannot share one chart, so nothing is drawn.',
        ]
      : []),
    ...resolved.dropped,
    ...(isKwh || !hier.data ? [] : batchNotes(resolved.series, doc, aligned.errors, hier.data)),
    ...(styles.length > 0
      ? [`Series style ${styles.join(' and ')} is not drawn here: every series is a plain line.`]
      : []),
    ...(doc.showQuality ? ['Data quality marks are not drawn here.'] : []),
    ...(doc.compare !== 'none'
      ? ['This trend compares with the previous period; only the current period is drawn.']
      : []),
    ...(COMPARISONS.includes(doc.period)
      ? ['This period is a comparison; only its current period is drawn.']
      : []),
  ];
  const waiting = hier.isLoading || (active.isLoading && resolved.series.length > 0);

  const body = () => (
    <div className="trends-wrap">
      <Toolbar
        period={period}
        onPeriod={(p) => {
          setPicked(p);
          setZoomed(false);
          setChartKey((k) => k + 1);
        }}
        options={periodOptions(doc, todayText)}
        live={live}
        paused={live && zoomed}
        onResume={() => {
          setZoomed(false);
          setChartKey((k) => k + 1);
        }}
        extra={
          editable ? (
            <Link className="trends-btn" to={`/trends/new?doc=${encodeURIComponent(id)}`}>
              Edit in builder
            </Link>
          ) : null
        }
        onCsv={() => saveCsv(csv())}
        csvDisabled={!hasData}
      />
      {notes.length > 0 && (
        <div className={NOTE_BOX} role="status">
          {notes.map((n) => (
            <p key={n}>{n}</p>
          ))}
        </div>
      )}
      <Legend
        items={rows.map((r) => {
          const k = lastIdx(r.data);
          return {
            name: r.name,
            color: r.color,
            val: k < 0 ? null : r.data[k]!,
            unit: r.unit,
            dp: r.dp,
          };
        })}
      />
      {isKwh && ids.length > 0 && (
        <HeldEnergyNote
          from={range.from}
          to={range.to}
          deviceIds={ids}
          counters={['e_act_del']}
          onText={setHeldText}
        />
      )}
      {resolved.series.length === 0 && !hier.isLoading ? (
        <div className="trends-empty" role="status">
          None of the meters of this trend can be shown.
        </div>
      ) : (active.isError && !active.data) || hier.isError ? (
        <div className="g-error" role="alert">
          Trend data could not be loaded.
        </div>
      ) : waiting ? (
        <div className="trends-empty" role="status">
          Loading trend...
        </div>
      ) : !hasData ? (
        <div className="trends-empty" role="status">
          No data in this period.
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
        title={name}
        subtitle={`${q ? `${q.label} - ` : ''}${rangeSubtitle({ ...range, shownTo: range.live ? now : range.shownTo })}`}
        subtitleTz={false}
        trendId={`my/${id}`}
        toCsv={() => (hasData ? csv() : null)}
      >
        {body}
      </GadgetCard>
    </GadgetGrid>
  );
}
