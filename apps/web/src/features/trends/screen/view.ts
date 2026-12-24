/**
 * What the Trends screen shows (design D), and how it lives in the URL. Pure (no React, no fetching), so the chart
 * screen can be opened by anything that can build a view: a link, a saved trend, or a question card.
 */
import {
  PERIOD_LABELS,
  PERIOD_PRESETS,
  resolvePeriod,
  siteMidnight,
  siteParts,
  toSiteIsoMs,
  TREND_SCHEMA_VERSION,
  TrendDocSchema,
  type PeriodCut,
  type PeriodPreset,
  type TrendDoc,
} from '@qtech-ems/contracts';
import {
  fmtDateShort,
  fmtTime,
  hourCeil,
  parseAlarmLink,
  parseLegacyQuery,
  trendRange,
  type TrendPeriodId,
} from '../v2/model';
import { fromExplorerLink, isExplorerLink, QUANTITY_OF_TAG } from './explorerLink';

const HOUR = 3_600_000;

/* ---------- quantities ---------- */

export type QuantityId = 'power' | 'demand' | 'energy' | 'pf' | 'voltage' | 'current' | 'frequency';

export interface Quantity {
  id: QuantityId;
  label: string;
  unit: string;
  /** Text at the right of the menu row. */
  hint: string;
  dp: number;
}

/** The "Show" menu, in order. */
export const QUANTITIES: readonly Quantity[] = [
  { id: 'power', label: 'Power', unit: 'kW', hint: 'kW', dp: 0 },
  { id: 'demand', label: 'Demand vs MDI', unit: 'kW', hint: 'kW, hourly peak', dp: 0 },
  { id: 'energy', label: 'Energy used', unit: 'kWh', hint: 'kWh', dp: 0 },
  { id: 'pf', label: 'Power factor', unit: '', hint: '', dp: 2 },
  { id: 'voltage', label: 'Voltage', unit: 'V', hint: 'V', dp: 1 },
  { id: 'current', label: 'Current', unit: 'A', hint: 'A', dp: 0 },
  { id: 'frequency', label: 'Frequency', unit: 'Hz', hint: 'Hz', dp: 2 },
];
export const quantityOf = (q: string): Quantity | undefined => QUANTITIES.find((x) => x.id === q);

/* ---------- places ---------- */

/** `for` of the whole site. */
export const SITE = '';
/** `for` of a compared line that follows the first line's place. */
export const SAME = '=';
/** `for` of Energy used split over the site's metered parts (the Energy by Meter question). */
export const EACH = '@each';

/* ---------- periods ---------- */

export type Period = TrendPeriodId | PeriodPreset | 'this_week' | 'last_night';

/** The "over" menu, in order. `window` is "Pick dates". */
export const PERIODS: ReadonlyArray<readonly [Period, string]> = [
  ['today', 'Today'],
  ['last_24h', 'Last 24 hours'],
  ['yesterday', 'Yesterday'],
  ['last_night', 'Last night (22:00 to 06:00)'],
  ['this_week', 'This week'],
  ['this_month', 'This month'],
  ['last_7d', 'Last 7 days'],
  ['last_30d', 'Last 30 days'],
];

const SENTENCE: Partial<Record<string, string>> = {
  today: 'today',
  last_24h: 'the last 24 hours',
  yesterday: 'yesterday',
  last_night: 'last night',
  this_week: 'this week',
  this_month: 'this month',
  last_7d: 'the last 7 days',
  last_30d: 'the last 30 days',
};

/** The words after "over". */
export function periodWords(period: Period, win: Window | null): string {
  if (period === 'window' && win)
    return `${fmtDateShort(win.from)} ${fmtTime(win.from)} to ${fmtDateShort(win.to)} ${fmtTime(win.to)}`;
  return SENTENCE[period] ?? PERIOD_LABELS[period as PeriodPreset] ?? String(period);
}

export interface Window {
  from: number;
  to: number;
}

export interface Range {
  from: number;
  /** Exclusive: the axis end. */
  to: number;
  /** The range includes "now". */
  live: boolean;
  /** Last instant with data: now for a running period, else `to`. */
  shownTo: number;
}

/** 22:00 to 06:00 of the latest night that has ended. */
export function lastNight(now: number): Window {
  const p = siteParts(now);
  let end = siteMidnight(p.y, p.m, p.d) + 6 * HOUR;
  if (end > now) end -= 24 * HOUR;
  return { from: end - 8 * HOUR, to: end };
}

