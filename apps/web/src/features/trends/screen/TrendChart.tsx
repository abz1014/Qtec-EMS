/** Sentence, chart and headline numbers of one view. */
import { useEffect, useMemo, useState } from 'react';
import type { HierarchyResponse, PeriodCut } from '@qtech-ems/contracts';
import { EChart, readPresetColors } from '@/design/charts';
import { downloadCsv, toCsv } from '@/features/dashboards/gadgets/csv';
import { LIVE_MS, useNow } from '../v2/batch';
import { fmtDateShort, fmtDateTime, fmtNum, fmtTime, lastIdx, rangeSubtitle } from '../v2/model';
import { SYSTEM_TRENDS } from '../v2/systemTrends';
import { csvNum, exploreOption, isZoomed, type ExploreSeries } from './chart';
import { Dot, ForList } from './ForList';
import { useHealthDots } from './health';
import { planLines, resolveLine, type Plan } from './lines';
import { Menu } from './Menu';
import { isSiteSrc, placeName, plantOf, readOf, type Plant } from './plant';
import { SavedList } from './SavedList';
import { SaveForm, type Editing } from './SaveForm';
import { CompareList, OptionList, PeriodList, QuantityList } from './Sentence';
import {
  grainOf,
  useDeviceStat,
  useDeviceTags,
  useEnergyUsed,
  useNowReading,
  usePlot,
  type Plotted,
  type Stat,
} from './useData';
import { useWiring } from './useWiring';
import {
  AGO,
  EACH,
  periodWords,
  QUANTITIES,
  quantityOf,
  rangeOf,
  SITE,
  viewToDoc,
  type Range,
  type View,
} from './view';

const HOUR = 3_600_000;
const NARROW = '(max-width: 700px)';
/** The phone's sentence is short (design D). */
const SHORT_PERIOD: Partial<Record<string, string>> = {
  last_24h: 'last 24 h',
  last_7d: 'last 7 days',
  last_30d: 'last 30 days',
};

