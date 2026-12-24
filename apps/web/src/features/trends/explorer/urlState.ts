import type { PeriodCut } from '@qtech-ems/contracts';
import { parseAlarmLink, parseLegacyQuery, QTY, type TrendPeriodId } from '../v2/model';
import { findPreset } from './model';

/**
 * Everything the Trends explorer shows lives in the URL (T-1): the selected meters or site, the preset, the ticked
 * parameters and the range. The page reads this on every render and writes it back with setSearchParams, so a link,
 * a reload and the Back button all reproduce the view.
 *
 *   /trends/<site-load|demand-mdi|energy-meter|new>?n=<ids>&p=<preset>&t=<tags>&r=<range>[&retired=1]
 *   alarm window:  ?from=<ms>&to=<ms>&mark=<setpoint>&start=<ms>&end=<ms>   (r=window)
 *   old links:     /trends/power (meters, qty, at, from, to) and /trends/energy (meters, metric, preset, from, to)
 *   saved trend:   ?doc=<library id> (Edit in builder)
 */

/** Routes of the explorer and the site preset each one opens on. */
export const ROUTE_PRESET: Readonly<Record<string, string | null>> = {
  'site-load': 'site-load',
  'demand-mdi': 'demand-mdi',
  'energy-meter': 'energy-meter',
  new: null,
};

/** The path a state belongs to: a site preset has its own route, everything else is `/trends/new`. */
export const pathForPreset = (preset: string | null): string =>
  preset === 'site-load' || preset === 'demand-mdi' || preset === 'energy-meter'
    ? `/trends/${preset}`
    : '/trends/new';

export const RANGE_IDS: readonly TrendPeriodId[] = [
  'last_24h',
  'last_7d',
  'last_30d',
  'today',
  'yesterday',
  'this_month',
  'window',
];

export interface ExplorerState {
  /** Tree selection ids (node ids, `unassigned:<device>`); empty = the site node. */
  sel: string[];
  /** Device ids of an old `meters=` link, mapped to the tree once the hierarchy has loaded. */
  legacyMeters: string[];
  preset: string | null;
  /** Ticked tag keys; null = whatever the preset ticks. */
  tags: string[] | null;
  range: TrendPeriodId;
  win: { from: number; to: number } | null;
  /** Setpoint line and shaded alarm band of an alarm link. */
  mark: number | null;
  band: { from: number; to: number } | null;
  /** Library id of a saved trend opened for editing. */
  doc: string | null;
  showRetired: boolean;
  /** Parts of an old link that were not applied. */
  notes: string[];
}

const list = (v: string | null): string[] =>
  v
    ? [
        ...new Set(
          v
            .split(',')
            .map((x) => x.trim())
            .filter(Boolean),
        ),
      ]
    : [];

/** Reads the explorer state of a location. Every part is validated on its own; junk is dropped, never thrown. */
export function parseExplorerUrl(
  pathname: string,
  search: string | URLSearchParams,
  cut?: PeriodCut,
): ExplorerState {
  const q = typeof search === 'string' ? new URLSearchParams(search) : search;
  const id = pathname.replace(/\/+$/, '').split('/').pop() ?? 'new';
  const energyRoute = id === 'energy-meter';
  const legacy = parseLegacyQuery(energyRoute ? 'energy' : 'power', q, Date.now(), cut);
  const alarm = parseAlarmLink(q);
  const notes = [...legacy.notes];

  // preset: the query wins over the route
  const asked = q.get('p');
  const routePreset = Object.hasOwn(ROUTE_PRESET, id) ? ROUTE_PRESET[id]! : null;
  const preset = asked && findPreset(asked) ? asked : routePreset;

  // tags: `t`, else the quantity of an old power link
  let tags: string[] | null = null;
  if (q.has('t')) tags = list(q.get('t')).filter((k) => /^[~A-Za-z0-9_.-]{1,64}$/.test(k));
  else if (legacy.qty && QTY[legacy.qty] && legacy.qty !== 'kwh') tags = [QTY[legacy.qty]!.tag];

  // window: an alarm link (epoch ms) or an old power link (ISO / at); r=window needs one
  const win = alarm.window ?? legacy.window;
  const asRange = q.get('r');
  let range: TrendPeriodId;
  if (asRange && (RANGE_IDS as readonly string[]).includes(asRange)) {
    range = asRange as TrendPeriodId;
    if (range === 'window' && !win) range = 'last_24h';
  } else range = win ? 'window' : (legacy.period ?? defaultRange(preset));

  return {
    sel: list(q.get('n')),
    legacyMeters: energyRoute ? [] : legacy.meters,
    preset,
    tags,
    range,
    win: range === 'window' ? win : null,
    mark: alarm.mark,
    band: range === 'window' ? alarm.band : null,
    doc: q.get('doc'),
    showRetired: q.get('retired') === '1',
    notes,
  };
}

/** The range a link without `r` shows: Energy by Meter is a week, everything else a day. */
const defaultRange = (preset: string | null): TrendPeriodId =>
  preset === 'energy-meter' ? 'last_7d' : 'last_24h';

/** Keys the explorer owns in the query string (the old-link keys are dropped on the first change). */
const OWNED = [
  'n',
  'p',
  't',
  'r',
  'retired',
  'from',
  'to',
  'mark',
  'start',
  'end',
  'meters',
  'qty',
  'at',
  'metric',
  'preset',
] as const;

/**
 * The query string of a state. `base` carries the keys the explorer does not own (kept as they are). A site-only
 * selection, a preset that is the route's own and default ranges write nothing, so the URLs stay short.
 */
export function buildExplorerSearch(
  s: Pick<
    ExplorerState,
    'sel' | 'preset' | 'tags' | 'range' | 'win' | 'mark' | 'band' | 'showRetired' | 'doc'
  >,
  base: URLSearchParams = new URLSearchParams(),
  routePreset: string | null = null,
): URLSearchParams {
  const out = new URLSearchParams(base);
  for (const k of OWNED) out.delete(k);
  if (s.sel.length) out.set('n', s.sel.join(','));
  if (s.preset && s.preset !== routePreset) out.set('p', s.preset);
  if (s.tags) out.set('t', s.tags.join(','));
  if (s.range !== defaultRange(s.preset)) out.set('r', s.range);
  if (s.range === 'window' && s.win) {
    out.set('from', String(Math.round(s.win.from)));
    out.set('to', String(Math.round(s.win.to)));
    if (s.mark !== null) out.set('mark', String(s.mark));
    if (s.band) {
      out.set('start', String(Math.round(s.band.from)));
      out.set('end', String(Math.round(s.band.to)));
    }
  }
  if (s.showRetired) out.set('retired', '1');
  if (s.doc) out.set('doc', s.doc);
  return out;
}