/** The range of a period at `now`; day, week and month cuts follow the production day where the other pickers do. */
export function rangeOf(period: Period, now: number, win: Window | null, cut?: PeriodCut): Range {
  if (period === 'window' && win) return { ...win, live: false, shownTo: win.to };
  if (period === 'last_night') {
    const n = lastNight(now);
    return { ...n, live: false, shownTo: n.to };
  }
  if (
    period === 'today' ||
    period === 'yesterday' ||
    period === 'this_month' ||
    period === 'last_24h' ||
    period === 'last_7d' ||
    period === 'last_30d'
  )
    return trendRange(period, now, null, cut);
  const preset: PeriodPreset = (PERIOD_PRESETS as readonly string[]).includes(period)
    ? (period as PeriodPreset)
    : 'last_24h';
  const p = resolvePeriod(preset, now, 'none', cut).current;
  const to = Math.min(p.to, hourCeil(now));
  const live = now >= p.from && now < p.to;
  return { from: p.from, to, live, shownTo: live ? now : to };
}

/* ---------- earlier periods ---------- */

export type Ago = '1d' | '1w';
export const AGO: Readonly<Record<Ago, { ms: number; label: string }>> = {
  '1d': { ms: 24 * HOUR, label: 'a day earlier' },
  '1w': { ms: 7 * 24 * HOUR, label: 'a week earlier' },
};

/* ---------- view ---------- */

export interface Line {
  /** `''` whole site, a hierarchy node id, `dev:<deviceId>`, or `=`: the place of the first line. */
  src: string;
  /** A quantity id, a raw tag key (saved trends may name any tag), or `''`: what the first line shows. */
  q: string;
}

export interface View {
  src: string;
  q: string;
  /** Lines added with "+ Compare". */
  more: Line[];
  ago: Ago[];
  period: Period;
  win: Window | null;
  phases: boolean;
  thd: boolean;
  reactive: boolean;
  /** Shaded lowest-to-highest band behind the first line. */
  band: boolean;
  /** Everything on the left scale even when units differ. */
  oneAxis: boolean;
  /** Nominal 230 V and the +/- 10 % lines (the Site Voltages L-N trend). */
  ref: boolean;
  /** Energy bars per hour or per day; null picks by the length of the range. */
  grain: 'hour' | 'day' | null;
  live: boolean;
  /** Setpoint line and alarm span of an alarm link. */
  mark: number | null;
  alarm: Window | null;
  /** Energy by Meter narrowed to the bars holding these devices (an old `meters=` link). */
  only: string[];
  /** Library id of the saved trend being looked at or changed. */
  doc: string | null;
  /** An explorer link: if none of what it names can be read, the whole site is shown instead. */
  fallback: boolean;
  notes: string[];
}

export const BASE_VIEW: View = {
  src: SITE,
  q: 'power',
  more: [],
  ago: [],
  period: 'last_24h',
  win: null,
  phases: false,
  thd: false,
  reactive: false,
  band: false,
  oneAxis: false,
  ref: false,
  grain: null,
  live: true,
  mark: null,
  alarm: null,
  only: [],
  doc: null,
  fallback: false,
  notes: [],
};

/** The ready-made questions: each is a route of the Trends tab. */
export const ROUTES: Readonly<Record<string, { title: string; view: Partial<View> }>> = {
  'site-load': { title: 'Site Load', view: {} },
  'site-voltage': { title: 'Site Voltages L-N', view: { q: 'voltage', phases: true, ref: true } },
  'current-phase': { title: 'Current per Phase', view: { q: 'current', phases: true } },
  'pf-reactive': {
    title: 'PF & Reactive',
    view: { q: 'pf', more: [{ src: SAME, q: 'q_total' }] },
  },
  'demand-mdi': { title: 'Demand vs MDI', view: { q: 'demand' } },
  'energy-meter': { title: 'Energy by Meter', view: { q: 'energy', src: EACH, period: 'last_7d' } },
  new: { title: 'New trend', view: {} },
};

export const routeIdOf = (pathname: string): string => {
  const id = pathname.replace(/\/+$/, '').split('/').pop() ?? 'new';
  return Object.hasOwn(ROUTES, id) ? id : 'new';
};
export const routeView = (routeId: string): View => ({
  ...BASE_VIEW,
  ...(ROUTES[routeId] ?? ROUTES.new!).view,
});

const OPTS = ['phases', 'thd', 'reactive', 'band', 'oneAxis', 'ref'] as const;
const KNOWN_PERIODS: readonly string[] = [
  ...PERIOD_PRESETS,
  ...PERIODS.map(([id]) => id),
  'window',
];
const ID = /^(@each|(dev:)?[A-Za-z0-9_.:-]{1,64})?$/;
const TAG = /^~?[A-Za-z0-9_.-]{1,64}$/;

