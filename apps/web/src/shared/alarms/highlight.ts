const RANK: Record<string, number> = { info: 0, low: 1, medium: 2, high: 3 };

/**
 * Severity of a level within one priority: the outer limits (`lolo`, `hihi`) beat the inner ones (`lo`,
 * `hi`), which beat `on` and anything else. Compared as numbers, never as strings.
 */
export const LEVEL_RANK: Record<string, number> = { on: 0, lo: 1, hi: 1, lolo: 2, hihi: 2 };
export const levelRank = (level: string | null | undefined): number => LEVEL_RANK[level ?? ''] ?? 0;

export interface HighlightInput {
  ruleId: string;
  deviceId: string | null;
  /** Level name; used to break a tie between equal priorities (see LEVEL_RANK; an equal rank keeps the first). */
  level?: string | null;
  priority: string;
  /** In active_unacked or active_acked (not normal / rtn_unacked). */
  active: boolean;
}

/**
 * Which instances are "highlighted": per rule + device, only the most severe active level. Derived from
 * the whole set of active levels, so it is correct even when an engine frame carried a stale flag for a
 * sibling level (the engine emits `highlighted` only for the instance that changed).
 * Returns the indexes of the highlighted entries.
 */
export function highlightedIndexes(items: readonly HighlightInput[]): Set<number> {
  const best = new Map<string, number>();
  items.forEach((it, i) => {
    if (!it.active) return;
    const key = `${it.ruleId}|${it.deviceId ?? ''}`;
    const cur = best.get(key);
    if (cur === undefined || beats(it, items[cur]!)) best.set(key, i);
  });
  return new Set(best.values());
}

function beats(a: HighlightInput, b: HighlightInput): boolean {
  const ra = RANK[a.priority] ?? 0;
  const rb = RANK[b.priority] ?? 0;
  if (ra !== rb) return ra > rb;
  return levelRank(a.level) > levelRank(b.level);
}
