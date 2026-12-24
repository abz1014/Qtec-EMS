import type { CostBucket, CostComponents, MeterCoverage, PeriodGrain } from '@qtech-ems/contracts';
import { buildCoverage, isIncomplete } from '@qtech-ems/contracts';
import { indexHierarchy, type HierarchyIndex } from '@/shared/hierarchy/model';
import { isNonMeteredKind, type HierarchyResponse } from '@qtech-ems/contracts';

export const COMPONENTS = [
  ['offpeak', 'Off-peak energy'],
  ['peak', 'Peak energy'],
  ['mdi', 'MDI charge'],
  ['fixed', 'Fixed charge'],
] as const;
export type ComponentKey = (typeof COMPONENTS)[number][0];

/** Cost parts sum to the total: a part that is null counts as 0, the total is null only when all are. */
export function sumParts(c: Pick<CostComponents, ComponentKey>): number | null {
  const v = COMPONENTS.map(([k]) => c[k]).filter((x): x is number => x !== null);
  return v.length ? v.reduce((a, b) => a + b, 0) : null;
}

export function sumComponents(buckets: readonly CostComponents[]): CostComponents {
  const out = { offpeak: null, peak: null, mdi: null, fixed: null, total: null } as CostComponents;
  for (const b of buckets) {
    for (const [k] of COMPONENTS) if (b[k] !== null) out[k] = (out[k] ?? 0) + b[k]!;
  }
  out.total = sumParts(out);
  return out;
}

/**
 * Fixed sample amounts for the Preview state (no tariff set). Deterministic in the bucket start only, so the
 * same period always draws the same bars; they are not derived from any meter and always carry the badge.
 */
export function sampleBuckets(
  starts: readonly number[],
  grain: PeriodGrain,
  now: number,
): CostBucket[] {
  const scale = grain === 'month' ? 30 : 1;
  return starts
    .filter((t) => t < now)
    .map((t) => {
      const i = Math.floor(t / 86_400_000);
      const wave = 1 + 0.18 * Math.sin(i * 1.3) + 0.07 * Math.cos(i * 0.5);
      const weekend = [0, 6].includes(new Date(t + 5 * 3_600_000).getUTCDay()) ? 0.82 : 1;
      const offpeak = Math.round(150_000 * wave * weekend * scale);
      const peak = Math.round(95_000 * wave * weekend * scale);
      const mdi = Math.round(31_000 * scale);
      const fixed = Math.round(4_200 * scale);
      return {
        ts: new Date(t).toISOString(),
        offpeak,
        peak,
        mdi,
        fixed,
        total: offpeak + peak + mdi + fixed,
      };
    });
}

/** Fixed sample shares of the site energy cost for cost by area. */
export const SAMPLE_AREA_SHARES = [0.34, 0.27, 0.19, 0.1] as const;

export interface AreaRow {
  name: string;
  value: number;
}

/** Energy part of a cost (off-peak + peak): the only part an area can be charged with. */
export const energyCost = (c: Pick<CostComponents, 'offpeak' | 'peak'>): number | null =>
  c.offpeak === null && c.peak === null ? null : (c.offpeak ?? 0) + (c.peak ?? 0);

/**
 * Cost by area. Each area counts its energy cost only: MDI and the fixed charge belong to the site (K1 prices
 * them once per selection), so they are one "Site charges" row instead of being repeated per area. The
 * remainder is the site energy cost less the areas' energy cost; when the areas exceed the site it is
 * negative and `overBy` says by how much (no row is drawn for it).
 */