const list = (v: string | null): string[] =>
  v
    ? v
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean)
    : [];

/** The keys of the query that describe a view (a `ui` or `fixture` flag is not one). */
const VIEW_KEYS = [
  'for',
  'q',
  'add',
  'ago',
  'r',
  'opt',
  'grain',
  'live',
  'only',
  'from',
  'to',
  'mark',
  'start',
  'end',
  'at',
  'meters',
  'qty',
  'metric',
  'preset',
  'n',
  'p',
  't',
  'retired',
  'fb',
] as const;

export const hasViewParams = (search: string | URLSearchParams): boolean => {
  const q = new URLSearchParams(search);
  return VIEW_KEYS.some((k) => q.has(k));
};

/**
 * The view of a location. Every part is read on its own and junk is dropped, never thrown. Old links keep working:
 * `meters`, `qty`, `at`, `from`, `to`, `metric`, `preset` and the alarm window (`from`, `to`, `mark`).
 */
export function parseView(pathname: string, search: string | URLSearchParams): View {
  const q = new URLSearchParams(search);
  const routeId = routeIdOf(pathname);
  const base = routeView(routeId);
  const energyLink = routeId === 'energy-meter';
  const legacy = parseLegacyQuery(energyLink ? 'energy' : 'power', q, Date.now());
  const alarm = parseAlarmLink(q);
  const v: View = { ...base, notes: [...legacy.notes], doc: q.get('doc') };

  if (legacy.qty) {
    const map: Record<string, QuantityId> = {
      kw: 'power',
      vln: 'voltage',
      i: 'current',
      pf: 'pf',
      hz: 'frequency',
      kwh: 'energy',
    };
    v.q = map[legacy.qty] ?? v.q;
  }
  if (legacy.meters.length > 0) {
    if (energyLink) v.only = legacy.meters;
    else {
      v.src = `dev:${legacy.meters[0]}`;
      v.more = legacy.meters.slice(1).map((d) => ({ src: `dev:${d}`, q: '' }));
    }
  }

  if (isExplorerLink(q)) Object.assign(v, fromExplorerLink(q, v));
  if (q.has('fb')) v.fallback = true;

  const src = q.get('for');
  if (src !== null && ID.test(src)) v.src = src;
  const quantity = q.get('q');
  if (quantity && TAG.test(quantity)) v.q = quantity;
  if (q.has('add'))
    v.more = list(q.get('add')).flatMap((entry) => {
      const at = entry.lastIndexOf('|');
      const s = entry.slice(0, at);
      const t = entry.slice(at + 1);
      const srcOk = s === SAME || (ID.test(s) && s !== EACH);
      return at >= 0 && srcOk && (t === '' || TAG.test(t)) ? [{ src: s, q: t }] : [];
    });
  if (q.has('ago'))
    v.ago = [...new Set(list(q.get('ago')))].filter((a): a is Ago => Object.hasOwn(AGO, a));
  if (q.has('opt')) {
    const on = list(q.get('opt'));
    for (const k of OPTS) v[k] = on.includes(k);
  }
  const grain = q.get('grain');
  if (grain === 'hour' || grain === 'day') v.grain = grain;
  if (q.get('live') === '0') v.live = false;
  if (q.has('only')) v.only = list(q.get('only'));

  const win = alarm.window ?? legacy.window;
  const asked = q.get('r');
  if (asked && KNOWN_PERIODS.includes(asked)) v.period = asked as Period;
  else if (win) v.period = 'window';
  else if (legacy.period) v.period = legacy.period;
  if (v.period === 'window' && !win) v.period = base.period;
  v.win = v.period === 'window' ? win : null;
  v.mark = alarm.mark;
  v.alarm = v.period === 'window' ? alarm.band : null;
  return v;
}

const sameLines = (a: readonly Line[], b: readonly Line[]) =>
  a.length === b.length && a.every((x, i) => x.src === b[i]!.src && x.q === b[i]!.q);

