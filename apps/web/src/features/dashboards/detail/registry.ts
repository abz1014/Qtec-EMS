import type { GadgetDoc, GadgetType } from '@qtech-ems/contracts';
import type { DetailCtx, DetailHook } from './types';
import { useBalanceDetail } from './views/balanceDetail';
import { useCarbonDetail } from './views/carbonDetail';
import { useEnergyDetail } from './views/energyDetail';
import { useEventsDetail } from './views/eventsDetail';
import { useHealthDetail } from './views/healthDetail';
import { useHeatmapDetail } from './views/heatmapDetail';
import { useDemandDetail, useKpiDetail, useLineProfileDetail } from './views/lineDetail';
import { usePowerFactorDetail } from './views/pfDetail';
import { useRankingDetail } from './views/rankingDetail';

export interface DetailSpec {
  hook: DetailHook;
  /** The view can draw a comparison period. */
  compare: boolean;
  /** "Open in Trends" makes sense (the view reads meter data). */
  trends: boolean;
}

/** Redesign gadget types have no detail view until their task registers one: an explicit empty state. */
export const DETAIL_NOT_AVAILABLE = 'The detail view for this gadget is not available yet.';
const useUnavailableDetail: DetailHook = () => ({
  state: 'empty',
  title: 'Not available yet',
  reason: DETAIL_NOT_AVAILABLE,
});
const UNAVAILABLE_SPEC: DetailSpec = { hook: useUnavailableDetail, compare: false, trends: false };

const SPECS: Partial<Record<GadgetType, DetailSpec>> = {
  kpi: { hook: useKpiDetail, compare: true, trends: true },
  line_profile: { hook: useLineProfileDetail, compare: true, trends: true },
  demand_mdi: { hook: useDemandDetail, compare: true, trends: true },
  energy_kpi: { hook: useEnergyDetail, compare: true, trends: true },
  period_compare: { hook: useEnergyDetail, compare: true, trends: true },
  power_factor: { hook: usePowerFactorDetail, compare: true, trends: true },
  ranking: { hook: useRankingDetail, compare: true, trends: true },
  heatmap: { hook: useHeatmapDetail, compare: false, trends: true },
  carbon: { hook: useCarbonDetail, compare: true, trends: true },
  energy_balance: { hook: useBalanceDetail, compare: false, trends: true },
  fleet_health: { hook: useHealthDetail, compare: false, trends: false },
  device_status: { hook: useHealthDetail, compare: false, trends: false },
  recent_events: { hook: useEventsDetail, compare: false, trends: false },
};

/** A tile that shows today's energy (the overview's `today_kwh`) opens the energy view, not a power trend. */
const isEnergyKpi = (g: GadgetDoc) => g.type === 'kpi' && g.measurement === 'today_kwh';

export function detailSpecFor(g: GadgetDoc): DetailSpec {
  return isEnergyKpi(g)
    ? { hook: useEnergyDetail, compare: true, trends: true }
    : (SPECS[g.type] ?? UNAVAILABLE_SPEC);
}

/** The measurement the detail reads: the energy counter for a today's-energy tile. */
export function detailMeasurement(g: GadgetDoc, fallback: string): string {
  return isEnergyKpi(g) ? 'e_act_del' : fallback;
}

export type { DetailCtx };
