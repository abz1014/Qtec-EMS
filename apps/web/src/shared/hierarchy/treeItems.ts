import type { HierarchyKind, HierarchyResponse } from '@qtech-ems/contracts';
import { indexHierarchy, RETIRED_PREFIX, UNASSIGNED_PREFIX, type HierarchyIndex } from './model';

/** One row of the picker tree. `key` is the DOM/tree identity; `selId` is what ends up in the selection. */
export interface TreeItem {
  key: string;
  /** Selection id; null for group headers, which cannot be selected. */
  selId: string | null;
  label: string;
  kind: HierarchyKind | 'group';
  children: TreeItem[];
  isTotal?: boolean;
  retired?: boolean;
  unassigned?: boolean;
}

export function buildTreeItems(
  h: HierarchyResponse,
  idx: HierarchyIndex = indexHierarchy(h),
): TreeItem[] {
  const toItem = (n: HierarchyResponse['nodes'][number]): TreeItem => ({
    key: n.id,
    selId: n.id,
    label: n.name,
    kind: n.kind,
    isTotal: n.isTotal || undefined,
    retired: n.deviceId !== null && idx.retiredDeviceIds.has(n.deviceId) ? true : undefined,
    children: (idx.children.get(n.id) ?? []).map(toItem),
  });
  const items: TreeItem[] = idx.root ? [toItem(idx.root)] : [];
  if (h.unassigned.length > 0)
    items.push({
      key: 'group:unassigned',
      selId: null,
      label: 'Unassigned',
      kind: 'group',
      children: h.unassigned.map((d) => ({
        key: `${UNASSIGNED_PREFIX}${d.id}`,
        selId: `${UNASSIGNED_PREFIX}${d.id}`,
        label: d.name,
        kind: 'meter' as const,
        unassigned: true,
        children: [],
      })),
    });
  if (h.retired.length > 0)
    items.push({
      key: 'group:retired',
      selId: null,
      label: 'Retired',
      kind: 'group',
      children: h.retired.map((d) => ({
        key: `${RETIRED_PREFIX}${d.nodeId}`,
        selId: d.nodeId,
        label: d.name,
        kind: 'meter' as const,
        retired: true,
        children: [],
      })),
    });
  return items;
}

/** Keep items that match, plus their ancestors; a matching item keeps its whole subtree. */
export function filterItems(items: TreeItem[], q: string): TreeItem[] {
  const needle = q.trim().toLowerCase();
  if (!needle) return items;
  const walk = (list: TreeItem[]): TreeItem[] =>
    list.flatMap((it) => {
      if (it.label.toLowerCase().includes(needle)) return [it];
      const kids = walk(it.children);
      return kids.length ? [{ ...it, children: kids }] : [];
    });
  return walk(items);
}

/** Live meters under an item. A retired meter is listed in the tree but never counted. */
export function countMeters(item: TreeItem): number {
  return item.children.length === 0
    ? item.kind === 'meter' && !item.retired
      ? 1
      : 0
    : item.children.reduce((n, c) => n + countMeters(c), 0);
}
