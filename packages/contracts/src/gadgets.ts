/**
 * Per-gadget metadata for the redesign: default period list, the data source each gadget reads and the
 * options of the new gadget types. The mockup (`js/views/dash-*.js`) is the spec for periods and titles.
 *
 * Data rules for every gadget that reads meters (the shared resolver, mockup `EMS.data.resolve`):
 *  1. An empty `sources` list means the SITE TOTAL meter (the root's `isTotal` meter), never "sum of all
 *     meters".
 *  2. Never add a meter together with its own ancestor or descendant: if a selection holds both, the ancestor
 *     wins and its descendants are not added again.
 *  3. Retired (disabled) meters never count in any total or meter count.
 */
import { z } from "zod";
import { REDESIGN_GADGET_TYPES, type GadgetType } from "./dashboard";
import type { PeriodPreset } from "./periods";
import { PeriodPresetSchema } from "./periodSchemas";

export interface GadgetMeta {
  label: string;
  /** One short sentence for the edit form: what the gadget shows and which settings it has. */
  description: string;
  /** Periods offered in the dropdown, first = default. Empty = no period control (live or fixed). */
  periods: readonly PeriodPreset[];
  /** Where the numbers come from (API route or live store). */
  source: string;
  /** Needs a tariff (`tariff_doc`): shows the Preview badge and sample values until rates are set. */
  needsTariff?: boolean;
  /** Preview badge text while the data is absent (THD, unfinished reports). */
  previewBadge?: string;
}

const P30 = ["last_30d", "last_7d", "this_month", "last_month"] as const;
const P12 = ["last_12m_over_prev", "this_year"] as const;

