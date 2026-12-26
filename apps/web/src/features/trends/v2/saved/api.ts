import {
  PERIOD_PRESETS,
  resolvePeriod,
  tagLabel,
  toSiteIsoMs,
  TREND_SCHEMA_VERSION,
  TrendDocSchema,
  type HierarchyResponse,
  type PeriodCut,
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
import { NO_SINGLE_LINE } from '../batch';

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
const LIVE_PERIODS: readonly TrendPeriodId[] = ['last_24h', 'today', 'this_month'];

/** Epoch ms as an ISO datetime with the site offset (`2026-12-03T21:16:29.123+05:00`); the milliseconds are kept. */
export const siteIso = (ms: number): string => toSiteIsoMs(ms);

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
  cut?: PeriodCut,
): TrendRange {
  if (BUILDER_PERIODS.includes(period as TrendPeriodId) && (period !== 'window' || win))
    return trendRange(period as TrendPeriodId, now, win, cut);
  const preset: PeriodPreset = (PERIOD_PRESETS as readonly string[]).includes(period)
    ? (period as PeriodPreset)
    : 'last_24h';
  const p = resolvePeriod(preset, now, 'none', cut).current;
  const to = Math.min(p.to, hourCeil(now));
  const live = now >= p.from && now < p.to;
  return { id: 'window', from: p.from, to, live, shownTo: live ? now : to };
}

/** One series of a stored doc after its source was resolved. */
export interface ResolvedSeries {
  /** Index in the doc's series list. */
  index: number;
  /** The meter that is read (kWh path), or null when the server resolves the source (`param`). */
  deviceId: string | null;
  tagKey: string;
  axis: 'left' | 'right';
  /** The doc's label, else the meter or node name. */
  name: string;
  /** `series=` entry of the `/trends` call: `dev:<id>:<tag>:<axis>` or `node:<id>:<tag>:<axis>`. */
  param: string;
}

export interface ResolvedDoc {
  series: ResolvedSeries[];
  /** A visible note per series that was left out (retired, removed, or a node without a total meter). */
  dropped: string[];
}

const retiredIds = (h: HierarchyResponse) => new Set(h.retired.map((r) => r.id));

/** The node's own total meter is retired, so nothing is left to read (a retired meter is never counted). */
function totalRetired(h: HierarchyResponse, nodeId: string): boolean {
  const retired = retiredIds(h);
  return h.nodes.some(
    (n) =>
      n.parentId === nodeId &&
      n.kind === 'meter' &&
      n.isTotal &&
      n.deviceId !== null &&
      retired.has(n.deviceId),
  );
}

const names = (h: HierarchyResponse) => {
  const m = new Map<string, string>();
  for (const n of h.nodes) if (n.kind === 'meter' && n.deviceId) m.set(n.deviceId, n.name);
  for (const d of [...h.unassigned, ...h.retired]) if (!m.has(d.id)) m.set(d.id, d.name);
  return m;
};

const RETIRED_NOTE = 'retired meter, not shown.';
const GONE_NOTE = 'no longer exists.';

/**
 * The series of a doc for the `/trends` batch call. The server resolves a node source (`node:<id>:<tag>`) to the
 * node's total meter, the one resolver the system trends use too; here only what the hierarchy already says is
 * dropped before the call: a retired device, a retired meter node and a device or node that was removed. Each
 * gets a visible note, and a retired meter is never read or counted. Nothing is summed: every series is one line.
 */
export function planBatch(doc: TrendDoc, h: HierarchyResponse): ResolvedDoc {
  const retired = retiredIds(h);
  const known = names(h);
  const byId = new Map(h.nodes.map((n) => [n.id, n]));
  const series: ResolvedSeries[] = [];
  const dropped: string[] = [];
  doc.series.forEach((s, index) => {
    const base = { index, tagKey: s.tagKey, axis: s.axis, deviceId: null };
    const entry = (kind: 'dev' | 'node', id: string) => `${kind}:${id}:${s.tagKey}:${s.axis}`;
    if (s.source.kind === 'device') {
      const id = s.source.id;
      const name = s.label ?? known.get(id) ?? id;
      if (retired.has(id)) dropped.push(`${name}: ${RETIRED_NOTE}`);
      else if (!known.has(id)) dropped.push(`${name}: this meter ${GONE_NOTE}`);
      else series.push({ ...base, deviceId: id, name, param: entry('dev', id) });
      return;
    }
    const node = byId.get(s.source.id);
    const name = s.label ?? node?.name ?? s.source.id;
    if (!node) dropped.push(`${name}: this node ${GONE_NOTE}`);
    else if (node.kind === 'meter' && node.deviceId && retired.has(node.deviceId))
      dropped.push(`${name}: ${RETIRED_NOTE}`);
    else series.push({ ...base, name, param: entry('node', node.id) });
  });
  return { series, dropped };
}

