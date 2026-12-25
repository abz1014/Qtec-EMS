import { useMemo, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ALARM_PRIORITIES_V2,
  type AlarmPriorityV2,
  type AlarmRulePatch,
  resolveLimit,
  type AlarmRuleV2Dto,
} from '@qtech-ems/contracts';
import { Button, Field, Panel, Select, TextInput } from '@/design';
import { errorText } from '@/features/account/errors';
import { refreshQueries } from '@/shared/alarms';
import { ApiError, api } from '@/shared/api/client';
import { useSiteSettings } from '@/shared/api/queries';
import type { HierarchyIndex } from '@/shared/hierarchy';
import {
  DemandSourceField,
  meterChoices,
  SUM_SOURCE,
  fromDocSource,
  sameSource,
  toDemandSource,
  type DemandSourceValue,
} from './DemandSource';
import { DEMAND_CLEAR_TEXT } from './demandClear';
import { DeleteRuleButton } from './DeleteRuleButton';
import { useOneAtATime } from '@/shared/lib/useOneAtATime';

const PRIORITY_LABEL: Record<AlarmPriorityV2, string> = {
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  info: 'Info',
};

/** The notes of the cards without the entry of a deleted rule. */
export function withoutNote<T>(notes: Record<string, T>, id: string): Record<string, T> {
  return Object.fromEntries(Object.entries(notes).filter(([k]) => k !== id));
}

const toText = (v: unknown) => (typeof v === 'number' ? String(v) : '');

/** Percent of the contract MDI, empty = automatic. null when the text is not a number from 1 to 1000. */
function parsePct(text: string): number | undefined | null {
  const t = text.trim();
  if (t === '') return undefined;
  const n = Number(t);
  return Number.isFinite(n) && n >= 1 && n <= 1000 ? n : null;
}

/** The pinned meter problem shown to the user: the API's 400 text on the Demand source field. */
const sourceError = (e: unknown, src: DemandSourceValue): string | null =>
  e instanceof ApiError &&
  e.status === 400 &&
  src.mode === 'meter' &&
  /pinned meter|source applies/i.test(errorText(e))
    ? errorText(e)
    : null;

/** The API's reason with a quoted device id replaced by the meter's name when the hierarchy knows it. */
export function friendlyReason(reason: string, index: HierarchyIndex | null): string {
  return reason.replace(/"([^"]+)"/g, (m, id: string) => {
    const name = index?.deviceNames.get(id);
    return name ? `"${name}"` : m;
  });
}

/** Warning line for a rule the engine cannot evaluate (`unresolvedReason` from the API). */
export function UnresolvedLine({
  reason,
  index,
}: {
  reason: string;
  index: HierarchyIndex | null;
}) {
  return (
    <p className="m-0 rounded-md bg-warn-bg px-3 py-2 text-sm text-warn-text" data-unresolved>
      <b>Not being checked.</b> {friendlyReason(reason, index)}
    </p>
  );
}

