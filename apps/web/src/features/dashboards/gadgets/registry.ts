import type { GadgetDoc, GadgetType } from '@qtech-ems/contracts';
import { resolveSources, type ResolvedSource } from '@/shared/hierarchy/resolveSources';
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

/** True when any source is a hierarchy node, so the gadget host must load the hierarchy first. */
export const hasNodeSources = (sources: GadgetDoc['sources']) =>
  sources.some((s) => s.kind === 'node');

export interface ResolvedGadgetSources {
  /** Distinct device ids to read; null = all enabled devices (no sources in the doc). */
  deviceIds: string[] | null;
  groups: ResolvedSource[] | null;
}

/**
 * Devices a gadget reads. No sources = all enabled devices (null). Device sources are read directly; node
 * sources resolve through the hierarchy (A12 `resolveSources`: the total meter, else the sum of the children).
 * Without a hierarchy a node source resolves to nothing.
 */
export function resolveGadgetSources(
  sources: GadgetDoc['sources'],
  hierarchy?: HierarchyResponse | null,
): ResolvedGadgetSources {
  if (sources.length === 0) return { deviceIds: null, groups: null };
  const groups: ResolvedSource[] = sources.map((s) => {
    if (s.kind === 'device')
      return {
        selectionId: s.id,
        label: s.id,
        mode: 'device',
        deviceIds: [s.id],
        meterCount: 1,
        retiredDeviceIds: [],
      };
    const r = hierarchy ? resolveSources([s.id], hierarchy)[0] : undefined;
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
