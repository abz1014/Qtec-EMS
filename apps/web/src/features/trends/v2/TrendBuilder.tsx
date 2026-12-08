import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { EChart, readPresetColors } from '@/design/charts';
import { GadgetCard, GadgetGrid } from '@/design/gadget';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/shared/api/client';
import { useHierarchy } from '@/shared/hierarchy/useHierarchy';
import { alignBatch, LIVE_MS, useNow, useTrendBatch } from './batch';
import {
  axisLabel,
  BUILDER_MAX_SERIES,
  fmtDateShort,
  fmtDateTime,
  lastIdx,
  parseLegacyQuery,
  PAL12,
  rangeSubtitle,
  TREND_PERIODS,
  trendRange,
  type TrendPeriodId,
} from './model';
import { csvNum, Legend, saveCsv, type CsvData } from './parts';
import { builderMeters, energyGrid, type MeterRow } from './stack';
import { trendLineOption } from './trendOption';

interface Qty {
  label: string;
  tag: string;
  unit: string;
  dp: number;
  /** Follows the live reading (kWh comes from the energy counters, so it does not). */
  live: boolean;
}
/** Quantities of the builder (mockup `QTY`). kWh is read from the energy counters per hour (or per day on long ranges). */
export const QTY: Record<string, Qty> = {
  kw: { label: 'kW', tag: 'p_total', unit: 'kW', dp: 0, live: true },
  vln: { label: 'V L-N avg', tag: 'v_ln_avg', unit: 'V', dp: 1, live: true },
  i: { label: 'I avg', tag: 'i_avg', unit: 'A', dp: 0, live: true },
  pf: { label: 'PF', tag: 'pf_total', unit: '', dp: 2, live: true },
  hz: { label: 'Hz', tag: 'freq', unit: 'Hz', dp: 2, live: true },
  kwh: { label: 'kWh', tag: 'e_act_del', unit: 'kWh', dp: 0, live: false },
};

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

/** New trend builder (`/trends/new`): pick meters and a quantity, plot, export CSV. Saving is a later wave. */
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
  // Meters of the link that are not offered any more (removed or retired) are dropped, with a note.
  const linkSel = useMemo(
    () => legacy.meters.filter((d) => meters.some((m) => m.deviceId === d)),
    [legacy, meters],
  );
  const droppedN = meters.length ? legacy.meters.length - linkSel.length : 0;
  const sel = draft.sel ?? (linkSel.length ? linkSel : defaultSelection(meters));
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
  const ticking = period === 'last_24h' || period === 'today';
  const now = useNow(ticking ? LIVE_MS : null);
  const range = useMemo(
    () => trendRange(period, now, shown?.win ?? null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [period, shown?.win, Math.floor(now / 3_600_000)],
  );
  const isKwh = q.label === 'kWh';
  const res = useTrendBatch(ids.map((d) => `dev:${d}:${q.tag}`).join(','), range.from, range.to, {
    live: range.live && q.live,
    enabled: ids.length > 0 && !isKwh,
  });
  const grain = range.to - range.from > 48 * 3_600_000 ? 'day' : 'hour';
  const energy = useQuery({
    queryKey: ['trends-v2-builder-energy', ids.join(','), range.from, range.to, grain] as const,
    enabled: ids.length > 0 && isKwh,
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

  const csv = (): CsvData => ({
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
    setDraft((s) => {
      const cur = s.sel ?? sel;
      return {
        ...s,
        sel: meters
          .map((m) => m.deviceId)
          .filter((x) => (x === d ? !cur.includes(d) : cur.includes(x))),
      };
    });

  const plot = () =>
    setPlotted({
      sel,
      qty: draft.qty,
      tiles: draft.tiles,
      period: draft.period,
      win: draft.period === 'window' ? draft.win : null,
    });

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
              onChange={(e) => setDraft((s) => ({ ...s, qty: e.target.value }))}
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
              onChange={(e) => setDraft((s) => ({ ...s, period: e.target.value as TrendPeriodId }))}
            >
              {draft.win && <option value="window">Custom window</option>}
              {TREND_PERIODS.map(([k, label]) => (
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
              onChange={(e) => setDraft((s) => ({ ...s, tiles: e.target.checked }))}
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
          </div>
          {(droppedN > 0 || legacy.notes.length > 0 || sel.length > BUILDER_MAX_SERIES) && (
            <div className="trends-warn" role="status">
              {droppedN > 0 && (
                <p>
                  {`${droppedN} meter${droppedN === 1 ? '' : 's'} from the link ${droppedN === 1 ? 'is' : 'are'} no longer available and ${droppedN === 1 ? 'was' : 'were'} left out.`}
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
      {ids.length === 0 ? (
        <div className="trends-empty" role="status">
          Select at least one meter and press Plot.
        </div>
      ) : active.isError ? (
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
              <EChart option={lineFor(rows, true)} height="100%" />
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
