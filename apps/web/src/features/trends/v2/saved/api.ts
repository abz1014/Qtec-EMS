import {
  PERIOD_PRESETS,
  resolvePeriod,
  toSiteIsoMs,
  type HierarchyResponse,
  type PeriodCut,
  type PeriodPreset,
  type TrendDoc,
} from '@qtech-ems/contracts';
import { resolveSources } from '@/shared/hierarchy/resolveSources';
import { hourCeil, trendRange, type TrendPeriodId, type TrendRange } from '../model';

/**
 * Saved trends (T5): the range of a stored `TrendDoc` (kind `trend`) and the resolution of its sources against the
 * hierarchy. The explorer's own conversion is in `explorer/entities.ts`. Pure, so it is unit tested without a browser.
 */

/** Periods of the explorer, which are also the ones a saved trend can be edited with. */
const BUILDER_PERIODS: readonly TrendPeriodId[] = [
  'last_24h',
  'last_7d',
  'last_30d',
  'today',
  'yesterday',
  'this_month',
  'window',
];
/** Epoch ms as an ISO datetime with the site offset (`2026-12-03T21:16:29.123+05:00`); the milliseconds are kept. */
export const siteIso = (ms: number): string => toSiteIsoMs(ms);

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
  errors: ReadonlyArray<'not_found' | 'no_total_meter' | null>,
  h: HierarchyResponse,
): string[] {
  const out: string[] = [];
  plan.forEach((p, k) => {
    const e = errors[k];
    if (!e) return;
    const src = doc.series[p.index]!.source;
    if (e === 'not_found') out.push(`${p.name}: not found.`);
    else if (src.kind === 'node' && totalRetired(h, src.id))
      out.push(`${p.name}: its total meter is retired, so it is not shown.`);
    else out.push(`${p.name}: no total meter, so it cannot be drawn as one line.`);
  });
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
