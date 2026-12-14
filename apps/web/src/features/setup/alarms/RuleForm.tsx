import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useMutation } from '@tanstack/react-query';
import {
  RULE_PREVIEW_DAYS,
  type AlarmRuleDoc,
  type AlarmRulePreviewDto,
} from '@qtech-ems/contracts';
import { Button } from '@/design';
import { errorText } from '@/features/account/errors';
import { api } from '@/shared/api/client';
import { ANY_TAG, useScopedTags, type HierarchyIndex } from '@/shared/hierarchy';
import { RuleFields } from './RuleFields';
import { formToDoc, type FormErrors, type RuleForm as RuleFormState } from './ruleDocForm';
import { scopeDeviceIds } from './ruleScope';

export type RuleNote = { ok: boolean; text: string; conflict?: boolean } | null;

/** "N alarms would have been raised in the last 7 days" (the preview headline). */
export const previewHeadline = (count: number) =>
  `${count} ${count === 1 ? 'alarm' : 'alarms'} would have been raised in the last ${RULE_PREVIEW_DAYS} days`;

/** Result of "Preview (last 7 days)": the headline, the meters with pick-ups, and what the estimate leaves out. */
function PreviewResult({ p }: { p: AlarmRulePreviewDto }) {
  return (
    <div data-preview className="grid gap-1 text-sm">
      <p className="m-0 font-medium text-ink">{previewHeadline(p.count)}.</p>
      {p.perDevice.length > 0 && (
        <ul className="m-0 grid min-w-0 gap-0.5 pl-5 text-muted">
          {p.perDevice.map((d) => (
            <li key={d.deviceId} className="min-w-0 break-words [overflow-wrap:anywhere]">
              {d.deviceName ?? d.deviceId}: {d.count}
            </li>
          ))}
        </ul>
      )}
      <p className="m-0 break-words text-xs text-muted">
        {p.devicesEvaluated} {p.devicesEvaluated === 1 ? 'meter' : 'meters'} checked.{' '}
        {p.approximations}
      </p>
    </div>
  );
}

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
  // A tag that no meter in scope reports blocks saving, once the templates have been read.
  const scoped = useScopedTags(useMemo(() => scopeDeviceIds(form, index), [form, index]));
  const unknownTag =
    (form.type === 'threshold' || form.type === 'rate_of_change' || form.type === 'stale') &&
    form.tagKey !== '' &&
    form.tagKey !== ANY_TAG &&
    !scoped.isPending &&
    scoped.failed === 0 &&
    !scoped.tags.some((t) => t.key === form.tagKey);
  const errors: FormErrors = {
    ...(built.ok ? {} : built.errors),
    ...(unknownTag
      ? { tagKey: 'No meter in scope reports this tag. Choose another tag or widen the scope.' }
      : {}),
  };
  const dirty = mode === 'create' || JSON.stringify(form) !== JSON.stringify(initial);
  const firstError = Object.values(errors)[0] ?? null;
  const reason = readOnly ?? firstError ?? (dirty ? null : 'No changes to save');
  // Preview is a dry run of the rule as typed: any edit makes the last answer stale. Hidden when the user cannot write rules.
  // The request in flight is cancelled when the form changes, a new preview starts or the form goes away, so the
  // API (one preview at a time) never answers 429 to a request this form has already thrown away.
  const abortPreview = useRef<AbortController | null>(null);
  const cancelPreview = () => {
    abortPreview.current?.abort();
    abortPreview.current = null;
  };
  useEffect(() => cancelPreview, []);
  const preview = useMutation({
    mutationFn: (doc: AlarmRuleDoc) => {
      const ac = new AbortController();
      abortPreview.current = ac;
      return api.previewAlarmRule(doc, ac.signal);
    },
  });
  const change = (next: RuleFormState) => {
    onTouch();
    cancelPreview();
    preview.reset();
    setForm(next);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setShow(true);
    if (reason || !built.ok || unknownTag) return;
    onSave(built.doc);
  };
  return (
    <form
      onSubmit={submit}
      // Problems appear when the user leaves a field (or tries to save), not while they are still typing.
      onBlur={() => setShow(true)}
      noValidate
      className="grid gap-4"
    >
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
      {preview.isError && (
        <p role="alert" className="m-0 text-sm text-bad-text">
          {errorText(preview.error)}
        </p>
      )}
      {/* Always in the page, so a screen reader announces the result when it is put in. */}
      {!readOnly && (
        <div role="status" data-preview-live>
          {preview.data && <PreviewResult p={preview.data} />}
        </div>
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
        {!readOnly && (
          <Button
            type="button"
            size="sm"
            aria-label={`${preview.isPending ? 'Previewing...' : `Preview (last ${RULE_PREVIEW_DAYS} days)`}: ${label}`}
            aria-disabled={preview.isPending || undefined}
            disabledReason={firstError ?? undefined}
            onClick={() => {
              if (preview.isPending) return;
              setShow(true);
              if (!built.ok || unknownTag) return;
              cancelPreview();
              preview.mutate(built.doc);
            }}
          >
            {preview.isPending ? 'Previewing...' : `Preview (last ${RULE_PREVIEW_DAYS} days)`}
          </Button>
        )}
        {actions}
      </div>
    </form>
  );
}
