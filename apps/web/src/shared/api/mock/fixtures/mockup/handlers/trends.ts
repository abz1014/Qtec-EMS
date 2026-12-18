import {
  VIRTUAL_TAG_KEYS,
  parseTrendSeriesParam,
  phaseUnbalancePct,
  type Trend,
  type TrendBatchResponse,
  type TrendPoint,
  type TrendSeriesResult,
} from '@qtech-ems/contracts';
import { json, notFound, type MockHandler } from '../../../handlers/types';
import {
  HOUR,
  bad,
  data,
  fxNodes,
  meteredChildrenOf,
  isoOf,
  listParam,
  parseRange,
} from './fxCommon';

/**
 * GET /trends (batch), GET /devices/:id/stats and GET /devices/:id/tags/:key/trend from the demo data.
 *
 * The demo data is hourly kWh and kvarh per meter, so every series is derived from that hour by hour:
 * kW = the hour's kWh, kvar = its kvarh, kVA and power factor from the two, voltage, current and frequency
 * from the demo `live()` readings of the same hour index (deterministic). `p_total` max is the hour's peak
 * demand, so a monthly maximum equals the demo `peakDemand()`. Ranges up to 2 days answer per minute (each
 * minute carries its hour's values), longer ones per hour; `maxPoints` forces the hourly step.
 */

const MINUTE_SPAN_MS = 2 * 24 * HOUR;
const VIRTUAL = new Set<string>(VIRTUAL_TAG_KEYS);

interface TagDef {
  unit: string | null;
  /** [min, avg, max] of the hour for the meter, or null (no data). */
  read: (id: string, t: number) => { min: number | null; avg: number; max: number | null } | null;
}

/** Electrical values of one hour of one meter. */
function hour(id: string, t: number) {
  const d = data();
  const idx = Math.floor((t - d.START) / HOUR);
  const kw = d.energy(id, t, t + HOUR, 'total');
  const peak = d.peakDemand(id, t, t + HOUR, 'total').v ?? kw;
  const kvar = d.kvarh(id, t, t + HOUR, 'total');
  const kva = Math.hypot(kw, kvar);
  const pf = kva > 0 ? kw / kva : 1;
  // An offline meter has no live reading: borrow the incomer's phase shape for voltage and current.
  const L = d.live(id, idx) ?? d.live(d.MAIN, idx)!;
  const vln = L.VLN;
  const vll = ((vln[0]! + vln[1]! + vln[2]!) / 3) * Math.sqrt(3);
  const iAvg = kva > 0 ? (kw * 1000) / (Math.sqrt(3) * vll * Math.max(pf, 0.01)) : 0;
  const iMean = (L.I[0]! + L.I[1]! + L.I[2]!) / 3 || 1;
  return {
    kw,
    peak,
    kvar,
    kva,
    pf,
    vln,
    vll,
    iAvg,
    iPh: L.I.map((x) => (x / iMean) * iAvg),
    hz: L.Hz,
  };
}
type Hour = ReturnType<typeof hour>;

const flat = (v: number) => ({ min: null, avg: v, max: null });
const analog = (unit: string | null, f: (h: Hour) => number): TagDef => ({
  unit,
  read: (id, t) => flat(f(hour(id, t))),
});
const TAGS: Record<string, TagDef> = {
  p_total: {
    unit: 'kW',
    read: (id, t) => {
      const h = hour(id, t);
      return { min: 2 * h.kw - h.peak, avg: h.kw, max: h.peak };
    },
  },
  q_total: analog('kvar', (h) => h.kvar),
  s_total: analog('kVA', (h) => h.kva),
  pf_total: analog(null, (h) => h.pf),
  v_an: analog('V', (h) => h.vln[0]!),
  v_bn: analog('V', (h) => h.vln[1]!),
  v_cn: analog('V', (h) => h.vln[2]!),
  v_ln_avg: analog('V', (h) => (h.vln[0]! + h.vln[1]! + h.vln[2]!) / 3),
  v_ll_avg: analog('V', (h) => h.vll),
  i_a: analog('A', (h) => h.iPh[0]!),
  i_b: analog('A', (h) => h.iPh[1]!),
  i_c: analog('A', (h) => h.iPh[2]!),
  i_avg: analog('A', (h) => h.iAvg),
  freq: analog('Hz', (h) => h.hz),
};
TAGS['p_dmd_present'] = TAGS['p_total']!;
TAGS['p_dmd_peak'] = TAGS['p_total']!;
const PHASES: Record<string, readonly string[]> = {
  '~v_unbalance': ['v_an', 'v_bn', 'v_cn'],
  '~i_unbalance': ['i_a', 'i_b', 'i_c'],
};

