import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from 'lucide-react';
import type { DashboardDoc, GadgetDoc, GadgetType } from '@qtech-ems/contracts';
import { Button, EmptyState, Select } from '@/design';
import { gadgetTypeChoices, gadgetTypeLabel, v2Cols, type GadgetUi } from './gadgetTypes';
import { moveGadget, removeGadget } from './docOps';
import './edit.css';

export interface GadgetListProps {
  doc: DashboardDoc;
  onChange: (doc: DashboardDoc) => void;
  onEdit: (gadget: GadgetDoc) => void;
  onAdd: (type: GadgetType) => void;
  /** Which interface's gadget types to offer. Default v1. */
  ui?: GadgetUi;
}

/** The gadgets of a dashboard in list order, with move up/down, edit and remove. */
export function GadgetList({ doc, onChange, onEdit, onAdd, ui = 'v1' }: GadgetListProps) {
  const last = doc.gadgets.length - 1;
  return (
    <div className="ed-list-wrap">
      {doc.gadgets.length === 0 ? (
        <EmptyState
          title="No gadgets yet"
          description="Add a gadget to start building this dashboard."
        />
      ) : (
        <ol className="ed-list" aria-label="Gadgets">
          {doc.gadgets.map((g, i) => (
            <li key={g.id} className="ed-item">
              <div className="ed-item-main">
                <div className="ed-item-title">{g.title}</div>
                <div className="ed-item-meta">
                  {gadgetTypeLabel(g.type, ui)} ·{' '}
                  {ui === 'v2'
                    ? `${g.cell?.w ?? 1} of ${v2Cols(doc)} columns`
                    : `${g.span} of 12 columns`}
                </div>
              </div>
              <div className="ed-item-actions">
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Move ${g.title} up`}
                  disabled={i === 0}
                  onClick={() => onChange(moveGadget(doc, g.id, -1))}
                >
                  <ArrowUp size={14} aria-hidden="true" />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Move ${g.title} down`}
                  disabled={i === last}
                  onClick={() => onChange(moveGadget(doc, g.id, 1))}
                >
                  <ArrowDown size={14} aria-hidden="true" />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Edit ${g.title}`}
                  onClick={() => onEdit(g)}
                >
                  <Pencil size={14} aria-hidden="true" />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Remove ${g.title}`}
                  onClick={() => onChange(removeGadget(doc, g.id))}
                >
                  <Trash2 size={14} aria-hidden="true" />
                </Button>
              </div>
            </li>
          ))}
        </ol>
      )}
      <AddGadget types={gadgetTypeChoices(ui)} disabled={doc.gadgets.length >= 48} onAdd={onAdd} />
    </div>
  );
}

function AddGadget({
  types,
  disabled,
  onAdd,
}: {
  types: { type: GadgetType; label: string }[];
  disabled: boolean;
  onAdd: (type: GadgetType) => void;
}) {
  return (
    <form
      className="ed-bar"
      style={{ marginTop: 12 }}
      onSubmit={(e) => {
        e.preventDefault();
        const type = new FormData(e.currentTarget).get('type') as GadgetType | null;
        if (type) onAdd(type);
      }}
    >
      <label className="q-hint" htmlFor="ed-add-type">
        New gadget
      </label>
      <Select id="ed-add-type" name="type" defaultValue={types[0]?.type}>
        {types.map((t) => (
          <option key={t.type} value={t.type}>
            {t.label}
          </option>
        ))}
      </Select>
      <Button
        type="submit"
        size="sm"
        disabledReason={disabled ? 'A dashboard holds at most 48 gadgets' : undefined}
      >
        <Plus size={14} aria-hidden="true" /> Add gadget
      </Button>
    </form>
  );
}
