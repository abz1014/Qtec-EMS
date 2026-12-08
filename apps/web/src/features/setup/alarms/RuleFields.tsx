import { useId, useMemo } from 'react';
import { ALARM_PRIORITIES_V2, type AlarmPriorityV2 } from '@qtech-ems/contracts';
import { Field, Select, TextInput } from '@/design';
import { TagMultiPicker, TagPicker, type HierarchyIndex } from '@/shared/hierarchy';
import { meterChoices } from './DemandSource';
import {
  DERIVED_METRICS,
  LEVEL_KEYS,
  LEVEL_LABEL,
  PRIORITY_LABEL,
  type DerivedMetric,
  type FormErrors,
  type LevelKey,
  type RuleForm,
} from './ruleDocForm';
import { scopeDeviceIds } from './ruleScope';

/** The engine's power factor deadband when the rule sets none (`PF_DEFAULT_DEADBAND`, evaluate-pf.ts). */
const PF_DEFAULT_DEADBAND = 0.02;

const checkbox = 'h-4 w-4 accent-[var(--brand)]';

function PrioritySelect({
  label,
  value,
  onChange,
  disabled,
}: {
  label: string;
  value: AlarmPriorityV2;
  onChange: (p: AlarmPriorityV2) => void;
  disabled: boolean;
}) {
  return (
    <Field label={label}>
      <Select
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value as AlarmPriorityV2)}
      >
        {ALARM_PRIORITIES_V2.map((p) => (
          <option key={p} value={p}>
            {PRIORITY_LABEL[p]}
          </option>
        ))}
      </Select>
    </Field>
  );
}