/** Hours of one meter that have data inside [from, to): none after the frozen clock, none once offline. */
function validHours(id: string, from: number, to: number): number[] {
  const d = data();
  const m = d.node(id);
  const last = m?.offline ? d.NOW - 6.8 * HOUR : d.NOW;
  const out: number[] = [];
  for (let t = Math.floor((from - d.START) / HOUR) * HOUR + d.START; t < to; t += HOUR)
    if (t >= d.START && t + HOUR <= last + 1) out.push(t);
  return out;
}

type Resolved = { deviceId: string } | { error: 'not_found' | 'no_total_meter' };

function resolveNode(id: string): Resolved {
  const nodes = fxNodes();
  const node = nodes.find((n) => n.id === id);
  if (!node) return { error: 'not_found' };
  if (node.retired) return { error: 'no_total_meter' };
  if (node.kind === 'supply' || node.kind === 'transformer') return { error: 'no_total_meter' };
  const meter =
    node.kind === 'meter'
      ? node
      : meteredChildrenOf(id, nodes).find((c) => c.kind === 'meter' && c.isTotal && !c.retired);
  return meter?.deviceId ? { deviceId: meter.deviceId } : { error: 'no_total_meter' };
}
function resolveDevice(id: string): Resolved {
  const n = data().node(id);
  return n && n.meter && !n.retired ? { deviceId: id } : { error: 'not_found' };
}

interface Pt {
  t: number;
  min: number | null;
  avg: number | null;
  max: number | null;
  ok: boolean;
}
/** The hourly points of one tag (virtual tags included). null when the tag is unknown. */
function hourly(
  deviceId: string,
  tagKey: string,
  from: number,
  to: number,
): { unit: string | null; pts: Pt[] } | null {
  const hours = validHours(deviceId, from, to);
  if (VIRTUAL.has(tagKey)) {
    const keys = PHASES[tagKey]!;
    return {
      unit: '%',
      pts: hours.map((t) => {
        const v = phaseUnbalancePct(keys.map((k) => TAGS[k]!.read(deviceId, t)?.avg ?? null));
        return { t, min: null, avg: v, max: null, ok: v !== null };
      }),
    };
  }
  const def = TAGS[tagKey];
  if (!def) return null;
  return {
    unit: def.unit,
    pts: hours.map((t) => {
      const r = def.read(deviceId, t);
      return { t, min: r?.min ?? null, avg: r?.avg ?? null, max: r?.max ?? null, ok: r !== null };
    }),
  };
}

/** Hourly points as response points: per hour, or per minute when the range allows it. */
function expand(pts: Pt[], from: number, to: number, perMinute: boolean): TrendPoint[] {
  const out: TrendPoint[] = [];
  for (const p of pts) {
    const nGood = p.ok ? (perMinute ? 1 : 60) : 0;
    if (!perMinute) {
      out.push({ ts: isoOf(p.t), avg: p.avg, min: p.min, max: p.max, nGood });
      continue;
    }
    for (let m = 0; m < 60; m++) {
      const at = p.t + m * 60_000;
      if (at >= from && at < to)
        out.push({ ts: isoOf(at), avg: p.avg, min: p.min, max: p.max, nGood });
    }
  }
  return out;
}

const resolutionOf = (from: number, to: number, maxPoints: number): '1m' | '1h' =>
  to - from <= MINUTE_SPAN_MS && (to - from) / 60_000 <= maxPoints ? '1m' : '1h';

