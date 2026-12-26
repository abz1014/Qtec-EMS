import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { startsProductionDay, TrendDocSchema } from '@qtech-ems/contracts';
import { useAuth } from '@/app/auth';
import { EChart, readPresetColors } from '@/design/charts';
import { GadgetCard, GadgetGrid } from '@/design/gadget';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/shared/api/client';
import {
  isLongRange,
  openRefetchMs,
  orRetry,
  usePeriodCut,
  useTodayLabel,
} from '@/shared/api/queries';
import {
  productionRangeBlocked,
  readsProductionDays,
  productionDayParam,
} from '@/shared/api/energyQueries';
import { writeError } from '@/app/shell/library/actions';
import {
  useCreateLibraryItem,
  useLibraryItem,
  useUpdateLibraryItem,
} from '@/shared/library/useLibrary';
import { useHierarchy } from '@/shared/hierarchy/useHierarchy';
import { HeldEnergyNote } from '@/shared/energyReview';
import { alignBatch, LIVE_MS, useLiveTrendBatch, useNow } from './batch';
import {
  axisLabel,
  BUILDER_MAX_SERIES,
  fmtDateShort,
  fmtDateTime,
  lastIdx,
  parseLegacyQuery,
  PAL12,
  QTY,
  rangeSubtitle,
  TREND_PERIODS,
  trendRange,
  withTodayText,
  type TrendPeriodId,
} from './model';
import { csvNum, isZoomed, Legend, saveCsv, withNote, type CsvData } from './parts';
import { builderMeters, energyGrid, type MeterRow } from './stack';
import { builderToDoc, docToBuilder } from './saved/api';
import { trendLineOption } from './trendOption';
import { useOneAtATime } from '@/shared/lib/useOneAtATime';

/** Meters of the hierarchy that are enabled (retired ones are never offered), in tree order. */
export function useMeters(): MeterRow[] {
  const h = useHierarchy();
  return useMemo(() => builderMeters(h.data), [h.data]);
}

/** The first selection: the total meter plus the next two (mockup). */
export function defaultSelection(meters: MeterRow[]): string[] {
  const total = meters.find((m) => m.isTotal);
  const rest = meters.filter((m) => !m.isTotal).slice(0, total ? 2 : 3);
  return [...(total ? [total] : []), ...rest].map((m) => m.deviceId);
}

interface Plotted {
  sel: string[];
  qty: string;
  tiles: boolean;
  period: TrendPeriodId;
  win: { from: number; to: number } | null;
}

const NO_WRITE = 'Your role cannot save trends.';
const NO_EDIT =
  'This trend uses settings the builder cannot show (node sources, styles, other tags or periods), so it cannot be changed here. Use Save as to keep a copy.';

/**
 * New trend builder (`/trends/new`): pick meters and a quantity, plot, export CSV, save as a stored trend (T5).
 * `?doc=<id>` opens a saved trend for editing: Save then replaces it (If-Match), Save as makes a new one.
 */
