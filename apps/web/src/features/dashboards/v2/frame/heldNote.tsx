import {
  resolvePeriod,
  type GadgetDoc,
  type GadgetType,
  type HierarchyResponse,
  type NodeEnergyNode,
  type PeriodCut,
  type PeriodPreset,
} from '@qtech-ems/contracts';
import { HeldEnergyNote } from '@/shared/energyReview';
import type { ResolvedGadgetSources } from '@/features/dashboards/gadgets/registry';
import { useActiveSite } from '@/shared/site';
import { indexHierarchy } from '@/shared/hierarchy/model';
import { resolveSources } from '@/shared/hierarchy/resolveSources';
import { indexNodes, leafMeters, meteredKids } from '../gadgets/plant/model';
import { heatViewOf } from '../gadgets/plant/HeatmapBody';
import { QUANTITY_TAG, quantityOf } from '../gadgets/summary/periodCompare/model';

/**
 * The gadgets that show energy from the counters, with the period their body uses when the document names none.
 * Live power, volt and alarm gadgets do not read the counters, so a held jump does not change them.
 */
export const ENERGY_GADGET_PERIOD: Partial<Record<GadgetType, PeriodPreset>> = {
  kpi: 'today',
  ranking: 'last_7d',
  ranking_by_day: 'last_7d',
  heatmap: 'last_30d',
  sankey: 'last_30d',
  carbon: 'this_year',
  period_compare: 'week_over_week',
  cost_total: 'last_7d',
  cost_breakdown: 'last_30d',
  energy_balance: 'today',
  balance_by_area: 'today',
  energy_pf_combo: 'last_7d',
};

const ACTIVE = ['e_act_del'];
const ACTIVE_AND_REACTIVE = ['e_act_del', 'e_react_del'];

/** The counters the card's body reads. */
function cardCounters(g: GadgetDoc): readonly string[] {
  // "Daily Energy with Power Factor" and "Site Now" work out a power factor from both
  if (g.type === 'kpi' || g.type === 'energy_pf_combo') return ACTIVE_AND_REACTIVE;
  if (g.type === 'period_compare') return [QUANTITY_TAG[quantityOf(g.options)]];
  return ACTIVE;
}

/**
 * The meters of a whole-site card that draws only what is under the site: Energy by Area and the ranking by day
 * have no figure of the main meter. Null for every other card.
 */
function metersUnderSite(g: GadgetDoc, h: HierarchyResponse): string[] | null {
  const byArea = g.type === 'heatmap' && heatViewOf(g) === 'by_area';
  if (!byArea && g.type !== 'ranking_by_day') return null;
  // the same functions that choose the card's areas and meters
  const ix = indexNodes(h.nodes.map((n) => ({ ...n, nodeId: n.id }) as unknown as NodeEnergyNode));
  const retired = indexHierarchy(h).retiredDeviceIds;
  if (!ix.root) return null;
  if (!byArea) return leafMeters(ix, retired).flatMap((u) => u.deviceIds);
  return meteredKids(ix, ix.root.nodeId, retired).flatMap(
    (k) => resolveSources([k.nodeId], h, { aloneRetired: false })[0]?.deviceIds ?? [],
  );
}

/** The note of one dashboard card: held jumps of its meters that touch its period (and the compared one). */
export function GadgetHeldNote({
  g,
  period,
  cut,
  now,
  sources,
  hierarchy,
  maximized,
  onText,
}: {
  g: GadgetDoc;
  period: PeriodPreset | null;
  cut: PeriodCut | null | undefined;
  now?: number;
  sources: ResolvedGadgetSources;
  /** Says which meters a whole-site card can reach; absent while it could not be read. */
  hierarchy?: HierarchyResponse;
  /** The maximised card has room for names; a card in the grid gives the count. */
  maximized?: boolean;
  /** For the card's CSV. */
  onText?: (text: string | null) => void;
}) {
  const { siteId } = useActiveSite();
  const preset = period ?? g.period ?? ENERGY_GADGET_PERIOD[g.type]!;
  // "Site Now" sets today against yesterday, so a held jump of yesterday changes what it shows
  const compares = g.type === 'period_compare' || g.type === 'kpi';
  // the peak heat map shows kW, which is not read from the counters
  if (g.type === 'heatmap' && heatViewOf(g) === 'peak') return null;
  const under = g.sources.length === 0 && hierarchy ? metersUnderSite(g, hierarchy) : null;
  const r = resolvePeriod(
    preset,
    now ?? Date.now(),
    compares ? 'previous' : 'none',
    cut ?? undefined,
  );
  return (
    <HeldEnergyNote
      siteId={siteId}
      short={!maximized}
      {...(onText ? { onText } : {})}
      mainIds={g.sources.length === 0 && !under ? sources.deviceIds : null}
      treeIds={
        hierarchy
          ? [
              ...hierarchy.nodes.map((n) => n.deviceId),
              ...hierarchy.retired.map((d) => d.id),
            ].filter((id): id is string => !!id)
          : null
      }
      counters={cardCounters(g)}
      from={compares && r.previous ? r.previous.from : r.current.from}
      to={r.current.to}
      // an empty selection is the whole site: a held sub-meter is named too, as its area or cost row leaves it out
      deviceIds={g.sources.length === 0 ? under : sources.deviceIds}
    />
  );
}
