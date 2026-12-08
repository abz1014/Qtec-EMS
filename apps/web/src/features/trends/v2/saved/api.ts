import {
  PERIOD_PRESETS,
  resolvePeriod,
  TREND_SCHEMA_VERSION,
  TrendDocSchema,
  type HierarchyResponse,
  type PeriodPreset,
  type TrendDoc,
} from '@qtech-ems/contracts';
import { resolveSources } from '@/shared/hierarchy/resolveSources';
import {
  BUILDER_MAX_SERIES,
  hourCeil,
  QTY,
  qtyOfTag,
  trendRange,
  type TrendPeriodId,
  type TrendRange,
} from '../model';

/**
 * Saved trends (T5): conversion between the builder's state and a stored `TrendDoc` (kind `trend`), and the
 * resolution of a stored doc's sources against the hierarchy. Pure, so it is unit tested without a browser.
 */

/** What the builder holds for a plotted trend. A custom window is epoch ms; the doc stores ISO text. */
export interface BuilderState {
  /** Meter device ids, in selection order. */
  sel: string[];
  /** Quantity key of `QTY`. */
  qty: string;
  period: TrendPeriodId;
  /** Epoch ms; only for `period: 'window'`. */
  win: { from: number; to: number } | null;
}

/** Periods the builder can show, which is also what it can load back from a saved doc. */
const BUILDER_PERIODS: readonly TrendPeriodId[] = [
  'last_24h',
  'last_7d',
  'last_30d',
  'today',
  'yesterday',
  'this_month',
  'window',
];
/** Periods whose end is "now": a saved trend of one of these follows the live reading. */
const LIVE_PERIODS: readonly TrendPeriodId[] = ['last_24h', 'today'];

/** Epoch ms as an ISO datetime with the site offset (`2026-12-03T21:16:29.123+05:00`); the milliseconds are kept. */
export function siteIso(ms: number): string {
  return `${new Date(ms + 5 * 3_600_000).toISOString().slice(0, 23)}+05:00`;
}

/**
 * The `TrendDoc` of a plotted builder state: one device series per meter on the left axis. A custom window is
 * stored as `period: 'window'` plus ISO datetimes with the site offset; `this_month` stays a live preset.
 * Null when there is nothing to save (no meter, or a window period without a window).
 */
export function builderToDoc(s: BuilderState): TrendDoc | null {
  const q = QTY[s.qty];
  if (!q || s.sel.length === 0) return null;
  if (s.period === 'window' && !s.win) return null;
  const doc = {
    schemaVersion: TREND_SCHEMA_VERSION,
    series: [...new Set(s.sel)]
      .slice(0, BUILDER_MAX_SERIES)
      .map((id) => ({ source: { kind: 'device' as const, id }, tagKey: q.tag })),
    period: s.period,
    ...(s.period === 'window' && s.win
      ? { window: { from: siteIso(s.win.from), to: siteIso(s.win.to) } }
      : {}),
    live: LIVE_PERIODS.includes(s.period) && q.live,
  };
  const r = TrendDocSchema.safeParse(doc);
  return r.success ? r.data : null;
}

/**
 * The builder state of a stored doc, or null when the builder cannot show it without losing something (node
 * sources, mixed or unknown tags, right axis, styles, axis titles, labels, compare, or a period the builder does
 * not offer). Such a doc is still shown by the viewer; only "Edit in builder" is withheld.
 */
export function docToBuilder(doc: TrendDoc): BuilderState | null {
  const tag = doc.series[0]?.tagKey;
  const qty = tag ? qtyOfTag(tag) : null;
  if (!qty) return null;
  const plain = doc.series.every(
    (s) =>
      s.source.kind === 'device' &&
      s.tagKey === tag &&
      s.axis === 'left' &&
      s.style === 'line' &&
      s.label === undefined,
  );
  if (!plain || doc.compare !== 'none' || doc.showQuality) return null;
  if (doc.yAxes.left !== undefined || doc.yAxes.right !== undefined) return null;
  if (doc.series.length > BUILDER_MAX_SERIES) return null;
  if (!BUILDER_PERIODS.includes(doc.period as TrendPeriodId)) return null;
  const win = doc.window
    ? { from: Date.parse(doc.window.from), to: Date.parse(doc.window.to) }
    : null;
  return {
    sel: doc.series.map((s) => s.source.id),
    qty,
    period: doc.period as TrendPeriodId,
    win: doc.period === 'window' ? win : null,
  };
}

/**
 * Range of a stored doc's period at `now`. The periods of the builder use `trendRange`; any other preset runs
 * from the start of its period to the next full hour (or its end when that is earlier). Never reaches past
 * the next full hour, as `trendRange` does not.
 */
export function savedRange(
  period: TrendDoc['period'],
  now: number,
  win: { from: number; to: number } | null,
): TrendRange {
  if (BUILDER_PERIODS.includes(period as TrendPeriodId) && (period !== 'window' || win))
    return trendRange(period as TrendPeriodId, now, win);
  const preset: PeriodPreset = (PERIOD_PRESETS as readonly string[]).includes(period)
    ? (period as PeriodPreset)
    : 'last_24h';
  const p = resolvePeriod(preset, now).current;
  const to = Math.min(p.to, hourCeil(now));
  const live = now >= p.from && now < p.to;
  return { id: 'window', from: p.from, to, live, shownTo: live ? now : to };
}

/** One series of a stored doc after its source was resolved to a device that is read. */
export interface ResolvedSeries {
  /** Index in the doc's series list. */
  index: number;
  deviceId: string;
  tagKey: string;
  axis: 'left' | 'right';
  /** The doc's label, else the meter or node name. */
  name: string;
}

export interface ResolvedDoc {
  series: ResolvedSeries[];
  /** A visible note per series that was left out (retired, removed, or a node without a total meter). */
  dropped: string[];
}

/**
 * Resolves the sources of a doc against the hierarchy with the shared resolver (`resolveSources`). A device source
 * is read as it is; a node source is read through its total meter (ancestor wins, children are never added
 * to it). Retired and removed devices, and a node with no total meter, are dropped with a note; a retired
 * device is never counted. Nothing is summed here: every series is one meter.
 */
export function resolveDoc(doc: TrendDoc, h: HierarchyResponse): ResolvedDoc {
  const retired = new Set(h.retired.map((r) => r.id));
  const names = new Map<string, string>();
  for (const n of h.nodes) if (n.kind === 'meter' && n.deviceId) names.set(n.deviceId, n.name);
  for (const d of [...h.unassigned, ...h.retired]) if (!names.has(d.id)) names.set(d.id, d.name);
  const series: ResolvedSeries[] = [];
  const dropped: string[] = [];
  doc.series.forEach((s, index) => {
    const base = { index, tagKey: s.tagKey, axis: s.axis };
    if (s.source.kind === 'device') {
      const id = s.source.id;
      const name = s.label ?? names.get(id) ?? id;
      if (retired.has(id)) dropped.push(`${name}: retired meter, not shown.`);
      else if (!names.has(id)) dropped.push(`${name}: this meter no longer exists.`);
      else series.push({ ...base, deviceId: id, name });
      return;
    }
    const r = resolveSources([s.source.id], h)[0]!;
    const name = s.label ?? r.label;
    if (r.mode === 'unknown') dropped.push(`${name}: this node no longer exists.`);
    else if ((r.mode === 'total' || r.mode === 'device') && r.deviceIds.length === 1)
      series.push({ ...base, deviceId: r.deviceIds[0]!, name });
    else dropped.push(`${name}: no total meter, so it cannot be drawn as one line.`);
  });
  return { series, dropped };
}
