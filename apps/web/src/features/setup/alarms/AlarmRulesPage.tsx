import { Fragment, useMemo, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ALARM_KINDS,
  DEFAULT_NOT_SET_TEXT,
  resolveLimit,
  ALARM_KIND_INFO,
  ALARM_PARAMS,
  ALARM_PRIORITIES,
  RULE_DELAY_MAX_S,
  normalizeRuleParams,
  type AlarmKind,
  type AlarmPriority,
  type AlarmRule,
  type LimitName,
  type SiteLimits,
} from '@qtech-ems/contracts';
import { useDisabledReason } from '@/app/auth';
import { Button, Field, Panel, Select, Skeleton, TextInput } from '@/design';
import { errorText } from '@/features/account/errors';
import { PRIORITY_META } from '@/features/alarms/model';
import { refreshQueries } from '@/shared/alarms';
import { ApiError, api } from '@/shared/api/client';
import { useAlarmRules, useAlarmRulesAll, useSiteSettings } from '@/shared/api/queries';
import { useHierarchy, type HierarchyIndex } from '@/shared/hierarchy';
import { useActiveSite } from '@/shared/site';
import { useSingleConnection } from '@/features/setup/v2/bill/useBilling';
import { DEMAND_CLEAR_TEXT } from './demandClear';
import { DemandRulesSection, UnresolvedLine, withoutNote } from './DemandRules';
import { DeleteRuleButton } from './DeleteRuleButton';
import { RuleDocsSection } from './RuleDocs';
import { PageHead } from '../v2/PageHead';
import '../setup.css';
import { useOneAtATime } from '@/shared/lib/useOneAtATime';

/** Plain-language label, unit and hint of every rule parameter. */
const PARAM_UI: Record<string, { label: string; unit: string }> = {
  nominalV: { label: 'Nominal voltage (line to neutral)', unit: 'V' },
  tolPct: { label: 'Allowed deviation', unit: '%' },
  nominalHz: { label: 'Nominal frequency', unit: 'Hz' },
  tolHz: { label: 'Allowed deviation', unit: 'Hz' },
  min: { label: 'Lowest allowed power factor', unit: '' },
  pct: { label: 'Alert when demand reaches', unit: '% of contract MDI' },
};

/** The "Limits and targets" value behind each rule parameter. */
const PARAM_LIMIT: Record<string, LimitName> = {
  nominalV: 'vlnNominalV',
  tolPct: 'voltageAlarmPct',
  nominalHz: 'freqNominalHz',
  tolHz: 'freqWarnHz',
  min: 'pfAlarmMin',
  pct: 'mdiAlarmPct',
};

/** The two levels a rule with every value empty raises (N-12). */
const LEVEL_LIMITS: Partial<
  Record<AlarmKind, { warn: LimitName; alarm: LimitName; unit: string }>
> = {
  voltage_ln: { warn: 'voltageWarnPct', alarm: 'voltageAlarmPct', unit: '% from nominal' },
  frequency: { warn: 'freqWarnHz', alarm: 'freqAlarmHz', unit: 'Hz from nominal' },
  power_factor: { warn: 'pfWarnMin', alarm: 'pfAlarmMin', unit: '(lagging)' },
  demand_mdi: { warn: 'mdiWarnPct', alarm: 'mdiAlarmPct', unit: '% of contract MDI' },
};

/** Power factor is a low limit: its warning is above the alarm. */
const warns = (kind: AlarmKind, warn: number, alarm: number) =>
  kind === 'power_factor' ? warn > alarm : warn < alarm;

/** The frequency rule: typing either value leaves it one level, so each box says both numbers. */
function frequencyHint(name: string, site: Partial<SiteLimits> | undefined): string {
  const warn = resolveLimit('freqWarnHz', site).value;
  const alarm = resolveLimit('freqAlarmHz', site).value;
  const both = warns('frequency', warn, alarm)
    ? `warns at ${warn} Hz and alarms at ${alarm} Hz`
    : `alarms at ${alarm} Hz, no warning`;
  const empty = `Both boxes empty: ${both} from nominal.`;
  return name === 'tolHz'
    ? `${empty} A value typed here: one alarm at that deviation only.`
    : `${empty} A nominal typed here alone: one alarm at ${warn} Hz (or the meter template's value), and the ${alarm} Hz alarm is dropped.`;
}