export function areaRows(
  areas: ReadonlyArray<{
    name: string;
    energy: number | null;
    metered?: boolean;
    /** The area's cost is built on a missing or under 95% covered meter. */
    incomplete?: boolean;
  }>,
  site: Pick<CostComponents, 'offpeak' | 'peak' | 'mdi' | 'fixed'>,
  /** The same for the site's cost. */
  siteIncomplete = false,
): {
  rows: AreaRow[];
  overBy: number | null;
  coverage: MeterCoverage | null;
  lossHidden: boolean;
  incompleteNames: string[];
  /** Areas with a live meter and no cost at all. */
  emptyNames: string[];
} {
  const rows = areas.flatMap((a) => (a.energy === null ? [] : [{ name: a.name, value: a.energy }]));
  const siteEnergy = energyCost(site);
  const charges =
    site.mdi === null && site.fixed === null ? null : (site.mdi ?? 0) + (site.fixed ?? 0);
  if (charges !== null && charges > 0) rows.push({ name: 'Site charges', value: charges });
  let overBy: number | null = null;
  // an area without a cost counts as 0 and would inflate the remainder: no remainder then, a note names it (OD-11)
  const live = areas.filter((a) => a.metered !== false); // an area with no live meter below it is not missing
  const built = buildCoverage(live.map((a) => ({ name: a.name, hasData: a.energy !== null })));
  // an area with a cost can still be built on too little data: it is named too
  const low = live
    .filter((a) => a.energy !== null && a.incomplete)
    .map((a) => ({ name: a.name, reason: null }));
  const cov = low.length > 0 ? { ...built, low } : built;
  const coverage = isIncomplete(cov) ? cov : null;
  if (siteEnergy !== null && coverage === null && !siteIncomplete) {
    const rest = siteEnergy - areas.reduce((s, a) => s + (a.energy ?? 0), 0);
    if (rest > 0.5) rows.push({ name: 'Unmetered / losses', value: rest });
    else if (rest < -0.5) overBy = -rest;
  }
  return {
    rows,
    overBy,
    coverage,
    /** No unmetered row could be worked out: data is incomplete, or the site itself has none. */
    lossHidden: siteEnergy === null || coverage !== null || siteIncomplete,
    incompleteNames: coverage
      ? [...coverage.missing, ...(coverage.low ?? [])].map((m) => m.name)
      : [],
    emptyNames: live.filter((a) => a.energy === null).map((a) => a.name),
  };
}

/**
 * Areas of a node for cost by area (mockup `areaCosts`): the metered children below it with non-metered
 * levels (site, supply, transformer) looked through; a total (incomer) meter is the node itself, not an area;
 * retired meters and nodes without a device are left out.
 */
export function areaNodes(
  hierarchy: HierarchyResponse,
  nodeIds: readonly string[],
): Array<{ id: string; name: string; metered: boolean }> {
  const idx: HierarchyIndex = indexHierarchy(hierarchy);
  const usable = (n: HierarchyResponse['nodes'][number]) =>
    !(n.kind === 'meter' && (!n.deviceId || idx.retiredDeviceIds.has(n.deviceId)));
  // true when the node is a live meter or has one below it (a retired meter does not count)
  const metered = (id: string, depth = 0): boolean => {
    const n = idx.byId.get(id);
    if (!n) return false;
    // a Total meter counts: a feeder measured only by its own Total meter is a metered area
    if (n.kind === 'meter') return usable(n);
    if (depth >= 8) return false;
    return (idx.children.get(id) ?? []).some((k) => metered(k.id, depth + 1));
  };
  if (nodeIds.length > 1)
    return nodeIds.flatMap((id) => {
      const n = idx.byId.get(id);
      return n ? [{ id, name: n.name, metered: metered(id) }] : [];
    });
  const start = nodeIds[0] ?? idx.root?.id;
  if (!start) return [];
  const out: Array<{ id: string; name: string; metered: boolean }> = [];
  const walk = (id: string, depth: number) => {
    for (const k of idx.children.get(id) ?? []) {
      if (isNonMeteredKind(k.kind) && depth < 8) walk(k.id, depth + 1);
      else if (!k.isTotal && usable(k))
        out.push({ id: k.id, name: k.name, metered: metered(k.id) });
    }
  };
  walk(start, 0);
  return out;
}
