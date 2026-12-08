import { useState, type FormEvent, type ReactNode } from 'react';
import type { AlarmRuleDoc } from '@qtech-ems/contracts';
import { Button } from '@/design';
import type { HierarchyIndex } from '@/shared/hierarchy';
import { RuleFields } from './RuleFields';
import { formToDoc, type RuleForm as RuleFormState } from './ruleDocForm';

export type RuleNote = { ok: boolean; text: string; conflict?: boolean } | null;

/**
 * The form of one rule document, for creating and for editing. It holds the typed text, shows the field problems
 * once the user has started editing, and hands the finished `AlarmRuleDoc` to `onSave`. Read-only (no
 * `alarms.rules.write`): every field is disabled and the reason is the Save button's.
 */
export function RuleForm({
  initial,
  mode,
  siteId,
  index,
  nodes,
  readOnly,
  pending,
  note,
  onTouch,
  onSave,
  actions,
  label,
}: {
  initial: RuleFormState;
  mode: 'create' | 'edit';
  siteId: string;
  index: HierarchyIndex | null;
  nodes: { id: string; name: string }[];
  readOnly: string | null;
  pending: boolean;
  note: RuleNote;
  /** The first edit after a save or an error clears the note. */
  onTouch: () => void;
  onSave: (doc: AlarmRuleDoc) => void;
  /** Extra buttons next to Save (Delete). */
  actions?: ReactNode;
  /** Names the rule in the Save button for screen readers. */
  label: string;
}) {
  const [form, setForm] = useState(initial);
  const [show, setShow] = useState(false);
  const built = formToDoc(form, { siteId });
  const errors = built.ok ? {} : built.errors;
  const dirty = mode === 'create' || JSON.stringify(form) !== JSON.stringify(initial);
  const firstError = built.ok ? null : (Object.values(built.errors)[0] ?? 'Fix the fields first');
  const reason = readOnly ?? firstError ?? (dirty ? null : 'No changes to save');
  const change = (next: RuleFormState) => {
    onTouch();
    setShow(true);
    setForm(next);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setShow(true);
    if (reason || !built.ok) return;
    onSave(built.doc);
  };
  return (
    <form onSubmit={submit} noValidate className="grid gap-4">
      <RuleFields
        form={form}
        onChange={change}
        errors={show ? errors : {}}
        index={index}
        nodes={nodes}
        readOnly={!!readOnly}
      />
      {show && errors['form'] && (
        <p role="alert" className="m-0 text-sm text-bad-text">
          {errors['form']}
        </p>
      )}
      {note && (
        <p
          role={note.ok ? 'status' : 'alert'}
          data-conflict={note.conflict ? '' : undefined}
          className={`m-0 text-sm ${note.ok ? 'text-muted' : 'text-bad-text'}`}
        >
          {note.text}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="submit"
          variant="primary"
          size="sm"
          disabled={pending}
          disabledReason={reason ?? undefined}
          aria-label={`${mode === 'create' ? 'Add rule' : 'Save rule'}: ${label}`}
        >
          {pending ? 'Saving...' : mode === 'create' ? 'Add rule' : 'Save rule'}
        </Button>
        {actions}
      </div>
    </form>
  );
}
