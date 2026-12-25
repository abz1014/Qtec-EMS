import type { ComponentType, ReactNode } from 'react';
import {
  GADGET_TYPES,
  type GadgetDoc,
  type GadgetType,
  type PeriodPreset,
} from '@qtech-ems/contracts';
import type { GadgetCsv } from '@/design/gadget';
import type { ResolvedGadgetSources } from '@/features/dashboards/gadgets/registry';
import { register as registerCost } from './cost';
import { register as registerEnergy } from './energy';
import { register as registerOperations } from './operations';
import { register as registerPlant } from './plant';
import { register as registerSummary } from './summary';

/**
 * Registry of the redesign gadget bodies (v2). Scaffold owner (X2.0) keeps this file; each group folder's
 * `index.ts` calls `registerV2Gadget` for its types. Group owners, wave 2:
 *   gadgets/summary/index.ts: D1 (carbon, period_compare, weather, itic_scatter)
 *   gadgets/plant/index.ts: D2 (ranking, ranking_by_day, heatmap, sankey, device_status)
 *   gadgets/operations/index.ts: D3 (kpi, line_profile, quantity_trend, energy_balance, balance_by_area,
 *     fleet_health, alarm_summary)
 *   gadgets/energy/index.ts: D4 (demand_mdi, energy_pf_combo)
 *   gadgets/cost/index.ts: D4 (cost_total, cost_breakdown)
 * A type without a definition renders as a masked chart placeholder in the dashboard frame.
 */
/** The balance service cuts its day and month bars at midnight: these periods stay midnight to midnight. */
export const BALANCE_MIDNIGHT_PRESETS: readonly PeriodPreset[] = [
  'last_7d',
  'last_30d',
  'this_year',
  'last_12m_over_prev',
];

export interface V2GadgetProps {
  doc: GadgetDoc;
  /** Selected period (null for gadgets without a period control). */
  period: PeriodPreset | null;
  /** True in the maximize overlay. */
  maximized: boolean;
  /** Meters the gadget reads, from the shared resolver (empty selection = site total). */
  sources: ResolvedGadgetSources;
}

export interface V2GadgetDefinition {
  type: GadgetType;
  Body: ComponentType<V2GadgetProps>;
  /** A fleet gadget (meters online, events): reads every enabled meter, so it needs no hierarchy to render. */
  allMeters?: boolean;
  /** Tabular data for Export CSV and the maximize table. */
  toCsv?: (p: Omit<V2GadgetProps, 'maximized'>) => GadgetCsv | null;
  /** Content of the maximize overlay instead of chart + table. */
  detail?: (p: Omit<V2GadgetProps, 'maximized'>) => ReactNode;
  /** The card header shows the Preview badge while no tariff rates are set (cost gadgets). */
  previewWhenTariffUnset?: boolean;
  /**
   * The gadget keeps midnight period cuts (cost gadgets: the cost service cuts days at midnight, and the demand / MDI
   * gadget: MDI stays a billing-period figure, owner answer). Its range line and "Today" tooltip then show midnight dates.
   */
  midnightPeriods?: boolean;
  /** A cost card: its periods follow the production day except for the billing-month figures (owner answer C5). */
  costPeriods?: boolean;
  /** Periods that stay midnight to midnight for this gadget; the others follow the production day. */
  midnightFor?: readonly PeriodPreset[];
}

const defs = new Map<GadgetType, V2GadgetDefinition>();
let loaded = false;

export function registerV2Gadget(def: V2GadgetDefinition): void {
  // load the groups first, so a later lazy load never replaces what is registered here
  ensureRegistered();
  defs.set(def.type, def);
}

/** Test only: forget every registration, so the next lookup loads the groups afresh. */
export function resetV2GadgetsForTest(): void {
  defs.clear();
  loaded = false;
}

/** Group modules register lazily on first lookup (they import this file, so no registration at import time). */
function ensureRegistered(): void {
  if (loaded) return;
  loaded = true;
  registerSummary();
  registerPlant();
  registerOperations();
  registerEnergy();
  registerCost();
}

export function getV2Gadget(type: string): V2GadgetDefinition | undefined {
  ensureRegistered();
  return defs.get(type as GadgetType);
}

/** Every type that has a v2 body, in the contract's order. The "Add gadget" list is built from this. */
export function listV2GadgetTypes(): GadgetType[] {
  ensureRegistered();
  return GADGET_TYPES.filter((t) => defs.has(t));
}
