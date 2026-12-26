import {
  fromFeedersNote,
  lostIncomers,
  resolvePeriod,
  retiredIdsForWindow,
  type GadgetDoc,
  type HierarchyResponse,
  type PeriodCut,
  type PeriodPreset,
} from '@qtech-ems/contracts';
import type { ResolvedGadgetSources } from '@/features/dashboards/gadgets/registry';
import { indexHierarchy } from '@/shared/hierarchy/model';
import { feederNotesOf } from '@/shared/hierarchy/resolveSources';
import { heatViewOf } from '../gadgets/plant/HeatmapBody';

/**
 * How a card gets its figures where an incomer is missing:
 * - `read`: it adds up the meters its sources resolve to, so only the incomers behind those figures count.
 * - `areas`: it draws every area under its selection, from the same meters.
 * - `period`: it draws areas from the node totals of its period, which keep the incomer up to its date.
 * - `balance`: as `period`, under one node; the node's own lost incomer is said by the card's empty state.
 * Null: no feeders' sum, or its own sentence (cost: the API's; maximum demand and Site Now: in the card).
 */
function kindOf(g: GadgetDoc): 'read' | 'areas' | 'period' | 'balance' | null {
  switch (g.type) {
    case 'carbon':
    case 'period_compare':
    case 'energy_pf_combo':
    case 'quantity_trend':
    case 'line_profile':
      return 'read';
    case 'heatmap':
      return heatViewOf(g) === 'peak' ? null : heatViewOf(g) === 'by_area' ? 'areas' : 'read';
    case 'ranking_by_day':
      return 'areas';
    case 'ranking':
    case 'sankey':
      return 'period';
    case 'energy_balance':
    case 'balance_by_area':
      return 'balance';
    default:
      return null;
  }
}

/** The fallbacks of the bodies, for a document that names no period. */
const FALLBACK: Partial<Record<GadgetDoc['type'], PeriodPreset>> = {
  ranking: 'last_7d',
  sankey: 'last_30d',
  energy_balance: 'last_30d',
  balance_by_area: 'last_30d',
};

/** "one: from feeders, incomer missing. …" for every area a card's figures are read from that way (F-11). */
export function incomerNote({
  g,
  period,
  cut,
  now,
  sources,
  hierarchy,
}: {
  g: GadgetDoc;
  period: PeriodPreset | null;
  cut: PeriodCut | null | undefined;
  now?: number;
  sources: ResolvedGadgetSources;
  hierarchy: HierarchyResponse | undefined;
}): string | null {
  const kind = kindOf(g);
  if (!kind || !hierarchy) return null;
  const ix = indexHierarchy(hierarchy);
  const picked = g.sources.filter((s) => s.kind === 'node').map((s) => s.id);
  let out: ReadonlySet<string> = ix.retiredDeviceIds;
  if (kind === 'period' || kind === 'balance') {
    const preset = period ?? g.period ?? FALLBACK[g.type]!;
    const { current } = resolvePeriod(preset, now ?? Date.now(), 'none', cut ?? undefined);
    out = retiredIdsForWindow(ix.retired, current.from, current.to);
  }
  if (kind === 'read') return feederNotesOf(sources.groups ?? [], ix).join(' ') || null;
  let found;
  if (kind === 'balance') {
    const node = picked[0] ?? ix.root?.id ?? null;
    found = lostIncomers(hierarchy.nodes, node, out).filter((n) => n.id !== node);
  } else if (g.sources.length === 0) {
    found = lostIncomers(hierarchy.nodes, null, out);
  } else {
    found = picked.flatMap((id) => lostIncomers(hierarchy.nodes, id, out));
  }
  const names = [...new Set(found.map((n) => n.name))];
  return names.length ? names.map(fromFeedersNote).join(' ') : null;
}