/** The query of a view on a route: only what differs from the route's own question is written. */
export function viewSearch(
  v: View,
  routeId: string,
  keep: URLSearchParams = new URLSearchParams(),
): URLSearchParams {
  const base = routeView(routeId);
  const out = new URLSearchParams(keep);
  for (const k of [...VIEW_KEYS, 'doc']) out.delete(k);
  if (v.src !== base.src) out.set('for', v.src);
  if (v.q !== base.q) out.set('q', v.q);
  if (!sameLines(v.more, base.more)) out.set('add', v.more.map((l) => `${l.src}|${l.q}`).join(','));
  if (v.ago.length) out.set('ago', v.ago.join(','));
  if (v.period !== base.period) out.set('r', v.period);
  if (v.period === 'window' && v.win) {
    out.set('from', String(Math.round(v.win.from)));
    out.set('to', String(Math.round(v.win.to)));
    if (v.mark !== null) out.set('mark', String(v.mark));
    if (v.alarm) {
      out.set('start', String(Math.round(v.alarm.from)));
      out.set('end', String(Math.round(v.alarm.to)));
    }
  } else if (v.mark !== null) out.set('mark', String(v.mark));
  if (OPTS.some((k) => v[k] !== base[k])) out.set('opt', OPTS.filter((k) => v[k]).join(','));
  if (v.grain) out.set('grain', v.grain);
  if (!v.live) out.set('live', '0');
  if (v.only.length) out.set('only', v.only.join(','));
  if (v.fallback) out.set('fb', '1');
  if (v.doc) out.set('doc', v.doc);
  return out;
}

/** Whether the question itself (what and where) is still the route's: if not, the view belongs on `/trends/new`. */
export function isRouteQuestion(v: View, routeId: string): boolean {
  const base = routeView(routeId);
  return v.src === base.src && v.q === base.q && sameLines(v.more, base.more) && v.ago.length === 0;
}

/* ---------- saved trends ---------- */

/** One plotted line as a saved series. */
export interface DocSeries {
  source: { kind: 'device' | 'node'; id: string };
  tagKey: string;
  axis: 'left' | 'right';
}

/**
 * The stored form of what is on screen: the plotted series (so anything that reads a `TrendDoc` can draw it), the
 * period, and `view`, the query that brings back the sentence and its options exactly.
 */
export function viewToDoc(v: View, series: readonly DocSeries[], cut?: PeriodCut): TrendDoc | null {
  if (series.length === 0) return null;
  const win = v.period === 'window' ? v.win : null;
  const night = v.period === 'last_night' ? rangeOf('last_night', Date.now(), null, cut) : null;
  const span = win ?? night;
  const period = span ? 'window' : v.period;
  if (period === 'window' && !span) return null;
  const view = viewSearch({ ...v, doc: null, notes: [] }, 'new').toString();
  const doc = {
    schemaVersion: TREND_SCHEMA_VERSION,
    series: series.slice(0, 12),
    period,
    ...(span ? { window: { from: toSiteIsoMs(span.from), to: toSiteIsoMs(span.to) } } : {}),
    live: !span && v.live && v.q !== 'energy' && v.period !== 'yesterday',
    view,
  };
  const r = TrendDocSchema.safeParse(doc);
  return r.success ? r.data : null;
}

export interface DocOpened {
  view: View;
  /** What of the stored trend this screen does not draw. */
  notes: string[];
}

/** The view of a stored trend. `rootId` is the site node, which is written as the whole site. */
export function docToView(doc: TrendDoc, rootId: string | null, id: string): DocOpened {
  const notes: string[] = [];
  const styles = [...new Set(doc.series.map((s) => s.style).filter((x) => x !== 'line'))];
  if (styles.length)
    notes.push(
      `Series style ${styles.join(' and ')} is not drawn here: every series is a plain line.`,
    );
  if (doc.showQuality) notes.push('Data quality marks are not drawn here.');
  if (doc.compare !== 'none')
    notes.push('This trend compares with the previous period; only the current period is drawn.');
  if (
    [
      'today_over_yesterday',
      'week_over_week',
      'this_week_over_last',
      'last_12m_over_prev',
    ].includes(doc.period)
  )
    notes.push('This period is a comparison; only its current period is drawn.');
  const win = doc.window
    ? { from: Date.parse(doc.window.from), to: Date.parse(doc.window.to) }
    : null;

  if (doc.view !== undefined) {
    const view = parseView('/trends/new', doc.view);
    // a saved window is the doc's own; "last night" stays the latest night, as it was saved
    return { view: { ...view, doc: id }, notes };
  }

  const lines: Line[] = doc.series.map((s) => ({
    src:
      s.source.kind === 'device'
        ? `dev:${s.source.id}`
        : s.source.id === rootId
          ? SITE
          : s.source.id,
    q: QUANTITY_OF_TAG[s.tagKey] ?? s.tagKey,
  }));
  const [first, ...more] = lines;
  const period = doc.period as Period;
  return {
    view: {
      ...BASE_VIEW,
      src: first!.src,
      q: first!.q,
      more,
      period,
      win: period === 'window' ? win : null,
      live: doc.live || period !== 'window',
      doc: id,
    },
    notes,
  };
}
