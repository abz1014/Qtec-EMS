import { useMemo, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { AlarmRuleDoc, AlarmRuleV2Dto } from '@qtech-ems/contracts';
import { Button, Field, Panel, Select } from '@/design';
import { refreshQueries } from '@/shared/alarms';
import { ApiError, api } from '@/shared/api/client';
import type { HierarchyIndex } from '@/shared/hierarchy';
import { UnresolvedLine, withoutNote } from './DemandRules';
import { meterChoices } from './DemandSource';
import { DeleteRuleButton } from './DeleteRuleButton';
import { RuleForm, type RuleNote } from './RuleForm';
import { failureNote } from './ruleNote';
import {
  EDITABLE_TYPES,
  PRIORITY_LABEL,
  TYPE_INFO,
  docToForm,
  emptyForm,
  isEditableType,
  type EditableType,
} from './ruleDocForm';
import { useOneAtATime } from '@/shared/lib/useOneAtATime';

type Node = { id: string; name: string };

/** Where the rule applies, in words: a node's name, the whole site, or the number of chosen meters. */
function scopeLabel(
  r: AlarmRuleV2Dto,
  nameOf: (id: string | null) => string,
  index: HierarchyIndex | null,
): string {
  const s = r.doc['scope'] as { kind?: string; ids?: unknown[] } | undefined;
  if (s?.kind === 'devices') {
    // Only live meters count: a retired or unknown id is never evaluated.
    const live = new Set(meterChoices(index, null).map((c) => c.deviceId));
    const n = (s.ids ?? []).filter((id) => typeof id === 'string' && live.has(id)).length;
    return `${n} chosen meter${n === 1 ? '' : 's'}`;
  }
  return nameOf(r.scopeNodeId);
}

function RuleDocCard({
  rule,
  scopeName,
  nodes,
  index,
  readOnly,
  note,
  setNote,
  onDeleted,
}: {
  rule: AlarmRuleV2Dto;
  scopeName: string;
  nodes: Node[];
  index: HierarchyIndex | null;
  readOnly: string | null;
  /** Kept by the section: the card remounts when a save bumps the revision, and a conflict reloads it too. */
  note: RuleNote;
  setNote: (n: RuleNote) => void;
  onDeleted: () => void;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(note !== null);
  const initial = useMemo(() => docToForm(rule.doc), [rule.doc]);
  const type = rule.type as EditableType;
  const info = TYPE_INFO[type];
  const label = `${rule.name}, ${scopeName}`;
  const reload = () => void refreshQueries(qc, ['alarms']);
  const onceSave = useOneAtATime();
  const save = useMutation({
    mutationFn: (doc: AlarmRuleDoc) => api.replaceAlarmRuleDoc(rule.id, doc, rule.revision),
    onSuccess: () => {
      setNote({ ok: true, text: 'Saved.' });
      reload();
    },
    onError: (e) => {
      setNote(failureNote(e, 'save'));
      if (e instanceof ApiError && e.status === 409) reload();
    },
  });
  const del = useMutation({
    mutationFn: () => api.deleteAlarmRule(rule.id, rule.revision),
    onSuccess: () => {
      onDeleted();
      reload();
    },
    onError: (e) => {
      setNote(failureNote(e, 'delete'));
      setOpen(true);
      if (e instanceof ApiError && e.status === 409) reload();
    },
  });
  const panelId = `rule-doc-${rule.id}`;
  return (
    <Panel
      aria-label={`Rule ${label}`}
      title={
        <span className="flex flex-wrap items-baseline gap-x-3">
          <span>{rule.name}</span>
          <span className="text-xs font-normal text-muted">{scopeName}</span>
        </span>
      }
      actions={
        <Button
          size="sm"
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={`${open ? 'Hide' : readOnly ? 'View' : 'Edit'} rule: ${label}`}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? 'Hide' : readOnly ? 'View' : 'Edit'}
        </Button>
      }
    >
      <div className="grid gap-3">
        <p className="m-0 text-sm text-muted">
          {info.label}. {PRIORITY_LABEL[rule.priority]} priority.{' '}
          <span data-rule-state>
            {rule.enabled
              ? 'The rule is on.'
              : 'The rule is off: it raises no alarms until you turn it on.'}
          </span>
        </p>
        {rule.unresolvedReason && <UnresolvedLine reason={rule.unresolvedReason} index={index} />}
        <div id={panelId} hidden={!open}>
          {open &&
            (initial ? (
              <RuleForm
                initial={initial}
                mode="edit"
                siteId={rule.siteId}
                index={index}
                nodes={nodes}
                readOnly={readOnly}
                pending={save.isPending}
                note={note}
                onTouch={() => note && setNote(null)}
                onSave={(doc) => {
                  setNote(null);
                  void onceSave(() => save.mutateAsync(doc).catch(() => undefined));
                }}
                label={label}
                actions={
                  <DeleteRuleButton
                    ruleLabel={`The ${info.label} rule "${rule.name}" (${scopeName})`}
                    ariaLabel={`Delete rule: ${label}`}
                    pending={del.isPending}
                    disabledReason={readOnly ?? undefined}
                    onConfirm={() => del.mutate()}
                  />
                }
              />
            ) : (
              <p role="alert" className="m-0 text-sm text-bad-text">
                This rule's document could not be read, so it cannot be edited here.
              </p>
            ))}
        </div>
      </div>
    </Panel>
  );
}

function AddRuleDoc({
  siteId,
  nodes,
  index,
  readOnly,
}: {
  siteId: string;
  nodes: Node[];
  index: HierarchyIndex | null;
  readOnly: string | null;
}) {
  const qc = useQueryClient();
  const [type, setType] = useState<EditableType>('threshold');
  const [note, setNote] = useState<RuleNote>(null);
  /** Bumped after an add, so the form starts empty again. */
  const [round, setRound] = useState(0);
  const once = useOneAtATime();
  const create = useMutation({
    mutationFn: (doc: AlarmRuleDoc) => api.createAlarmRuleDoc(doc),
    onSuccess: (r) => {
      setNote({ ok: true, text: `Added "${r.name}".` });
      setRound((n) => n + 1);
      void refreshQueries(qc, ['alarms']);
    },
    onError: (e) => setNote(failureNote(e, 'save')),
  });
  const initial = useMemo(() => emptyForm(type), [type]);
  return (
    <Panel title="Add a rule" aria-label="Add a rule">
      <div className="grid gap-4">
        <p className="m-0 text-sm text-muted">{TYPE_INFO[type].help}</p>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Field label="Rule type">
            <Select
              value={type}
              disabled={!!readOnly}
              onChange={(e) => {
                setNote(null);
                setType(e.target.value as EditableType);
              }}
            >
              {EDITABLE_TYPES.map((t) => (
                <option key={t} value={t}>
                  {TYPE_INFO[t].label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <RuleForm
          key={`${type}-${round}`}
          initial={initial}
          mode="create"
          siteId={siteId}
          index={index}
          nodes={nodes}
          readOnly={readOnly}
          pending={create.isPending}
          note={note}
          onTouch={() => note && setNote(null)}
          onSave={(doc) => {
            setNote(null);
            void once(() => create.mutateAsync(doc).catch(() => undefined));
          }}
          label={TYPE_INFO[type].label}
        />
      </div>
    </Panel>
  );
}

/**
 * Rule documents other than demand rules: limits on a tag, rate of change, stale value, communication loss,
 * data health, counter reset, power factor and derived limits. Each opens in place; the tag lists come from the
 * templates of the meters in the rule's scope.
 */
export function RuleDocsSection({
  siteId,
  rules,
  nodes,
  index,
  nameOf,
  readOnly,
}: {
  siteId: string;
  rules: AlarmRuleV2Dto[];
  nodes: Node[];
  index: HierarchyIndex | null;
  nameOf: (id: string | null) => string;
  readOnly: string | null;
}) {
  const docs = useMemo(
    () => rules.filter((r) => !r.legacy && !r.builtIn && isEditableType(r.type)),
    [rules],
  );
  const [notes, setNotes] = useState<Record<string, RuleNote>>({});
  const heading = useRef<HTMLHeadingElement>(null);
  return (
    <section aria-labelledby="rule-docs-h" className="grid gap-4">
      <h2
        id="rule-docs-h"
        ref={heading}
        tabIndex={-1}
        className="m-0 text-lg font-semibold tracking-tight"
      >
        Rules by tag and meter
      </h2>
      <p className="m-0 text-sm text-muted">
        Limits and checks on any tag your meters report. Choose where a rule applies and the tag
        list shows only what those meters' templates define.
      </p>
      {docs.length === 0 && <p className="m-0 text-sm text-muted">No rules of this kind yet.</p>}
      {docs.map((r) => (
        <RuleDocCard
          key={`${r.id}-${r.revision}`}
          rule={r}
          scopeName={scopeLabel(r, nameOf, index)}
          nodes={nodes}
          index={index}
          readOnly={readOnly}
          note={notes[r.id] ?? null}
          setNote={(n) => setNotes((m) => ({ ...m, [r.id]: n }))}
          onDeleted={() => {
            setNotes((m) => withoutNote(m, r.id));
            // The Delete button is about to vanish: keep focus in the section.
            heading.current?.focus();
          }}
        />
      ))}
      <AddRuleDoc siteId={siteId} nodes={nodes} index={index} readOnly={readOnly} />
    </section>
  );
}