function DemandRuleCard({
  rule,
  scopeName,
  index,
  readOnly,
  note,
  setNote,
  onDeleted,
}: {
  rule: AlarmRuleV2Dto;
  scopeName: string;
  /** Saved / error message, kept by the section: the card remounts when a save bumps its revision. */
  note: { ok: boolean; text: string } | null;
  setNote: (n: { ok: boolean; text: string } | null) => void;
  /** The rule is gone: the section drops its note. */
  onDeleted: () => void;
  index: HierarchyIndex | null;
  readOnly: string | null;
}) {
  const qc = useQueryClient();
  const site = useSiteSettings(rule.siteId).data;
  const siteWarn = resolveLimit('mdiWarnPct', site).value;
  const siteAlarm = resolveLimit('mdiAlarmPct', site).value;
  const initialSource = fromDocSource(rule.doc);
  const [name, setName] = useState(rule.name);
  const [enabled, setEnabled] = useState(rule.enabled);
  const [priority, setPriority] = useState<AlarmPriorityV2>(rule.priority);
  const [warn, setWarn] = useState(toText(rule.doc['warnPct']));
  const [high, setHigh] = useState(toText(rule.doc['highPct']));
  const [source, setSource] = useState<DemandSourceValue>(initialSource);
  const [srcErr, setSrcErr] = useState<string | null>(null);
  /** The first edit after a save or an error clears the card's note. */
  const touch = () => {
    if (note) setNote(null);
  };

  const warnN = parsePct(warn);
  const highN = parsePct(high);
  const nameOk = name.trim().length > 0;
  // "Priority" is the warning's; the alarm level has its own, High unless the document says otherwise
  const hasAlarmLevel = high.trim() !== '' || warn.trim() === '';
  const alarmPriority =
    PRIORITY_LABEL[(rule.doc['highPriority'] as AlarmPriorityV2 | undefined) ?? 'high'];
  const docDirty =
    name.trim() !== rule.name ||
    warnN !== (rule.doc['warnPct'] as number | undefined) ||
    highN !== (rule.doc['highPct'] as number | undefined);
  const flagsDirty =
    enabled !== rule.enabled || priority !== rule.priority || !sameSource(source, initialSource);
  const dirty = docDirty || flagsDirty;
  const pinMissing = source.mode === 'meter' && source.deviceId === '';
  const reason =
    readOnly ??
    (!nameOk ? 'Give the rule a name' : null) ??
    (warnN === null || highN === null ? 'Percentages are 1 to 1000' : null) ??
    (pinMissing ? 'Choose the meter to read' : null) ??
    (!dirty ? 'No changes to save' : null);

  const onceSave = useOneAtATime();
  const save = useMutation({
    mutationFn: () => {
      if (docDirty) {
        const doc: Record<string, unknown> = {
          ...rule.doc,
          name: name.trim(),
          enabled,
          priority,
          source: toDemandSource(source),
        };
        for (const [k, v] of [
          ['warnPct', warnN],
          ['highPct', highN],
        ] as const) {
          if (v === undefined || v === null) delete doc[k];
          else doc[k] = v;
        }
        return api.replaceAlarmRuleDoc(rule.id, doc, rule.revision);
      }
      const patch: AlarmRulePatch = {
        ...(enabled !== rule.enabled ? { enabled } : {}),
        ...(priority !== rule.priority ? { priority } : {}),
        ...(!sameSource(source, initialSource) ? { source: toDemandSource(source) } : {}),
      };
      return api.patchAlarmRule(rule.id, patch, rule.revision);
    },
    onSuccess: () => {
      setNote({ ok: true, text: 'Saved.' });
      void refreshQueries(qc, ['alarms']);
    },
    onError: (e) => {
      const s = sourceError(e, source);
      setSrcErr(s);
      if (!s) setNote({ ok: false, text: errorText(e) });
      // A stale revision: reload the rule so the next save uses the new one.
      if (e instanceof ApiError && e.status === 409) void refreshQueries(qc, ['alarms']);
    },
  });
  const del = useMutation({
    mutationFn: () => api.deleteAlarmRule(rule.id, rule.revision),
    onSuccess: () => {
      onDeleted();
      void refreshQueries(qc, ['alarms']);
    },
    onError: (e) => {
      setNote({ ok: false, text: errorText(e) });
      if (e instanceof ApiError && e.status === 409) void refreshQueries(qc, ['alarms']);
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setNote(null);
    setSrcErr(null);
    if (reason) return;
    void onceSave(() => save.mutateAsync().catch(() => undefined));
  };
  const label = `${rule.name}, ${scopeName}`;
  return (
    <Panel
      aria-label={`Demand rule ${label}`}
      title={
        <span className="flex flex-wrap items-baseline gap-x-3">
          <span>{rule.name}</span>
          <span className="text-xs font-normal text-muted">{scopeName}</span>
        </span>
      }
    >
      <form onSubmit={submit} noValidate className="grid gap-4">
        {rule.unresolvedReason && <UnresolvedLine reason={rule.unresolvedReason} index={index} />}
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <label className="flex items-center gap-2 self-end pb-2 text-sm">
            <input
              type="checkbox"
              checked={enabled}
              disabled={!!readOnly}
              onChange={(e) => {
                touch();
                setEnabled(e.target.checked);
              }}
              className="h-4 w-4 accent-[var(--brand)]"
            />
            Rule is on
          </label>
          <Field label="Name">
            <TextInput
              value={name}
              readOnly={!!readOnly}
              maxLength={120}
              onChange={(e) => {
                touch();
                setName(e.target.value);
              }}
            />
          </Field>
          <Field
            label="Priority"
            hint={hasAlarmLevel ? `The alarm level is always ${alarmPriority}.` : undefined}
          >
            <Select
              value={priority}
              disabled={!!readOnly}
              onChange={(e) => {
                touch();
                setPriority(e.target.value as AlarmPriorityV2);
              }}
            >
              {ALARM_PRIORITIES_V2.map((p) => (
                <option key={p} value={p}>
                  {PRIORITY_LABEL[p]}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="Warn at (% of contract MDI)"
            error={warnN === null ? 'Whole or decimal number, 1 to 1000' : undefined}
          >
            <TextInput
              inputMode="decimal"
              value={warn}
              readOnly={!!readOnly}
              placeholder="Automatic"
              onChange={(e) => {
                touch();
                setWarn(e.target.value);
              }}
            />
          </Field>
          <Field
            label="Alarm at (% of contract MDI)"
            hint={DEMAND_CLEAR_TEXT}
            error={highN === null ? 'Whole or decimal number, 1 to 1000' : undefined}
          >
            <TextInput
              inputMode="decimal"
              value={high}
              readOnly={!!readOnly}
              placeholder="Automatic"
              onChange={(e) => {
                touch();
                setHigh(e.target.value);
              }}
            />
          </Field>
        </div>
        <p className="m-0 text-sm text-muted">
          Both empty:{' '}
          {siteWarn < siteAlarm
            ? `warns at ${siteWarn} %, alarms at ${siteAlarm} %`
            : `alarms at ${siteAlarm} %, no warning`}{' '}
          (Limits and targets). Only &quot;Warn at&quot; filled: no alarm level. Only &quot;Alarm
          at&quot; filled: also warns at {siteAlarm} %.
        </p>
        <DemandSourceField
          value={source}
          onChange={(v) => {
            touch();
            setSource(v);
            setSrcErr(null);
          }}
          index={index}
          nodeId={rule.scopeNodeId}
          disabled={!!readOnly}
          error={srcErr ?? undefined}
        />
        {note && (
          <p
            role={note.ok ? 'status' : 'alert'}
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
            disabled={save.isPending}
            disabledReason={reason ?? undefined}
            aria-label={`Save demand rule: ${label}`}
          >
            {save.isPending ? 'Saving...' : 'Save rule'}
          </Button>
          <DeleteRuleButton
            ruleLabel={`The demand rule "${rule.name}" (${scopeName})`}
            ariaLabel={`Delete demand rule: ${label}`}
            pending={del.isPending}
            disabledReason={readOnly ?? undefined}
            onConfirm={() => del.mutate()}
          />
        </div>
      </form>
    </Panel>
  );
}

function AddDemandRule({
  siteId,
  nodes,
  index,
  readOnly,
}: {
  siteId: string;
  nodes: { id: string; name: string }[];
  index: HierarchyIndex | null;
  readOnly: string | null;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [scope, setScope] = useState('');
  const [priority, setPriority] = useState<AlarmPriorityV2>('high');
  const [source, setSource] = useState<DemandSourceValue>(SUM_SOURCE);
  const [msg, setMsg] = useState<string | null>(null);
  const [srcErr, setSrcErr] = useState<string | null>(null);
  const once = useOneAtATime();
  const create = useMutation({
    mutationFn: () =>
      api.createAlarmRuleDoc({
        type: 'demand_mdi',
        siteId,
        name: name.trim(),
        enabled: true,
        priority,
        scope: scope ? { kind: 'node', id: scope, includeDescendants: true } : { kind: 'all' },
        source: toDemandSource(source),
      }),
    onSuccess: () => {
      setName('');
      setSource(SUM_SOURCE);
      void refreshQueries(qc, ['alarms']);
    },
    onError: (e) => {
      const s = sourceError(e, source);
      setSrcErr(s);
      setMsg(s ? null : errorText(e));
    },
  });
  const reason =
    readOnly ??
    (name.trim() === '' ? 'Give the rule a name' : null) ??
    (source.mode === 'meter' && source.deviceId === '' ? 'Choose the meter to read' : null);
  return (
    <Panel title="Add a demand rule" aria-label="Add a demand rule">
      <p className="mb-3 mt-0 text-sm text-muted">
        By default a demand rule adds up every incomer under its node. Pin one meter when only that
        meter should count.
      </p>
      <div className="grid gap-4">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Name">
            <TextInput
              value={name}
              maxLength={120}
              readOnly={!!readOnly}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field label="Applies to">
            <Select
              value={scope}
              disabled={!!readOnly}
              onChange={(e) => {
                setScope(e.target.value);
                setSrcErr(null);
                if (
                  !meterChoices(index, e.target.value || null).some(
                    (c) => c.deviceId === source.deviceId,
                  )
                )
                  setSource((v) => ({ ...v, deviceId: '' }));
              }}
            >
              <option value="">Whole site</option>
              {nodes.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Priority">
            <Select
              value={priority}
              disabled={!!readOnly}
              onChange={(e) => setPriority(e.target.value as AlarmPriorityV2)}
            >
              {ALARM_PRIORITIES_V2.map((p) => (
                <option key={p} value={p}>
                  {PRIORITY_LABEL[p]}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <DemandSourceField
          value={source}
          onChange={(v) => {
            setSource(v);
            setSrcErr(null);
          }}
          index={index}
          nodeId={scope || null}
          disabled={!!readOnly}
          error={srcErr ?? undefined}
        />
        <div>
          <Button
            variant="primary"
            onClick={() => {
              setMsg(null);
              setSrcErr(null);
              void once(() => create.mutateAsync().catch(() => undefined));
            }}
            disabled={create.isPending}
            disabledReason={reason ?? undefined}
          >
            Add demand rule
          </Button>
        </div>
      </div>
      {msg && (
        <p role="alert" className="mb-0 mt-2 text-sm text-bad-text">
          {msg}
        </p>
      )}
    </Panel>
  );
}

/** Demand (MDI) rules that are rule documents: they carry the demand source and the unresolved reason. */
export function DemandRulesSection({
  siteId,
  rules,
  nodes,
  index,
  nameOf,
  readOnly,
  siteDemandOn,
}: {
  siteId: string;
  /** An enabled W5 site-wide demand rule exists. */
  siteDemandOn: boolean;
  rules: AlarmRuleV2Dto[];
  nodes: { id: string; name: string }[];
  index: HierarchyIndex | null;
  nameOf: (id: string | null) => string;
  readOnly: string | null;
}) {
  const demand = useMemo(
    () => rules.filter((r) => r.type === 'demand_mdi' && !r.legacy && !r.builtIn),
    [rules],
  );
  const [notes, setNotes] = useState<Record<string, { ok: boolean; text: string } | null>>({});
  const heading = useRef<HTMLHeadingElement>(null);
  return (
    <section aria-labelledby="demand-rules-h" className="grid gap-4">
      <h2
        id="demand-rules-h"
        ref={heading}
        tabIndex={-1}
        className="m-0 text-lg font-semibold tracking-tight"
      >
        Demand rules by source
      </h2>
      <p className="m-0 text-sm text-muted">
        These rules read the demand of a supply, transformer, area or the whole site. They add up
        all incomers by default, or read one meter you choose.
      </p>
      {siteDemandOn && (
        <p className="m-0 text-sm text-muted">
          The site demand rule above also checks the whole site; turn it off to avoid duplicate
          alarms.
        </p>
      )}
      {demand.map((r) => (
        <DemandRuleCard
          key={`${r.id}-${r.revision}`}
          rule={r}
          scopeName={nameOf(r.scopeNodeId)}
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
      <AddDemandRule siteId={siteId} nodes={nodes} index={index} readOnly={readOnly} />
    </section>
  );
}
