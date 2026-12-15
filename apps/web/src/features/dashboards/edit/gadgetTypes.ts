import { GADGET_META, GADGET_TYPES, type GadgetType } from '@qtech-ems/contracts';
import { getGadgetDefinition } from '../gadgets/registry';
import { listV2GadgetTypes } from '../v2/gadgets/registry';

/** Display name of a type: the v1 definition's label when loaded, else the contract's label. */
export const gadgetTypeLabel = (type: string): string =>
  getGadgetDefinition(type)?.label ?? GADGET_META[type as GadgetType]?.label ?? type;

/**
 * The types offered by "Add gadget" and the type picker: the v2 registry, not the v1 one. `keep` is a type
 * that stays selectable even when it is not registered (a stored doc with an unknown or retired type).
 */
export function gadgetTypeChoices(keep?: string): { type: GadgetType; label: string }[] {
  const registered = new Set<string>(listV2GadgetTypes());
  if (keep) registered.add(keep);
  return GADGET_TYPES.filter((t) => registered.has(t)).map((type) => ({
    type,
    label: gadgetTypeLabel(type),
  }));
}
