import { useCallback, useMemo } from 'react';
import { EmptyState, Skeleton } from '@/design';
import { useMeterHealth } from '@/shared/live/useMeterState';
import {
  SourcesPickerView,
  UNASSIGNED_PREFIX,
  useHierarchy,
  type TreeItem,
} from '@/shared/hierarchy';

/**
 * Selection after a click. The site node is the starting point and is exclusive: picking it replaces everything,
 * and picking anything else while it is selected leaves it. Every other pick adds or removes that one item.
 */
export function applyPick(
  prev: readonly string[],
  next: readonly string[],
  rootId: string | null,
): string[] {
  const added = next.filter((x) => !prev.includes(x));
  if (rootId && added.includes(rootId)) return [rootId];
  if (rootId && next.includes(rootId) && added.length > 0) return next.filter((x) => x !== rootId);
  return [...next];
}

/** Retired meters are hidden unless the Retired filter is on; then they are listed greyed and cannot be picked. */
export function trendsTreeItems(items: TreeItem[], showRetired: boolean): TreeItem[] {
  const walk = (list: TreeItem[]): TreeItem[] =>
    list.flatMap((it) => {
      if (it.key === 'group:retired')
        return showRetired
          ? [
              {
                ...it,
                children: it.children.map((c) => ({ ...c, selId: null, retired: true as const })),
              },
            ]
          : [];
      if (it.retired && it.kind === 'meter') return showRetired ? [{ ...it, selId: null }] : [];
      return [{ ...it, children: walk(it.children) }];
    });
  return walk(items);
}

/**
 * Level 1 of the Trends explorer: the shared hierarchy tree (search, expand and collapse, arrow keys) with a health
 * dot per meter and the Retired filter. Nothing here is a second meter list.
 */
export function MeterTree({
  value,
  onChange,
  showRetired,
  onShowRetired,
}: {
  value: readonly string[];
  onChange: (next: string[]) => void;
  showRetired: boolean;
  onShowRetired: (on: boolean) => void;
}) {
  const h = useHierarchy();
  const health = useMeterHealth();
  const deviceOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const n of h.data?.nodes ?? [])
      if (n.kind === 'meter' && n.deviceId) m.set(n.id, n.deviceId);
    return m;
  }, [h.data]);
  const transform = useCallback(
    (items: TreeItem[]) => trendsTreeItems(items, showRetired),
    [showRetired],
  );
  const status = useCallback(
    (item: TreeItem) => {
      if (item.kind !== 'meter' || item.retired || !health) return null;
      const id = item.key.startsWith(UNASSIGNED_PREFIX)
        ? item.key.slice(UNASSIGNED_PREFIX.length)
        : deviceOf.get(item.key);
      const s = id ? health.get(id) : undefined;
      return s ? { tone: s.kind, label: s.label } : null;
    },
    [health, deviceOf],
  );
  if (h.isPending)
    return (
      <div aria-busy="true">
        <Skeleton height={32} />
        <Skeleton height={160} />
      </div>
    );
  if (h.isError || !h.data)
    return (
      <EmptyState
        title="Could not load the meters"
        action={
          <button type="button" className="q-btn" onClick={() => void h.refetch()}>
            Retry
          </button>
        }
      />
    );
  const rootId = h.data.nodes.find((n) => n.parentId === null)?.id ?? null;
  return (
    <SourcesPickerView
      hierarchy={h.data}
      value={value}
      onChange={(next) => onChange(applyPick(value, next, rootId))}
      label="Meters"
      transformItems={transform}
      status={status}
      toolbar={
        <label className="trx-check">
          <input
            type="checkbox"
            checked={showRetired}
            onChange={(e) => onShowRetired(e.target.checked)}
          />
          Retired
        </label>
      }
    />
  );
}