function levelsHint(kind: AlarmKind, site: Partial<SiteLimits> | undefined): string | null {
  const l = LEVEL_LIMITS[kind];
  if (!l) return null;
  const warn = resolveLimit(l.warn, site).value;
  const alarm = resolveLimit(l.alarm, site).value;
  const both = warns(kind, warn, alarm)
    ? `warns at ${warn} and alarms at ${alarm} ${l.unit}`
    : `alarms at ${alarm} ${l.unit}, no warning`;
  // the demand card has no priority of its own for the alarm level
  const high = kind === 'demand_mdi' ? ' The alarm level is always High.' : '';
  return `With every value empty this rule ${both}. With a value typed in, it has that one level only.${high}`;
}

/** What an empty rule parameter means. */
function paramHint(name: string, site: Partial<SiteLimits> | undefined, single: boolean): string {
  const r = resolveLimit(PARAM_LIMIT[name]!, site);
  const unit = PARAM_UI[name]!.unit;
  const suffix = name === 'min' ? '' : ` ${name === 'pct' ? '%' : unit}`;
  const from = r.source === 'default' ? DEFAULT_NOT_SET_TEXT : 'from Limits and targets';
  const value = `${r.value}${suffix} (${from})`;
  return name === 'pct'
    ? `Empty: ${value}. ${
        single
          ? 'Set the sanctioned load in Setup › Utility connection (bill): the rule needs it.'
          : 'Needs the contract maximum demand under Limits and targets.'
      } ${DEMAND_CLEAR_TEXT}`
    : `Empty: the meter template, else ${value}.`;
}

const KIND_HELP: Record<AlarmKind, string> = {
  voltage_ln: 'Raised when any phase voltage leaves the allowed band around nominal.',
  frequency: 'Raised when the frequency leaves the allowed band around nominal.',
  power_factor: 'Raised when the power factor stays below the minimum.',
  demand_mdi: 'Raised when the site demand (incomer, or the sum of meters) nears the contract MDI.',
  comm_loss: 'Raised when a meter stops answering.',
};

/** The demand rule is a rule document since B2.6w (see "Demand rules by source"): the API refuses a W5 body for it. */
const ADDABLE_KINDS = ALARM_KINDS.filter((k) => k !== 'demand_mdi');

/** Shown on an unconverted database, where the W5 demand rule still exists. */
const DEMAND_MIGRATION_NOTE =
  'This demand rule is being retired. Run the demand rule migration (alarms retire-w5-demand) to turn it into a rule document.';

const toText = (v: number | null | undefined) => (v === null || v === undefined ? '' : String(v));

function parseDelay(text: string): number | null {
  const n = Number(text);
  return text.trim() !== '' && Number.isInteger(n) && n >= 0 && n <= RULE_DELAY_MAX_S ? n : null;
}

