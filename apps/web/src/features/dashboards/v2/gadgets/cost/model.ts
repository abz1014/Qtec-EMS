import type { CostBucket, CostComponents, PeriodGrain } from '@qtech-ems/contracts';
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

/** Fixed sample shares of the site total for cost by area (the last share is the unmetered remainder). */
export const SAMPLE_AREA_SHARES = [0.34, 0.27, 0.19, 0.1] as const;

export interface AreaRow {
  name: string;
  value: number;
}

/** Area rows plus the "Unmetered / losses" remainder when the areas fall short of the total. */
export function areaRows(
  areas: ReadonlyArray<{ name: string; total: number | null }>,
  total: number | null,
): AreaRow[] {
  const rows = areas.flatMap((a) => (a.total === null ? [] : [{ name: a.name, value: a.total }]));
  const sum = rows.reduce((s, r) => s + r.value, 0);
  if (total !== null && total - sum > 0.5)
    rows.push({ name: 'Unmetered / losses', value: total - sum });
  return rows;
}

/**
 * Areas of a node for cost by area (mockup `areaCosts`): the metered children below it with non-metered
 * levels (site, supply, transformer) looked through; a total (incomer) meter is the node itself, not an area;
 * retired meters and nodes without a device are left out.
 */
export function areaNodes(
  hierarchy: HierarchyResponse,
  nodeIds: readonly string[],
): Array<{ id: string; name: string }> {
  const idx: HierarchyIndex = indexHierarchy(hierarchy);
  const usable = (n: HierarchyResponse['nodes'][number]) =>
    !(n.kind === 'meter' && (!n.deviceId || idx.retiredDeviceIds.has(n.deviceId)));
  if (nodeIds.length > 1)
    return nodeIds.flatMap((id) => {
      const n = idx.byId.get(id);
      return n ? [{ id, name: n.name }] : [];
    });
  const start = nodeIds[0] ?? idx.root?.id;
  if (!start) return [];
  const out: Array<{ id: string; name: string }> = [];
  const walk = (id: string, depth: number) => {
    for (const k of idx.children.get(id) ?? []) {
      if (isNonMeteredKind(k.kind) && depth < 8) walk(k.id, depth + 1);
      else if (!k.isTotal && usable(k)) out.push({ id: k.id, name: k.name });
    }
  };
  walk(start, 0);
  return out;
}
