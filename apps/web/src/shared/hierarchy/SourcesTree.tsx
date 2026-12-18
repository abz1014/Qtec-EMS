import { useCallback, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronRight } from 'lucide-react';
import { Pill } from '@/design';
import './sources.css';
import { countMeters, type TreeItem } from './treeItems';

export interface SourcesTreeProps {
  items: TreeItem[];
  /** Selected selection ids. */
  selected: readonly string[];
  onToggle: (selId: string) => void;
  /** Accessible name of the tree. */
  label: string;
  multiple?: boolean;
  /** Expand everything (used while searching). */
  forceExpanded?: boolean;
  /** Called when ArrowUp is pressed on the first item, so focus can move to the search box. */
  onLeaveTop?: () => void;
  /**
   * A health dot after the label (the Trends meter tree). The dot is a coloured circle plus the text in `label`,
   * which is read as part of the row's name, so the state never relies on colour alone.
   */
  status?: (item: TreeItem) => { tone: 'online' | 'stale' | 'offline'; label: string } | null;
}

interface Flat {
  item: TreeItem;
  level: number;
  parentKey: string | null;
}

const defaultExpanded = (items: TreeItem[]): Set<string> => {
  const s = new Set<string>();
  const walk = (list: TreeItem[], depth: number) =>
    list.forEach((i) => {
      if (i.children.length && depth < 3 && i.key !== 'group:retired') s.add(i.key);
      walk(i.children, depth + 1);
    });
  walk(items, 0);
  return s;
};

/**
 * WAI-ARIA tree: role=tree/treeitem/group, roving tabindex, aria-expanded on parents, aria-selected
 * on selectable items. Keys: Up/Down, Right (expand or first child), Left (collapse or parent),
 * Home/End, Enter/Space (select), `*` (expand siblings), printable characters (type-ahead).
 */