/** Notes for the series the server could not read (`error` per series of the batch response). */
export function batchNotes(
  plan: readonly ResolvedSeries[],
  doc: TrendDoc,
  errors: ReadonlyArray<
    | 'not_found'
    | 'no_total_meter'
    | 'several_main_meters'
    | 'no_single_main_meter'
    | 'main_meter_off'
    | null
  >,
  h: HierarchyResponse,
): string[] {
  const out: string[] = [];
  // a switched-off main meter is said once per name, with all its quantities
  const off = new Map<string, string[]>();
  plan.forEach((p, k) => {
    const e = errors[k];
    if (!e) return;
    const src = doc.series[p.index]!.source;
    if (e === 'not_found') out.push(`${p.name}: not found.`);
    else if (e === 'main_meter_off')
      off.set(p.name, [...(off.get(p.name) ?? []), tagLabel(p.tagKey)]);
    else if (NO_SINGLE_LINE[e]) out.push(`${p.name}, ${tagLabel(p.tagKey)}: ${NO_SINGLE_LINE[e]}`);
    else if (src.kind === 'node' && totalRetired(h, src.id))
      out.push(`${p.name}: its total meter is retired, so it is not shown.`);
    else out.push(`${p.name}: no total meter, so it cannot be drawn as one line.`);
  });
  for (const [name, quantities] of off) {
    const last = quantities.pop()!;
    const all = quantities.length > 0 ? `${quantities.join(', ')} and ${last}` : last;
    out.push(`${name}, ${all}: ${NO_SINGLE_LINE.main_meter_off}`);
  }
  return out;
}

/** Whether a doc mixes the energy counter (kWh) with other quantities, which one chart cannot draw. */
export function mixesKwh(doc: TrendDoc): boolean {
  const kwh = doc.series.filter((s) => s.tagKey === 'e_act_del').length;
  return kwh > 0 && kwh < doc.series.length;
}

/**
 * Resolves the sources of a kWh doc client side (the energy API reads devices, not nodes) with the shared
 * resolver: a node is read through its total meter (ancestor wins, children never added to it). Retired and
 * removed devices, a retired meter node, and a node with no total meter are dropped with a note.
 */
export function resolveDoc(doc: TrendDoc, h: HierarchyResponse): ResolvedDoc {
  const retired = retiredIds(h);
  const known = names(h);
  const series: ResolvedSeries[] = [];
  const dropped: string[] = [];
  doc.series.forEach((s, index) => {
    const base = { index, tagKey: s.tagKey, axis: s.axis, param: '' };
    if (s.source.kind === 'device') {
      const id = s.source.id;
      const name = s.label ?? known.get(id) ?? id;
      if (retired.has(id)) dropped.push(`${name}: ${RETIRED_NOTE}`);
      else if (!known.has(id)) dropped.push(`${name}: this meter ${GONE_NOTE}`);
      else series.push({ ...base, deviceId: id, name });
      return;
    }
    const r = resolveSources([s.source.id], h, { aloneRetired: false })[0]!;
    const name = s.label ?? r.label;
    if (r.mode === 'unknown') dropped.push(`${name}: this node ${GONE_NOTE}`);
    else if (r.retiredExcluded || r.retiredDeviceIds.length > 0)
      dropped.push(`${name}: ${RETIRED_NOTE}`);
    else if ((r.mode === 'total' || r.mode === 'device') && r.deviceIds.length === 1)
      series.push({ ...base, deviceId: r.deviceIds[0]!, name });
    else if (totalRetired(h, s.source.id))
      dropped.push(`${name}: its total meter is retired, so it is not shown.`);
    else dropped.push(`${name}: no total meter, so it cannot be drawn as one line.`);
  });
  return { series, dropped };
}
