import { useEffect, useState, type ReactNode } from 'react';
import { Dialog } from '@/design';
import { SourcesPicker } from '@/shared/hierarchy';
import { ALARM_PAGE_SIZES, type AlarmCategory, type AlarmPriorityV2 } from '@qtech-ems/contracts';
import {
  CATEGORY_LABELS,
  CHIP_PRIORITIES,
  DEFAULT_TOOLBAR,
  HISTORY_PERIODS,
  KIND_FILTER_KEYS,
  KIND_LABELS,
  NO_ACK_REASON,
  NO_ACK_REASON_ID,
  PRIORITY_LABEL,
  PRIORITY_LETTER,
  type HistoryPeriodId,
  type ToolbarState,
} from './model';

export interface AlarmToolbarProps {
  value: ToolbarState;
  onChange: (next: ToolbarState) => void;
  history: boolean;
  /** "6 alarms" text. */
  countText: string;
  live: boolean;
  unackedShown: number;
  /** Alarms shelved now (AD-B3 counts): the "Shelved (N)" chip shows only while this is above 0 or the chip is on. */
  shelvedCount?: number;
  canAck: boolean;
  onAckAll: () => void;
  onCsv: () => void;
  /** Hide the filters the By Priority page does not use (it groups by priority itself). */
  hidePriority?: boolean;
  /** Resolve picked node ids to device ids (the hierarchy lives in the picker's query). */
  onSources: (nodeIds: string[]) => void;
  sourceIds: readonly string[];
  /** The "Save view" control (B2.5b), given the search text as typed (the filter applies it after a pause). */
  saveView?: (searchText: string) => ReactNode;
}

/** Toolbar of the mockup (chips, kind, [period], search, count, spacer, ack-all, CSV) plus category, sources, page size, live. */
export function AlarmToolbar(p: AlarmToolbarProps) {
  const { value: v, onChange } = p;
  const [q, setQ] = useState(v.q);
  const [more, setMore] = useState(false);
  const [draft, setDraft] = useState<string[]>([]);

  // Search is applied after a short pause so the API is not called per keystroke.
  useEffect(() => {
    if (q === v.q) return;
    const t = setTimeout(() => onChange({ ...v, q }), 250);
    return () => clearTimeout(t);
  }, [q, v, onChange]);

  const toggle = (pri: AlarmPriorityV2) =>
    onChange({
      ...v,
      priority: v.priority.includes(pri)
        ? v.priority.filter((x) => x !== pri)
        : [...v.priority, pri],
    });

  return (
    <div className={`alarms-bar${p.canAck ? '' : ' alarms-bar-wrap'}`}>
      {CHIP_PRIORITIES.map((pri) => {
        const on = v.priority.includes(pri);
        return (
          <button
            key={pri}
            type="button"
            className={`alarms-chip${on ? ' on' : ''}`}
            aria-pressed={on}
            onClick={() => toggle(pri)}
          >
            <span className={`alarms-pri ${PRIORITY_LETTER[pri]}`}>{PRIORITY_LETTER[pri]}</span>
            {PRIORITY_LABEL[pri]}
          </button>
        );
      })}
      {((p.shelvedCount ?? 0) > 0 || v.shelvedOnly) && (
        <button
          type="button"
          className={`alarms-chip shelf${v.shelvedOnly ? ' on' : ''}`}
          aria-pressed={!!v.shelvedOnly}
          onClick={() => onChange({ ...v, shelvedOnly: !v.shelvedOnly })}
        >
          Shelved ({p.shelvedCount ?? 0})
        </button>
      )}
      <select
        className="alarms-sel"
        aria-label="Kind filter"
        value={v.kind}
        onChange={(e) => onChange({ ...v, kind: e.target.value })}
      >
        <option value="">All kinds</option>
        {KIND_FILTER_KEYS.map((k) => (
          <option key={k} value={k}>
            {KIND_LABELS[k]}
          </option>
        ))}
      </select>
      {p.history && (
        <select
          className="alarms-sel"
          aria-label="Period"
          value={v.period}
          onChange={(e) => onChange({ ...v, period: e.target.value as HistoryPeriodId })}
        >
          {HISTORY_PERIODS.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
      )}
      <input
        className="alarms-search"
        type="search"
        placeholder="Search meter, message..."
        aria-label="Search alarms"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <span className="alarms-count" aria-live="polite">
        {p.countText}
      </span>
      <span
        className={`alarms-live${p.live ? ' on' : ''}`}
        title={
          p.live ? 'Updates arrive live' : 'Polling every 15 s (the live stream is not connected)'
        }
        role="img"
        aria-label={p.live ? 'Live updates' : 'Polling every 15 seconds'}
      >
        <i aria-hidden="true" />
      </span>
      <span className="alarms-grow" />
      <button
        type="button"
        className={`alarms-btn${v.category || p.sourceIds.length || v.pageSize !== DEFAULT_TOOLBAR.pageSize ? ' pri' : ''}`}
        aria-haspopup="dialog"
        onClick={() => {
          setDraft([...p.sourceIds]);
          setMore(true);
        }}
      >
        More filters
      </button>
      {p.saveView?.(q)}
      <button
        type="button"
        className="alarms-btn"
        disabled={p.canAck && p.unackedShown === 0}
        aria-disabled={!p.canAck || undefined}
        aria-describedby={p.canAck ? undefined : NO_ACK_REASON_ID}
        title={p.canAck ? undefined : NO_ACK_REASON}
        onClick={() => p.canAck && p.onAckAll()}
      >
        Acknowledge all shown
      </button>
      <button type="button" className="alarms-btn" onClick={p.onCsv}>
        Export CSV
      </button>
      <Dialog open={more} onClose={() => setMore(false)} title="More filters">
        <label style={{ display: 'block', marginBottom: 10 }}>
          <span style={{ display: 'block', fontSize: 12, marginBottom: 3 }}>Category</span>
          <select
            className="alarms-sel"
            aria-label="Category filter"
            value={v.category}
            onChange={(e) => onChange({ ...v, category: e.target.value })}
          >
            <option value="">All categories</option>
            {(Object.keys(CATEGORY_LABELS) as AlarmCategory[]).map((c) => (
              <option key={c} value={c}>
                {CATEGORY_LABELS[c]}
              </option>
            ))}
          </select>
        </label>
        <label style={{ display: 'block', marginBottom: 10 }}>
          <span style={{ display: 'block', fontSize: 12, marginBottom: 3 }}>Rows per page</span>
          <select
            className="alarms-sel"
            aria-label="Rows per page"
            value={v.pageSize}
            onChange={(e) =>
              onChange({ ...v, pageSize: Number(e.target.value) as ToolbarState['pageSize'] })
            }
          >
            {ALARM_PAGE_SIZES.map((n) => (
              <option key={n} value={n}>
                {n} rows
              </option>
            ))}
          </select>
        </label>
        <span style={{ display: 'block', fontSize: 12, marginBottom: 3 }}>Sources</span>
        <SourcesPicker value={draft} onChange={setDraft} />
        <div
          className="alarms-dlg-btns"
          style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}
        >
          <button type="button" className="q-btn ghost" onClick={() => setMore(false)}>
            Close
          </button>
          <button
            type="button"
            className="q-btn primary"
            onClick={() => {
              p.onSources(draft);
              setMore(false);
            }}
          >
            Apply sources
          </button>
        </div>
      </Dialog>
    </div>
  );
}
