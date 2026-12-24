/** The site as the "for" menu and the chart see it. Pure: what a place reads, what it is called, and what is in it. */
import { incomerDeviceIds, type HierarchyNode, type HierarchyResponse } from '@qtech-ems/contracts';
import { builderMeters, stackSources, subtreeMeters } from '../v2/stack';
import type { ResolvedSource } from '@/shared/hierarchy/resolveSources';
import { EACH, SITE } from './view';

export interface Plant {
  rootId: string | null;
  nodes: HierarchyNode[];
  byId: Map<string, HierarchyNode>;
  /** Device ids of retired meters. */
  retired: Set<string>;
  /** Name of every known device (placed, not placed or retired). */
  names: Map<string, string>;
  unassigned: Array<{ id: string; name: string }>;
  /** The bars of Energy by Meter. */
  bars: ResolvedSource[];
  /** Device ids of placed, not retired meters. */
  placed: Set<string>;
  /** Every meter below each bar, by the bar's selection id. */
  below: Map<string, Set<string>>;
}

export function plantOf(h: HierarchyResponse | undefined): Plant {
  const nodes = h?.nodes ?? [];
  const names = new Map<string, string>();
  for (const n of nodes) if (n.kind === 'meter' && n.deviceId) names.set(n.deviceId, n.name);
  for (const d of [...(h?.unassigned ?? []), ...(h?.retired ?? [])])
    if (!names.has(d.id)) names.set(d.id, d.name);
  const bars = stackSources(h);
  return {
    placed: new Set(builderMeters(h).map((m) => m.deviceId)),
    below: new Map(bars.map((b) => [b.selectionId, subtreeMeters(h!, b.selectionId)])),
    rootId: nodes.find((n) => n.parentId === null)?.id ?? null,
    nodes,
    byId: new Map(nodes.map((n) => [n.id, n])),
    retired: new Set((h?.retired ?? []).map((r) => r.id)),
    names,
    unassigned: h?.unassigned ?? [],
    bars,
  };
}

export const isSiteSrc = (p: Plant, src: string): boolean => src === SITE || src === p.rootId;

export interface PlaceRead {
  /** Device ids the place is measured by (several incomers are summed by the API for additive values). */
  ids: string[];
  /** Why there is nothing to read. */
  missing?: 'gone' | 'retired' | 'empty';
}

export function readOf(p: Plant, src: string): PlaceRead {
  if (src === EACH) return { ids: [...new Set(p.bars.flatMap((b) => b.deviceIds))] };
  if (src.startsWith('dev:')) {
    const id = src.slice(4);
    if (p.retired.has(id)) return { ids: [], missing: 'retired' };
    return p.names.has(id) ? { ids: [id] } : { ids: [], missing: 'gone' };
  }
  const id = src === SITE ? p.rootId : src;
  const node = id ? p.byId.get(id) : undefined;
  if (!node) return { ids: [], missing: 'gone' };
  if (node.kind === 'meter' && node.deviceId && p.retired.has(node.deviceId))
    return { ids: [], missing: 'retired' };
  const ids = incomerDeviceIds(p.nodes, node.id, p.retired);
  return ids.length ? { ids } : { ids, missing: 'empty' };
}

export function placeName(p: Plant, src: string): string {
  if (src === EACH) return 'Each meter';
  if (isSiteSrc(p, src)) return 'Whole site';
  if (src.startsWith('dev:')) return p.names.get(src.slice(4)) ?? src.slice(4);
  return p.byId.get(src)?.name ?? src;
}

/** "reads Main Incomer", or how many incomers the figure adds up. */
export function siteReads(p: Plant): string {
  const { ids } = readOf(p, SITE);
  if (ids.length === 1) return `reads ${p.names.get(ids[0]!) ?? ids[0]}`;
  return ids.length ? `adds ${ids.length} meters` : 'no meter yet';
}

/** The `series=` entry of `/trends` for one tag of a place. */
export function seriesParamOf(p: Plant, src: string, tag: string): string {
  if (src.startsWith('dev:')) return `${src}:${tag}`;
  return `node:${src === SITE ? p.rootId : src}:${tag}`;
}

/** A meter in the "for" menu. */
export interface MeterItem {
  kind: 'meter';
  deviceId: string;
  name: string;
  isTotal: boolean;
  depth: number;
}
export interface PlaceHeading {
  kind: 'heading';
  name: string;
  depth: number;
}

/**
 * "All meters, by place": the hierarchy as headings and meters. Supply and transformer levels that only lead to
 * each other are joined into one heading ("Utility Supply › Transformer 1"). Retired meters are not listed here.
 */
export function meterRows(p: Plant): Array<MeterItem | PlaceHeading> {
  const kids = new Map<string, HierarchyNode[]>();
  for (const n of p.nodes)
    if (n.parentId) kids.set(n.parentId, [...(kids.get(n.parentId) ?? []), n]);
  const live = (n: HierarchyNode): boolean =>
    n.kind === 'meter'
      ? !!n.deviceId && !p.retired.has(n.deviceId)
      : (kids.get(n.id) ?? []).some(live);
  const out: Array<MeterItem | PlaceHeading> = [];
  const walk = (list: HierarchyNode[], depth: number) => {
    for (const n of list.filter(live)) {
      if (n.kind === 'meter') {
        out.push({ kind: 'meter', deviceId: n.deviceId!, name: n.name, isTotal: n.isTotal, depth });
        continue;
      }
      const path = [n.name];
      let at = n;
      let below = (kids.get(at.id) ?? []).filter(live);
      while (below.length === 1 && below[0]!.kind !== 'meter') {
        at = below[0]!;
        path.push(at.name);
        below = (kids.get(at.id) ?? []).filter(live);
      }
      out.push({ kind: 'heading', name: path.join(' › '), depth });
      // a feeder's own meters and sub-places sit one step in
      walk(below, depth + 1);
    }
  };
  if (p.rootId) walk(kids.get(p.rootId) ?? [], 0);
  return out;
}

/** Areas offered as quick picks: every area with something measuring it. */
export function areaPicks(p: Plant): Array<{ src: string; name: string }> {
  return p.nodes
    .filter((n) => n.kind === 'area' && readOf(p, n.id).ids.length > 0)
    .map((n) => ({ src: n.id, name: `${n.name} area` }));
}
