/**
 * The Plant Summary system dashboard (DOC-003 A16): a read-only DashboardDoc built in code from the
 * user's own hierarchy. Nothing here names a load: sources are the site root and its direct children,
 * whatever the engineer called them.
 */
import {
  makeNodeLayout,
  parseDashboardDoc,
  type DashboardDoc,
  type GadgetDoc,
} from '@qtech-ems/contracts';
import { indexHierarchy, resolveSources } from '@/shared/hierarchy';
import type { HierarchyResponse } from '@qtech-ems/contracts';

export const PLANT_SUMMARY_ID = 'plant-summary';
export const PLANT_SUMMARY_NAME = 'Plant Summary';

/** ready: a hierarchy with meters. empty: nothing saved yet (revision 0). no_meters: nodes but no meter placed. */
export type PlantSummaryMode = 'ready' | 'empty' | 'no_meters';

export function plantSummaryMode(h: HierarchyResponse | undefined | null): PlantSummaryMode {
  if (!h || h.nodes.length === 0) return 'empty';
  const idx = indexHierarchy(h);
  if (!idx.root) return 'empty';
  return resolveSources([idx.root.id], idx)[0]!.deviceIds.length === 0 ? 'no_meters' : 'ready';
}

type G = Omit<GadgetDoc, 'sources' | 'options' | 'compare' | 'period'> &
  Partial<Pick<GadgetDoc, 'sources' | 'options' | 'compare' | 'period'>>;

const gadget = (g: G): GadgetDoc => ({
  sources: [],
  options: {},
  compare: 'none',
  period: 'today_over_yesterday',
  ...g,
});

export interface PlantSummaryInput {
  hierarchy: HierarchyResponse | undefined | null;
  /** Contract MDI from the site settings; null = not configured. */
  contractMdiKw: number | null;
}

/** The dashboard for the current hierarchy; a friendly fallback of device-level gadgets when it is empty. */
export function buildPlantSummary({ hierarchy, contractMdiKw }: PlantSummaryInput): DashboardDoc {
  const mode = plantSummaryMode(hierarchy);
  if (mode !== 'ready') {
    return parseDashboardDoc({
      id: PLANT_SUMMARY_ID,
      name: PLANT_SUMMARY_NAME,
      schemaVersion: 1,
      gadgets: [
        gadget({ id: 'fleet', type: 'fleet_health', title: 'Meters online', span: 4 }),
        gadget({ id: 'events', type: 'recent_events', title: 'Recent events', span: 4 }),
        gadget({
          id: 'energy',
          type: 'energy_kpi',
          title: 'Energy today',
          span: 4,
          measurement: 'e_act_del',
        }),
        gadget({ id: 'devices', type: 'device_status', title: 'Meters', span: 12 }),
      ],
    });
  }
  const idx = indexHierarchy(hierarchy!);
  const root = idx.root!;
  const site = [{ kind: 'node' as const, id: root.id }];
  // The shared layout (same as the API plans): supply and transformer levels are looked through per direct
  // child, retired incomers are ignored. An incomer part with nothing else below it is a source itself
  // (its transformer, which resolves to that incomer), so it does not drop out and the shares add up.
  const retired = new Set(hierarchy!.retired.map((d) => d.id));
  const parts = makeNodeLayout(hierarchy!.nodes, retired)(root.id).parts;
  const belowNodes: { id: string }[] = parts.flatMap((p) =>
    p.inc && p.leaves.length === 0 && p.inc.parentId !== null ? [{ id: p.inc.parentId }] : p.leaves,
  );
  const below = belowNodes.slice(0, 200).map((n) => ({ kind: 'node' as const, id: n.id }));

  const gadgets: GadgetDoc[] = [
    gadget({
      id: 'site-load',
      type: 'kpi',
      title: 'Site load',
      span: 3,
      sources: site,
      measurement: 'p_total',
    }),
    gadget({
      id: 'energy-today',
      type: 'energy_kpi',
      title: 'Energy today',
      span: 3,
      sources: site,
      measurement: 'e_act_del',
    }),
    gadget({
      id: 'peak-demand',
      type: 'demand_mdi',
      title: 'Peak demand vs MDI',
      span: 3,
      sources: site,
      measurement: 'p_total',
      period: 'this_month',
      options: { contractMdiKw },
    }),
    gadget({
      id: 'power-factor',
      type: 'power_factor',
      title: 'Power factor',
      span: 3,
      sources: site,
      measurement: 'e_act_del',
    }),
    gadget({ id: 'fleet', type: 'fleet_health', title: 'Meters online', span: 3 }),
    gadget({
      id: 'carbon',
      type: 'carbon',
      title: 'Carbon',
      span: 3,
      sources: site,
      measurement: 'e_act_del',
      period: 'this_month',
    }),
    gadget({
      id: 'balance',
      type: 'energy_balance',
      title: 'Energy balance',
      span: 6,
      sources: site,
      measurement: 'e_act_del',
      period: 'today',
    }),
    gadget({
      id: 'load-profile',
      type: 'line_profile',
      title: 'Load profile',
      span: 6,
      sources: site,
      measurement: 'p_total',
      period: 'last_24h',
      options: {
        maxSeries: 1,
        limit: contractMdiKw === null ? null : { value: contractMdiKw, label: 'Contract MDI' },
      },
    }),
    gadget({
      id: 'weekly',
      type: 'period_compare',
      title: 'Weekly compare',
      span: 6,
      sources: site,
      measurement: 'e_act_del',
      period: 'week_over_week',
    }),
    gadget({
      id: 'heatmap',
      type: 'heatmap',
      title: 'Hour by day',
      span: 6,
      sources: site,
      measurement: 'e_act_del',
      period: 'last_7d',
    }),
    ...(below.length
      ? [
          gadget({
            id: 'ranking',
            type: 'ranking',
            title: 'Feeder ranking',
            span: 6,
            sources: below,
            measurement: 'e_act_del',
            period: 'last_7d',
          }),
        ]
      : []),
    gadget({
      id: 'events',
      type: 'recent_events',
      title: 'Recent events',
      span: below.length ? 12 : 6,
    }),
  ];
  return parseDashboardDoc({
    id: PLANT_SUMMARY_ID,
    name: PLANT_SUMMARY_NAME,
    schemaVersion: 1,
    gadgets,
  });
}
