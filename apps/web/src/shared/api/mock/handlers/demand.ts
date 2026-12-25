import {
  DEMAND_BUCKETS,
  DEMAND_CHECK_UNREADABLE_REASON,
  DEMAND_COUNTER_KEY,
  demandBlocksBetween,
  demandBlocksBetweenText,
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
import { listDevices } from '../engine';
import * as history from '../history';
import { energyWh, lastSeenMs } from '../series';
import { MOCK_RETIRED, mockRetiredAt } from './devices-ext';
import { mockHierarchy } from './hierarchy';
import { mockDemandSetup } from './settings';
import { json, notFound, type MockHandler } from './types';

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const badRequest = (message: string) =>
  json({ statusCode: 400, error: 'Bad Request', message }, 400);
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
  if (!(to > from)) return badRequest('from and to are needed');
  if (p.has('series') && !['true', 'false'].includes(p.get('series')!))
    return badRequest('series must be true or false');
  const series = p.get('series') === 'true';
  if (to - from > (series ? 32 : 400) * DAY)
    return badRequest(`the range is at most ${series ? '32 days' : '400 days'}`);
  const nodeId = p.get('nodeId');
  const deviceId = p.get('deviceId');
  if (nodeId && deviceId) return badRequest('give nodeId or deviceId, not both');
  const by = DEMAND_BUCKETS.find((b) => b === p.get('by'));
  if (p.has('by') && !by) return badRequest('by must be hour, day or month');
  if (by && p.has('cuts')) return badRequest('give by or cuts, not both');
  const cuts = p
    .get('cuts')
    ?.split(',')
    .map((t) => Date.parse(t));
  if (
    cuts &&
    !(cuts.length >= 2 && cuts.every((t, i) => t >= from && t <= to && !(t <= cuts[i - 1]!)))
  )
    return badRequest('cuts must be at least two rising instants between from and to');
  const windows = by
    ? demandBuckets(by, from, to)
    : cuts?.slice(1).map((t, i) => ({ fromMs: cuts[i]!, toMs: t }));
  if (windows && windows.length > 1000) return badRequest('at most 1000 buckets can be asked for');

  const h = mockHierarchy();
  const siteId = p.get('siteId');
  if (siteId && siteId !== h.siteId) return notFound(`site "${siteId}" not found`);
  const node = nodeId ? h.nodes.find((n) => n.id === nodeId) : undefined;
  if (nodeId && !node) return notFound(`node "${nodeId}" not found`);
  const meter = deviceId ?? (node?.kind === 'meter' ? node.deviceId : undefined);
  const live = new Map(listDevices().map((d) => [d.id, d]));
  const retiredIds = Object.values(MOCK_RETIRED).map((d) => d.id);
  if (meter && !live.has(meter) && !retiredIds.includes(meter))
    return notFound(`meter "${meter}" not found`);
  const scope: DemandScope = meter
    ? { kind: 'meter', deviceId: meter }
    : node && node.kind !== 'site'
      ? { kind: 'node', nodeId: node.id }
      : { kind: 'site' };
  const setup = mockDemandSetup();
  const now = Date.now();
  // as on the server: a retired meter counts only before its date, so each part between two dates has its own meters
  const retiredAt = new Map(
    retiredIds.flatMap((id) => {
      const at = mockRetiredAt(id);
      return at ? [[id, Date.parse(at)] as const] : [];
    }),
  );
  const dated = new Set(retiredAt.keys());
  const sourcesAt = (start: number) => {
    const out = new Set(retiredIds.filter((id) => (retiredAt.get(id) ?? -Infinity) <= start));
    if (scope.kind === 'meter') {
      const utility = out.has(scope.deviceId) ? [] : [scope.deviceId];
      return { utility, excluded: [], unmetered: [], mixed: [] };
    }
    const startId = scope.kind === 'node' ? scope.nodeId : undefined;
    return utilityIncomerDeviceIds(h.nodes, out, dated, startId);
  };
  const edges = [
    from,
    ...[...new Set(retiredAt.values())].filter((t) => t > from && t < to).sort((a, b) => a - b),
    to,
  ];
  const parts = edges
    .slice(1)
    .map((end, i) => ({ start: edges[i]!, end, src: sourcesAt(edges[i]!) }));

  /** Energy per whole hour of one meter in [start, end). */
  const hours = (id: string, start: number, end: number): { at: number; kwh: number }[] => {
    if (!live.has(id)) {
      const out = [];
      for (let t = Math.floor(start / HOUR) * HOUR; t < end; t += HOUR)
        out.push({ at: t, kwh: energyWh(Number(id.slice(4)), t, t + HOUR, now) / 1000 });
      return out;
    }
    const q = new URLSearchParams({
      tagKey: DEMAND_COUNTER_KEY,
      grain: 'hour',
      from: iso(start),
      to: iso(end),
      deviceId: id,
    });
    const e = history.energy(q);
    if ('error' in e) return [];
    return e.tags.flatMap((tag) =>
      tag.series.flatMap((b) =>
        b.complete && b.energyKwh !== null && b.energyKwh !== undefined
          ? [{ at: Date.parse(b.ts), kwh: b.energyKwh }]
          : [],
      ),
    );
  };
  const minutes: DemandMinute[] = [];
  for (const { start, end, src } of parts) {
    if (src.utility.length === 0 || src.unmetered.length > 0) continue;
    const perMinute = new Map<number, { kwh: number; n: number }>();
    for (const id of src.utility)
      for (const b of hours(id, start, end)) {
        const lo = Math.max(b.at, start);
        const hi = Math.min(b.at + HOUR, end, now);
        if (hi <= lo) continue;
        // a live meter's hour holds the part inside the asked time; a retired one is read for the whole hour
        const span = live.has(id) ? Math.round((hi - lo) / MIN) : 60;
        for (let t = lo; t < hi; t += MIN) {
          const m = perMinute.get(t) ?? { kwh: 0, n: 0 };
          perMinute.set(t, { kwh: m.kwh + b.kwh / span, n: m.n + 1 });
        }
      }
    for (const [ms, m] of perMinute)
      if (m.n === src.utility.length) minutes.push({ ms, kwh: m.kwh, nOk: 1 });
  }

  const src = {
    utility: [...new Set(parts.flatMap((x) => x.src.utility))].sort(),
    excluded: parts[0]!.src.excluded,
    mixed: parts[0]!.src.mixed,
    unmetered: parts[0]!.src.unmetered,
  };
  // the demo history starts on one day for every meter; a meter switched to "no data" has never been read
  const read = src.utility.some(
    (id) => !live.has(id) || lastSeenMs(live.get(id)!.unit_id, now) > 0,
  );
  const firstMs = src.utility.length === 0 ? -Infinity : read ? history.HISTORY_START : Infinity;
  const lastMs = scope.kind === 'meter' ? (retiredAt.get(scope.deviceId) ?? Infinity) : Infinity;
  const intervals = demandIntervals(minutes, 1, setup, from, to, now).filter(
    (i) => i.startMs >= firstMs && i.endMs <= lastMs,
  );
  const calc = summarizeDemand(intervals, setup.method, from, to);
  const warnings = [
    ...src.excluded.map(
      (e) =>
        `Incomer "${e.deviceId}" is on a ${e.supplyType} supply: not counted for billing demand`,
    ),
    ...src.mixed.map(
      (m) =>
        `Total meter "${m.deviceId}" sits above a ${m.supplyType} supply: the figure may include ${m.supplyType} energy`,
    ),
    ...src.unmetered.map(
      (u) =>
        `"${u.name}" has meters but no Total meter: no demand figure is given (feeders never equal the bill)`,
    ),
  ];
  if (src.utility.length === 0 && src.unmetered.length === 0)
    warnings.push(
      scope.kind === 'site'
        ? 'No utility incomer meter found in the hierarchy'
        : 'No meter found for this demand figure',
    );
  if (firstMs === Infinity) warnings.push('No reading has been received yet');
  const between = demandBlocksBetween(
    setup,
    windows ?? [],
    Math.max(from, firstMs),
    Math.min(now, lastMs),
  );
  if (between > 0) warnings.push(demandBlocksBetweenText(between));
  const label = demandLabel(setup, 'Max demand');

  const result: DemandResult = {
    siteId: h.siteId,
    from: iso(from),
    to: iso(to),
    scope,
    setup,
    label,
    countsFrom: Number.isFinite(firstMs) ? iso(firstMs) : null,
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
    ...(series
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
    warnings,
  };
  return json(result);
};
