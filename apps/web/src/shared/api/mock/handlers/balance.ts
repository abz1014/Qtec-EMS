import {
  DEFAULT_BALANCE_TAG,
  type BalanceBucket,
  type BalanceSource,
  type EnergyBalance,
} from '@qtech-ems/contracts';
import { indexHierarchy, resolveSources } from '@/shared/hierarchy';
import * as engine from '../engine';
import * as history from '../history';
import { mockHierarchy } from './hierarchy';
import { json, notFound, type MockHandler } from './types';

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
  const kids = idx.children.get(node.id) ?? [];
  const totalKid = kids.find((k) => k.kind === 'meter' && k.isTotal && k.deviceId) ?? null;
  const known = new Set(engine.listDevices().map((d) => d.id));
  const children: BalanceSource[] = kids
    .filter((k) => k !== totalKid)
    .map((k) => {
      const r = resolveSources([k.id], idx)[0]!;
      return {
        nodeId: k.id,
        name: k.name,
        kind:
          r.mode === 'device'
            ? 'meter'
            : r.mode === 'total'
              ? 'total_meter'
              : r.mode === 'sum'
                ? 'children_sum'
                : 'unmeasured',
        deviceIds: r.deviceIds.filter((d) => known.has(d)),
      };
    });
  const incomer: BalanceSource | null = totalKid
    ? { nodeId: totalKid.id, name: totalKid.name, kind: 'meter', deviceIds: [totalKid.deviceId!] }
    : null;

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

  const series: BalanceBucket[] = stamps.map((ts) => {
    const inc = incomer ? kwh(incomer.deviceIds[0]!, ts) : null;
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
      quality:
        residual === null ? 'missing' : present.length < children.length ? 'partial' : 'good',
    };
  });
  const covered = series.filter((b) => b.residualKwh !== null);
  const sum = (f: (b: BalanceBucket) => number | null) =>
    covered.length ? covered.reduce((a, b) => a + (f(b) ?? 0), 0) : null;
  const incSum = sum((b) => b.incomerKwh);
  const kidSum = sum((b) => b.childrenKwh);
  const resSum = sum((b) => b.residualKwh);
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
      coveredBuckets: covered.length,
      totalBuckets: series.length,
      quality:
        covered.length === 0 ? 'missing' : covered.length < series.length ? 'partial' : 'good',
    },
    warnings: incomer ? [] : [`Node "${node.name}" has no total meter`],
  };
  return json(balance);
};