export function SourcesTree({
  items,
  selected,
  onToggle,
  label,
  multiple = true,
  forceExpanded = false,
  onLeaveTop,
  status,
}: SourcesTreeProps) {
  const [expanded, setExpanded] = useState<Set<string>>(() => defaultExpanded(items));
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const uid = useId();
  const refs = useRef(new Map<string, HTMLDivElement>());
  const typed = useRef({ buf: '', at: 0 });
  const selectedSet = useMemo(() => new Set(selected), [selected]);

  const isOpen = useCallback(
    (key: string) => forceExpanded || expanded.has(key),
    [expanded, forceExpanded],
  );

  const flat = useMemo(() => {
    const out: Flat[] = [];
    const walk = (list: TreeItem[], level: number, parentKey: string | null) =>
      list.forEach((item) => {
        out.push({ item, level, parentKey });
        if (item.children.length && isOpen(item.key)) walk(item.children, level + 1, item.key);
      });
    walk(items, 1, null);
    return out;
  }, [items, isOpen]);

  // Roving tabindex target: the focused item if still visible, else the first item.
  const tabKey = flat.some((f) => f.item.key === focusKey) ? focusKey : (flat[0]?.item.key ?? null);

  const focusItem = useCallback((key: string) => {
    setFocusKey(key);
    refs.current.get(key)?.focus();
  }, []);

  const setOpen = (key: string, open: boolean) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (open) next.add(key);
      else next.delete(key);
      return next;
    });

  const onKeyDown = (e: KeyboardEvent<HTMLUListElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const li = (e.target as HTMLElement).closest('[role="treeitem"]') as HTMLElement | null;
    const key = li?.dataset.key;
    if (!key) return;
    const pos = flat.findIndex((f) => f.item.key === key);
    const cur = flat[pos];
    if (!cur) return;
    const { item } = cur;
    const open = isOpen(item.key);
    const go = (i: number) => {
      const t = flat[i];
      if (t) focusItem(t.item.key);
    };
    let handled = true;
    if (e.key.length > 1) typed.current.buf = '';
    switch (e.key) {
      case 'ArrowDown':
        go(Math.min(pos + 1, flat.length - 1));
        break;
      case 'ArrowUp':
        if (pos === 0) onLeaveTop?.();
        else go(pos - 1);
        break;
      case 'ArrowRight':
        if (item.children.length === 0) break;
        if (!open) setOpen(item.key, true);
        else go(pos + 1);
        break;
      case 'ArrowLeft':
        if (item.children.length && open && !forceExpanded) setOpen(item.key, false);
        else if (cur.parentKey) focusItem(cur.parentKey);
        break;
      case 'Home':
        go(0);
        break;
      case 'End':
        go(flat.length - 1);
        break;
      case 'Enter':
      case ' ':
        if (item.selId) onToggle(item.selId);
        else if (item.children.length) setOpen(item.key, !open);
        break;
      case '*': {
        const sibs = flat.filter((f) => f.parentKey === cur.parentKey && f.item.children.length);
        setExpanded((prev) => new Set([...prev, ...sibs.map((s) => s.item.key)]));
        break;
      }
      default:
        if (e.key.length === 1 && /\S/.test(e.key)) {
          const now = Date.now();
          const t = typed.current;
          t.buf = now - t.at > 600 ? e.key : t.buf + e.key;
          t.at = now;
          const needle = t.buf.toLowerCase();
          const order = [
            ...flat.slice(pos + (t.buf.length === 1 ? 1 : 0)),
            ...flat.slice(0, pos + 1),
          ];
          const hit = order.find((f) => f.item.label.toLowerCase().startsWith(needle));
          if (hit) focusItem(hit.item.key);
        } else handled = false;
    }
    if (handled) e.preventDefault();
  };

  const renderList = (list: TreeItem[], level: number): JSX.Element[] =>
    list.map((item, i) => {
      const hasKids = item.children.length > 0;
      const open = hasKids && isOpen(item.key);
      const sel = item.selId !== null ? selectedSet.has(item.selId) : undefined;
      const st = status?.(item) ?? null;
      const unselectable = item.retired === true && item.selId === null;
      const meters =
        item.kind === 'group'
          ? item.children.length
          : item.kind === 'meter'
            ? 0
            : countMeters(item);
      return (
        <li key={item.key} role="none">
          {/* The treeitem is the row, not the <li>: its subtree text is then exactly its own label, so the
              accessible name matches the visible text. Nested items sit in a sibling group and are
              related by aria-level/aria-setsize/aria-posinset (the APG flat-tree pattern). */}
          <div
            ref={(el) => {
              if (el) refs.current.set(item.key, el);
              else refs.current.delete(item.key);
            }}
            role="treeitem"
            aria-labelledby={[
              `${uid}-${item.key}`,
              item.isTotal && `${uid}-${item.key}-total`,
              item.retired && `${uid}-${item.key}-retired`,
              st && `${uid}-${item.key}-status`,
            ]
              .filter(Boolean)
              .join(' ')}
            data-key={item.key}
            aria-level={level}
            aria-setsize={list.length}
            aria-posinset={i + 1}
            aria-expanded={hasKids ? open : undefined}
            aria-selected={multiple || item.selId !== null ? sel : undefined}
            tabIndex={item.key === tabKey ? 0 : -1}
            aria-disabled={unselectable || undefined}
            className={`q-tree-item q-tree-row k-${item.kind}${sel ? ' sel' : ''}${unselectable ? ' q-tree-retired' : ''}`}
            style={{ paddingInlineStart: 8 + (level - 1) * 16 }}
            onFocus={(e) => {
              if (e.target === e.currentTarget) setFocusKey(item.key);
            }}
            onClick={() => {
              focusItem(item.key);
              if (item.selId) onToggle(item.selId);
              else if (hasKids) setOpen(item.key, !open);
            }}
          >
            {hasKids ? (
              <button
                type="button"
                tabIndex={-1}
                aria-hidden="true"
                className={`q-tree-chev${open ? ' open' : ''}`}
                onClick={(e) => {
                  e.stopPropagation();
                  focusItem(item.key);
                  setOpen(item.key, !open);
                }}
              >
                <ChevronRight size={14} />
              </button>
            ) : (
              <span className="q-tree-chev" aria-hidden="true" />
            )}
            {item.selId !== null && (
              <span className={`q-tree-box${sel ? ' on' : ''}`} aria-hidden="true" />
            )}
            <span id={`${uid}-${item.key}`} className="q-tree-label">
              {item.label}
            </span>
            {st && (
              <span id={`${uid}-${item.key}-status`} className="q-tree-health" title={st.label}>
                <i className={`q-tree-dot ${st.tone}`} aria-hidden="true" />
                <span className="sr-only">{st.label}</span>
              </span>
            )}
            {/* Whitespace text nodes keep the row's text "Name Total" (flex layout ignores them). */}
            {item.isTotal && ' '}
            {item.isTotal && (
              <span id={`${uid}-${item.key}-total`} className="contents">
                <Pill tone="info">Total</Pill>
              </span>
            )}
            {item.retired && ' '}
            {item.retired && (
              <span id={`${uid}-${item.key}-retired`} className="contents">
                <Pill tone="warn">Retired</Pill>
              </span>
            )}
            {/* The count is drawn by CSS (::after) so the row's text is exactly its accessible name. */}
            {item.kind !== 'meter' && meters > 0 && (
              <span className="q-tree-count" data-count={meters} aria-hidden="true" />
            )}
          </div>
          {open && (
            <ul role="group" className="q-tree-group">
              {renderList(item.children, level + 1)}
            </ul>
          )}
        </li>
      );
    });

  return (
    <ul
      role="tree"
      aria-label={label}
      aria-multiselectable={multiple || undefined}
      className="q-tree"
      onKeyDown={onKeyDown}
    >
      {renderList(items, 1)}
    </ul>
  );
}
