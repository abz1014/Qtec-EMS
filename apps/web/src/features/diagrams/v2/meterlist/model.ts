import type { HierarchyNode, HierarchyResponse } from '@qtech-ems/contracts';
import { indexHierarchy } from '@/shared/hierarchy';

export interface MeterCardModel {
  deviceId: string;
  name: string;
  icon: string | null;
  /** Area name for the second line ("Site" for the incomer and meters directly under the site). */
  area: string;
}

export interface MeterListModel {
  /** Active meters in tree order (retired meters are never counted). */
  active: MeterCardModel[];
  /** Retired meters: history only, listed apart and never counted. */
  retired: MeterCardModel[];
}

/** Meter cards of the hierarchy (mockup `meter-list`): one per placed meter, depth-first. */
export function meterListModel(h: HierarchyResponse): MeterListModel {
  const idx = indexHierarchy(h);
  const areaOf = (n: HierarchyNode): string => {
    if (n.isTotal) return 'Site';
    const parent = n.parentId ? idx.byId.get(n.parentId) : undefined;
    if (!parent || parent.kind === 'site') return 'Site';
    return parent.name;
  };
  const out: MeterListModel = { active: [], retired: [] };
  for (const n of h.nodes) {
    if (n.kind !== 'meter' || !n.deviceId) continue;
    const card: MeterCardModel = {
      deviceId: n.deviceId,
      name: n.name,
      icon: n.icon ?? null,
      area: areaOf(n),
    };
    (idx.retiredDeviceIds.has(n.deviceId) ? out.retired : out.active).push(card);
  }
  return out;
}

/** "14h 3m" / "2d 1h 5m" since a time in ms (mockup `since`). */
export function sinceText(ms: number): string {
  const m = Math.max(0, Math.floor(ms / 60_000));
  const d = Math.floor(m / 1440);
  const hh = Math.floor((m % 1440) / 60);
  return `${d ? `${d}d ` : ''}${hh}h ${m % 60}m`;
}