function useNarrow(): boolean {
  const match = () => typeof matchMedia === 'function' && matchMedia(NARROW).matches;
  const [narrow, setNarrow] = useState(match);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const m = matchMedia(NARROW);
    const on = () => setNarrow(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return narrow;
}

export interface TrendChartProps {
  view: View;
  /** Extra notes of whatever opened the view (a saved trend). */
  notes: string[];
  hierarchy: HierarchyResponse;
  contractMdi: number | null;
  cut: PeriodCut;
  todayText: string;
  /** Names the CSV file. */
  routeId: string;
  editing: Editing | null;
  savedMessage: string | null;
  onSaved: (message: string) => void;
  onChange: (patch: Partial<View>) => void;
}

const QUANTITY_TAGS: Record<string, string[]> = {
  power: ['p_total'],
  demand: ['p_total'],
  energy: ['e_act_del'],
  pf: ['pf_total'],
  voltage: ['v_ln_avg', 'v_ll_avg'],
  current: ['i_avg'],
  frequency: ['freq'],
};

/** Quantity ids a set of meters reports; all of them while their tags are unknown. */
function reportedQuantities(
  ids: readonly string[],
  tags: ReturnType<typeof useDeviceTags>['tags'],
): Set<string> {
  return new Set(
    QUANTITIES.filter(
      (q) =>
        ids.length === 0 ||
        ids.some((id) => {
          const t = tags.get(id);
          return !t || QUANTITY_TAGS[q.id]!.some((k) => t.has(k));
        }),
    ).map((q) => q.id),
  );
}

export function TrendChart(p: TrendChartProps) {
  const { view: asked, cut, onChange } = p;
  const narrow = useNarrow();
  const plant = useMemo(() => plantOf(p.hierarchy), [p.hierarchy]);
  const healthOf = useHealthDots(plant.retired);
  const deviceIds = useMemo(() => {
    const srcs = [asked.src, ...asked.more.map((l) => resolveLine(asked, l).src)];
    // an old link may fall back to the site, whose tags are then needed
    if (asked.fallback) srcs.push(SITE);
    return [...new Set(srcs.flatMap((s) => readOf(plant, s).ids))];
  }, [asked, plant]);
  const { tags, pending } = useDeviceTags(deviceIds);
  const wiring = useWiring(deviceIds);
  const plan = useMemo(() => planLines(asked, plant, tags, wiring), [asked, plant, tags, wiring]);

  // what is on screen: an old link that named nothing readable is the whole site
  const view = useMemo(
    () => (plan.fellBack ? { ...asked, src: SITE, more: [] } : asked),
    [asked, plan.fellBack],
  );

  // ---- range
  const ticking = ['today', 'last_24h', 'this_month', 'this_week', 'last_7d', 'last_30d'].includes(
    view.period,
  );
  const now = useNow(ticking ? LIVE_MS : null);
  const range: Range = useMemo(
    () => rangeOf(view.period, now, view.win, cut),
    // The range only moves when the hour does; `now` still feeds the subtitle.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [view.period, view.win?.from, view.win?.to, Math.floor(now / HOUR), cut],
  );
  const shownTo = range.live ? now : range.shownTo;
  const live = range.live && view.live && !plan.energy;

  // ---- data; zooming pauses live updates until "Resume live" or a double click
  const [zoomed, setZoomed] = useState(false);
  const [chartKey, setChartKey] = useState(0);
  const resume = () => {
    setZoomed(false);
    setChartKey((k) => k + 1);
  };
  const question = JSON.stringify([view.src, view.q, view.more, view.period, view.win]);
  useEffect(() => setZoomed(false), [question]);
  const plot = usePlot(view, plan, plant, range, cut, { paused: zoomed, enabled: !pending });

  // ---- the chart
  const colors = useMemo(() => readPresetColors(), []);
  const demandMdi = view.q === 'demand' && isSiteSrc(plant, view.src) ? p.contractMdi : null;
  const references: ExploreSeries[] = [];
  const flat = (name: string, v: number, color: string, unit: string, axis: 0 | 1) =>
    references.push({
      name,
      color,
      unit,
      dp: 0,
      axis,
      dashed: true,
      reference: true,
      points: [
        { t: range.from, v },
        { t: range.to, v },
      ],
    });
  if (plan.lines[0] && demandMdi !== null)
    flat(`Contract MDI ${demandMdi} kW`, demandMdi, '#DA5A5A', 'kW', plan.lines[0].axis);
  if (view.ref && plan.lines.some((l) => ['v_an', 'v_bn', 'v_cn'].includes(l.tag))) {
    const def = SYSTEM_TRENDS.find((t) => t.id === 'site-voltage')!;
    for (const s of def.series)
      if (typeof s.constant === 'number') flat(s.name, s.constant, s.color!, 'V', 0);
  }

  const all = [...plot.series, ...references];
  const hasData = plot.points.some((pts) => lastIdx(pts.map((x) => x.v)) >= 0);
  const axisTitles = plan.units.length
    ? plan.units.slice(0, view.oneAxis ? 1 : 2).map((u) => u || 'Power factor')
    : [''];
  const option = exploreOption(
    {
      series: all,
      axisTitles,
      range: { from: range.from, to: range.to },
      step: plot.step,
      mark:
        view.mark === null
          ? null
          : {
              value: view.mark,
              label: `Setpoint ${fmtNum(view.mark, 1)}${all[0]?.unit ? ` ${all[0].unit}` : ''}`,
            },
      band: view.period === 'window' ? view.alarm : null,
    },
    colors,
  );

  // ---- CSV and save
  const csv = () => {
    const times = [...new Set(plot.points.flatMap((pts) => pts.map((x) => x.t)))].sort(
      (a, b) => a - b,
    );
    const at = plot.points.map((pts) => new Map(pts.map((x) => [x.t, x.v])));
    downloadCsv(
      `${p.routeId}-${view.period}.csv`,
      toCsv({
        header: ['Time', ...plot.series.map((s) => (s.unit ? `${s.name} (${s.unit})` : s.name))],
        rows: times.map((t) => [fmtDateTime(t), ...at.map((m) => csvNum(m.get(t)))]),
      }),
    );
  };
  const doc = useMemo(() => {
    const series = plan.lines
      .filter((l) => !l.ago)
      .flatMap((l) => {
        const axis = l.axis === 1 ? ('right' as const) : ('left' as const);
        // Energy by Meter is a bar per part of the site: each meter is stored on its own
        if (l.param === '')
          return l.devices.map((id) => ({
            source: { kind: 'device' as const, id },
            tagKey: l.tag,
            axis,
          }));
        const [kind, id] = l.param.split(':');
        return [
          {
            source: { kind: kind === 'node' ? ('node' as const) : ('device' as const), id: id! },
            tagKey: l.tag,
            axis,
          },
        ];
      });
    return viewToDoc(view, series, cut);
  }, [plan, view, cut]);

  // ---- the sentence
  const placeIds = readOf(plant, view.src).ids;
  const reported = reportedQuantities(placeIds, tags);
  const threeWire =
    placeIds.length > 0 && placeIds.every((d) => wiring.get(d) === 3)
      ? placeName(plant, view.src)
      : null;
  const quantityText = quantityOf(view.q)?.label ?? plan.lines[0]?.what ?? view.q;
  const placeText = placeName(plant, view.src);
  const periodText = periodWords(view.period, view.win);
  const chooseSupply = (id: string) => {
    const from = plan.choose?.from ?? null;
    const src = `dev:${id}`;
    onChange(
      from === null ? { src } : { more: view.more.map((m, k) => (k === from ? { ...m, src } : m)) },
    );
  };
  const shownPeriod = narrow ? (SHORT_PERIOD[view.period] ?? periodText) : periodText;
  const setQuantity = (q: string) =>
    onChange({
      q,
      ...(view.src === EACH && q !== 'energy' ? { src: SITE } : {}),
      ref: false,
      grain: null,
      mark: null,
    });

  let liveControl = <span className="ts-live off">Historical</span>;
  if (range.live && zoomed && live)
    liveControl = (
      <span className="ts-live off">
        <span role="status">Paused</span>
        <button type="button" className="ts-lnk" onClick={resume}>
          Resume live
        </button>
      </span>
    );
  else if (range.live && !plan.energy)
    liveControl = (
      <button
        type="button"
        className={`ts-live${view.live ? '' : ' off'}`}
        aria-pressed={view.live}
        title={
          view.live
            ? 'The chart follows new readings. Click to hold it still.'
            : 'Click to follow new readings'
        }
        onClick={() => onChange({ live: !view.live })}
      >
        <span className={`ts-dot ${view.live ? 'ok' : 'gr'}`} aria-hidden />
        Live
      </button>
    );
  else if (range.live) liveControl = <></>;
  const csvButton = (
    <button
      type="button"
      className="ts-btn"
      disabled={!hasData}
      title="Download the plotted data as CSV"
      onClick={csv}
    >
      ⇩ CSV
    </button>
  );
  const optionList = (
    <OptionList
      view={view}
      grain={plan.energy ? grainOf(view, range) : null}
      threeWire={threeWire}
      onChange={onChange}
    />
  );
  const savedList = (close: () => void) => (
    <SavedList current={p.editing?.id ?? null} onGo={close} />
  );
  const saveForm = (close: () => void) =>
    !doc?.series.length && plan.choose ? (
      <p>Choose an incoming supply first.</p>
    ) : (
      <SaveForm
        doc={doc}
        editing={p.editing}
        onSaved={(m) => {
          p.onSaved(m);
          close();
        }}
      />
    );

  const notes = [...new Set([...view.notes, ...p.notes, ...plan.notes, ...plot.notes])];
  const narrowed = plan.narrowed;

  return (
    <div className="ts-card">
      <div className="ts-sentence" role="group" aria-label="What the chart shows">
        <span>Show</span>
        <Menu
          name="Quantities"
          label={`Show: ${quantityText}`}
          className="ts-dd"
          trigger={<>{quantityText} ▾</>}
        >
          {(close) => (
            <QuantityList
              value={view.q}
              reported={reported}
              onPick={(q) => {
                close();
                setQuantity(q);
              }}
            />
          )}
        </Menu>
        <span>for</span>
        <Menu
          name="Meters and areas"
          label={`For: ${placeText}`}
          className="ts-dd"
          wide
          trigger={
            <>
              {placeIds.length === 1 && <Dot health={healthOf(placeIds[0]!)} />}
              {placeText} ▾
            </>
          }
        >
          {(close) => (
            <ForList
              plant={plant}
              value={view.src}
              each={view.q === 'energy'}
              healthOf={healthOf}
              onPick={(src) => {
                close();
                onChange({ src, only: [], mark: null });
              }}
            />
          )}
        </Menu>
        <span>over</span>
        <Menu
          name="Periods"
          label={`Over: ${shownPeriod}`}
          className="ts-dd"
          trigger={<>{shownPeriod} ▾</>}
        >
          {(close) => (
            <PeriodList
              view={view}
              todayText={p.todayText}
              onPick={(period, win) => {
                close();
                const same = period === 'window' && win === view.win;
                onChange({ period, win, ...(same ? {} : { mark: null, alarm: null }) });
              }}
            />
          )}
        </Menu>
        <Menu name="Compare" className="ts-cmp" trigger="+ Compare" wide>
          {(close) => (
            <CompareList
              view={view}
              plan={plan}
              plant={plant}
              healthOf={healthOf}
              reported={reported}
              onAdd={(line) => {
                close();
                if (!view.more.some((l) => l.src === line.src && l.q === line.q))
                  onChange({ more: [...view.more, line] });
              }}
              onAgo={(a) => {
                close();
                onChange({ ago: [...view.ago, a] });
              }}
            />
          )}
        </Menu>
        <span className="ts-sp" />
        {narrow ? (
          <Menu
            name="Chart actions"
            label="More actions"
            className="ts-btn"
            align="right"
            wide
            trigger="⋮"
          >
            {(close) => (
              <>
                <div className="ts-row">
                  {liveControl}
                  {csvButton}
                </div>
                {optionList}
                <h2 className="ts-mh">Save this view</h2>
                {saveForm(close)}
                {savedList(close)}
              </>
            )}
          </Menu>
        ) : (
          <span className="ts-actions">
            <Menu name="More options" className="ts-more" align="right" wide trigger="More options">
              {() => optionList}
            </Menu>
            {liveControl}
            {csvButton}
            <Menu
              name="Saved trends"
              label="Saved trends"
              className="ts-btn"
              align="right"
              wide
              trigger="Saved ▾"
            >
              {savedList}
            </Menu>
            <Menu
              name="Save trend"
              label="Save trend"
              className="ts-btn pri"
              align="right"
              wide
              trigger="☆ Save"
            >
              {saveForm}
            </Menu>
          </span>
        )}
      </div>

      {(view.more.length > 0 || view.ago.length > 0) && (
        <ul className="ts-also" aria-label="Compared lines">
          {view.more.map((entry, i) => {
            const l = resolveLine(view, entry);
            const what =
              quantityOf(l.q)?.label ?? plan.lines.find((x) => x.from === i)?.what ?? l.q;
            const where = placeName(plant, l.src);
            return (
              <li key={`${entry.src}|${entry.q}`}>
                and <b>{what}</b> for <b>{where}</b>
                <button
                  type="button"
                  className="ts-lnk"
                  aria-label={`Remove ${what} for ${where}`}
                  onClick={() => onChange({ more: view.more.filter((_, k) => k !== i) })}
                >
                  ✕ remove
                </button>
              </li>
            );
          })}
          {view.ago.map((a) => (
            <li key={a}>
              and the same <b>{AGO[a].label}</b>
              <button
                type="button"
                className="ts-lnk"
                aria-label={`Remove the line ${AGO[a].label}`}
                onClick={() => onChange({ ago: view.ago.filter((x) => x !== a) })}
              >
                ✕ remove
              </button>
            </li>
          ))}
        </ul>
      )}

      {p.savedMessage && (
        <div className="ts-ok" role="status">
          {p.savedMessage}
        </div>
      )}
      {(notes.length > 0 || narrowed) && (
        <div className="ts-notes" role="status">
          {notes.map((n) => (
            <p key={n}>{n}</p>
          ))}
          {narrowed && (
            <button type="button" className="ts-btn" onClick={() => onChange({ only: [] })}>
              Show all meters
            </button>
          )}
        </div>
      )}

      {plan.choose && (
        <div className="ts-choose" role="group" aria-label="Choose an incoming supply">
          <p>Choose an incoming supply</p>
          {plan.choose.ids.map((id) => (
            <button key={id} type="button" className="ts-btn" onClick={() => chooseSupply(id)}>
              {plant.names.get(id) ?? id}
            </button>
          ))}
        </div>
      )}

      {plan.choose && plan.lines.length === 0 ? null : plot.error ? (
        <div className="ts-empty" role="alert">
          Trend data could not be loaded.
        </div>
      ) : pending || plot.loading ? (
        <div className="ts-empty" role="status">
          Loading trend...
        </div>
      ) : !hasData ? (
        <div className="ts-empty" role="status">
          No data in this period.
        </div>
      ) : (
        <div className="ts-chart" onDoubleClick={resume}>
          <EChart
            key={`${chartKey}|${question}`}
            option={option}
            height="100%"
            onEvents={{ dataZoom: (e) => setZoomed(isZoomed(e)) }}
          />
        </div>
      )}

      <div className="ts-foot">
        <ul className="ts-legend" aria-label="Series legend">
          {all.map((s, i) => {
            const k = lastIdx(s.points.map((x) => x.v));
            return (
              <li key={`${i}-${s.name}`}>
                <i
                  style={
                    s.dashed
                      ? { background: 'transparent', borderTop: `3px dashed ${s.color}` }
                      : { background: s.color }
                  }
                />
                <span>
                  {s.name}
                  {s.unit && !s.reference ? `, ${s.unit}` : ''}
                </span>
                {all.length > 1 && !s.reference && k >= 0 && <b>{fmtNum(s.points[k]!.v, s.dp)}</b>}
              </li>
            );
          })}
        </ul>
        <span className="ts-range">{rangeSubtitle({ ...range, id: 'window', shownTo })}</span>
        <span className="ts-tip">
          A gap in the line means no reading. Zoom with the slider or the mouse wheel; double-click
          resets.
        </span>
      </div>

      <Headline
        view={view}
        plan={plan}
        plant={plant}
        plot={plot}
        range={range}
        shownTo={shownTo}
        cut={cut}
        periodText={periodText}
        contractMdi={demandMdi}
      />
    </div>
  );
}

const timeText = (t: number, range: Range) =>
  range.to - range.from > 24 * HOUR ? `${fmtDateShort(t)} ${fmtTime(t)}` : fmtTime(t);

/** The four numbers under the chart, for the first line (all bars for Energy by Meter). */
function Headline({
  view,
  plan,
  plant,
  plot,
  range,
  shownTo,
  cut,
  periodText,
  contractMdi,
}: {
  view: View;
  plan: Plan;
  plant: Plant;
  plot: Plotted;
  range: Range;
  shownTo: number;
  cut: PeriodCut;
  periodText: string;
  contractMdi: number | null;
}) {
  const line = plan.lines.find((l) => !l.ago);
  const demand = view.q === 'demand';
  const power = !!line && (line.tag === 'p_total' || demand);
  const counted = !plan.energy && !demand && !!line && !line.tag.startsWith('~');
  const stat = useDeviceStat(plot.deviceOf[0] ?? null, line?.tag ?? '', range, range.live, counted);
  const nowReading = useNowReading(plan.energy || demand ? undefined : line);
  const used = useEnergyUsed(line?.devices ?? [], range, cut, power);
  if (!line) return null;

  const over = `over ${periodText}`;
  const bars = view.src === EACH;
  const points = bars
    ? (plot.points[0] ?? []).map((pt, k) => ({
        t: pt.t,
        v: plot.points.reduce<number | null>((a, s) => {
          const v = s[k]?.v ?? null;
          return v === null ? a : (a ?? 0) + v;
        }, null),
      }))
    : (plot.points[0] ?? []);
  const known = points.filter((x): x is { t: number; v: number } => x.v !== null);
  const top = known.reduce<{ t: number; v: number } | null>(
    (a, x) => (!a || x.v > a.v ? x : a),
    null,
  );
  const last = known[known.length - 1];
  const mean = (xs: typeof known) =>
    xs.length ? xs.reduce((a, x) => a + x.v, 0) / xs.length : null;
  const card = (
    label: string,
    value: number | null,
    sub: string,
    unit = line.unit,
    dp = line.dp,
  ): Stat => ({ label, value, sub, unit, dp });

  let cards: Stat[];
  if (plan.energy) {
    const step = plot.step > HOUR ? 'day' : 'hour';
    const finished = known.filter((x) => x.t + plot.step <= shownTo);
    cards = [
      card('Energy used', known.length ? known.reduce((a, x) => a + x.v, 0) : null, over),
      card(`Highest ${step}`, top?.v ?? null, top ? timeText(top.t, range) : ''),
      card(`Average per ${step}`, mean(finished), `finished ${step}s only`),
    ];
  } else {
    let current: Stat;
    if (range.live && !demand)
      current = card(
        'Now',
        nowReading?.value ?? null,
        nowReading ? `updated ${fmtTime(nowReading.at)}` : 'no reading now',
      );
    else
      current = card(
        demand ? "Latest hour's peak" : 'Last reading',
        last?.v ?? null,
        last ? timeText(last.t, range) : '',
      );
    const s = stat.data;
    const exact = counted && !!plot.deviceOf[0];
    const highest = exact
      ? card('Highest', s?.max ?? null, s?.maxAt ? timeText(Date.parse(s.maxAt), range) : '')
      : card(
          'Highest',
          top?.v ?? null,
          top
            ? `${timeText(top.t, range)}${line.devices.length > 1 ? ', highest average' : ''}`
            : '',
        );
    let third = card('Average', exact ? (s?.avg ?? null) : mean(known), over);
    if (demand) {
      const why = isSiteSrc(plant, view.src) ? 'not set' : 'whole site only';
      third = card(
        'Contract MDI',
        contractMdi,
        contractMdi === null ? why : 'from settings',
        'kW',
        0,
      );
    }
    cards = [current, highest, third];
    if (power)
      cards.push(
        card(
          'Energy used',
          used?.total ?? null,
          used?.partial ? 'some readings are missing' : over,
          'kWh',
          0,
        ),
      );
  }

  return (
    <dl className="ts-stats">
      {cards.map((c) => (
        <div key={c.label} className="ts-stat">
          <dt>{c.label}</dt>
          <dd className="v">
            {fmtNum(c.value, c.dp)} {c.value !== null && c.unit && <small>{c.unit}</small>}
          </dd>
          <dd className="s">{c.sub}</dd>
        </div>
      ))}
    </dl>
  );
}
