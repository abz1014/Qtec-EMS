import {
  buildCoverage,
  isNonMeteredKind,
  type HierarchyNode,
  type HierarchyResponse,
  type MeterCoverage,
  type NodeEnergy,
} from '@qtech-ems/contracts';
import { bucketKwh } from '@/features/energy/model';
import { resolveSources, type ResolvedSource } from '@/shared/hierarchy/resolveSources';

export interface MeterRow {
  deviceId: string;
  name: string;
  isTotal: boolean;
}

/** Meters the builder offers: enabled devices placed in the tree (retired ones are never offered), in tree order. */
export function builderMeters(h: HierarchyResponse | undefined): MeterRow[] {
  if (!h?.nodes) return [];
  const retired = new Set((h.retired ?? []).map((r) => r.id));
  return h.nodes
    .filter((n) => n.kind === 'meter' && n.deviceId && !retired.has(n.deviceId))
    .map((n) => ({ deviceId: n.deviceId!, name: n.name, isTotal: n.isTotal }));
}

/**
 * The bars of Energy by Meter: the site's metered children (supply and transformer levels looked through),
 * each resolved by the shared resolver, so an area with its own Total meter is that meter (ancestor wins) and
 * otherwise the sum of what is below it. Retired meters are excluded everywhere. The site's own Total meter is
 * the whole plant, not a bar, and a retired meter directly under the site is dropped before resolving.
 */
export function stackSources(h: HierarchyResponse | undefined): ResolvedSource[] {
  if (!h || !Array.isArray(h.nodes) || !Array.isArray(h.retired)) return [];
  const root = h.nodes.find((n) => n.parentId === null);
  if (!root) return [];
  const retired = new Set((h.retired ?? []).map((r) => r.id));
  const kids = new Map<string, HierarchyNode[]>();
  for (const n of h.nodes)
    if (n.parentId) kids.set(n.parentId, [...(kids.get(n.parentId) ?? []), n]);
  const bars: HierarchyNode[] = [];
  const walk = (id: string, depth: number) => {
    for (const k of kids.get(id) ?? []) {
      if (isNonMeteredKind(k.kind)) {
        if (depth < 8) walk(k.id, depth + 1);
      } else if (k.kind === 'meter' && (k.isTotal || (k.deviceId && retired.has(k.deviceId))))
        continue;
      else bars.push(k);
    }
  };
  walk(root.id, 0);
  return resolveSources(
    bars.map((b) => b.id),
    h,
  ).filter((s) => s.mode !== 'empty' && s.mode !== 'unknown' && s.deviceIds.length > 0);
}

export interface EnergyGrid {
  times: number[];
  /** One array per source, aligned to `times`: the sum of the source's devices per bucket, null for a gap. */
  values: Array<Array<number | null>>;
}

/** kWh per bucket for each source from a `/energy/nodes` response. A bucket with no reading stays null. */
export function energyGrid(
  data: NodeEnergy | undefined,
  sources: ReadonlyArray<{ deviceIds: readonly string[] }>,
): EnergyGrid {
  const devs = data?.devices ?? [];
  const times = [...new Set(devs.flatMap((d) => d.series.map((b) => Date.parse(b.ts))))].sort(
    (a, b) => a - b,
  );
  const at = new Map(times.map((t, i) => [t, i]));
  const values = sources.map((s) => {
    const out: Array<number | null> = times.map(() => null);
    for (const id of s.deviceIds) {
      const d = devs.find((x) => x.deviceId === id);
      for (const b of d?.series ?? []) {
        const v = bucketKwh(b, d?.unit ?? null);
        if (v === null) continue;
        const i = at.get(Date.parse(b.ts))!;
        out[i] = (out[i] ?? 0) + v;
      }
    }
    return out;
  });
  return { times, values };
}

/** Enabled (not retired) meter device ids in the subtree of `nodeId`, the node itself included. */
export function subtreeMeters(h: HierarchyResponse, nodeId: string): Set<string> {
  const retired = new Set((h.retired ?? []).map((r) => r.id));
  const kids = new Map<string, HierarchyNode[]>();
  for (const n of h.nodes)
    if (n.parentId) kids.set(n.parentId, [...(kids.get(n.parentId) ?? []), n]);
  const out = new Set<string>();
  const seen = new Set<string>();
  const walk = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    const n = h.nodes.find((x) => x.id === id);
    if (n?.kind === 'meter' && n.deviceId && !retired.has(n.deviceId)) out.add(n.deviceId);
    for (const k of kids.get(id) ?? []) walk(k.id);
  };
  walk(nodeId);
  return out;
}

/** Which meters of the bars have no data, or too little of the period, for the note next to them (OD-11). */
export function deviceCoverage(
  devices: NodeEnergy['devices'],
  sources: ReadonlyArray<{ deviceIds: readonly string[] }>,
  h: HierarchyResponse | undefined,
): MeterCoverage | null {
  if (devices.length === 0) return null;
  const meters = [...new Set(sources.flatMap((s) => s.deviceIds))];
  return buildCoverage(
    meters.map((id) => {
      const name = h?.nodes.find((n) => n.deviceId === id)?.name ?? id;
      const d = devices.find((x) => x.deviceId === id);
      return {
        id,
        name,
        hasData: !!d && d.total !== null,
        reason: d?.reason ?? null,
        ...(d?.coverage !== undefined ? { pct: d.coverage } : {}),
      };
    }),
  );
}
