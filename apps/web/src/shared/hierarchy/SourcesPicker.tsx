import { useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { EmptyState, Skeleton } from '@/design';
import { useHierarchy } from './useHierarchy';
import { SourcesTree, type SourcesTreeProps } from './SourcesTree';
import { buildTreeItems, filterItems, type TreeItem } from './treeItems';
import './sources.css';
import type { HierarchyResponse } from '@qtech-ems/contracts';
import type { ReactNode } from 'react';

export interface SourcesPickerViewProps {
  hierarchy: HierarchyResponse;
  /** Selected ids: node ids, `unassigned:<deviceId>` (see unassignedKey). */
  value: readonly string[];
  onChange: (next: string[]) => void;
  /** Default true. Single mode replaces the selection on every pick. */
  multiple?: boolean;
  /** Accessible name; default "Sources". */
  label?: string;
  /** Reshapes the tree before searching (for example hides or greys the retired meters). */
  transformItems?: (items: TreeItem[]) => TreeItem[];
  /** A health dot per row (the Trends meter tree). */
  status?: SourcesTreeProps['status'];
  /** Extra controls between the selection line and the tree. */
  toolbar?: ReactNode;
}

/** Presentational picker over an already-loaded hierarchy. */
export function SourcesPickerView({
  hierarchy,
  value,
  onChange,
  multiple = true,
  label = 'Sources',
  transformItems,
  status,
  toolbar,
}: SourcesPickerViewProps) {
  const [query, setQuery] = useState('');
  const treeWrap = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const all = useMemo(() => {
    const built = buildTreeItems(hierarchy);
    return transformItems ? transformItems(built) : built;
  }, [hierarchy, transformItems]);
  const items = useMemo(() => filterItems(all, query), [all, query]);

  const toggle = (id: string) => {
    if (!multiple) return onChange(value.includes(id) ? [] : [id]);
    onChange(value.includes(id) ? value.filter((v) => v !== id) : [...value, id]);
  };

  return (
    <div className="q-picker">
      <label className="q-picker-search">
        <Search size={14} aria-hidden="true" />
        <input
          ref={searchRef}
          type="search"
          className="q-input"
          placeholder="Search areas and meters"
          aria-label={`Search ${label.toLowerCase()}`}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              (
                treeWrap.current?.querySelector(
                  '[role="treeitem"][tabindex="0"]',
                ) as HTMLElement | null
              )?.focus();
            }
          }}
        />
      </label>
      <div className="q-picker-meta" aria-live="polite">
        {value.length > 0 ? (
          <>
            <span>{value.length} selected</span>
            <button type="button" className="q-link" onClick={() => onChange([])}>
              Clear
            </button>
          </>
        ) : (
          <span>None selected</span>
        )}
      </div>
      {toolbar}
      <div ref={treeWrap} className="q-picker-tree">
        {hierarchy.nodes.length === 0 && hierarchy.unassigned.length === 0 ? (
          <EmptyState
            title="No meters yet"
            description="Set up the hierarchy and meters will appear here."
          />
        ) : items.length === 0 ? (
          <EmptyState title="No matches" description={`Nothing matches "${query.trim()}".`} />
        ) : (
          <SourcesTree
            items={items}
            selected={value}
            onToggle={toggle}
            label={label}
            multiple={multiple}
            forceExpanded={query.trim() !== ''}
            status={status}
            onLeaveTop={() => searchRef.current?.focus()}
          />
        )}
      </div>
      {hierarchy.nodes.length === 0 && hierarchy.unassigned.length > 0 && (
        <p className="q-picker-note">
          The hierarchy has not been set up yet; meters are unassigned.
        </p>
      )}
    </div>
  );
}

export interface SourcesPickerProps extends Omit<SourcesPickerViewProps, 'hierarchy'> {
  /** Site to load; omit for the default site. */
  siteId?: string;
}

/** Self-loading picker: fetches (and caches) GET /hierarchy. */
export function SourcesPicker({ siteId, ...rest }: SourcesPickerProps) {
  const { data, isPending, isError, refetch } = useHierarchy(siteId);
  if (isPending)
    return (
      <div className="q-picker" aria-busy="true">
        <Skeleton height={32} />
        <Skeleton height={120} />
      </div>
    );
  if (isError || !data)
    return (
      <EmptyState
        title="Could not load the hierarchy"
        action={
          <button type="button" className="q-btn" onClick={() => void refetch()}>
            Retry
          </button>
        }
      />
    );
  return <SourcesPickerView hierarchy={data} {...rest} />;
}
