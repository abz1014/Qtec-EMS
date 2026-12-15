import {
  GADGET_META,
  GADGET_TYPES,
  type GadgetSpan,
  type GadgetType,
  type PeriodPreset,
} from '@qtech-ems/contracts';
import { getGadgetDefinition, listGadgetDefinitions } from '../gadgets/registry';
import { listV2GadgetTypes } from '../v2/gadgets/registry';

/** Which dashboard interface a list is for. v1 is the old registry; v2 is the redesign one. */
export type GadgetUi = 'v1' | 'v2';

export interface GadgetTypeChoice {
  type: GadgetType;
  label: string;
}

/** v2 name of a type: always the contract's label, so load order never changes it. */
export const v2TypeLabel = (type: string): string => GADGET_META[type as GadgetType]?.label ?? type;

/** Display name of a type in the given interface. v1 keeps the v1 definition's label. */
export const gadgetTypeLabel = (type: string, ui: GadgetUi = 'v1'): string =>
  ui === 'v2' ? v2TypeLabel(type) : (getGadgetDefinition(type)?.label ?? v2TypeLabel(type));

/**
 * The types offered by "Add gadget" and the type picker. v1: the v1 registry. v2: the types that have a v2
 * body. `keep` stays selectable even when it is not registered (a stored doc with an unknown or retired type).
 */
export function gadgetTypeChoices(ui: GadgetUi, keep?: string): GadgetTypeChoice[] {
  if (ui === 'v1') {
    const list = listGadgetDefinitions().map((d) => ({ type: d.type, label: d.label }));
    if (keep && !list.some((c) => c.type === keep))
      list.push({ type: keep as GadgetType, label: gadgetTypeLabel(keep, 'v1') });
    return list;
  }
  const registered = new Set<string>(listV2GadgetTypes());
  if (keep) registered.add(keep);
  return GADGET_TYPES.filter((t) => registered.has(t)).map((type) => ({
    type,
    label: v2TypeLabel(type),
  }));
}

/** Periods a type offers in v2 (first = default). Empty = no period control (weather). */
export const v2PeriodsFor = (type: string): readonly PeriodPreset[] =>
  GADGET_META[type as GadgetType]?.periods ?? [];

/**
 * Default width of a new v2 gadget: the width the seeded dashboards give that type, so values are not cut.
 * A type not listed uses 6.
 */
const V2_DEFAULT_SPAN: Partial<Record<GadgetType, GadgetSpan>> = {
  kpi: 12,
  line_profile: 12,
  period_compare: 12,
  ranking: 12,
  ranking_by_day: 12,
  sankey: 12,
  device_status: 12,
  demand_mdi: 12,
  energy_pf_combo: 12,
  energy_balance: 12,
  balance_by_area: 12,
  fleet_health: 5,
  alarm_summary: 6,
  quantity_trend: 4,
  heatmap: 6,
  cost_total: 6,
  cost_breakdown: 4,
  carbon: 4,
  weather: 4,
  itic_scatter: 6,
};
export const v2DefaultSpan = (type: string): GadgetSpan => V2_DEFAULT_SPAN[type as GadgetType] ?? 6;
