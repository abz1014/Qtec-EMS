import type { HierarchyNode } from '@qtech-ems/contracts';
import { coveringTotalId, type HierarchyIndex } from '@/shared/hierarchy';

const SELECTABLE = new Set(['meter', 'area', 'feeder']);

/** True when a node above `id` is selected: it is then covered and never counted twice (the ancestor wins). */
export function coveredBy(idx: HierarchyIndex, selected: readonly string[], id: string): boolean {
  let p = idx.byId.get(id)?.parentId ?? null;
  while (p !== null) {
    if (selected.includes(p)) return true;
    p = idx.byId.get(p)?.parentId ?? null;
  }
  // a total meter measures its siblings too (Main + an area under the same transformer)
  const t = coveringTotalId(idx, id);
  return t !== null && selected.includes(t);
}

/** Selecting a node drops every selected descendant of it; clearing just removes it. */
export function toggleSource(
  idx: HierarchyIndex,
  selected: readonly string[],
  id: string,
  on: boolean,
): string[] {
  if (!on) return selected.filter((s) => s !== id);
  if (coveredBy(idx, selected, id)) return [...selected];
  const below = (s: string) => {
    let p = idx.byId.get(s)?.parentId ?? null;
    while (p !== null) {
      if (p === id) return true;
      p = idx.byId.get(p)?.parentId ?? null;
    }
    return coveringTotalId(idx, s) === id;
  };
  return [...selected.filter((s) => s !== id && !below(s)), id];
}

/** Rows of the meter selection (mockup `.rep-tree`): checkbox per area or meter, indented by depth. */
export function SourceTree({
  idx,
  retired = [],
  selected,
  onChange,
}: {
  idx: HierarchyIndex;
  /** Retired meters (listed struck through, never selectable, never counted). */
  retired?: readonly { id: string; name: string }[];
  selected: readonly string[];
  onChange: (next: string[]) => void;
}) {
  const rows: { n: HierarchyNode; depth: number }[] = [];
  const walk = (n: HierarchyNode, depth: number) => {
    rows.push({ n, depth });
    for (const c of idx.children.get(n.id) ?? []) walk(c, depth + 1);
  };
  if (idx.root) walk(idx.root, 0);
  return (
    <div className="rep-tree" role="group" aria-label="Meter selection">
      {rows.map(({ n, depth }) => {
        const isRetired = n.deviceId !== null && idx.retiredDeviceIds.has(n.deviceId);
        const selectable = SELECTABLE.has(n.kind);
        const cov = selectable && coveredBy(idx, selected, n.id);
        return (
          <label
            key={n.id}
            className={`rep-node${isRetired ? ' retired' : ''}`}
            style={{ paddingLeft: 6 + depth * 16 }}
          >
            {selectable ? (
              <input
                type="checkbox"
                checked={selected.includes(n.id) || cov}
                disabled={isRetired || cov}
                onChange={(e) => onChange(toggleSource(idx, selected, n.id, e.target.checked))}
              />
            ) : (
              <span className="rep-nocb" />
            )}
            <span className="rep-nname">{n.name}</span>
            {isRetired ? (
              <span className="rep-tag">retired</span>
            ) : cov ? (
              <span className="rep-tag">via parent</span>
            ) : null}
          </label>
        );
      })}
      {retired
        .filter((r) => !rows.some((x) => x.n.deviceId === r.id))
        .map((r) => (
          <label
            key={`retired:${r.id}`}
            className="rep-node retired"
            style={{ paddingLeft: 6 + 16 }}
          >
            <input type="checkbox" checked={false} disabled />
            <span className="rep-nname">{r.name}</span>
            <span className="rep-tag">retired</span>
          </label>
        ))}
    </div>
  );
}