/** Every gadget type has an entry (enforced by the type, and by a unit test). */
export const GADGET_META: Record<GadgetType, GadgetMeta> = {
  kpi: { label: "KPI tile", description: "One live number for the site or the meters you choose.", periods: ["today"], source: "GET /overview" },
  period_compare: {
    label: "Energy usage",
    description: "Energy per day or month against the previous period. Choose kWh or kvarh.",
    periods: [
      "this_week_over_last",
      "last_12m_over_prev",
      "last_7d",
      "last_30d",
      "this_month",
      "this_year",
    ],
    source: "GET /energy/nodes (resolver), compare = previous range",
  },
  ranking: {
    label: "Area energy ranking",
    description: "Ranks the areas under a node by energy used in the period.",
    periods: ["last_7d", "today", "yesterday", "last_30d", "this_month", "last_month"],
    source: "GET /energy/nodes per child of the node",
  },
  heatmap: { label: "Heat map", description: "Energy or peak demand by hour and day, or one map per area.", periods: P30, source: "GET /energy/nodes, hour x day" },
  line_profile: {
    label: "24 h load profile",
    description: "The 24 hour load profile of the site or the meters you choose.",
    periods: ["today", "yesterday"],
    source: "GET /trends (batch) p_total",
  },
  recent_events: {
    label: "Recent voltage events",
    description: "Recent voltage events and their duration.",
    periods: ["last_30d", "last_7d"],
    source: "GET /alarms (history) and GET /events",
  },
  device_status: { label: "Meter status", description: "Which meters are online, late or offline.", periods: ["today"], source: "GET /devices + live store" },
  energy_kpi: { label: "Energy KPI", description: "Energy today against yesterday.", periods: ["today_over_yesterday"], source: "GET /energy/nodes" },
  demand_mdi: {
    label: "Demand vs MDI",
    description: "Highest demand per day or month, with the contract MDI as a limit line.",
    // Daily peak lists the 30-day windows, monthly peak the year ones (two gadgets of one type).
    periods: ["last_30d", "last_7d", "this_month", "last_month", "last_12m_over_prev", "this_year"],
    source: "GET /devices/:id/stats (peak demand) + contract MDI",
  },
  power_factor: { label: "Power factor", description: "Power factor from the energy readings of the period.", periods: P30, source: "GET /energy/nodes (kWh, kvarh)" },
  fleet_health: {
    label: "Data health",
    description: "How complete the data is across all meters.",
    // The mockup's Data Health by Meter gadget lists these five (SD1 follow-up).
    periods: ["last_30d", "last_7d", "today", "yesterday", "this_month", "last_month"],
    source: "GET /data-health",
  },
  energy_balance: { label: "Incomer vs sum of children", description: "Compares an incomer with the sum of the meters below it.", periods: P30, source: "GET /nodes/:id/energy-balance" },
  carbon: { label: "Green KPIs", description: "Emissions from the energy used, with the site emission factor.", periods: ["this_year", "this_month", "last_30d"], source: "GET /energy/nodes x site emission factor" },

  cost_breakdown: {
    label: "Energy cost breakdown",
    description: "Energy cost split by tariff component. Needs tariff rates.",
    periods: ["last_30d", "this_month", "last_month", "this_year"],
    source: "GET /cost",
    needsTariff: true,
    previewBadge: "Preview - needs tariff setup",
  },
  cost_total: {
    label: "Total energy cost",
    description: "Total energy cost for the period. Choose how it is split. Needs tariff rates.",
    periods: ["last_7d", "last_30d", "this_month", "last_month"],
    source: "GET /cost (grain day) or by area",
    needsTariff: true,
    previewBadge: "Preview - needs tariff setup",
  },
  weather: {
    label: "Weather",
    description: "Current weather and the forecast for the site location.",
    periods: [],
    source: "GET /weather (Open-Meteo, site location)",
    // Live (DEV-008): no Preview badge. The not-configured state comes from GET /weather at runtime.
  },
  itic_scatter: {
    label: "Recent voltage events (ITIC)",
    description: "Voltage events plotted by size and duration against the ITIC curve.",
    periods: ["last_30d", "last_7d"],
    source: "GET /alarms (voltage_ln with extremeValue and duration)",
  },
  energy_pf_combo: { label: "Daily energy with power factor", description: "Daily energy with the power factor drawn over it.", periods: ["last_30d", "last_7d", "this_month"], source: "GET /energy/nodes (kWh, kvarh) per day" },
  ranking_by_day: { label: "Meter energy ranking by day", description: "Ranks meters by energy used, day by day.", periods: ["last_7d", "last_30d", "this_month", "last_month"], source: "GET /energy/nodes per meter, grain day" },
  quantity_trend: {
    label: "Quantity trend",
    description: "One quantity over time, one line per meter, against its limit.",
    periods: ["last_7d", "today", "yesterday", "last_30d"],
    source: "GET /trends (batch), virtual ~v_unbalance / ~i_unbalance",
  },
  balance_by_area: { label: "Balance by area", description: "Energy balance of each area under a node.", periods: P30, source: "GET /nodes/:id/energy-balance per area" },
  sankey: {
    label: "Plant energy flow",
    description: "How the energy of a node flows to its areas and meters.",
    periods: ["last_30d", "last_7d", "today", "yesterday", "this_month", "last_month", "this_year"],
    source: "GET /energy/nodes (node, children, residual)",
  },
  alarm_summary: {
    label: "Alarm summary",
    description: "Alarm counts by priority or kind, or communication events only.",
    // The mockup's Communication Events gadget lists these five; the plain alarm summary shares the list.
    periods: ["last_30d", "last_7d", "today", "yesterday", "this_month"],
    source: "GET /alarms and GET /alarms/counts",
  },
  pf_gauge: { label: "Power factor gauge", description: "Power factor as a gauge.", periods: ["today", "last_7d", "last_30d"], source: "GET /energy/nodes (kWh, kvarh)" },
  co2_trend: { label: "CO2 trend", description: "Carbon emissions month by month against a target.", periods: P12, source: "GET /energy/nodes x emission factor; target co2_target_kg_per_month" },
  normalised_kpi: { label: "Normalised KPI", description: "Energy divided by a figure you enter, such as tonnes produced.", periods: ["this_month", "last_month", "this_year"], source: "GET /energy/nodes / GET /kpi-denominators" },
};


/** True for the gadget types added in the redesign (no web renderer until their task lands). */
export const isRedesignGadgetType = (t: string): boolean =>
  (REDESIGN_GADGET_TYPES as readonly string[]).includes(t);

/* ---------- options of the new gadget types (`GadgetDoc.options`) ---------- */

export const QUANTITY_TREND_QUANTITIES = ["v_unbalance", "i_unbalance", "pf", "freq", "thd"] as const;
export const QuantityTrendOptionsSchema = /* @__PURE__ */ z
  .object({
    quantity: /* @__PURE__ */ z.enum(QUANTITY_TREND_QUANTITIES).default("v_unbalance"),
    /** Limit line value in the quantity's unit (percent, Hz, ...). */
    limit: /* @__PURE__ */ z.number().finite().positive().optional(),
  })
  .strict();
