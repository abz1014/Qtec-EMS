import type { GadgetDoc, GadgetType } from '@qtech-ems/contracts';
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
 * Device ids a gadget reads. null = all enabled devices (empty source list). Node sources are a placeholder
 * until A12 `resolveSources`: they are skipped, so a gadget with only node sources reads nothing.
 */
export function resolveDeviceIds(sources: GadgetDoc['sources']): string[] | null {
  if (sources.length === 0) return null;
  return [...new Set(sources.flatMap((s) => (s.kind === 'device' ? [s.id] : [])))];
}
