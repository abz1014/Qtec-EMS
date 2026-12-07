import { useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ALARM_PRIORITIES_V2,
  type AlarmPriorityV2,
  type AlarmRulePatch,
  type AlarmRuleV2Dto,
} from '@qtech-ems/contracts';
import { Button, Field, Panel, Select, TextInput } from '@/design';
import { errorText } from '@/features/account/errors';
import { ApiError, api } from '@/shared/api/client';
import type { HierarchyIndex } from '@/shared/hierarchy';
import {
  DemandSourceField,
  SUM_SOURCE,
  fromDocSource,
  sameSource,
  toDemandSource,
  type DemandSourceValue,
} from './DemandSource';

const PRIORITY_LABEL: Record<AlarmPriorityV2, string> = {
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  info: 'Info',
};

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
  e instanceof ApiError && e.status === 400 && src.mode === 'meter' ? errorText(e) : null;

/** Warning line for a rule the engine cannot evaluate (`unresolvedReason` from the API). */
export function UnresolvedLine({ reason }: { reason: string }) {
  return (
    <p className="m-0 rounded-md bg-warn-bg px-3 py-2 text-sm text-warn-text" data-unresolved>
      <b>Not being checked.</b> {reason}
    </p>
  );
}

function DemandRuleCard({
  rule,
  scopeName,
  index,
  readOnly,
}: {
  rule: AlarmRuleV2Dto;
  scopeName: string;
  index: HierarchyIndex | null;
  readOnly: string | null;
}) {
  const qc = useQueryClient();
  const initialSource = fromDocSource(rule.doc);
  const [name, setName] = useState(rule.name);
  const [enabled, setEnabled] = useState(rule.enabled);
  const [priority, setPriority] = useState<AlarmPriorityV2>(rule.priority);
  const [warn, setWarn] = useState(toText(rule.doc['warnPct']));
  const [high, setHigh] = useState(toText(rule.doc['highPct']));
  const [source, setSource] = useState<DemandSourceValue>(initialSource);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [srcErr, setSrcErr] = useState<string | null>(null);

  const warnN = parsePct(warn);
  const highN = parsePct(high);
  const nameOk = name.trim().length > 0;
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
      setMsg({ ok: true, text: 'Saved.' });
      void qc.invalidateQueries({ queryKey: ['alarms'] });
    },
    onError: (e) => {
      const s = sourceError(e, source);
      setSrcErr(s);
      if (!s) setMsg({ ok: false, text: errorText(e) });
    },
  });
  const del = useMutation({
    mutationFn: () => api.deleteAlarmRule(rule.id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['alarms'] }),
    onError: (e) => setMsg({ ok: false, text: errorText(e) }),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setMsg(null);
    setSrcErr(null);
    if (reason) return;
    save.mutate();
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
        {rule.unresolvedReason && <UnresolvedLine reason={rule.unresolvedReason} />}
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <label className="flex items-center gap-2 self-end pb-2 text-sm">
            <input
              type="checkbox"
              checked={enabled}
              disabled={!!readOnly}
              onChange={(e) => setEnabled(e.target.checked)}
              className="h-4 w-4 accent-[var(--brand)]"
            />
            Rule is on
          </label>
          <Field label="Name">
            <TextInput
              value={name}
              readOnly={!!readOnly}
              maxLength={120}
              onChange={(e) => setName(e.target.value)}
            />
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
          <Field
            label="Warn at (% of contract MDI)"
            hint="Empty: automatic."
            error={warnN === null ? 'Whole or decimal number, 1 to 1000' : undefined}
          >
            <TextInput
              inputMode="decimal"
              value={warn}
              readOnly={!!readOnly}
              placeholder="Automatic"
              onChange={(e) => setWarn(e.target.value)}
            />
          </Field>
          <Field
            label="Alarm at (% of contract MDI)"
            hint="Empty: automatic."
            error={highN === null ? 'Whole or decimal number, 1 to 1000' : undefined}
          >
            <TextInput
              inputMode="decimal"
              value={high}
              readOnly={!!readOnly}
              placeholder="Automatic"
              onChange={(e) => setHigh(e.target.value)}
            />
          </Field>
        </div>
        <DemandSourceField
          value={source}
          onChange={(v) => {
            setSource(v);
            setSrcErr(null);
          }}
          index={index}
          nodeId={rule.scopeNodeId}
          disabled={!!readOnly}
          error={srcErr ?? undefined}
        />
        {msg && (
          <p
            role={msg.ok ? 'status' : 'alert'}
            className={`m-0 text-sm ${msg.ok ? 'text-muted' : 'text-bad-text'}`}
          >
            {msg.text}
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
          <Button
            size="sm"
            variant="ghost"
            onClick={() => del.mutate()}
            disabled={del.isPending}
            disabledReason={readOnly ?? undefined}
            aria-label={`Delete demand rule: ${label}`}
          >
            Delete rule
          </Button>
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
      void qc.invalidateQueries({ queryKey: ['alarms'] });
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
              create.mutate();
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
}: {
  siteId: string;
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
  return (
    <section aria-labelledby="demand-rules-h" className="grid gap-4">
      <h2 id="demand-rules-h" className="m-0 text-lg font-semibold tracking-tight">
        Demand rules by source
      </h2>
      <p className="m-0 text-sm text-muted">
        These rules read the demand of a supply, transformer, area or the whole site. They add up
        all incomers by default, or read one meter you choose.
      </p>
      {demand.map((r) => (
        <DemandRuleCard
          key={`${r.id}-${r.revision}`}
          rule={r}
          scopeName={nameOf(r.scopeNodeId)}
          index={index}
          readOnly={readOnly}
        />
      ))}
      <AddDemandRule siteId={siteId} nodes={nodes} index={index} readOnly={readOnly} />
    </section>
  );
}
