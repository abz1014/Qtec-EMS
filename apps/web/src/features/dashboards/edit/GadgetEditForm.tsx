import { useMemo, useState } from 'react';
import {
  COMPARE_MODES,
  GADGET_SPANS,
  GADGET_TYPES,
  GadgetDocSchema,
  PERIOD_LABELS,
  PERIOD_PRESETS,
  todayLabel,
  type CompareMode,
  type GadgetDoc,
  type GadgetSpan,
  type GadgetType,
  type PeriodPreset,
} from '@qtech-ems/contracts';
import { Button, Dialog, Field, Select, TextInput } from '@/design';
import { SourcesPicker, SourcesPickerView, useHierarchy } from '@/shared/hierarchy';
import { getGadgetDefinition } from '../gadgets/registry';
import {
  gadgetTypeChoices,
  gadgetTypeLabel,
  v2DefaultCellW,
  cellsOverlap,
  maxCellW,
  withCellW,
  v2PeriodsFor,
  type GadgetUi,
} from './gadgetTypes';
import { useTodayDayStart } from '@/shared/api/queries';
import { measurementChoices, measurementLabel, measurementOptionText } from './measurements';
import { normalizePeriodCompare } from './periodRules';
import { balanceablePickerTree, isBalanceType } from './pickerNodes';
import { getPath, selectionToSources, setPath, sourcesToSelection } from './docOps';
import { v2FieldError, v2SettingsFor, type V2Field } from './v2Settings';
import './edit.css';

export interface GadgetEditFormProps {
  open: boolean;
  gadget: GadgetDoc;
  /** Dialog title, e.g. "Edit gadget" or "Add gadget". */
  title?: string;
  onCancel: () => void;
  onSave: (gadget: GadgetDoc) => void;
  /** Which interface's gadget types and periods to offer. Default v1. */
  ui?: GadgetUi;
  /** v2 grid columns of the dashboard (Width is the card's cell width, 1 to this). Default 3. */
  cols?: number;
  /** v2: the other gadgets of the dashboard, to stop a wider card from covering one placed in the same row. */
  siblings?: readonly GadgetDoc[];
}

const COMPARE_LABELS: Record<CompareMode, string> = {
  none: 'No comparison',
  previous: 'Previous period',
};

/** Edit one gadget: title, type, size, sources, measurement, period, compare and the type's own options. */
export function GadgetEditForm(props: GadgetEditFormProps) {
  // Remount per open so the draft always starts from the gadget being edited.
  return props.open ? <Form key={props.gadget.id} {...props} /> : null;
}