export function TrendBuilder() {
  const meters = useMeters();
  // An old /trends/power link (meters, qty, at or from+to) opens the same view; read once per mount.
  const [params] = useSearchParams();
  const [legacy] = useState(() => parseLegacyQuery('power', params, Date.now()));
  const [draft, setDraft] = useState<{
    sel: string[] | null;
    qty: string;
    period: TrendPeriodId;
    win: { from: number; to: number } | null;
    tiles: boolean;
  }>({
    sel: null,
    qty: legacy.qty ?? 'kw',
    period: legacy.period ?? 'last_24h',
    win: legacy.window,
    tiles: false,
  });
  const [plotted, setPlotted] = useState<Plotted | null>(null);
  // An edit of the builder (not a load of a saved trend): protects the draft from a refetch and clears "Saved.".
  const [dirty, setDirty] = useState(false);
  const [saveMsg, setSaveMsg] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null);
  const edit: typeof setDraft = (f) => {
    setDirty(true);
    setSaveMsg((m) => (m?.kind === 'ok' ? null : m));
    setDraft(f);
  };
  // Zooming the chart pauses live updates (T4); "Resume live" resets the zoom.
  const [zoomed, setZoomed] = useState(false);
  const [chartKey, setChartKey] = useState(0);
  // Meters of the link that are not offered any more (removed or retired) are dropped, with a note.
  const linkSel = useMemo(
    () => legacy.meters.filter((d) => meters.some((m) => m.deviceId === d)),
    [legacy, meters],
  );
  const droppedN = meters.length ? legacy.meters.length - linkSel.length : 0;
  const sel = draft.sel ?? (linkSel.length ? linkSel : defaultSelection(meters));

  // A saved trend opened for editing (?doc=<id>): its meters, quantity and period fill the builder once.
  const docId = params.get('doc');
  const item = useLibraryItem(docId);
  const stored = item.data?.kind === 'trend' ? item.data : null;
  const loaded = useMemo(() => {
    const p = stored ? TrendDocSchema.safeParse(stored.doc) : null;
    return p?.success ? docToBuilder(p.data) : null;
  }, [stored]);
  // Only a trend the builder can show whole is edited in place (Save over it). Any other one allows Save as only,
  // so a doc with node sources, styles or other tags is never overwritten by the default meters.
  const editing = stored && loaded ? stored : null;
  const cannotEdit = stored !== null && loaded === null;
  const [stale, setStale] = useState(false);
  const appliedRev = useRef<string | null>(null);
  const [docDropped, setDocDropped] = useState(0);
  useEffect(() => {
    if (!editing || !loaded || meters.length === 0) return;
    const key = `${editing.id}@${editing.revision}`;
    if (appliedRev.current === key) return;
    if (appliedRev.current !== null && dirty) {
      setStale(true); // someone else saved: keep the user's draft, offer a reload
      return;
    }
    appliedRev.current = key;
    setStale(false);
    setDirty(false);
    const keep = loaded.sel.filter((d) => meters.some((m) => m.deviceId === d));
    setDocDropped(loaded.sel.length - keep.length);
    setDraft({ sel: keep, qty: loaded.qty, period: loaded.period, win: loaded.win, tiles: false });
    setPlotted({
      sel: keep,
      qty: loaded.qty,
      tiles: false,
      period: loaded.period,
      win: loaded.win,
    });
  }, [editing, loaded, meters, dirty]);
  // First plot shows the link's (or the default) selection, as the mockup does.
  const shown: Plotted | null =
    plotted ??
    (meters.length
      ? {
          sel,
          qty: legacy.qty ?? 'kw',
          tiles: false,
          period: legacy.period ?? 'last_24h',
          win: legacy.window,
        }
      : null);

  const q = QTY[shown?.qty ?? 'kw']!;
  const ids = (shown?.sel ?? [])
    .filter((d) => meters.some((m) => m.deviceId === d))
    .slice(0, BUILDER_MAX_SERIES);
  const period = shown?.period ?? 'last_24h';
  const ticking = period === 'last_24h' || period === 'today' || period === 'this_month';
  const now = useNow(ticking ? LIVE_MS : null);
  const cut = usePeriodCut();
  const todayText = useTodayLabel();
  const range = useMemo(
    () => trendRange(period, now, shown?.win ?? null, cut),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [period, shown?.win, Math.floor(now / 3_600_000), cut],
  );
  const isKwh = q.label === 'kWh';
  const res = useLiveTrendBatch(
    ids.map((d) => `dev:${d}:${q.tag}`).join(','),
    range.from,
    range.to,
    {
      live: range.live && q.live,
      paused: zoomed,
      enabled: ids.length > 0 && !isKwh,
    },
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
      'trends-v2-builder-energy',
      ids.join(','),
      range.from,
      range.to,
      grain,
      prodDays,
    ] as const,
    enabled: ids.length > 0 && isKwh && !productionRangeBlocked(cut, range.from, range.to),
    refetchInterval: orRetry(
      range.live && !zoomed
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
  const rows = ids.map((d, i) => ({
    id: d,
    name: meters.find((m) => m.deviceId === d)?.name ?? d,
    color: PAL12[i % PAL12.length]!,
    data: aligned.values[i] ?? aligned.times.map(() => null),
  }));
  const cats = useMemo(
    () =>
      aligned.times.map((t) => (isKwh && grain === 'day' ? fmtDateShort(t) : axisLabel(t, range))),
    [aligned.times, range, isKwh, grain],
  );
  const hasData = rows.some((r) => lastIdx(r.data) >= 0);
  const live = range.live && q.live;

  const [heldText, setHeldText] = useState<string | null>(null);
  const csv = (): CsvData => withNote(table(), heldText);
  const table = (): CsvData => ({
    filename: 'new-trend',
    headers: ['Time', ...rows.map((r) => `${r.name} (${q.label})`)],
    rows: aligned.times.map((t, k) => [fmtDateTime(t), ...rows.map((r) => csvNum(r.data[k]))]),
  });

  const lineFor = (list: typeof rows, zoom: boolean) =>
    trendLineOption(
      {
        categories: cats,
        times: aligned.times,
        yName: q.unit,
        unit: q.unit,
        withZoom: zoom,
        series: list.map((r) => ({ name: r.name, data: r.data, color: r.color, dp: q.dp })),
      },
      C,
    );

  const toggle = (d: string) =>
    edit((s) => {
      const cur = s.sel ?? sel;
      return {
        ...s,
        sel: meters
          .map((m) => m.deviceId)
          .filter((x) => (x === d ? !cur.includes(d) : cur.includes(x))),
      };
    });

  const plot = () => {
    setSaveMsg((m) => (m?.kind === 'ok' ? null : m));
    setZoomed(false);
    setChartKey((k) => k + 1);
    setPlotted({
      sel,
      qty: draft.qty,
      tiles: draft.tiles,
      period: draft.period,
      win: draft.period === 'window' ? draft.win : null,
    });
  };

  // Save and Save as store what is plotted. Meters that are no longer offered (retired or removed) are never saved.
  const nav = useNavigate();
  const create = useCreateLibraryItem();
  const update = useUpdateLibraryItem();
  const [naming, setNaming] = useState<string | null>(null);
  const { can } = useAuth();
  const canWrite = can('library.write.private');
  const saveRef = useRef<HTMLButtonElement>(null);
  const saveAsRef = useRef<HTMLButtonElement>(null);
  const openedBy = useRef<'save' | 'as'>('save');
  const closeNaming = () => {
    setNaming(null);
    (openedBy.current === 'save' ? saveRef : saveAsRef).current?.focus();
  };
  const saveDoc = shown
    ? builderToDoc({ sel: ids, qty: shown.qty, period: shown.period, win: shown.win })
    : null;
  const leftOut = shown ? shown.sel.filter((d) => !meters.some((m) => m.deviceId === d)).length : 0;
  const once = useOneAtATime();
  const saveNew = async (name: string) => {
    if (!saveDoc) return;
    try {
      const created = await create.mutateAsync({
        kind: 'trend',
        scope: 'private',
        name,
        folder: '',
        doc: saveDoc,
      });
      setNaming(null);
      nav(`/trends/my/${encodeURIComponent(created.id)}`);
    } catch (err) {
      setSaveMsg({ kind: 'error', text: writeError(err, 'save') });
    }
  };
  const saveOver = async () => {
    if (!saveDoc || !editing) return;
    try {
      const done = await update.mutateAsync({
        id: editing.id,
        doc: saveDoc,
        revision: editing.revision,
      });
      appliedRev.current = `${done.id}@${done.revision}`;
      setDirty(false);
      setStale(false);
      setSaveMsg({ kind: 'ok', text: 'Saved.' });
    } catch (err) {
      setSaveMsg({ kind: 'error', text: writeError(err, 'save') });
    }
  };
  const busy = create.isPending || update.isPending;

  const subtitle = `${q.label} - ${rangeSubtitle(range)}`;

  const body = () => (
    <div className="trends-wrap">
      <div className="trends-ctl">
        <div className="trends-ctl-m">
          <div className="trends-lbl">
            <span id="tb-meters">Meters</span>
            <span className="trends-cnt">{sel.length} selected</span>
          </div>
          <div className="trends-meters" role="group" aria-labelledby="tb-meters">
            {meters.map((m) => (
              <label className="trends-mrow" key={m.deviceId}>
                <input
                  type="checkbox"
                  checked={sel.includes(m.deviceId)}
                  onChange={() => toggle(m.deviceId)}
                />
                <span>{m.name}</span>
              </label>
            ))}
          </div>
        </div>
        <div className="trends-ctl-o">
          <label className="trends-fld">
            <span>Quantity</span>
            <select
              className="g-select"
              value={draft.qty}
              onChange={(e) => edit((s) => ({ ...s, qty: e.target.value }))}
            >
              {Object.entries(QTY).map(([k, v]) => (
                <option key={k} value={k}>
                  {v.label}
                </option>
              ))}
            </select>
          </label>
          <label className="trends-fld">
            <span>Period</span>
            <select
              className="g-select"
              value={draft.period}
              onChange={(e) => edit((s) => ({ ...s, period: e.target.value as TrendPeriodId }))}
            >
              {draft.win && <option value="window">Custom window</option>}
              {draft.period === 'this_month' && <option value="this_month">This month</option>}
              {withTodayText(TREND_PERIODS, todayText).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="trends-chk">
            <input
              type="checkbox"
              checked={draft.tiles}
              onChange={(e) => edit((s) => ({ ...s, tiles: e.target.checked }))}
            />
            <span>Stacked tiles (one chart per series)</span>
          </label>
          <div className="trends-acts">
            <button type="button" className="trends-btn primary" onClick={plot}>
              Plot
            </button>
            <button
              type="button"
              className="trends-btn"
              disabled={!hasData}
              onClick={() => saveCsv(csv())}
            >
              Export CSV
            </button>
            <button
              type="button"
              className="trends-btn"
              ref={saveRef}
              disabled={!saveDoc || busy || !canWrite || cannotEdit}
              title={
                !canWrite
                  ? NO_WRITE
                  : cannotEdit
                    ? NO_EDIT
                    : editing
                      ? `Save changes to ${editing.name}`
                      : 'Save this trend to My trends'
              }
              onClick={() => {
                openedBy.current = 'save';
                if (editing) void once(saveOver);
                else setNaming('New trend');
              }}
            >
              Save
            </button>
            <button
              type="button"
              className="trends-btn"
              ref={saveAsRef}
              disabled={!saveDoc || busy || !canWrite}
              title={canWrite ? undefined : NO_WRITE}
              onClick={() => {
                openedBy.current = 'as';
                setNaming(stored ? `Copy of ${stored.name}` : 'New trend');
              }}
            >
              Save as
            </button>
          </div>
          {naming !== null && (
            <form
              className="trends-save"
              onSubmit={(e) => {
                e.preventDefault();
                const name = naming.trim();
                if (name) void once(() => saveNew(name));
              }}
            >
              <label className="trends-fld">
                <span>Name</span>
                <input
                  className="trends-name"
                  value={naming}
                  maxLength={120}
                  autoFocus
                  aria-label="Trend name"
                  onChange={(e) => setNaming(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') closeNaming();
                  }}
                />
              </label>
              <button
                type="submit"
                className="trends-btn primary"
                disabled={!naming.trim() || busy}
              >
                Save
              </button>
              <button type="button" className="trends-btn" onClick={closeNaming}>
                Cancel
              </button>
            </form>
          )}
          {!canWrite && (
            <div className="trends-warn" role="status">
              {NO_WRITE}
            </div>
          )}
          {cannotEdit && (
            <div className="trends-warn" role="status">
              {NO_EDIT}
            </div>
          )}
          {stale && (
            <div className="trends-warn" role="status">
              This trend was changed elsewhere. Your edits are kept.{' '}
              <button
                type="button"
                className="trends-btn"
                onClick={() => {
                  appliedRev.current = null;
                  setDirty(false);
                  setStale(false);
                }}
              >
                Reload it
              </button>
            </div>
          )}
          {saveMsg && (
            <div
              className={saveMsg.kind === 'error' ? 'trends-warn' : 'trends-ok'}
              role={saveMsg.kind === 'error' ? 'alert' : 'status'}
            >
              {saveMsg.text}
            </div>
          )}
          {(droppedN > 0 ||
            docDropped > 0 ||
            leftOut > 0 ||
            legacy.notes.length > 0 ||
            sel.length > BUILDER_MAX_SERIES) && (
            <div className="trends-warn" role="status">
              {droppedN > 0 && (
                <p>
                  {`${droppedN} meter${droppedN === 1 ? '' : 's'} from the link ${droppedN === 1 ? 'is' : 'are'} no longer available and ${droppedN === 1 ? 'was' : 'were'} left out.`}
                </p>
              )}
              {(docDropped > 0 || leftOut > 0) && (
                <p>
                  {`${docDropped + leftOut} meter${docDropped + leftOut === 1 ? ' is' : 's are'} retired or removed, so ${docDropped + leftOut === 1 ? 'it is' : 'they are'} not shown and not saved.`}
                </p>
              )}
              {legacy.notes.map((n) => (
                <p key={n}>{n}</p>
              ))}
              {sel.length > BUILDER_MAX_SERIES && (
                <p>
                  Maximum {BUILDER_MAX_SERIES} series - only the first {BUILDER_MAX_SERIES} selected
                  meters will be plotted.
                </p>
              )}
            </div>
          )}
        </div>
      </div>
      {isKwh && ids.length > 0 && (
        <HeldEnergyNote
          from={range.from}
          to={range.to}
          deviceIds={ids}
          counters={['e_act_del']}
          onText={setHeldText}
        />
      )}
      {ids.length === 0 ? (
        <div className="trends-empty" role="status">
          Select at least one meter and press Plot.
        </div>
      ) : active.isError && !active.data ? (
        <div className="g-error" role="alert">
          Trend data could not be loaded.
        </div>
      ) : active.isLoading ? (
        <div className="trends-empty" role="status">
          Loading trend...
        </div>
      ) : !hasData ? (
        <div className="trends-empty" role="status">
          No data in this period.
        </div>
      ) : (
        <>
          <Legend
            items={rows.map((r) => {
              const k = lastIdx(r.data);
              return {
                name: r.name,
                color: r.color,
                val: k < 0 ? null : r.data[k]!,
                unit: q.unit,
                dp: q.dp,
              };
            })}
          />
          {live && zoomed && (
            <div className="trends-paused" role="status">
              Live updates are paused while zoomed.{' '}
              <button
                type="button"
                className="trends-btn"
                onClick={() => {
                  setZoomed(false);
                  setChartKey((k) => k + 1);
                }}
              >
                Resume live
              </button>
            </div>
          )}
          {shown?.tiles ? (
            <div className={`trends-tiles n${rows.length}`}>
              {rows.map((r) => (
                <div className="trends-tile" key={r.id}>
                  <div className="trends-tile-h">
                    <i style={{ background: r.color }} />
                    {r.name} - {q.label}
                  </div>
                  <div className="trends-tile-c">
                    <EChart option={lineFor([r], false)} height="100%" />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="trends-chart">
              <EChart
                key={chartKey}
                option={lineFor(rows, true)}
                height="100%"
                onEvents={{ dataZoom: (p) => setZoomed(isZoomed(p)) }}
              />
            </div>
          )}
        </>
      )}
    </div>
  );

  return (
    <GadgetGrid cols={1} rows={1} cells={[{}]}>
      <GadgetCard
        title="New trend"
        subtitle={subtitle}
        subtitleTz={false}
        trendId="new"
        toCsv={() => (hasData ? csv() : null)}
      >
        {body}
      </GadgetCard>
    </GadgetGrid>
  );
}
