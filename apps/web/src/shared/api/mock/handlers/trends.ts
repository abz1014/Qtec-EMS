import {
  VIRTUAL_TAG_KEYS,
  incomerDeviceIds,
  singleMainMeter,
  SINGLE_MAIN_TAG_KEYS,
  parseTrendSeriesParam,
  phaseUnbalancePct,
  type TrendBatchResponse,
  type TrendSeriesResult,
} from '@qtech-ems/contracts';
import { sumPoints } from '@/features/dashboards/gadgets/model';
import * as engine from '../engine';
import type { Trend, TrendPoint } from '../../types';
import { mockHierarchy } from './hierarchy';
import { json, notFound, type MockHandler } from './types';

/**
 * GET /trends (batch) and GET /devices/:id/stats on the simulated meters. Deterministic: both are built on
 * `engine.trend`, which derives every bucket from the same series as the live readings. Mirrors the API's
 * rules: a node reads its Total meter, or for the additive tags the sum of the incomers below it, a retired
 * meter is never a node source, an unknown pair gives a
 * per-series error, all series share one resolution.
 */

const bad = (message: string) => json({ statusCode: 400, error: 'Bad Request', message }, 400);
const PHASES: Record<string, readonly string[]> = {
  '~v_unbalance': ['v_an', 'v_bn', 'v_cn'],
  '~i_unbalance': ['i_a', 'i_b', 'i_c'],
};
const isVirtual = (k: string) => (VIRTUAL_TAG_KEYS as readonly string[]).includes(k);

type Resolved =
  | { deviceId: string }
  | {
      error:
        | 'not_found'
        | 'no_total_meter'
        | 'several_main_meters'
        | 'no_single_main_meter'
        | 'main_meter_off';
    };

function resolveNode(id: string, tagKey: string): Resolved {
  const nodes = mockHierarchy().nodes;
  const node = nodes.find((n) => n.id === id);
  if (!node) return { error: 'not_found' };
  if (node.kind === 'supply' || node.kind === 'transformer') return { error: 'no_total_meter' };
  const meter =
    node.kind === 'meter' && node.deviceId
      ? node
      : nodes.find(
          (c) =>
            c.parentId === id &&
            c.kind === 'meter' &&
            c.isTotal &&
            c.deviceId &&
            engine.getDevice(c.deviceId)?.enabled,
        );
  if (!meter?.deviceId && node.kind !== 'meter' && SINGLE_MAIN_TAG_KEYS.includes(tagKey)) {
    // the API's rule: the single main meter below the node (contracts `singleMainMeter`)
    const off = new Set(
      nodes.flatMap((n) =>
        n.deviceId && !engine.getDevice(n.deviceId)?.enabled ? [n.deviceId] : [],
      ),
    );
    const below = singleMainMeter(nodes, id, off);
    if (below === 'several') return { error: 'several_main_meters' };
    if (below === 'part') return { error: 'no_single_main_meter' };
    if (below === 'off') return { error: 'main_meter_off' };
    return below ?? { error: 'no_total_meter' };
  }
  if (!meter?.deviceId) return { error: 'no_total_meter' };
  const dev = engine.getDevice(meter.deviceId);
  if (!dev) return { error: 'not_found' };
  if (!dev.enabled) return { error: 'no_total_meter' };
  return { deviceId: meter.deviceId };
}

function unbalance(parts: Trend[]): TrendPoint[] {
  const first = parts[0]!;
  return first.points.map((p, i) => {
    const v = phaseUnbalancePct(parts.map((t) => t.points[i]?.avg ?? null));
    return {
      ts: p.ts,
      avg: v,
      min: null,
      max: null,
      nGood: v === null ? 0 : Math.min(...parts.map((t) => t.points[i]?.nGood ?? 0)),
    };
  });
}

/** The additive units of the API (`trends-batch.service.ts`) that the mock meters report, lower case; V, PF and Hz are not. */
const ADDITIVE_UNITS: ReadonlySet<string> = new Set(['kw', 'kvar', 'kva', 'a']);

/**
 * The API's `sumIncomers`: a node with no single direct Total reads the incomers below it (contracts
 * `incomerDeviceIds`), summed when there are several. null = read the node with `resolveNode` instead.
 */
function sumIncomers(
  id: string,
  tagKey: string,
  trendOf: (dev: string, key: string) => Trend | null,
) {
  const h = mockHierarchy();
  const node = h.nodes.find((n) => n.id === id);
  if (!node || node.kind === 'meter' || isVirtual(tagKey)) return null;
  const retired = new Set(h.retired.map((d) => d.id));
  const ids = incomerDeviceIds(h.nodes, id, retired).filter((d) => engine.getDevice(d)?.enabled);
  if (ids.length === 0 || (ids.length === 1 && !('error' in resolveNode(id, tagKey)))) return null;
  const parts = ids.map((d) => trendOf(d, tagKey));
  if (!parts.every((t): t is Trend => t !== null)) return null;
  const { unit, resolution } = parts[0]!;
  // compared without case, like the API's isAdditiveUnit: the mock meters report 'kVAR'
  const lower = unit?.toLowerCase();
  if (!lower || !ADDITIVE_UNITS.has(lower) || parts.some((t) => t.unit?.toLowerCase() !== lower))
    return null;
  if (ids.length === 1) return { deviceId: ids[0]!, unit, resolution, points: parts[0]!.points };
  const byTs = parts.map((t) => new Map(t.points.map((p) => [Date.parse(p.ts), p])));
  const points: TrendPoint[] = sumPoints(
    parts.map((t) => t.points.map((p): [number, number | null] => [Date.parse(p.ts), p.avg])),
  ).map(([ms, avg]) => ({
    ts: new Date(ms).toISOString(),
    avg,
    min: null,
    max: null,
    nGood: avg === null ? 0 : Math.min(...byTs.map((m) => m.get(ms)!.nGood)),
  }));
  return { deviceId: null, unit, resolution, points, note: `sum of ${ids.length} meters` };
}