function batch(q: URLSearchParams): Response {
  const raw = q.get('series');
  const list = raw ? parseTrendSeriesParam(raw) : null;
  if (!list)
    return bad('series must be 1 to 12 entries of <device|dev:id|node:id>:<tagKey>[:left|right]');
  const range = parseRange(q);
  if (!range) return bad('bad range');
  const maxPoints = Number(q.get('maxPoints')) || 2000;
  const resolution = resolutionOf(range.from, range.to, maxPoints);
  const series: TrendSeriesResult[] = list.map((s) => {
    const r = s.source.kind === 'node' ? resolveNode(s.source.id) : resolveDevice(s.source.id);
    const empty = { source: s.source, tagKey: s.tagKey, unit: null, points: [] };
    if ('error' in r) return { ...empty, error: r.error };
    const h = hourly(r.deviceId, s.tagKey, range.from, range.to);
    if (!h) return { ...empty, error: 'not_found' as const };
    return {
      source: s.source,
      tagKey: s.tagKey,
      axis: s.axis,
      deviceId: r.deviceId,
      unit: h.unit,
      points: expand(h.pts, range.from, range.to, resolution === '1m'),
    } as TrendSeriesResult;
  });
  return json({
    resolution,
    from: q.get('from')!,
    to: q.get('to')!,
    series,
  } satisfies TrendBatchResponse);
}

function stats(deviceId: string, q: URLSearchParams): Response {
  if (!data().node(deviceId)?.meter) return notFound('unknown device');
  const keys = listParam(q, 'keys');
  const range = parseRange(q);
  if (keys.length === 0) return bad('keys is required');
  if (!range) return bad('bad range');
  const resolution = range.to - range.from <= MINUTE_SPAN_MS ? '1m' : '1h';
  const retired = !!data().node(deviceId)?.retired;
  const out = keys.map((key) => {
    const empty = { key, min: null, minAt: null, max: null, maxAt: null, avg: null, resolution };
    if (key === 'e_act_del' || key === 'e_act_rec' || key === 'e_react_del')
      return { ...empty, unit: 'kWh', error: 'not_analog' };
    const h = retired ? null : hourly(deviceId, key, range.from, range.to);
    if (!h) return { ...empty, unit: null, error: 'not_found' };
    const pts = h.pts.filter((p) => p.avg !== null);
    if (pts.length === 0) return { ...empty, unit: h.unit };
    let lo = pts[0]!;
    let hi = pts[0]!;
    let sum = 0;
    for (const p of pts) {
      if ((p.min ?? p.avg!) < (lo.min ?? lo.avg!)) lo = p;
      if ((p.max ?? p.avg!) > (hi.max ?? hi.avg!)) hi = p;
      sum += p.avg!;
    }
    return {
      key,
      unit: h.unit,
      min: lo.min ?? lo.avg,
      minAt: isoOf(lo.t),
      max: hi.max ?? hi.avg,
      maxAt: isoOf(hi.t),
      avg: sum / pts.length,
      resolution,
    };
  });
  return json({
    deviceId,
    from: q.get('from')!,
    to: q.get('to')!,
    resolution,
    stats: out,
  });
}

function singleTrend(deviceId: string, tagKey: string, q: URLSearchParams): Response {
  if (!data().node(deviceId)?.meter) return notFound('unknown device');
  const range = parseRange(q);
  if (!range) return bad('bad range');
  const resolution = resolutionOf(range.from, range.to, Number(q.get('maxPoints')) || 2000);
  const h = hourly(deviceId, tagKey, range.from, range.to);
  if (!h) return notFound(`tag "${tagKey}" not found`);
  return json({
    deviceId,
    tagKey,
    unit: h.unit,
    from: q.get('from')!,
    to: q.get('to')!,
    resolution,
    points: expand(h.pts, range.from, range.to, resolution === '1m'),
  } satisfies Trend);
}

/** Fixture-mode handler (owner: FX2). */
export const trendsHandler: MockHandler = ({ path, method, url }) => {
  if (method !== 'GET') return undefined;
  if (path === '/trends') return batch(url.searchParams);
  const st = /^\/devices\/([^/]+)\/stats$/.exec(path);
  if (st) return stats(decodeURIComponent(st[1]!), url.searchParams);
  const tr = /^\/devices\/([^/]+)\/tags\/([^/]+)\/trend$/.exec(path);
  if (tr)
    return singleTrend(decodeURIComponent(tr[1]!), decodeURIComponent(tr[2]!), url.searchParams);
  return undefined;
};