/** Where a rule applies: the whole site, an area, feeder or meter (with what is below it), or chosen meters. */
function ScopeFields({
  form,
  set,
  index,
  nodes,
  disabled,
  error,
}: {
  form: RuleForm;
  set: (p: Partial<RuleForm>) => void;
  index: HierarchyIndex | null;
  nodes: { id: string; name: string }[];
  disabled: boolean;
  error?: string;
}) {
  const meters = useMemo(() => meterChoices(index, null), [index]);
  const errId = useId();
  /** Ticked ids that are not live meters of the site: shown, marked, and can only be unticked. */
  const gone = form.scopeDeviceIds
    .filter((id) => !meters.some((m) => m.deviceId === id))
    .map((id) => ({
      id,
      label: `${index?.deviceNames.get(id) ?? id} (${index?.deviceNames.has(id) ? 'retired' : 'unknown'})`,
    }));
  return (
    <div className="grid gap-3">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Field label="Applies to" error={form.scopeKind === 'all' ? error : undefined}>
          <Select
            value={form.scopeKind}
            disabled={disabled}
            onChange={(e) => set({ scopeKind: e.target.value as RuleForm['scopeKind'] })}
          >
            <option value="all">Whole site</option>
            <option value="node">An area, feeder or meter</option>
            <option value="devices">Chosen meters</option>
          </Select>
        </Field>
        {form.scopeKind === 'node' && (
          <Field label="Area, feeder or meter" error={error}>
            <Select
              value={form.scopeNodeId}
              disabled={disabled}
              onChange={(e) => set({ scopeNodeId: e.target.value })}
            >
              <option value="">Choose one</option>
              {form.scopeNodeId !== '' && !nodes.some((n) => n.id === form.scopeNodeId) && (
                <option value={form.scopeNodeId}>
                  {index?.byId.get(form.scopeNodeId)?.name ?? form.scopeNodeId} (not available)
                </option>
              )}
              {nodes.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {form.scopeKind === 'node' && (
          <label className="flex items-center gap-2 self-end pb-2 text-sm">
            <input
              type="checkbox"
              className={checkbox}
              checked={form.includeDescendants}
              disabled={disabled}
              onChange={(e) => set({ includeDescendants: e.target.checked })}
            />
            Include everything below it
          </label>
        )}
      </div>
      {form.scopeKind === 'devices' && (
        <fieldset
          className="m-0 grid min-w-0 gap-1 border-0 p-0"
          aria-describedby={error ? errId : undefined}
        >
          <legend className="p-0 text-xs font-semibold text-muted">Meters</legend>
          {meters.length === 0 && <span className="q-hint">No live meter in this site.</span>}
          <div
            className="grid max-h-40 gap-1 overflow-auto sm:grid-cols-2"
            role="group"
            aria-label="Meters in scope"
            tabIndex={0}
          >
            {meters.map((m) => (
              <label key={m.deviceId} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className={checkbox}
                  checked={form.scopeDeviceIds.includes(m.deviceId)}
                  disabled={disabled}
                  onChange={(e) =>
                    set({
                      scopeDeviceIds: e.target.checked
                        ? [...form.scopeDeviceIds, m.deviceId]
                        : form.scopeDeviceIds.filter((x) => x !== m.deviceId),
                    })
                  }
                />
                {m.name}
                {m.unassigned ? ' (unassigned)' : ''}
              </label>
            ))}
          </div>
          {gone.length > 0 && (
            <div className="grid gap-1 sm:grid-cols-2">
              {gone.map((g) => (
                <label key={g.id} className="flex items-center gap-2 text-sm text-muted">
                  <input
                    type="checkbox"
                    className={checkbox}
                    checked
                    disabled={disabled}
                    onChange={() =>
                      set({ scopeDeviceIds: form.scopeDeviceIds.filter((x) => x !== g.id) })
                    }
                  />
                  {g.label}
                </label>
              ))}
            </div>
          )}
          {error && (
            <span id={errId} className="q-err">
              {error}
            </span>
          )}
        </fieldset>
      )}
    </div>
  );
}

function DeadbandFields({
  form,
  set,
  disabled,
  errors,
}: {
  form: RuleForm;
  set: (p: Partial<RuleForm>) => void;
  disabled: boolean;
  errors: FormErrors;
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <Field
        label="Deadband"
        hint={
          form.type === 'pf_min'
            ? `How far back above the minimum before the alarm clears. Default is ${PF_DEFAULT_DEADBAND}.`
            : 'How far back inside the limit before the alarm clears.'
        }
      >
        <Select
          value={form.deadbandMode}
          disabled={disabled}
          onChange={(e) => set({ deadbandMode: e.target.value as RuleForm['deadbandMode'] })}
        >
          <option value="none">
            {form.type === 'pf_min' ? `Default (${PF_DEFAULT_DEADBAND})` : 'None'}
          </option>
          <option value="abs">Fixed amount</option>
          <option value="pct">Percent of the setpoint</option>
        </Select>
      </Field>
      {form.deadbandMode !== 'none' && (
        <Field
          label={
            form.deadbandMode === 'pct'
              ? 'Deadband (% of the setpoint)'
              : form.type === 'pf_min'
                ? 'Deadband (power factor)'
                : 'Deadband (same unit as the value)'
          }
          error={errors['deadband']}
        >
          <TextInput
            inputMode="decimal"
            value={form.deadband}
            readOnly={disabled}
            onChange={(e) => set({ deadband: e.target.value })}
          />
        </Field>
      )}
    </div>
  );
}

function LevelFields({
  form,
  set,
  disabled,
  errors,
}: {
  form: RuleForm;
  set: (p: Partial<RuleForm>) => void;
  disabled: boolean;
  errors: FormErrors;
}) {
  const id = useId();
  const patch = (k: LevelKey, p: Partial<RuleForm['levels'][LevelKey]>) =>
    set({ levels: { ...form.levels, [k]: { ...form.levels[k], ...p } } });
  return (
    <fieldset
      className="m-0 grid min-w-0 gap-2 border-0 p-0"
      aria-describedby={`${id}-h${errors['levels'] ? ` ${id}-e` : ''}`}
    >
      <legend className="p-0 text-xs font-semibold text-muted">Limits</legend>
      <span id={`${id}-h`} className="q-hint">
        Each limit raises the alarm with its own priority; the rule priority above applies to the
        rule as a whole (lists and filters).
      </span>
      {LEVEL_KEYS.map((k) => {
        const l = form.levels[k];
        return (
          <div
            key={k}
            className="grid items-end gap-3 sm:grid-cols-[170px_minmax(0,1fr)_minmax(0,1fr)]"
          >
            <label className="flex items-center gap-2 pb-2 text-sm">
              <input
                type="checkbox"
                className={checkbox}
                checked={l.on}
                disabled={disabled}
                onChange={(e) => patch(k, { on: e.target.checked })}
              />
              {LEVEL_LABEL[k]}
            </label>
            <Field label={`${LEVEL_LABEL[k]} setpoint`} error={errors[`level.${k}`]}>
              <TextInput
                inputMode="decimal"
                value={l.setpoint}
                readOnly={disabled}
                disabled={!l.on && !disabled}
                onChange={(e) => patch(k, { setpoint: e.target.value })}
              />
            </Field>
            <Field label={`${LEVEL_LABEL[k]} priority`}>
              <Select
                value={l.priority}
                disabled={disabled || !l.on}
                onChange={(e) => patch(k, { priority: e.target.value as AlarmPriorityV2 })}
              >
                {ALARM_PRIORITIES_V2.map((p) => (
                  <option key={p} value={p}>
                    {PRIORITY_LABEL[p]}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        );
      })}
      {errors['levels'] && (
        <span id={`${id}-e`} className="q-err">
          {errors['levels']}
        </span>
      )}
    </fieldset>
  );
}

/** The fields every rule type shares (name, on/off, priority, scope, delays, notes) and then the type's own. */
export function RuleFields({
  form,
  onChange,
  errors,
  index,
  nodes,
  readOnly,
}: {
  form: RuleForm;
  onChange: (next: RuleForm) => void;
  errors: FormErrors;
  index: HierarchyIndex | null;
  nodes: { id: string; name: string }[];
  readOnly: boolean;
}) {
  const set = (p: Partial<RuleForm>) => onChange({ ...form, ...p });
  const devices = useMemo(() => scopeDeviceIds(form, index), [form, index]);
  const tagged =
    form.type === 'threshold' || form.type === 'rate_of_change' || form.type === 'stale';
  return (
    <div className="grid gap-4">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <label className="flex items-center gap-2 self-end pb-2 text-sm">
          <input
            type="checkbox"
            className={checkbox}
            checked={form.enabled}
            disabled={readOnly}
            onChange={(e) => set({ enabled: e.target.checked })}
          />
          Rule is on
        </label>
        <Field label="Name" error={errors['name']}>
          <TextInput
            value={form.name}
            readOnly={readOnly}
            maxLength={120}
            onChange={(e) => set({ name: e.target.value })}
          />
        </Field>
        <PrioritySelect
          label="Priority"
          value={form.priority}
          disabled={readOnly}
          onChange={(priority) => set({ priority })}
        />
        <Field label="Notes (optional)" error={errors['notes']}>
          <TextInput
            value={form.notes}
            readOnly={readOnly}
            maxLength={500}
            onChange={(e) => set({ notes: e.target.value })}
          />
        </Field>
      </div>
      <ScopeFields
        form={form}
        set={set}
        index={index}
        nodes={nodes}
        disabled={readOnly}
        error={errors['scope']}
      />
      {tagged && (
        <TagPicker
          deviceIds={devices}
          value={form.tagKey}
          anyOption={form.type === 'stale'}
          disabled={readOnly}
          onChange={(tagKey) => set({ tagKey })}
          error={errors['tagKey']}
        />
      )}
      {form.type === 'threshold' && (
        <>
          <LevelFields form={form} set={set} disabled={readOnly} errors={errors} />
          <DeadbandFields form={form} set={set} disabled={readOnly} errors={errors} />
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Field label="Nominal value (optional)" error={errors['nominal']}>
              <TextInput
                inputMode="decimal"
                value={form.nominal}
                readOnly={readOnly}
                onChange={(e) => set({ nominal: e.target.value })}
              />
            </Field>
            <Field label="Unit (optional)" error={errors['unit']}>
              <TextInput
                value={form.unit}
                readOnly={readOnly}
                maxLength={16}
                onChange={(e) => set({ unit: e.target.value })}
              />
            </Field>
          </div>
          <TagMultiPicker
            label="Phase tags (optional)"
            deviceIds={devices}
            value={form.phaseTagKeys}
            disabled={readOnly}
            onChange={(phaseTagKeys) => set({ phaseTagKeys })}
            error={errors['phaseTagKeys']}
          />
          <p className="q-hint m-0">
            With no phase tags the tag above is checked as it is. With phase tags, each phase tag is
            checked and the tag above is only a fallback.
          </p>
        </>
      )}
      {form.type === 'rate_of_change' && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Field label="Change of more than" error={errors['delta']}>
            <TextInput
              inputMode="decimal"
              value={form.delta}
              readOnly={readOnly}
              onChange={(e) => set({ delta: e.target.value })}
            />
          </Field>
          <Field label="Within (s)" hint="1 to 600 seconds." error={errors['windowS']}>
            <TextInput
              inputMode="numeric"
              value={form.windowS}
              readOnly={readOnly}
              onChange={(e) => set({ windowS: e.target.value })}
            />
          </Field>
          <Field label="Direction">
            <Select
              value={form.direction}
              disabled={readOnly}
              onChange={(e) => set({ direction: e.target.value as RuleForm['direction'] })}
            >
              <option value="rise">Rise</option>
              <option value="fall">Fall</option>
              <option value="both">Rise or fall</option>
            </Select>
          </Field>
          <Field label="Unit (optional)" error={errors['unit']}>
            <TextInput
              value={form.unit}
              readOnly={readOnly}
              maxLength={16}
              onChange={(e) => set({ unit: e.target.value })}
            />
          </Field>
        </div>
      )}
      {form.type === 'stale' && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Field label="Not updated for (s)" hint="6 to 86400 seconds." error={errors['maxAgeS']}>
            <TextInput
              inputMode="numeric"
              value={form.maxAgeS}
              readOnly={readOnly}
              onChange={(e) => set({ maxAgeS: e.target.value })}
            />
          </Field>
        </div>
      )}
      {form.type === 'data_health' && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Field label="Good readings below (%)" error={errors['minPct']}>
            <TextInput
              inputMode="decimal"
              value={form.minPct}
              readOnly={readOnly}
              onChange={(e) => set({ minPct: e.target.value })}
            />
          </Field>
          <Field label="Over the last (min)" hint="5 to 1440 minutes." error={errors['windowMin']}>
            <TextInput
              inputMode="numeric"
              value={form.windowMin}
              readOnly={readOnly}
              onChange={(e) => set({ windowMin: e.target.value })}
            />
          </Field>
        </div>
      )}
      {form.type === 'pf_min' && (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Field label="Lowest allowed power factor" error={errors['min']}>
              <TextInput
                inputMode="decimal"
                value={form.min}
                readOnly={readOnly}
                onChange={(e) => set({ min: e.target.value })}
              />
            </Field>
            <Field
              label="Ignore below load (kW, optional)"
              hint="Low loads give meaningless power factors."
              error={errors['minLoadKw']}
            >
              <TextInput
                inputMode="decimal"
                value={form.minLoadKw}
                readOnly={readOnly}
                onChange={(e) => set({ minLoadKw: e.target.value })}
              />
            </Field>
            <label className="flex items-center gap-2 self-end pb-2 text-sm">
              <input
                type="checkbox"
                className={checkbox}
                checked={form.lagOnly}
                disabled={readOnly}
                onChange={(e) => set({ lagOnly: e.target.checked })}
              />
              Lagging power factor only
            </label>
          </div>
          <DeadbandFields form={form} set={set} disabled={readOnly} errors={errors} />
        </>
      )}
      {form.type === 'derived_threshold' && (
        <>
          <Field
            label="Value to watch"
            hint={`Unit: ${DERIVED_METRICS.find((m) => m.id === form.metric)?.unit}, fixed by the value.`}
          >
            <Select
              value={form.metric}
              disabled={readOnly}
              onChange={(e) => set({ metric: e.target.value as DerivedMetric })}
            >
              {DERIVED_METRICS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label} ({m.unit})
                </option>
              ))}
            </Select>
          </Field>
          <LevelFields form={form} set={set} disabled={readOnly} errors={errors} />
          <DeadbandFields form={form} set={set} disabled={readOnly} errors={errors} />
        </>
      )}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Field
          label="Raise after (s)"
          hint="The condition must last this long."
          error={errors['delayOnS']}
        >
          <TextInput
            inputMode="numeric"
            value={form.delayOnS}
            readOnly={readOnly}
            onChange={(e) => set({ delayOnS: e.target.value })}
          />
        </Field>
        <Field
          label="Clear after (s)"
          hint="Back inside the limits for this long."
          error={errors['delayOffS']}
        >
          <TextInput
            inputMode="numeric"
            value={form.delayOffS}
            readOnly={readOnly}
            onChange={(e) => set({ delayOffS: e.target.value })}
          />
        </Field>
      </div>
    </div>
  );
}
