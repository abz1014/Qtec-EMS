import {
  DEFAULT_DEMAND_SETUP,
  DEMAND_BUCKETS,
  DEMAND_CHECK_UNREADABLE_REASON,
  DEMAND_COUNTER_KEY,
  demandBuckets,
  demandIntervals,
  demandLabel,
  demandText,
  intervalsInWindow,
  summarizeDemand,
  utilityIncomerDeviceIds,
  type DemandCalc,
  type DemandInterval,
  type DemandMinute,
  type DemandResult,
  type DemandScope,
} from '@qtech-ems/contracts';
import * as history from '../history';
import { mockHierarchy } from './hierarchy';
import { json, notFound, type MockHandler } from './types';

const MIN = 60_000;
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

const peakOf = (p: DemandInterval | null) =>
  p && { kw: p.kw!, start: iso(p.startMs), end: iso(p.endMs) };
const countsOf = (c: DemandCalc) => ({
  total: c.total,
  measured: c.total - c.skipped - c.pending,
  skipped: c.skipped,
  pending: c.pending,
});

/**
 * Simulated GET /demand: the mock's hourly energy of the incomers spread evenly over the minutes, run through the same
 * contract functions as the API (default 30-minute fixed blocks).
 */
export const demandHandler: MockHandler = ({ path, url, method }) => {
  if (path !== '/demand' || method !== 'GET') return undefined;
  const p = url.searchParams;
  const from = Date.parse(p.get('from') ?? '');
  const to = Date.parse(p.get('to') ?? '');
  if (!(to > from))
    return json({ statusCode: 400, error: 'Bad Request', message: 'from and to are needed' }, 400);
  const h = mockHierarchy();
  const nodeId = p.get('nodeId');
  const deviceId = p.get('deviceId');
  const node = nodeId ? h.nodes.find((n) => n.id === nodeId) : undefined;
  if (nodeId && !node) return notFound(`node "${nodeId}" not found`);
  const scope: DemandScope = deviceId
    ? { kind: 'meter', deviceId }
    : node && node.kind !== 'site'
      ? { kind: 'node', nodeId: node.id }
      : { kind: 'site' };
  const retired = new Set(h.retired.map((d) => d.id));
  const src =
    scope.kind === 'meter'
      ? { utility: [scope.deviceId], excluded: [], unmetered: [], mixed: [] }
      : utilityIncomerDeviceIds(
          h.nodes,
          retired,
          new Set(),
          scope.kind === 'node' ? scope.nodeId : undefined,
        );

  const setup = DEFAULT_DEMAND_SETUP;
  const now = Date.now();
  const perMinute = new Map<number, { kwh: number; n: number }>();
  if (src.utility.length > 0 && src.unmetered.length === 0) {
    const q = new URLSearchParams({
      tagKey: DEMAND_COUNTER_KEY,
      grain: 'hour',
      from: iso(from),
      to: iso(to),
    });
    src.utility.forEach((d) => q.append('deviceId', d));
    const e = history.energy(q);
    if ('error' in e) return notFound(e.error);
    for (const tag of e.tags) {
      for (const b of tag.series) {
        const lo = Math.max(Date.parse(b.ts), from);
        const hi = Math.min(Date.parse(b.ts) + HOUR, to, now);
        if (!b.complete || b.energyKwh === null || b.energyKwh === undefined || hi <= lo) continue;
        const minutes = Math.round((hi - lo) / MIN);
        for (let t = lo; t < hi; t += MIN) {
          const m = perMinute.get(t) ?? { kwh: 0, n: 0 };
          perMinute.set(t, { kwh: m.kwh + b.energyKwh / minutes, n: m.n + 1 });
        }
      }
    }
  }
  const minutes: DemandMinute[] = [...perMinute].map(([ms, m]) => ({ ms, kwh: m.kwh, nOk: m.n }));
  const intervals = demandIntervals(minutes, src.utility.length, setup, from, to, now);
  const calc = summarizeDemand(intervals, setup.method, from, to);
  const by = DEMAND_BUCKETS.find((b) => b === p.get('by'));
  const cuts = p
    .get('cuts')
    ?.split(',')
    .map((t) => Date.parse(t));
  const windows = by
    ? demandBuckets(by, from, to)
    : cuts?.slice(1).map((t, i) => ({ fromMs: cuts[i]!, toMs: t }));
  const label = demandLabel(setup, 'Max demand');

  const result: DemandResult = {
    siteId: h.siteId,
    from: iso(from),
    to: iso(to),
    scope,
    setup,
    label,
    sources: {
      deviceIds: src.utility,
      excluded: src.excluded,
      unmetered: src.unmetered,
      noCounter: [],
    },
    intervals: countsOf(calc),
    peak: peakOf(calc.peak),
    lastFinished: calc.lastFinished && {
      kw: calc.lastFinished.kw,
      start: iso(calc.lastFinished.startMs),
      end: iso(calc.lastFinished.endMs),
    },
    ...(p.get('series') === 'true'
      ? {
          series: intervalsInWindow(intervals, setup.method, from, to).map((i) => ({
            start: iso(i.startMs),
            end: iso(i.endMs),
            kw: i.kw,
            pending: i.pending,
          })),
        }
      : {}),
    ...(windows
      ? {
          buckets: windows.map((w) => {
            const c = summarizeDemand(intervals, setup.method, w.fromMs, w.toMs);
            return {
              from: iso(w.fromMs),
              to: iso(w.toMs),
              intervals: countsOf(c),
              peak: peakOf(c.peak),
            };
          }),
        }
      : {}),
    text: demandText(label, calc.peak?.kw ?? null, calc.skipped),
    meterCheck: { status: 'not_comparable', reason: DEMAND_CHECK_UNREADABLE_REASON },
    warnings: src.unmetered.map(
      (u) =>
        `"${u.name}" has meters but no Total meter: no demand figure is given (feeders never equal the bill)`,
    ),
  };
  return json(result);
};
