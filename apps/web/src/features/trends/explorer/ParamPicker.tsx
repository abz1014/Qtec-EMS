import { useEffect, useState } from 'react';
import type { ParamGroup } from './model';

function Group({
  group,
  selected,
  total,
  onToggle,
}: {
  group: ParamGroup;
  selected: readonly string[];
  total: number;
  onToggle: (key: string, on: boolean) => void;
}) {
  const n = group.tags.filter((t) => selected.includes(t.key)).length;
  const [open, setOpen] = useState(n > 0);
  // a preset that ticks something in a closed group opens it
  useEffect(() => {
    if (n > 0) setOpen(true);
  }, [n]);
  return (
    <details className="trx-group" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        {group.label}
        {n > 0 && <span className="trx-n"> ({n})</span>}
      </summary>
      <div className="trx-tags">
        {group.tags.map((t) => (
          <label key={t.key} className="trx-tag">
            <input
              type="checkbox"
              checked={selected.includes(t.key)}
              disabled={t.disabledReason !== undefined}
              onChange={(e) => onToggle(t.key, e.target.checked)}
            />
            <span>
              {t.label}
              {t.unit ? ` (${t.unit})` : ''}
              {t.disabledReason ? ` - ${t.disabledReason}` : ''}
              {total > 1 && t.count < total ? ` - ${t.count} of ${total} meters` : ''}
            </span>
          </label>
        ))}
      </div>
    </details>
  );
}

/**
 * Level 3, left part: collapsible groups of checkboxes built from the tags the selected meters report. Ticking is
 * free; the chart and the URL follow. Nothing is listed that no selected meter has.
 */
export function ParamPicker({
  groups,
  selected,
  total,
  pending,
  failed,
  onToggle,
  onClear,
}: {
  groups: readonly ParamGroup[];
  selected: readonly string[];
  total: number;
  pending: boolean;
  failed: number;
  onToggle: (key: string, on: boolean) => void;
  onClear: () => void;
}) {
  return (
    <div className="trx-picker">
      <div className="trx-picker-head">
        <span aria-live="polite">{selected.length} selected</span>
        <button
          type="button"
          className="trx-link"
          disabled={selected.length === 0}
          onClick={onClear}
        >
          Clear
        </button>
      </div>
      {pending ? (
        <p className="trx-hint" role="status">
          Loading parameters...
        </p>
      ) : failed > 0 && groups.length === 0 ? (
        <p className="g-error" role="alert">
          The parameters of this meter could not be loaded.
        </p>
      ) : groups.length === 0 ? (
        <p className="trx-hint" role="status">
          This selection has no parameters to plot.
        </p>
      ) : (
        groups.map((g) => (
          <Group key={g.id} group={g} selected={selected} total={total} onToggle={onToggle} />
        ))
      )}
    </div>
  );
}
