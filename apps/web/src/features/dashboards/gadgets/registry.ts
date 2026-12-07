import type { GadgetDoc, GadgetType } from '@qtech-ems/contracts';
import { indexHierarchy } from '@/shared/hierarchy/model';
import {
  pruneNested,
  resolveSources,
  type ResolvedSource,
} from '@/shared/hierarchy/resolveSources';
import type { HierarchyResponse } from '@qtech-ems/contracts';
import type { AnyGadgetDefinition } from './types';

const defs = new Map<GadgetType, AnyGadgetDefinition>();

/** Register (or replace) the definition for a gadget type. */
export function registerGadget(def: AnyGadgetDefinition): void {
  defs.set(def.type, def);
}

export function getGadgetDefinition(type: string): AnyGadgetDefinition | undefined {
  return defs.get(type as GadgetType);
}

export function listGadgetDefinitions(): AnyGadgetDefinition[] {
  return [...defs.values()];
}

/** Doc options merged over the defaults; invalid options fall back to the defaults. */
export function resolveOptions(def: AnyGadgetDefinition, options: GadgetDoc['options']) {
  const merged = { ...def.defaultOptions, ...options };
  const r = def.optionsSchema.safeParse(merged);
  return r.success ? r.data : def.defaultOptions;
}

/**
 * True when the gadget host must load the hierarchy first: a node source, or no sources at all (an empty list
 * means the site's total meter, which only the hierarchy can name).
 */
export const hasNodeSources = (sources: GadgetDoc['sources']) =>
  sources.length === 0 || sources.some((s) => s.kind === 'node');

export interface ResolvedGadgetSources {
  /** Distinct device ids to read; null = all enabled devices (no sources in the doc). */
  deviceIds: string[] | null;
  groups: ResolvedSource[] | null;
}

/**
 * Devices a gadget reads.
 * - No sources means the site's total meter (the root's is_total meter), not every meter. A gadget about the
 *   fleet itself (`allMeters`: meters online, events) keeps reading all enabled devices, as does a site with
 *   no total meter.
 * - Device sources are read directly; node sources resolve through the hierarchy (A12 `resolveSources`:
 *   the total meter, else the sum of the children). Without a hierarchy a node source resolves to nothing.
 * - A meter is never added together with its own ancestors or descendants: the ancestor wins.
 */
export function resolveGadgetSources(
  sources: GadgetDoc['sources'],
  hierarchy?: HierarchyResponse | null,
  opts?: { allMeters?: boolean },
): ResolvedGadgetSources {
  if (sources.length === 0) {
    const root = hierarchy ? indexHierarchy(hierarchy).root : null;
    if (opts?.allMeters || !hierarchy || !root) return { deviceIds: null, groups: null };
    const r = resolveSources([root.id], hierarchy)[0]!;
    // 'total': the total meter. 'sum': a site with no total meter reads the look-through of its direct children
    // (never "all enabled meters", which would add a parent meter and its sub-meters together).
    return r.mode === 'total' || r.mode === 'sum'
      ? { deviceIds: r.deviceIds, groups: [r] }
      : { deviceIds: null, groups: null };
  }
  let kept = sources;
  if (hierarchy) {
    const idx = indexHierarchy(hierarchy);
    const nodeOfDevice = new Map(
      hierarchy.nodes.filter((n) => n.deviceId).map((n) => [n.deviceId as string, n.id]),
    );
    const key = (s: GadgetDoc['sources'][number]) =>
      s.kind === 'device' ? (nodeOfDevice.get(s.id) ?? `unassigned:${s.id}`) : s.id;
    const survivors = new Set(pruneNested(sources.map(key), idx));
    kept = sources.filter((s) => survivors.has(key(s)));
  }
  const groups: ResolvedSource[] = kept.map((s) => {
    if (s.kind === 'device')
      return {
        selectionId: s.id,
        label: s.id,
        mode: 'device',
        deviceIds: [s.id],
        meterCount: 1,
        retiredDeviceIds: [],
      };
    // a gadget whose only source is one retired meter reads that meter's own history
    const r = hierarchy
      ? resolveSources([s.id], hierarchy, { aloneRetired: kept.length === 1 })[0]
      : undefined;
    return (
      r ?? {
        selectionId: s.id,
        label: s.id,
        mode: 'unknown',
        deviceIds: [],
        meterCount: 0,
        retiredDeviceIds: [],
      }
    );
  });
  return { deviceIds: [...new Set(groups.flatMap((g) => g.deviceIds))], groups };
}

/** Device ids only (kept for callers that have no hierarchy). */
export function resolveDeviceIds(sources: GadgetDoc['sources']): string[] | null {
  return resolveGadgetSources(sources).deviceIds;
}
