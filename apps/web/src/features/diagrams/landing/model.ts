import type { HierarchyResponse } from '@qtech-ems/contracts';
import { indexHierarchy, RETIRED_PREFIX, UNASSIGNED_PREFIX } from '@/shared/hierarchy';

export interface LandingCard {
  deviceId: string;
  name: string;
  retired: boolean;
  unassigned: boolean;
  /** Where it sits, e.g. "Production / Compressed Air". Empty for the site root or unassigned. */
  where: string;
}

export interface LandingGroup {
  id: 'subtree' | 'placed' | 'unassigned' | 'retired';
  title: string;
  cards: LandingCard[];
}

/**
 * Device cards for the selected tree node. A node shows every meter below it (not only its total
 * meter). With no selection: placed meters, then the Unassigned and Retired groups.
 */
export function landingGroups(h: HierarchyResponse, selection: string | null): LandingGroup[] {
  const idx = indexHierarchy(h);
  const whereOf = (nodeId: string): string => {
    const out: string[] = [];
    let n = idx.byId.get(nodeId)?.parentId ?? null;
    while (n) {
      const node = idx.byId.get(n);
      if (!node) break;
      if (node.kind !== 'site') out.unshift(node.name);
      n = node.parentId;
    }
    return out.join(' / ');
  };
  const meterCard = (nodeId: string): LandingCard | null => {
    const n = idx.byId.get(nodeId);
    if (!n || n.kind !== 'meter' || !n.deviceId) return null;
    return {
      deviceId: n.deviceId,
      name: n.name,
      retired: idx.retiredDeviceIds.has(n.deviceId),
      unassigned: false,
      where: whereOf(n.id),
    };
  };
  const under = (nodeId: string): LandingCard[] => {
    const self = meterCard(nodeId);
    if (self) return [self];
    return (idx.children.get(nodeId) ?? []).flatMap((c) => under(c.id));
  };
  const unassigned = (ids: string[]): LandingCard[] =>
    h.unassigned
      .filter((d) => ids.includes(d.id))
      .map((d) => ({
        deviceId: d.id,
        name: d.name,
        retired: false,
        unassigned: true,
        where: '',
      }));

  if (selection) {
    if (selection.startsWith(UNASSIGNED_PREFIX)) {
      return [
        {
          id: 'unassigned',
          title: 'Unassigned',
          cards: unassigned([selection.slice(UNASSIGNED_PREFIX.length)]),
        },
      ];
    }
    const nodeId = selection.startsWith(RETIRED_PREFIX)
      ? selection.slice(RETIRED_PREFIX.length)
      : selection;
    const node = idx.byId.get(nodeId);
    return [{ id: 'subtree', title: node ? node.name : 'Selection', cards: under(nodeId) }];
  }
  const all = idx.root ? under(idx.root.id) : [];
  return [
    { id: 'placed', title: 'In the hierarchy', cards: all.filter((c) => !c.retired) },
    { id: 'unassigned', title: 'Unassigned', cards: unassigned(h.unassigned.map((d) => d.id)) },
    { id: 'retired', title: 'Retired', cards: all.filter((c) => c.retired) },
  ].filter((g) => g.cards.length > 0) as LandingGroup[];
}
