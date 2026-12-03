import { useMemo, useState, type ReactNode } from 'react';
import { Plus, Search } from 'lucide-react';
import { Button, Panel } from '@/design';
import '../hierarchy/sources.css';

export interface LibraryEntry {
  id: string;
  name: string;
  /** Item type, shown as a hint for non-dashboard items. */
  kind?: 'dashboard' | 'trend' | 'report' | 'alarm_view';
  folder?: string;
}

export interface LibraryPanelProps {
  /** Panel heading; default "Library". */
  title?: ReactNode;
  /** Items shipped with the app (read-only). Section is hidden when undefined. */
  system?: readonly LibraryEntry[];
  /** Items shared with everyone on the site. Empty until A19 adds persistence. */
  shared?: readonly LibraryEntry[];
  /** The current user's private items. Empty until A19 adds persistence. */
  mine?: readonly LibraryEntry[];
  selectedId?: string | null;
  onSelect?: (entry: LibraryEntry) => void;
  /** Shows the Add button when given. */
  onAdd?: () => void;
  /** When set the Add button is disabled and this explains why (e.g. role). */
  addDisabledReason?: string;
  addLabel?: string;
}

const matches = (e: LibraryEntry, q: string) =>
  !q || `${e.name} ${e.folder ?? ''}`.toLowerCase().includes(q);

/** PME-style left panel: search plus System / Shared / My sections with empty states. */
export function LibraryPanel({
  title = 'Library',
  system,
  shared = [],
  mine = [],
  selectedId = null,
  onSelect,
  onAdd,
  addDisabledReason,
  addLabel = 'New dashboard',
}: LibraryPanelProps) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const sections = useMemo(
    () =>
      [
        system && { id: 'system', title: 'System', items: system, empty: 'No system items.' },
        {
          id: 'shared',
          title: 'Shared',
          items: shared,
          empty: 'Nothing shared yet. Shared dashboards will appear here.',
        },
        {
          id: 'mine',
          title: 'My',
          items: mine,
          empty: 'You have no saved items yet. Items you save will appear here.',
        },
      ].filter(Boolean) as {
        id: string;
        title: string;
        items: readonly LibraryEntry[];
        empty: string;
      }[],
    [system, shared, mine],
  );

  return (
    <Panel
      title={title}
      aria-label="Library"
      actions={
        onAdd && (
          <Button size="sm" variant="primary" onClick={onAdd} disabledReason={addDisabledReason}>
            <Plus size={14} aria-hidden="true" /> {addLabel}
          </Button>
        )
      }
    >
      <div className="q-lib">
        <label className="q-picker-search">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            className="q-input"
            placeholder="Search library"
            aria-label="Search library"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        {sections.map((s) => {
          const visible = s.items.filter((e) => matches(e, q));
          // A section with nothing in it collapses to one quiet line instead of a heading and a paragraph.
          if (s.items.length === 0) {
            return (
              <p key={s.id} className="q-lib-collapsed" title={s.empty}>
                <span>{s.title}</span> none yet
              </p>
            );
          }
          return (
            <section key={s.id} aria-labelledby={`lib-${s.id}`}>
              <h3 id={`lib-${s.id}`}>{s.title}</h3>
              {visible.length === 0 ? (
                <p className="q-lib-empty">{`No ${s.title.toLowerCase()} items match.`}</p>
              ) : (
                <ul className="q-lib-list">
                  {visible.map((e) => (
                    <li key={e.id}>
                      <button
                        type="button"
                        className="q-lib-item"
                        aria-current={e.id === selectedId ? 'true' : undefined}
                        onClick={() => onSelect?.(e)}
                      >
                        <span>{e.name}</span>
                        {e.folder && <span className="q-lib-folder">{e.folder}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          );
        })}
      </div>
    </Panel>
  );
}
