import {
  DEFAULT_BALANCE_TAG,
  type BalanceBucket,
  type BalanceQuality,
  type BalanceSource,
  type EnergyBalance,
} from '@qtech-ems/contracts';
import { json, type MockHandler } from '../../../handlers/types';
import {
  FX_SITE_ID,
  bad,
  data,
  fxNodes,
  meteredChildrenOf,
  isoOf,
  missing,
  parseGrain,
  parseRange,
} from './fxCommon';
import { deviceBins } from './energy';

/**
 * GET /nodes/:id/energy-balance from the demo data. Incomer = the node's Total meter; children = the other
 * non-retired children (supply and transformer are ignored). A child without a meter is the sum of its meters.
 * Where the node has no Total meter there is no incomer and no residual.
 */
export const balanceHandler: MockHandler = ({ path, url }) => {
  const m = /^\/nodes\/([^/]+)\/energy-balance$/.exec(path);
  if (!m) return undefined;
  const nodeId = decodeURIComponent(m[1]!);
  const all = fxNodes();
  const node = all.find((n) => n.id === nodeId);
  if (!node) return missing(`node "${nodeId}" not found`);
  const q = url.searchParams;
  const range = parseRange(q);
  if (!range) return bad('bad range');
  const tagKey = q.get('tagKey') ?? DEFAULT_BALANCE_TAG;
  const grain = parseGrain(q);
  const d = data();

  const kids = meteredChildrenOf(nodeId, all).filter((k) => !k.retired);
  const totalKid = kids.find((k) => k.kind === 'meter' && k.isTotal && k.deviceId) ?? null;
  const incomer: BalanceSource | null = totalKid
    ? { nodeId: totalKid.id, name: totalKid.name, kind: 'meter', deviceIds: [totalKid.deviceId!] }
    : null;
  const children: BalanceSource[] = kids
    .filter((k) => k !== totalKid)
    .map((k) => {
      if (k.kind === 'meter')
        return { nodeId: k.id, name: k.name, kind: 'meter', deviceIds: [k.deviceId!] };
      const leaves = d.leafIdsOf(k.id);
      return {
        nodeId: k.id,
        name: k.name,
        kind: leaves.length ? 'children_sum' : 'unmeasured',
        deviceIds: leaves,
      };
    });

  const incBins = incomer
    ? deviceBins(incomer.deviceIds[0]!, tagKey, range.from, range.to, grain)
    : [];
  const childBins = children.map((c) =>
    c.deviceIds.length ? deviceBins(c.nodeId, tagKey, range.from, range.to, grain) : [],
  );
  const stamps = incomer
    ? incBins.map((b) => b.t)
    : [...new Set(childBins.flatMap((b) => b.map((x) => x.t)))].sort((a, b) => a - b);
  const at = (bins: { t: number; v: number | null }[], t: number) =>
    bins.find((b) => b.t === t)?.v ?? null;

  const series: BalanceBucket[] = stamps.map((t) => {
    const inc = incomer ? at(incBins, t) : null;
    const byChild = childBins.map((b) => at(b, t));
    const present = byChild.filter((v): v is number => v !== null);
    const kidsSum = present.length ? present.reduce((a, b) => a + b, 0) : null;
    const residual = inc !== null && kidsSum !== null ? inc - kidsSum : null;
    const quality: BalanceQuality =
      residual === null ? 'missing' : present.length < children.length ? 'partial' : 'good';
    return {
      ts: isoOf(t),
      incomerKwh: inc,
      childrenKwh: kidsSum,
      residualKwh: residual,
      residualPct: residual !== null && inc !== null && inc > 0 ? (residual / inc) * 100 : null,
      byChild,
      quality,
      incomerEstimatedKwh: 0,
      childrenEstimatedKwh: 0,
    };
  });
  const covered = series.filter((b) => b.residualKwh !== null);
  const sum = (f: (b: BalanceBucket) => number | null) =>
    covered.length ? covered.reduce((a, b) => a + (f(b) ?? 0), 0) : null;
  const incSum = sum((b) => b.incomerKwh);
  const resSum = sum((b) => b.residualKwh);
  const balance: EnergyBalance = {
    siteId: FX_SITE_ID,
    nodeId,
    tagKey,
    grain,
    from: q.get('from') ?? '',
    to: q.get('to') ?? '',
    incomer,
    children,
    series,
    summary: {
      incomerKwh: incSum,
      childrenKwh: sum((b) => b.childrenKwh),
      residualKwh: resSum,
      incomerEstimatedKwh: 0,
      childrenEstimatedKwh: 0,
      estimatedPct: 0,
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