function batch(q: URLSearchParams): Response {
  const raw = q.get('series');
  const list = raw ? parseTrendSeriesParam(raw) : null;
  if (!list)
    return bad('series must be 1 to 12 entries of <device|dev:id|node:id>:<tagKey>[:left|right]');
  const from = Date.parse(q.get('from') ?? '');
  const to = Date.parse(q.get('to') ?? '');
  const maxPoints = Number(q.get('maxPoints')) || 2000;
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return bad('bad range');
  const trendOf = (dev: string, key: string) => engine.trend(dev, key, from, to, maxPoints);

  let resolution: TrendBatchResponse['resolution'] = '1m';
  const series: TrendSeriesResult[] = list.map((s) => {
    const summed = s.source.kind === 'node' ? sumIncomers(s.source.id, s.tagKey, trendOf) : null;
    if (summed) {
      const { resolution: res, ...sum } = summed;
      resolution = res as TrendBatchResponse['resolution'];
      return { source: s.source, tagKey: s.tagKey, axis: s.axis, ...sum } as TrendSeriesResult;
    }
    const r: Resolved =
      s.source.kind === 'node'
        ? resolveNode(s.source.id, s.tagKey)
        : engine.getDevice(s.source.id)
          ? { deviceId: s.source.id }
          : { error: 'not_found' };
    const empty = { source: s.source, tagKey: s.tagKey, unit: null, points: [] };
    if ('error' in r) return { ...empty, error: r.error };
    const parts = (isVirtual(s.tagKey) ? PHASES[s.tagKey]! : [s.tagKey]).map((k) =>
      trendOf(r.deviceId, k),
    );
    if (parts.some((t) => t === null)) return { ...empty, error: 'not_found' as const };
    const ts = parts as Trend[];
    resolution = ts[0]!.resolution as TrendBatchResponse['resolution'];
    return {
      source: s.source,
      tagKey: s.tagKey,
      axis: s.axis,
      deviceId: r.deviceId,
      unit: isVirtual(s.tagKey) ? '%' : ts[0]!.unit,
      points: isVirtual(s.tagKey) ? unbalance(ts) : ts[0]!.points,
      ...(isVirtual(s.tagKey)
        ? {
            note: `computed from ${ts[0]!.resolution === '1m' ? '1-min' : ts[0]!.resolution === '1h' ? '1-hour' : '1-day'} averages`,
          }
        : {}),
    } as TrendSeriesResult;
  });
  return json({
    resolution,
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    series,
  });
}

const MINUTE_SPAN_MS = 2 * 86_400_000;

function stats(deviceId: string, q: URLSearchParams): Response {
  if (!engine.getDevice(deviceId)) return notFound('unknown device');
  const keys = (q.get('keys') ?? '').split(',').filter(Boolean);
  const from = Date.parse(q.get('from') ?? '');
  const to = Date.parse(q.get('to') ?? '');
  if (keys.length === 0) return bad('keys is required');
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return bad('bad range');
  const resolution = to - from <= MINUTE_SPAN_MS ? '1m' : '1h';
  const tags = new Map((engine.tags(deviceId) ?? []).map((t) => [t.key, t]));
  const out = keys.map((key) => {
    const empty = { key, min: null, minAt: null, max: null, maxAt: null, avg: null, resolution };
    const tag = tags.get(key);
    if (!tag) return { ...empty, unit: null, error: 'not_found' };
    if (tag.is_counter) return { ...empty, unit: tag.unit, error: 'not_analog' };
    // Read at 1-minute resolution (maxPoints lifts the step-up) so minAt/maxAt are exact to the minute.
    const span = Math.ceil((to - from) / 60_000);
    const t = engine.trend(deviceId, key, from, to, Math.max(span, 10));
    const pts = (t?.points ?? []).filter((p) => p.avg !== null);
    if (pts.length === 0) return { ...empty, unit: tag.unit };
    let lo = pts[0]!;
    let hi = pts[0]!;
    let sum = 0;
    for (const p of pts) {
      if (p.min! < lo.min!) lo = p;
      if (p.max! > hi.max!) hi = p;
      sum += p.avg!;
    }
    return {
      key,
      unit: tag.unit,
      min: lo.min,
      minAt: lo.ts,
      max: hi.max,
      maxAt: hi.ts,
      avg: sum / pts.length,
      resolution,
    };
  });
  return json({
    deviceId,
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    resolution,
    stats: out,
  });
}

export const trendsHandler: MockHandler = ({ path, url, method }) => {
  if (method !== 'GET') return undefined;
  if (path === '/trends') return batch(url.searchParams);
  const m = /^\/devices\/([^/]+)\/stats$/.exec(path);
  if (m) return stats(decodeURIComponent(m[1]!), url.searchParams);
  return undefined;
};
