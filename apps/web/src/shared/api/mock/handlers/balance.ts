import {
  buildCoverage,
  coverageShare,
  isIncomplete,
  DEFAULT_BALANCE_TAG,
  planBalance,
  type BalanceBucket,
  type BalanceSource,
  type EnergyBalance,
} from '@qtech-ems/contracts';
import { indexHierarchy } from '@/shared/hierarchy/model';
import { isBalanceable } from '@/shared/hierarchy/resolveSources';
import * as engine from '../engine';
import * as history from '../history';
import { mockHierarchy } from './hierarchy';
import { json, notFound, type MockHandler } from './types';

const badRequest = (message: string) =>
  json({ statusCode: 400, error: 'Bad Request', message }, 400);

/** Simulated GET /nodes/:id/energy-balance built from the mock hierarchy and mock energy. */
export const balanceHandler: MockHandler = ({ path, url }) => {
  const m = /^\/nodes\/([^/]+)\/energy-balance$/.exec(path);
  if (!m) return undefined;
  const nodeId = decodeURIComponent(m[1]!);
  const h = mockHierarchy();
  const idx = indexHierarchy(h);
  const node = idx.byId.get(nodeId);
  if (!node) return notFound(`node "${nodeId}" not found`);
  const tagKey = url.searchParams.get('tagKey') ?? DEFAULT_BALANCE_TAG;
  const grain = (url.searchParams.get('grain') ?? 'day') as 'hour' | 'day' | 'month';
  if (node.kind === 'meter') return badRequest('a meter has no child nodes to balance');
  if (!isBalanceable(node.kind))
    return badRequest(`"${node.kind}" nodes are not metered and cannot be balanced`);
  // The same planner as the API: supply/transformer levels looked through per direct child.
  const known = new Set(engine.listDevices().map((d) => d.id));
  const plan = planBalance(h.nodes, node.id, { retired: new Set(h.retired.map((d) => d.id)) })!;
  const onlyKnown = (s: BalanceSource): BalanceSource => ({
    ...s,
    deviceIds: s.deviceIds.filter((d) => known.has(d)),
  });
  const children: BalanceSource[] = plan.children.map(onlyKnown);
  const incomer: BalanceSource | null = plan.incomer ? onlyKnown(plan.incomer) : null;

  const ids = [
    ...new Set([...(incomer?.deviceIds ?? []), ...children.flatMap((c) => c.deviceIds)]),
  ];
  const q = new URLSearchParams();
  ids.forEach((id) => q.append('deviceId', id));
  q.set('tagKey', tagKey);
  q.set('grain', grain);
  q.set('from', url.searchParams.get('from') ?? '');
  q.set('to', url.searchParams.get('to') ?? '');
  const e = history.energy(q);
  if ('error' in e) return json({ statusCode: 400, error: 'Bad Request', message: e.error }, 400);
  const perDevice = new Map(
    e.tags.map((t) => [t.deviceId, new Map(t.series.map((b) => [b.ts, b]))]),
  );
  const stamps = [...new Set(e.tags.flatMap((t) => t.series.map((b) => b.ts)))].sort();
  const kwh = (dev: string, ts: string) => perDevice.get(dev)?.get(ts)?.energyKwh ?? null;

  const estOf = (dev: string, ts: string) => {
    const b = perDevice.get(dev)?.get(ts);
    return b && b.minutes > 0 ? (b.energyKwh ?? 0) * Math.min(1, b.nGap / b.minutes) : 0;
  };
  const estSum = (devs: string[], ts: string) => devs.reduce((a, d) => a + estOf(d, ts), 0);

  const series: BalanceBucket[] = stamps.map((ts) => {
    const incParts = incomer ? incomer.deviceIds.map((d) => kwh(d, ts)) : [];
    const inc =
      incParts.length === 0 || incParts.some((p) => p === null)
        ? null
        : incParts.reduce<number>((a, b) => a + (b as number), 0);
    const byChild = children.map((c) => {
      const parts = c.deviceIds.map((d) => kwh(d, ts));
      return parts.length === 0 || parts.some((p) => p === null)
        ? null
        : parts.reduce<number>((a, b) => a + (b as number), 0);
    });
    const present = byChild.filter((v): v is number => v !== null);
    const kids = present.length ? present.reduce((a, b) => a + b, 0) : null;
    const residual = inc !== null && kids !== null ? inc - kids : null;
    return {
      ts,
      incomerKwh: inc,
      childrenKwh: kids,
      residualKwh: residual,
      residualPct: residual !== null && inc !== null && inc > 0 ? (residual / inc) * 100 : null,
      byChild,
      incomerEstimatedKwh: inc === null ? 0 : estSum(incomer!.deviceIds, ts),
      childrenEstimatedKwh: children.reduce(
        (a, c, i) => (byChild[i] === null ? a : a + estSum(c.deviceIds, ts)),
        0,
      ),
      quality:
        residual === null ? 'missing' : present.length < children.length ? 'partial' : 'good',
    };
  });
  const covered = series.filter((b) => b.residualKwh !== null);
  const sum = (f: (b: BalanceBucket) => number | null) =>
    covered.length ? covered.reduce((a, b) => a + (f(b) ?? 0), 0) : null;
  const all = (f: (b: BalanceBucket) => number | null) => {
    const v = series.map(f).filter((x): x is number => x !== null);
    return v.length ? v.reduce((a, b) => a + b, 0) : null;
  };
  const names = new Map(engine.listDevices().map((d) => [d.id, d.name]));
  const meters = new Map<string, string>();
  for (const s of [
    ...(incomer ? [incomer] : []),
    ...children.filter((c) => c.kind !== 'unmeasured'),
  ])
    for (const d of s.deviceIds)
      if (!meters.has(d))
        meters.set(d, h.nodes.find((n) => n.deviceId === d)?.name ?? names.get(d) ?? d);
  const hasData = (d: string) => (perDevice.get(d)?.size ?? 0) > 0;
  // the share of the period per meter, by the same rule as the API
  const shareOf = (d: string) =>
    coverageShare([...(perDevice.get(d)?.values() ?? [])], {
      from: Date.parse(e.from),
      to: Date.parse(e.to),
      now: Date.now(),
    });
  const coverage =
    meters.size === 0
      ? null
      : buildCoverage(
          [...meters].map(([d, name]) => {
            const pct = hasData(d) ? shareOf(d) : null;
            const lost = engine.offlineSinceOf(d) !== null;
            return {
              id: d,
              name,
              hasData: hasData(d),
              reason: lost ? 'communication_lost' : hasData(d) ? null : 'no_data',
              ...(pct !== null ? { pct } : {}),
            };
          }),
        );
  // the one rule (F-10): a missing OR partly covered meter blocks the remainder, as the API does
  const partial = isIncomplete(coverage);
  // like the API: when any meter has no data in the period, the sums are those of the meters with data over the
  // whole period and the remainder is a dash; the buckets keep their own residual
  const incSum = partial ? all((b) => b.incomerKwh) : sum((b) => b.incomerKwh);
  const kidSum = partial ? all((b) => b.childrenKwh) : sum((b) => b.childrenKwh);
  const resSum = partial ? null : sum((b) => b.residualKwh);
  const est = (f: (b: BalanceBucket) => number | undefined) =>
    (partial ? series : covered).reduce((a, b) => a + (f(b) ?? 0), 0);
  const incEst = est((b) => b.incomerEstimatedKwh);
  const kidEst = est((b) => b.childrenEstimatedKwh);
  const [basis, estimated] =
    (incSum ?? 0) >= (kidSum ?? 0) ? [incSum ?? 0, incEst] : [kidSum ?? 0, kidEst];
  const balance: EnergyBalance = {
    siteId: h.siteId,
    nodeId,
    tagKey,
    grain,
    from: e.from,
    to: e.to,
    incomer,
    children,
    series,
    summary: {
      incomerKwh: incSum,
      childrenKwh: kidSum,
      residualKwh: resSum,
      residualPct:
        resSum !== null && incSum !== null && incSum > 0 ? (resSum / incSum) * 100 : null,
      incomerEstimatedKwh: incEst,
      childrenEstimatedKwh: kidEst,
      estimatedPct: basis > 0 ? (100 * estimated) / basis : null,
      coveredBuckets: covered.length,
      totalBuckets: series.length,
      quality:
        covered.length === 0 ? 'missing' : covered.length < series.length ? 'partial' : 'good',
    },
    coverage,
    warnings: incomer ? [] : [`node "${nodeId}" has no total meter; no residual can be computed`],
  };
  return json(balance);
};