function Form({
  gadget,
  title = 'Edit gadget',
  onCancel,
  onSave,
  ui = 'v1',
  cols = 3,
  siblings = [],
}: GadgetEditFormProps) {
  const { data: hierarchy } = useHierarchy();
  const [draft, setDraft] = useState<GadgetDoc>(gadget);
  const [selection, setSelection] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // v2 option fields the user changed (only those are checked) and the problems found
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  // Period or Compare was changed in this form; until then Apply keeps the stored comparison (B-5, G24)
  const [periodTouched, setPeriodTouched] = useState(false);

  // Keep an unregistered current type selectable so editing it does not silently change it.
  const types = useMemo(() => {
    const list = gadgetTypeChoices(ui, gadget.type);
    // v1 keeps the contract's order, as before
    return ui === 'v1'
      ? [...list].sort((a, b) => GADGET_TYPES.indexOf(a.type) - GADGET_TYPES.indexOf(b.type))
      : list;
  }, [gadget.type, ui]);
  const def = getGadgetDefinition(draft.type);
  const value = selection ?? sourcesToSelection(draft.sources, hierarchy);
  const pc = normalizePeriodCompare(draft.period, draft.compare);
  // v2: the period list is the type's own (the doc's `periods` when set); none = no period control (weather)
  const v2Periods =
    ui === 'v2' ? (draft.periods?.length ? draft.periods : v2PeriodsFor(draft.type)) : null;
  const periodList: readonly PeriodPreset[] = v2Periods ?? PERIOD_PRESETS;
  const showPeriod = periodList.length > 0;
  // a stored period outside the list stays shown, so opening the form does not change it
  const periodOptions = periodList.includes(draft.period)
    ? periodList
    : [draft.period, ...periodList];
  const v2 = ui === 'v2' ? v2SettingsFor(draft.type) : null;
  // v2 renderers fix their own measurement, so only the v1 form offers it
  const choices = ui === 'v1' ? measurementChoices(draft.type) : null;
  const dayStart = useTodayDayStart();
  const todayText = todayLabel(dayStart);
  const defaultMeasurement = def?.defaultMeasurement ?? '';
  const measurement = draft.measurement?.trim() || defaultMeasurement;
  const patch = (p: Partial<GadgetDoc>) => setDraft((d) => ({ ...d, ...p }));

  const changeType = (type: GadgetType) => {
    const next = getGadgetDefinition(type);
    setPeriodTouched(true);
    // A different type has different options and defaults; a custom title is kept.
    const wasDefaultTitle = draft.title === gadgetTypeLabel(draft.type, ui);
    setDraft((d) => {
      const base = {
        ...d,
        type,
        options: {},
        measurement: undefined,
        title: wasDefaultTitle ? gadgetTypeLabel(type, ui) : d.title,
      };
      if (ui === 'v1') return { ...base, span: next?.defaultSpan ?? d.span };
      const periods = v2PeriodsFor(type);
      const { periods: _old, ...rest } = base;
      void _old;
      return {
        ...rest,
        cell: withCellW(d.cell, v2DefaultCellW(type, cols), cols),
        // the current period stays when the new type offers it, else the type's default
        period: periods.length === 0 || periods.includes(d.period) ? d.period : periods[0]!,
        ...(periods.length > 0 ? { periods: [...periods] } : {}),
      };
    });
  };

  // v2: a wider card must not cover a card placed in the same row. The simple rule: Apply stays off with the reason.
  const covers =
    ui === 'v2'
      ? siblings.find((o) => o.id !== draft.id && cellsOverlap(draft.cell, o.cell))
      : undefined;
  const overlapReason = covers
    ? `This width covers "${covers.title}". Choose a narrower width.`
    : undefined;

  const submit = () => {
    if (overlapReason) return;
    const candidate = {
      ...draft,
      sources: selection ? selectionToSources(selection) : draft.sources,
      // a type with no period control keeps its stored comparison (the period rule must not change it); so does
      // a form where Period and Compare were left alone: opening and applying never rewrites the stored value
      compare: showPeriod && periodTouched ? pc.compare : draft.compare,
      // The default is stored as "unset" so the gadget keeps following its type's default. In v2 the field is
      // hidden, so whatever is stored stays.
      measurement:
        ui === 'v2'
          ? draft.measurement
          : choices && measurement !== defaultMeasurement
            ? measurement
            : undefined,
    };
    if (v2) {
      // only the fields the user changed are checked: a stored value that is no longer offered never blocks Apply
      const found: Record<string, string> = {};
      for (const f of v2.fields) {
        const msg = touched.has(f.key) ? v2FieldError(f, draft.options) : undefined;
        if (msg) found[f.key] = msg;
      }
      setFieldErrors(found);
      if (Object.keys(found).length > 0) return;
    }
    const r = GadgetDocSchema.safeParse(candidate);
    if (!r.success) {
      setError(
        ui === 'v2'
          ? 'Check the gadget settings: the title must be 1 to 120 characters.'
          : r.error.issues.map((i) => `${i.path.join('.') || 'gadget'}: ${i.message}`).join('; '),
      );
      return;
    }
    onSave(r.data);
  };

  return (
    <Dialog
      open
      title={title}
      onClose={onCancel}
      {...(ui === 'v2' ? { className: 'ed-form-dialog' } : {})}
    >
      <form
        className="ed-form"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="ed-fields">
          <Field label="Title">
            <TextInput
              value={draft.title}
              maxLength={120}
              onChange={(e) => patch({ title: e.target.value })}
            />
          </Field>
          <div className="ed-row">
            <Field label="Gadget type" {...(v2?.description ? { hint: v2.description } : {})}>
              <Select value={draft.type} onChange={(e) => changeType(e.target.value as GadgetType)}>
                {types.map((t) => (
                  <option key={t.type} value={t.type}>
                    {t.label}
                  </option>
                ))}
              </Select>
            </Field>
            {ui === 'v2' ? (
              <Field label="Width">
                <Select
                  value={Math.min(draft.cell?.w ?? 1, maxCellW(draft.cell, cols))}
                  onChange={(e) =>
                    patch({ cell: withCellW(draft.cell, Number(e.target.value), cols) })
                  }
                >
                  {Array.from({ length: maxCellW(draft.cell, cols) }, (_, i) => i + 1).map((n) => (
                    <option key={n} value={n}>
                      {n} of {cols} columns
                    </option>
                  ))}
                </Select>
              </Field>
            ) : (
              <Field label="Width">
                <Select
                  value={draft.span}
                  onChange={(e) => patch({ span: Number(e.target.value) as GadgetSpan })}
                >
                  {GADGET_SPANS.map((s) => (
                    <option key={s} value={s}>
                      {s} of 12 columns
                    </option>
                  ))}
                </Select>
              </Field>
            )}
          </div>
          {!v2 && def && <p className="q-hint">{def.description}</p>}
          {showPeriod && (
            <div className="ed-row">
              <Field label="Period">
                <Select
                  value={draft.period}
                  onChange={(e) => {
                    setPeriodTouched(true);
                    patch({ period: e.target.value as PeriodPreset });
                  }}
                >
                  {periodOptions.map((p) => (
                    <option key={p} value={p}>
                      {p === 'today' ? todayText : PERIOD_LABELS[p]}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Compare" hint={pc.compareLockedReason}>
                <Select
                  value={pc.compare}
                  disabled={Boolean(pc.compareLockedReason)}
                  onChange={(e) => {
                    setPeriodTouched(true);
                    patch({ compare: e.target.value as CompareMode });
                  }}
                >
                  {COMPARE_MODES.map((c) => (
                    <option key={c} value={c}>
                      {COMPARE_LABELS[c]}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
          )}
          {choices && (
            <Field label="Measurement">
              <Select value={measurement} onChange={(e) => patch({ measurement: e.target.value })}>
                {choices.map((c) => (
                  <option key={c.key} value={c.key}>
                    {measurementOptionText(c, dayStart)}
                  </option>
                ))}
                {!choices.some((c) => c.key === measurement) && (
                  <option value={measurement}>{measurementLabel(measurement, dayStart)}</option>
                )}
              </Select>
            </Field>
          )}
          {v2?.fields.map((f) => (
            <V2OptionField
              key={`${draft.type}.${f.key}`}
              field={f}
              options={draft.options}
              error={fieldErrors[f.key]}
              onChange={(options, changed) => {
                patch({ options });
                const gone = new Set([f.key, ...changed]);
                setTouched((t) => new Set([...t, ...gone]));
                setFieldErrors((e) =>
                  Object.fromEntries(Object.entries(e).filter(([k]) => !gone.has(k))),
                );
              }}
            />
          ))}
          {ui === 'v1' &&
            def?.editFields.map((f) => {
              const raw = getPath(draft.options, f.key);
              const set = (v: unknown) => patch({ options: setPath(draft.options, f.key, v) });
              const shown = raw ?? getPath(def.defaultOptions as Record<string, unknown>, f.key);
              return (
                <Field key={f.key} label={f.label}>
                  {f.kind === 'select' ? (
                    <Select value={String(shown ?? '')} onChange={(e) => set(e.target.value)}>
                      {f.choices?.map((c) => (
                        <option key={c.value} value={c.value}>
                          {c.label}
                        </option>
                      ))}
                    </Select>
                  ) : f.kind === 'boolean' ? (
                    <input
                      type="checkbox"
                      checked={Boolean(shown)}
                      onChange={(e) => set(e.target.checked)}
                    />
                  ) : f.kind === 'number' ? (
                    <TextInput
                      type="number"
                      value={typeof raw === 'number' ? raw : ''}
                      placeholder={shown === undefined ? undefined : String(shown)}
                      onChange={(e) =>
                        set(e.target.value === '' ? undefined : Number(e.target.value))
                      }
                    />
                  ) : (
                    <TextInput
                      value={typeof raw === 'string' ? raw : ''}
                      placeholder={shown === undefined ? undefined : String(shown)}
                      onChange={(e) => set(e.target.value === '' ? undefined : e.target.value)}
                    />
                  )}
                </Field>
              );
            })}
          {(!v2 || v2.showSources) && (
            <fieldset className="ed-sources">
              <legend>Sources</legend>
              <p className="q-hint">
                Leave empty to use the site total (lists of meters, such as meters online and
                events, cover every enabled meter).
              </p>
              {isBalanceType(draft.type) && hierarchy ? (
                // A balance needs a metered total: supply and transformer nodes are not offered.
                <SourcesPickerView
                  hierarchy={balanceablePickerTree(hierarchy)}
                  value={value}
                  onChange={setSelection}
                  label="Gadget sources"
                />
              ) : (
                <SourcesPicker value={value} onChange={setSelection} label="Gadget sources" />
              )}
            </fieldset>
          )}
        </div>
        {overlapReason && (
          <p role="alert" className="q-err">
            {overlapReason}
          </p>
        )}
        {error && (
          <p role="alert" className="q-err">
            {error}
          </p>
        )}
        <div className="ed-actions">
          <Button onClick={onCancel}>Cancel</Button>
          <Button
            type="submit"
            variant="primary"
            {...(overlapReason ? { disabledReason: overlapReason } : {})}
          >
            Apply
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** One type-specific v2 setting. A stored value the list does not offer stays selectable, so opening the form never changes it. */
function V2OptionField({
  field,
  options,
  error,
  onChange,
}: {
  field: V2Field;
  options: GadgetDoc['options'];
  error: string | undefined;
  /** The new options, and the keys that were cleared with the change. */
  onChange: (options: GadgetDoc['options'], cleared: readonly string[]) => void;
}) {
  const raw = getPath(options, field.key);
  const errProp = error ? { error } : {};
  if (field.kind === 'number') {
    const h = field.hints[String(options[field.by] ?? field.byFallback)];
    return (
      <Field label={field.label} {...(h ? { hint: h.hint } : {})} {...errProp}>
        <TextInput
          type="number"
          step="any"
          value={typeof raw === 'number' ? raw : ''}
          {...(h ? { placeholder: h.placeholder } : {})}
          onChange={(e) =>
            onChange(
              setPath(
                options,
                field.key,
                e.target.value === '' ? undefined : Number(e.target.value),
              ),
              [],
            )
          }
        />
      </Field>
    );
  }
  const shown = typeof raw === 'string' ? raw : field.fallback;
  const dw = field.disabledWhen;
  const locked = dw ? options[dw.key] === dw.equals : false;
  return (
    <Field label={field.label} {...(locked && dw ? { hint: dw.reason } : {})} {...errProp}>
      <Select
        value={shown}
        disabled={locked}
        onChange={(e) => {
          let next = setPath(options, field.key, e.target.value);
          for (const k of field.clears ?? []) next = setPath(next, k, undefined);
          onChange(next, field.clears ?? []);
        }}
      >
        {field.choices.map((c) => (
          <option key={c.value} value={c.value}>
            {c.label}
          </option>
        ))}
        {!field.choices.some((c) => c.value === shown) && (
          <option value={shown}>{shown} (no longer offered)</option>
        )}
      </Select>
    </Field>
  );
}
