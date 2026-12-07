import { useMemo } from 'react';
import { useHierarchy } from '@/shared/hierarchy/useHierarchy';
import type { V2GadgetProps } from '../registry';
import type { PickedNode } from './model';

/**
 * The nodes an explicit source list picks; null = the whole site (an empty selection is the site total).
 * The picks come from the shared resolver, which drops a node whose ancestor is also picked. Until the
 * hierarchy has loaded that pruning cannot run, so `waiting` is true and bodies show their loading state.
 */
export function usePicks({ doc, sources }: Pick<V2GadgetProps, 'doc' | 'sources'>): {
  picks: PickedNode[] | null;
  waiting: boolean;
} {
  const h = useHierarchy();
  const explicit = doc.sources.length > 0;
  const picks = useMemo<PickedNode[] | null>(
    () =>
      explicit
        ? (sources.groups ?? [])
            // a node with nothing measurable below it, or a retired meter inside a multi-source pick, adds no row
            .filter((g) => g.mode !== 'empty' && !g.retiredExcluded)
            .map((g) => ({
              id: g.selectionId,
              label: g.label,
              deviceIds: g.mode === 'device' ? g.deviceIds : [],
            }))
        : null,
    [explicit, sources.groups],
  );
  return { picks, waiting: explicit && !h.data };
}