function RuleCard({
  rule,
  scopeName,
  unresolved,
  revision,
  index,
  readOnly,
  note: msg,
  setNote: setMsg,
  onDeleted,
}: {
  rule: AlarmRule;
  scopeName: string;
  /** Why the engine cannot evaluate the rule (API `unresolvedReason`), if it cannot. */
  unresolved?: string;
  /** Revision from the document list; sent as If-Match on save and delete. Undefined until the list has loaded. */
  revision?: number;
  index: HierarchyIndex | null;
  readOnly: string | null;
  /** Saved / error note, kept by the page: the card remounts when a save bumps updatedAt, and a failed delete must still be seen. */
  note: { ok: boolean; text: string } | null;
  setNote: (n: { ok: boolean; text: string } | null) => void;
  /** The rule is gone: the page drops its note and moves focus. */
  onDeleted: () => void;
}) {
  const qc = useQueryClient();
  const site = useSiteSettings(rule.siteId).data;
  const single = useSingleConnection();
  const names = ALARM_PARAMS[rule.kind];
  const [enabled, setEnabled] = useState(rule.enabled);
  const [priority, setPriority] = useState<AlarmPriority>(rule.priority);
  const [params, setParams] = useState<Record<string, string>>(() =>
    Object.fromEntries(names.map((n) => [n, toText(rule.params[n])])),
  );
  const [raise, setRaise] = useState(String(rule.raiseDelayS));
  const [clear, setClear] = useState(String(rule.clearDelayS));

  const parsedParams: Record<string, number | null> = {};
  for (const n of names) {
    const t = (params[n] ?? '').trim();
    parsedParams[n] = t === '' ? null : Number(t);
  }
  const bad = names.some((n) => parsedParams[n] !== null && !Number.isFinite(parsedParams[n]));
  const check = bad
    ? { ok: false as const, error: 'Enter numbers only' }
    : normalizeRuleParams(rule.kind, parsedParams);
  const raiseN = parseDelay(raise);
  const clearN = parseDelay(clear);
  const delayError = `Whole seconds, 0 to ${RULE_DELAY_MAX_S}`;
  // Delay problems are marked on their own fields; this is the card-level message for the limits.
  const error = !check.ok ? check.error : null;
  const delaysBad = raiseN === null || clearN === null;
  const dirty =
    enabled !== rule.enabled ||
    priority !== rule.priority ||
    raiseN !== rule.raiseDelayS ||
    clearN !== rule.clearDelayS ||
    names.some((n) => (parsedParams[n] ?? null) !== (rule.params[n] ?? null));

  const onceSave = useOneAtATime();
  const save = useMutation({
    mutationFn: () =>
      api.updateAlarmRule(
        rule.id,
        {
          enabled,
          priority,
          params: check.ok ? check.params : undefined,
          raiseDelayS: raiseN ?? undefined,
          clearDelayS: clearN ?? undefined,
        },
        revision as number,
      ),
    onSuccess: () => {
      setMsg({ ok: true, text: 'Saved.' });
      void refreshQueries(qc, ['alarms']);
    },
    onError: (e) => setMsg({ ok: false, text: errorText(e) }),
  });
  const del = useMutation({
    mutationFn: () => api.deleteAlarmRule(rule.id, revision as number),
    onSuccess: () => {
      onDeleted();
      void refreshQueries(qc, ['alarms']);
    },
    onError: (e) => {
      setMsg({ ok: false, text: errorText(e) });
      if (e instanceof ApiError && e.status === 409) void refreshQueries(qc, ['alarms']);
    },
  });

  /** The first edit after a save or an error clears the card's note. */
  const touch = () => {
    if (msg) setMsg(null);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setMsg(null);
    if (readOnly || error || delaysBad || !dirty) return;
    void onceSave(() => save.mutateAsync().catch(() => undefined));
  };
  const saveReason =
    readOnly ??
    (revision === undefined ? 'Loading the rule revision' : null) ??
    error ??
    (delaysBad ? 'Fix the delays first' : null) ??
    (!dirty ? 'No changes to save' : null);
  const info = ALARM_KIND_INFO[rule.kind];
  const idp = `rule-${rule.id}`;

  return (
    <Panel
      aria-label={`${info.label} rule, ${scopeName}`}
      title={
        <span className="flex flex-wrap items-baseline gap-x-3">
          <span>{info.label}</span>
          <span className="text-xs font-normal text-muted">{scopeName}</span>
        </span>
      }
    >
      <form onSubmit={submit} noValidate className="grid gap-4">
        <p className="m-0 text-sm text-muted">{KIND_HELP[rule.kind]}</p>
        {levelsHint(rule.kind, site) && (
          <p className="m-0 text-sm text-muted">{levelsHint(rule.kind, site)}</p>
        )}
        {unresolved && <UnresolvedLine reason={unresolved} index={index} />}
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
              id={`${idp}-on`}
            />
            Rule is on
          </label>
          <Field label="Priority">
            <Select
              value={priority}
              disabled={!!readOnly}
              onChange={(e) => {
                touch();
                setPriority(e.target.value as AlarmPriority);
              }}
            >
              {ALARM_PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {PRIORITY_META[p].label}
                </option>
              ))}
            </Select>
          </Field>
          {names.map((n) => {
            const ui = PARAM_UI[n]!;
            return (
              <Field
                key={n}
                label={`${ui.label}${ui.unit ? ` (${ui.unit})` : ''}`}
                hint={
                  rule.kind === 'frequency'
                    ? `${paramHint(n, site, single)} ${frequencyHint(n, site)}`
                    : paramHint(n, site, single)
                }
              >
                <TextInput
                  inputMode="decimal"
                  value={params[n] ?? ''}
                  readOnly={!!readOnly}
                  placeholder="Automatic"
                  onChange={(e) => {
                    touch();
                    setParams((p) => ({ ...p, [n]: e.target.value }));
                  }}
                />
              </Field>
            );
          })}
          <Field
            label="Raise after (s)"
            hint="The condition must last this long."
            error={raiseN === null ? delayError : undefined}
          >
            <TextInput
              inputMode="numeric"
              value={raise}
              readOnly={!!readOnly}
              onChange={(e) => {
                touch();
                setRaise(e.target.value);
              }}
            />
          </Field>
          <Field
            label="Clear after (s)"
            hint="Back inside the limits for this long."
            error={clearN === null ? delayError : undefined}
          >
            <TextInput
              inputMode="numeric"
              value={clear}
              readOnly={!!readOnly}
              onChange={(e) => {
                touch();
                setClear(e.target.value);
              }}
            />
          </Field>
        </div>
        {error && !readOnly && (
          <p role="alert" className="m-0 text-sm text-bad-text">
            {error}
          </p>
        )}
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
            disabledReason={saveReason ?? undefined}
            aria-label={`Save rule: ${info.label}, ${scopeName}`}
          >
            {save.isPending ? 'Saving...' : 'Save rule'}
          </Button>
          {rule.scopeNodeId !== null && (
            <DeleteRuleButton
              ruleLabel={`The ${info.label} rule (${scopeName})`}
              ariaLabel={`Delete ${info.label} rule, ${scopeName}`}
              pending={del.isPending}
              disabledReason={
                readOnly ?? (revision === undefined ? 'Loading the rule revision' : undefined)
              }
              onConfirm={() => del.mutate()}
            />
          )}
        </div>
      </form>
    </Panel>
  );
}

