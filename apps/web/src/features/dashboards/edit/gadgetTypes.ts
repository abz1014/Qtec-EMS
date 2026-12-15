import {
  GADGET_META,
  GADGET_TYPES,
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
 * Default width of a new v2 gadget as a share of the grid's columns, taken from the seeded dashboards (a full
 * row, 1/3, 2/5 ...). A type not listed gets a third. The v2 grid lays cards out by `cell`, not `span`.
 */
const V2_DEFAULT_SHARE: Partial<Record<GadgetType, readonly [number, number]>> = {
  kpi: [1, 1],
  line_profile: [1, 1],
  period_compare: [1, 1],
  ranking: [1, 1],
  ranking_by_day: [1, 1],
  sankey: [1, 1],
  device_status: [1, 1],
  demand_mdi: [1, 1],
  energy_pf_combo: [1, 1],
  energy_balance: [1, 1],
  balance_by_area: [1, 1],
  fleet_health: [2, 5],
  alarm_summary: [3, 5],
  quantity_trend: [1, 3],
  heatmap: [1, 2],
  cost_total: [1, 2],
  cost_breakdown: [1, 3],
  carbon: [1, 3],
  weather: [1, 3],
  itic_scatter: [2, 3],
};

/** Grid columns of a dashboard in v2 (a document without a layout has three). */
export const v2Cols = (doc: { layout?: { cols: number } | undefined }): number =>
  doc.layout?.cols ?? 3;

/** Default width in grid cells of a new v2 gadget, clamped to 1..cols. */
export function v2DefaultCellW(type: string, cols: number): number {
  const [n, d] = V2_DEFAULT_SHARE[type as GadgetType] ?? [1, 3];
  return Math.max(1, Math.min(cols, Math.round((cols * n) / d)));
}