export type QuantityTrendOptions = z.infer<typeof QuantityTrendOptionsSchema>;

export const HEATMAP_VIEWS = ["energy", "peak", "by_area"] as const;
/** Options of `heatmap`: site energy, peak demand, or one energy map per area (hour x day). */
export const HeatmapOptionsSchema = /* @__PURE__ */ z
  .object({ view: /* @__PURE__ */ z.enum(HEATMAP_VIEWS).default("energy") })
  .strict();
export type HeatmapOptions = z.infer<typeof HeatmapOptionsSchema>;

export const PERIOD_COMPARE_QUANTITIES = ["kwh", "kvarh"] as const;
/** Options of `period_compare`: which energy quantity the bars show (default active energy). */
export const PeriodCompareOptionsSchema = /* @__PURE__ */ z
  .object({ quantity: /* @__PURE__ */ z.enum(PERIOD_COMPARE_QUANTITIES).default("kwh") })
  .strict();
export type PeriodCompareOptions = z.infer<typeof PeriodCompareOptionsSchema>;

export const COST_TOTAL_VIEWS = ["by_day_stacked", "by_day_grouped", "by_component", "by_area"] as const;
export const CostTotalOptionsSchema = /* @__PURE__ */ z
  .object({ view: /* @__PURE__ */ z.enum(COST_TOTAL_VIEWS).default("by_day_stacked") })
  .strict();
export type CostTotalOptions = z.infer<typeof CostTotalOptionsSchema>;

export const AlarmSummaryOptionsSchema = /* @__PURE__ */ z
  .object({
    groupBy: /* @__PURE__ */ z.enum(["priority", "kind"]).default("priority"),
    /** `comm` lists communication events only (the mockup's Communication Events gadget). */
    scope: /* @__PURE__ */ z.enum(["all", "comm"]).default("all"),
  })
  .strict();
export type AlarmSummaryOptions = z.infer<typeof AlarmSummaryOptionsSchema>;

export const Co2TrendOptionsSchema = /* @__PURE__ */ z
  .object({
    /** Overrides the site setting `co2_target_kg_per_month` for this gadget only. */
    targetKgPerMonth: /* @__PURE__ */ z.number().finite().positive().optional(),
  })
  .strict();
export type Co2TrendOptions = z.infer<typeof Co2TrendOptionsSchema>;

export const NormalisedKpiOptionsSchema = /* @__PURE__ */ z
  .object({
    /** `KpiDenominator.id` the energy is divided by. */
    denominatorId: /* @__PURE__ */ z.string().min(1).max(64).optional(),
  })
  .strict();
export type NormalisedKpiOptions = z.infer<typeof NormalisedKpiOptionsSchema>;

export const EmptyGadgetOptionsSchema = /* @__PURE__ */ z.object({}).strict();

/** Options schema per redesign gadget type. Existing types keep their registry-owned schemas. */
export const REDESIGN_GADGET_OPTIONS: Partial<Record<GadgetType, z.ZodType>> = {
  cost_breakdown: EmptyGadgetOptionsSchema,
  cost_total: CostTotalOptionsSchema,
  weather: EmptyGadgetOptionsSchema,
  itic_scatter: EmptyGadgetOptionsSchema,
  energy_pf_combo: EmptyGadgetOptionsSchema,
  ranking_by_day: EmptyGadgetOptionsSchema,
  quantity_trend: QuantityTrendOptionsSchema,
  balance_by_area: EmptyGadgetOptionsSchema,
  sankey: EmptyGadgetOptionsSchema,
  alarm_summary: AlarmSummaryOptionsSchema,
  pf_gauge: EmptyGadgetOptionsSchema,
  co2_trend: Co2TrendOptionsSchema,
  normalised_kpi: NormalisedKpiOptionsSchema,
};

/** Default period of a gadget type: the first entry of its list. */
export function defaultPeriodFor(type: GadgetType): PeriodPreset | null {
  return GADGET_META[type].periods[0] ?? null;
}

export const GadgetPeriodListSchema = /* @__PURE__ */ z.array(PeriodPresetSchema).max(12);