function AddRule({
  siteId,
  nodes,
  existing,
  readOnly,
}: {
  siteId: string;
  nodes: { id: string; name: string; kind: string }[];
  existing: AlarmRule[];
  readOnly: string | null;
}) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<AlarmKind>('voltage_ln');
  const [scope, setScope] = useState('');
  const [priority, setPriority] = useState<AlarmPriority>('high');
  const [msg, setMsg] = useState<string | null>(null);
  const once = useOneAtATime();
  const create = useMutation({
    mutationFn: () =>
      api.createAlarmRule({
        siteId,
        kind,
        scopeNodeId: scope || null,
        priority,
        params: Object.fromEntries(ALARM_PARAMS[kind].map((n) => [n, null])),
      }),
    onSuccess: () => {
      setMsg(null);
      void refreshQueries(qc, ['alarms']);
    },
    onError: (e) => setMsg(errorText(e)),
  });
  const dupe = existing.some((r) => r.kind === kind && (r.scopeNodeId ?? '') === scope);
  const reason = readOnly ?? (dupe ? 'A rule of this kind already exists for this scope' : null);
  return (
    <Panel title="Add a rule for part of the plant">
      <p className="mb-3 mt-0 text-sm text-muted">
        A rule on an area, feeder or meter replaces the site-wide rule of the same kind for the
        meters below it. Use it for a different limit or priority there.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Rule">
          <Select
            value={kind}
            disabled={!!readOnly}
            title={readOnly ?? undefined}
            onChange={(e) => setKind(e.target.value as AlarmKind)}
          >
            {ADDABLE_KINDS.map((k) => (
              <option key={k} value={k}>
                {ALARM_KIND_INFO[k].label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Applies to">
          <Select
            value={scope}
            disabled={!!readOnly}
            title={readOnly ?? undefined}
            onChange={(e) => setScope(e.target.value)}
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
            title={readOnly ?? undefined}
            onChange={(e) => setPriority(e.target.value as AlarmPriority)}
          >
            {ALARM_PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {PRIORITY_META[p].label}
              </option>
            ))}
          </Select>
        </Field>
        <Button
          variant="primary"
          onClick={() => void once(() => create.mutateAsync().catch(() => undefined))}
          disabled={create.isPending}
          disabledReason={reason ?? undefined}
        >
          Add rule
        </Button>
      </div>
      {msg && (
        <p role="alert" className="mb-0 mt-2 text-sm text-bad-text">
          {msg}
        </p>
      )}
    </Panel>
  );
}

export function AlarmRulesPage({ v2 = false }: { v2?: boolean } = {}) {
  const { site, siteId, isLoading } = useActiveSite();
  const single = useSingleConnection();
  const q = useAlarmRules(siteId);
  const all = useAlarmRulesAll(siteId);
  const settings = useSiteSettings(siteId);
  const h = useHierarchy(siteId);
  const [notes, setNotes] = useState<Record<string, { ok: boolean; text: string } | null>>({});
  const top = useRef<HTMLHeadingElement>(null);
  const readOnly = useDisabledReason('alarms.rules.write');
  const allNodes = useMemo(
    () =>
      (h.data?.nodes ?? [])
        .filter((n) => n.kind !== 'site')
        .map((n) => ({
          id: n.id,
          name: n.name,
          kind: n.kind,
          retired: !!n.deviceId && !!h.index?.retiredDeviceIds.has(n.deviceId),
        })),
    [h.data, h.index],
  );
  /** What a rule can be scoped to: a retired meter is never evaluated, so it is not offered. */
  const nodes = useMemo(() => allNodes.filter((n) => !n.retired), [allNodes]);
  const nameOf = (id: string | null) =>
    id === null ? 'Whole site' : (allNodes.find((n) => n.id === id)?.name ?? id);
  const rules = useMemo(
    () =>
      [...(q.data?.rules ?? [])].sort(
        (a, b) =>
          ALARM_KINDS.indexOf(a.kind) - ALARM_KINDS.indexOf(b.kind) ||
          (a.scopeNodeId ?? '').localeCompare(b.scopeNodeId ?? ''),
      ),
    [q.data],
  );
  const mdi = settings.data?.contractMdiKw;
  return (
    <div
      className={
        v2
          ? 'grid grid-cols-[minmax(0,1fr)] gap-4'
          : 'grid max-w-5xl grid-cols-[minmax(0,1fr)] gap-4 pt-4'
      }
    >
      <PageHead
        v2={v2}
        title="Alarm rules"
        legacyRow="flex flex-wrap items-baseline gap-x-3 gap-y-1"
        extra={site && <span className="text-sm text-muted">{site.name}</span>}
        headingRef={top}
      />
      <p className="m-0 text-sm text-muted">
        These limits are checked on every meter's live readings. Leave a value empty to use the
        meter's template, then the value under Limits and targets, then a built-in default. Contract
        maximum demand is <b className="text-ink">{mdi ? `${mdi} kW` : 'not set'}</b>; change it{' '}
        {single ? 'in Setup › Utility connection (bill)' : 'under Limits and targets'}.
      </p>
      {readOnly && (
        <p role="status" className="q-hed-readonly m-0">
          <b>{readOnly}.</b> You can read the rules but not edit them.
        </p>
      )}
      {(isLoading || q.isPending) && <Skeleton height={200} />}
      {q.isError && (
        <p role="alert" className="m-0 text-sm text-bad-text">
          Could not load the alarm rules.
        </p>
      )}
      {rules.map((r) => (
        <Fragment key={`${r.id}-${r.updatedAt}`}>
          {r.kind === 'demand_mdi' && (
            <p role="status" data-testid="demand-migration-note" className="m-0 text-sm text-muted">
              {DEMAND_MIGRATION_NOTE}
            </p>
          )}
          <RuleCard
            rule={r}
            scopeName={nameOf(r.scopeNodeId)}
            index={h.index}
            unresolved={all.data?.rules.find((x) => x.id === r.id)?.unresolvedReason}
            revision={all.data?.rules.find((x) => x.id === r.id)?.revision}
            readOnly={readOnly}
            note={notes[r.id] ?? null}
            setNote={(n) => setNotes((m) => ({ ...m, [r.id]: n }))}
            onDeleted={() => {
              setNotes((m) => withoutNote(m, r.id));
              // The Delete button is about to vanish: keep focus on the page.
              top.current?.focus();
            }}
          />
        </Fragment>
      ))}
      {siteId && all.isPending && <Skeleton height={80} />}
      {all.isError && (
        <p role="alert" className="m-0 text-sm text-bad-text">
          Could not load the demand rules.
        </p>
      )}
      {siteId && all.data && (
        <DemandRulesSection
          siteId={siteId}
          rules={all.data.rules}
          siteDemandOn={rules.some(
            (r) => r.kind === 'demand_mdi' && r.scopeNodeId === null && r.enabled,
          )}
          nodes={nodes}
          index={h.index}
          nameOf={nameOf}
          readOnly={readOnly}
        />
      )}
      {siteId && all.data && (
        <RuleDocsSection
          siteId={siteId}
          rules={all.data.rules}
          nodes={nodes}
          index={h.index}
          nameOf={nameOf}
          readOnly={readOnly}
        />
      )}
      {siteId && q.data && (
        <AddRule siteId={siteId} nodes={nodes} existing={rules} readOnly={readOnly} />
      )}
    </div>
  );
}
