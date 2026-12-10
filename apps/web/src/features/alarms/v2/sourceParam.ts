import type { HierarchyResponse } from '@qtech-ems/contracts';
import {
  UNASSIGNED_PREFIX,
  pruneNested,
  resolveSources,
  resolvedDeviceIds,
} from '@/shared/hierarchy';
import { NO_DEVICE } from './model';

/**
 * Device filter of a picked source selection (node ids, as the More filters Sources picker stores them). The
 * resolver rules: no selection means the whole site (no device filter); a node nested under another picked node is
 * dropped (an ancestor and its descendant are never added together); a retired meter is left out of a selection of
 * several, and read on its own as the only selection; a selection with no live meter matches nothing.
 */
export function deviceFilterOfSources(
  nodeIds: readonly string[],
  h: HierarchyResponse | undefined,
): string[] {
  if (nodeIds.length === 0) return [];
  if (!h) return [NO_DEVICE];
  const ids = resolvedDeviceIds(resolveSources(pruneNested(nodeIds, h), h));
  return ids.length ? ids : [NO_DEVICE];
}

/** The words of `?source=` (repeatable, or comma separated), trimmed and without repeats. */
export function parseSourceParam(values: readonly string[]): string[] {
  return [
    ...new Set(
      values
        .flatMap((v) => v.split(','))
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
}

/**
 * Picker selection of `?source=` words. A word is a meter's device id (the device page links with it), else a node
 * id of the hierarchy; ids that are neither are dropped.
 */
export function sourceParamToSelection(words: readonly string[], h: HierarchyResponse): string[] {
  const out: string[] = [];
  for (const w of words) {
    const meter = h.nodes.find((n) => n.kind === 'meter' && n.deviceId === w);
    const id = meter
      ? meter.id
      : h.unassigned.some((d) => d.id === w)
        ? `${UNASSIGNED_PREFIX}${w}`
        : h.nodes.some((n) => n.id === w)
          ? w
          : null;
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

/** The `?source=` value of a picker selection (what `sourceParamToSelection` reads back); '' for no selection. */
export function sourceParamOfSelection(nodeIds: readonly string[]): string {
  return parseSourceParam([
    nodeIds
      .map((id) => (id.startsWith(UNASSIGNED_PREFIX) ? id.slice(UNASSIGNED_PREFIX.length) : id))
      .join(','),
  ]).join(',');
}

export const SOURCE_NOT_FOUND =
  'Source not found: the meter or area in the link no longer exists, so no alarms are listed.';
export const SOURCE_PARTLY_NOT_FOUND =
  'Part of the source in the link no longer exists and is left out.';
export const SOURCE_UNCHECKED =
  'The meters of the source in the link could not be checked, so no alarms are listed.';
